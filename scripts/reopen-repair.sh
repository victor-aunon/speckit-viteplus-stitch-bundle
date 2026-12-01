#!/usr/bin/env bash
# ==============================================================================
# reopen-repair.sh
# ------------------------------------------------------------------------------
# Reopen a finished run so the repair loop can fix a gate that turned red AFTER
# the verdict was issued.
#
# Why this exists. A run can reach `completed` with a verdict of `pass` and then
# have a gate invalidated later: a stricter rule lands, a flaky check is re-run,
# an audit is repeated with better evidence. At that point the workflow refuses to
# resume -- `completed` is terminal -- and the honest state is not "done". Doing
# this by hand is four steps in the right order, and getting one wrong is how a
# stale `verification.json` certifies code that was never audited:
#
#   1. the ledger's derived ticks must match the evidence again (reconcile);
#   2. a previous verdict must not be able to certify the new code (move it aside);
#   3. the run must re-enter the repair loop, not the end (rewind the state);
#   4. the circuit breaker must not block that first window (reset it).
#
# This script does exactly those, refuses when there is nothing red to repair, and
# never touches evidence values: it reads them.
#
# Usage:
#   bash .specify/scripts/bash/reopen-repair.sh [options]
#
#   --run=<id>            Run id (default: the newest under .specify/workflows/runs)
#   --feature-dir=<path>  Feature directory (default: newest under specs/)
#   --dry-run             Print the plan and change nothing
#   --step=<id>           Top-level step to rewind to (default: repair_gates)
#   --help                Show this message
#
# Exit codes: 0 reopened (or would be, with --dry-run); 1 refused; 2 usage error.
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

show_help() {
  cat << 'EOF'
Usage: reopen-repair.sh [options]

Reopens a COMPLETED or FAILED run at the repair loop so an agent can fix a gate
that is red. It reconciles the task ledger, moves any previous verdict aside, and
rewinds the run state to `repair_gates`. It never edits evidence values.

Options:
  --run=<id>            Run id (default: the newest under .specify/workflows/runs)
  --feature-dir=<path>  Feature directory (default: newest under specs/)
  --step=<id>           Top-level step to rewind to (default: repair_gates)
  --dry-run             Print the plan; change nothing
  --help                Show this message

What it refuses:
  - a run that is still `running` (a live run is not yours to rewind);
  - a run with no red gate evidence (there is nothing to repair);
  - a workflow whose target step cannot be found.

After it succeeds:
  bash .specify/scripts/bash/check-blast-radius.sh --reset --source=human
  specify workflow resume <run-id>

Exit codes: 0 reopened; 1 refused; 2 usage error.
EOF
}

RUN_ID=""
FEATURE_DIR=""
DRY_RUN=false
TARGET_STEP="repair_gates"

for arg in "$@"; do
  case "$arg" in
    --help) show_help; exit 0 ;;
    --run=*) RUN_ID="${arg#*=}" ;;
    --feature-dir=*) FEATURE_DIR="${arg#*=}" ;;
    --step=*) TARGET_STEP="${arg#*=}" ;;
    --dry-run) DRY_RUN=true ;;
    *) echo "Unknown option: $arg" >&2; show_help >&2; exit 2 ;;
  esac
done

[ -d ".specify/workflows/runs" ] || { echo "❌ [REOPEN] No .specify/workflows/runs in $PWD." >&2; exit 2; }
if [ -z "$RUN_ID" ]; then
  RUN_ID="$(ls -1t .specify/workflows/runs 2>/dev/null | head -n 1)"
fi
[ -n "$RUN_ID" ] || { echo "❌ [REOPEN] No workflow run found." >&2; exit 2; }

RUN_DIR=".specify/workflows/runs/$RUN_ID"
STATE_FILE="$RUN_DIR/state.json"
WORKFLOW_FILE="$RUN_DIR/workflow.yml"
[ -f "$STATE_FILE" ] || { echo "❌ [REOPEN] Missing $STATE_FILE." >&2; exit 2; }
[ -f "$WORKFLOW_FILE" ] || { echo "❌ [REOPEN] Missing $WORKFLOW_FILE." >&2; exit 2; }

if [ -z "$FEATURE_DIR" ]; then
  FEATURE_DIR="$(find specs -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -r | head -n 1 || true)"
fi

echo "======================================================================"
echo "[REOPEN] Run $RUN_ID"
echo "======================================================================"

# --- 1. Status guard -----------------------------------------------------------
STATUS="$(node -e 'const s=require(process.argv[1]); process.stdout.write(String(s.status ?? ""))' "$PWD/$STATE_FILE" 2>/dev/null || true)"
if [ -z "$STATUS" ]; then
  echo "❌ [REOPEN] Could not read 'status' from $STATE_FILE." >&2
  exit 2
fi
echo "  status: $STATUS"
if [ "$STATUS" = "running" ]; then
  echo "❌ [REOPEN] The run is still running. Wait for it to finish (or stop it) first." >&2
  echo "   Rewinding a live run would race the engine on the same state file." >&2
  exit 1
fi

