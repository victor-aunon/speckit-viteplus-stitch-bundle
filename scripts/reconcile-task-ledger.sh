#!/usr/bin/env bash
# ==============================================================================
# reconcile-task-ledger.sh — Thin CLI wrapper delegating to reconcile-task-ledger.mjs
# Supported flags: --help --feature-dir --tasks --evidence-dir --dry-run --quiet
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [TASK LEDGER] node is required to reconcile tasks.md." >&2
  exit 2
fi

exec node "$SCRIPT_DIR/reconcile-task-ledger.mjs" "$@"