# --- 2. Is anything actually red? ---------------------------------------------
# Read the evidence; never write it. A gate that is `failed` is the reason to
# reopen. `skipped` is not red (the gate declined to grade), and a missing file is
# not red either -- it may simply not apply to this profile.
EVIDENCE_DIR="${FEATURE_DIR:+$FEATURE_DIR/evidence}"
RED_GATES=()
if [ -n "$EVIDENCE_DIR" ] && [ -d "$EVIDENCE_DIR" ]; then
  for gate_file in quality-gate contracts stitch-design tasks runtime-entrypoint bundle-budget verification-verdict; do
    path="$EVIDENCE_DIR/$gate_file.json"
    [ -f "$path" ] || continue
    gate_status="$(node -e 'const s=require(process.argv[1]); process.stdout.write(String(s.status ?? ""))' "$PWD/$path" 2>/dev/null || true)"
    case "$gate_status" in
      failed|reject) RED_GATES+=("$gate_file: $gate_status") ;;
    esac
  done
fi

if [ ${#RED_GATES[@]} -eq 0 ]; then
  echo "✅ [REOPEN] Nothing to repair: every gate in ${EVIDENCE_DIR:-<no evidence dir>} is green."
  echo "   A completed run with green evidence is done. If you want to re-audit anyway,"
  echo "   delete or move the verdict and resume from 'verify' deliberately."
  exit 1
fi
echo "  red gates:"
printf '    - %s\n' "${RED_GATES[@]}"

# --- 3. Where to rewind --------------------------------------------------------
# The top-level list is whatever indentation the FIRST `- id:` after `steps:` uses.
# It is not always two spaces: the engine re-serialises the run's workflow copy, and
# a real snapshot had top-level steps at column 0 while the bundle source indents
# them. Hardcoding the indent made this script refuse a perfectly valid run.
TOP_INDENT=""
seen_steps=false
while IFS= read -r line; do
  case "$line" in
    "steps:"*) seen_steps=true; continue ;;
  esac
  if [ "$seen_steps" = true ]; then
    case "$line" in
      *"- id: "*) TOP_INDENT="${line%%- id: *}"; break ;;
    esac
  fi
done < "$WORKFLOW_FILE"

if [ -z "$TOP_INDENT" ] && [ "${line:-}" != "- id: "* ]; then
  # No `steps:` marker and no indented entry: assume column 0 as a last resort.
  TOP_INDENT=""
fi

TARGET_INDEX=-1
idx=0
while IFS= read -r line; do
  case "$line" in
    "${TOP_INDENT}- id: "*)
      step_id="${line#"${TOP_INDENT}"- id: }"
      if [ "$step_id" = "$TARGET_STEP" ]; then
        TARGET_INDEX=$idx
        break
      fi
      idx=$((idx + 1))
      ;;
  esac
done < "$WORKFLOW_FILE"

if [ "$TARGET_INDEX" -lt 0 ]; then
  echo "❌ [REOPEN] Step '$TARGET_STEP' is not a top-level step of $WORKFLOW_FILE." >&2
  echo "   Pass --step=<id> with one of the ids in that file." >&2
  exit 1
fi
echo "  rewind to: [$TARGET_INDEX] $TARGET_STEP"

if [ "$DRY_RUN" = true ]; then
  echo ""
  echo "ℹ️  [REOPEN] Dry run: would reconcile the ledger, move the verdict aside,"
  echo "    and set status=failed current_step_index=$TARGET_INDEX."
  exit 0
fi

# --- 4. Ledger: derived ticks must match the evidence again --------------------
if [ -f "$SCRIPT_DIR/reconcile-task-ledger.sh" ] && [ -n "$FEATURE_DIR" ] && [ -f "$FEATURE_DIR/tasks.md" ]; then
  echo ""
  echo "--- reconciling the task ledger (derived ticks only) ---"
  bash "$SCRIPT_DIR/reconcile-task-ledger.sh" --feature-dir="$FEATURE_DIR" 2>&1 | sed 's/^/    /' || true
fi

# --- 5. A previous verdict must not certify the new code -----------------------
TS="$(date +%Y%m%d-%H%M%S)"
if [ -n "$EVIDENCE_DIR" ] && [ -f "$EVIDENCE_DIR/verification.json" ]; then
  mv "$EVIDENCE_DIR/verification.json" "$EVIDENCE_DIR/verification.json.stale-$TS"
  echo ""
  echo "  moved aside: $EVIDENCE_DIR/verification.json -> .stale-$TS"
fi
if [ -n "$FEATURE_DIR" ] && [ -f "$FEATURE_DIR/VERIFICATION_REPORT.md" ]; then
  mv "$FEATURE_DIR/VERIFICATION_REPORT.md" "$FEATURE_DIR/VERIFICATION_REPORT.md.stale-$TS"
  echo "  moved aside: $FEATURE_DIR/VERIFICATION_REPORT.md -> .stale-$TS"
fi

# --- 6. Rewind the state (with a backup) ---------------------------------------
cp "$STATE_FILE" "$STATE_FILE.bak-$TS"
node - "$PWD/$STATE_FILE" "$TARGET_INDEX" "$TARGET_STEP" << 'NODE_SCRIPT'
const fs = require('fs');
const [file, indexArg, stepId] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
state.status = 'failed';
state.error = null;
state.current_step_index = Number(indexArg);
state.current_step_id = stepId;
fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
NODE_SCRIPT
echo "  state rewound: status=failed, current_step_index=$TARGET_INDEX ($TARGET_STEP)"
echo "  backup: $STATE_FILE.bak-$TS"

echo ""
echo "✅ [REOPEN] Run $RUN_ID is open at '$TARGET_STEP'."
echo "   Next:"
echo "     bash .specify/scripts/bash/check-blast-radius.sh --reset --source=human"
echo "     specify workflow resume $RUN_ID"
exit 0
