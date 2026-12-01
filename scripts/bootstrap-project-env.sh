#!/usr/bin/env bash
# ==============================================================================
# bootstrap-project-env.sh
# ------------------------------------------------------------------------------
# Deterministic, idempotent project bootstrap for the quality gates.
#
# Some gate failures are not application bugs and no LLM should be asked to
# "fix" them by hand:
#   - The project does not own its git repository (gates would audit an ancestor).
#   - The Playwright design config / audit spec templates were never materialized,
#     making the visual gate impossible to pass.
#
# This script fixes both, never overwrites existing files, and never fails the
# workflow: the gates remain the authority on whether the project is ready.
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

show_help() {
  cat << 'EOF'
Usage: bootstrap-project-env.sh [options]

Idempotent environment bootstrap for the quality gates.

Options:
  --help               Show this help message
  --root=<path>        Project root (default: current working directory)
  --designs-dir=<path> Feature designs directory (default: newest specs/*/designs)
  --no-git             Do not initialize a git repository
  --no-templates       Do not materialize Playwright/design-audit templates
  --allow-toolchain-downgrade
                       Move vite back to the bundle pin even when the project
                       already runs a newer core (default: keep the newer one)
  --quiet              Only print actions, not the summary

What it does:
  1. Creates a .git repository when the project root has none, and records a
     baseline commit so diff-based gates have a HEAD to compare against.
  2. Ensures node_modules/, dist/, .specify/workflows/runs/ and
     .specify/telemetry.jsonl are git-ignored before the baseline commit.
  3. Copies the Playwright design config and design-audit spec from
     .specify/templates/ so the visual gate can actually run.

Exit Codes:
  0  Bootstrap completed (with or without actions)
EOF
}

ROOT="$PWD"
DESIGNS_DIR=""
DO_GIT=true
DO_TEMPLATES=true
ALLOW_TOOLCHAIN_DOWNGRADE=false
QUIET=false
PROFILE=""
HAS_UI=""
RESOLVED_PROFILE=""

for arg in "$@"; do
  case "$arg" in
    --help)
      show_help
      exit 0
      ;;
    --root=*)
      ROOT="${arg#*=}"
      ;;
    --designs-dir=*)
      DESIGNS_DIR="${arg#*=}"
      ;;
    --profile=*)
      PROFILE="${arg#*=}"
      ;;
    --has-ui=*)
      HAS_UI="${arg#*=}"
      ;;
    --no-git)
      DO_GIT=false
      ;;
    --no-templates)
      DO_TEMPLATES=false
      ;;
    --allow-toolchain-downgrade)
      # Off by default: the workflow must not move a project's toolchain backwards.
      ALLOW_TOOLCHAIN_DOWNGRADE=true
      ;;
    --quiet)
      QUIET=true
      ;;
    *)
      ;;
  esac
done

# A boolean reaches this script as the text the workflow rendered. Spec Kit
# interpolates `{{ inputs.has_ui }}` by stringifying the value it holds, so the
# JSON boolean `false` arrives as the text `False`. Comparing that against
# "false" failed, the profile fell through to the React/Vite branch, and the
# reconciler then wrote `dev: "vp dev"`, `@vitejs/plugin-react` and
# `build: "vp build"` into a headless API project: a red bundle gate (no
# index.html), a stalled repair loop and a `completed` run whose `npm run dev`
# boots a Vite server. Accept every spelling here, once, instead of trusting
# each comparison site to remember.
case "$HAS_UI" in
  false | False | FALSE | 0 | no | No | NO) HAS_UI=false ;;
  true | True | TRUE | 1 | yes | Yes | YES) HAS_UI=true ;;
esac

if [ ! -d "$ROOT" ]; then
  echo "❌ [BOOTSTRAP ERROR]: project root does not exist: $ROOT"
  exit 2
fi

echo "======================================================================"
echo "[BOOTSTRAP] Deterministic project environment"
echo "======================================================================"
echo "   Root: $ROOT"

ACTIONS=0

# A wrong --root (or being launched from the wrong cwd, since ROOT defaults to
# PWD) used to produce a cheerful "Nothing to do" while bootstrapping a directory
# that is not the project. Say it out loud instead.
if [ ! -f "$ROOT/package.json" ] && [ ! -d "$ROOT/.specify" ]; then
  echo "⚠️  [BOOTSTRAP WARNING]: $ROOT does not look like a project root (no package.json, no .specify/)."
  echo "    Nothing will be bootstrapped. Run this from the project root or pass --root=<path>."
fi

# Paths this run created or rewrote.
#
# Step 4 commits EXACTLY these, so the list cannot drift: a new materialized file
# is committed by construction, in every profile (react, vanilla, fullstack, api),
# every framework (Vite, Next, Nuxt, Astro, Remix, SvelteKit) and both `has_ui`
# values, without adding it to a second hand-maintained list that somebody will
# forget. The bug this replaces was that list being a condition on `.specify`
# instead of on the files themselves: nextjs-app materialized two `PROTECTED_PATTERNS`
# and skipped the commit because `.specify/` was already clean, so the quality gate
# failed at `blast_radius` before reading a line of code.
TOUCHED_PATHS=()
mark_touched() {
  local path="$1"
  [ -n "$path" ] || return 0
  local existing
  for existing in ${TOUCHED_PATHS[@]+"${TOUCHED_PATHS[@]}"}; do
    [ "$existing" = "$path" ] && return 0
  done
  TOUCHED_PATHS+=("$path")
}

# What was untracked BEFORE this run wrote anything.
#
# Step 4 diffs this against the tree at the end, so a file created by this run is
# committed because it was CREATED, not because somebody remembered to add its
# name to a list. The 2.2.2 bug was exactly such a list: it was really a condition
# on `.specify/` being dirty, so a second bootstrap that materialized two
# `PROTECTED_PATTERNS` into an otherwise clean repository committed nothing and
# the next gate failed at `blast_radius` with no legal repair. This snapshot
# covers a template, a profile or a framework nobody has written yet.
RUN_START_UNTRACKED=""
if command -v git >/dev/null 2>&1 && [ -e "$ROOT/.git" ]; then
  RUN_START_UNTRACKED="$(git -C "$ROOT" status --porcelain --untracked-files=all -- . 2>/dev/null \
    | sed -n 's/^?? //p' || true)"
fi

# ------------------------------------------------------------------------------
# 1. Git ownership + baseline commit
# ------------------------------------------------------------------------------
if [ "$DO_GIT" = true ] && command -v git >/dev/null 2>&1; then
  if [ ! -e "$ROOT/.git" ]; then
    if git -C "$ROOT" init -q 2>/dev/null; then
      echo "✓ Initialized git repository at $ROOT"
      ACTIONS=$((ACTIONS + 1))
    else
      echo "⚠️  [BOOTSTRAP WARNING]: could not initialize git repository at $ROOT."
    fi
  fi

  if [ -e "$ROOT/.git" ]; then
    # Never stage dependencies or build output into a baseline snapshot.
    GITIGNORE="$ROOT/.gitignore"
    # Run state and telemetry are local artifacts: state.json stores the stdout
    # and stderr of every prompt/command step (agent transcripts), so committing
    # them leaks context into the repository and bloats the baseline.
    # `tests/design/__snapshots__/` is here for a reason: those screenshots are
    # DERIVED from designs/<screen-id>.html by render-design-goldens.mjs on every
    # run. Committing them would make a generated artifact compete with the
    # design master for authority, and a stale golden would then hide the very
    # regression the visual gate exists to catch.
    for ignore_entry in "node_modules/" "dist/" ".specify/workflows/runs/" ".specify/telemetry.jsonl" "tests/design/__snapshots__/"; do
      if [ ! -f "$GITIGNORE" ]; then
        printf '%s\n' "$ignore_entry" >> "$GITIGNORE"
        echo "✓ Created .gitignore with $ignore_entry"
        ACTIONS=$((ACTIONS + 1))
      elif ! grep -qxF "$ignore_entry" "$GITIGNORE" 2>/dev/null; then
        printf '%s\n' "$ignore_entry" >> "$GITIGNORE"
        echo "✓ Added $ignore_entry to .gitignore"
        ACTIONS=$((ACTIONS + 1))
      fi
    done

    if ! git -C "$ROOT" rev-parse --verify HEAD >/dev/null 2>&1; then
      git -C "$ROOT" add -A 2>/dev/null || true
      if git -C "$ROOT" \
        -c user.name="spec-kit bootstrap" \
        -c user.email="spec-kit@localhost" \
        commit -q --allow-empty -m "chore: baseline snapshot before spec-driven implementation" 2>/dev/null; then
        echo "✓ Recorded baseline commit (diff-based gates now have a HEAD)"
        ACTIONS=$((ACTIONS + 1))
      else
        echo "⚠️  [BOOTSTRAP WARNING]: could not record a baseline commit; diff-based gates may be blind."
      fi
    fi
  fi
fi

# ------------------------------------------------------------------------------
# 2. Template assets (AGENTS.md & Playwright design assets)
# ------------------------------------------------------------------------------
if [ "$DO_TEMPLATES" = true ]; then
  TEMPLATES_DIR="$ROOT/.specify/templates"

  resolve_template() {
    local name="$1"
    if [ -f "$TEMPLATES_DIR/$name" ]; then
      printf '%s' "$TEMPLATES_DIR/$name"
      return 0
    fi
    if [ -f "$TEMPLATES_DIR/$name.tmpl" ]; then
      printf '%s' "$TEMPLATES_DIR/$name.tmpl"
      return 0
    fi
    return 1
  }

  # A. Profile-tailored AGENTS.md
  RESOLVED_PROFILE="$PROFILE"
  if [ -z "$RESOLVED_PROFILE" ]; then
    if [ "$HAS_UI" = "false" ]; then
      RESOLVED_PROFILE="api"
    fi
  fi

  if [ -n "$RESOLVED_PROFILE" ]; then
    AGENTS_TMPL="AGENTS.${RESOLVED_PROFILE}.md"
  else
    AGENTS_TMPL="AGENTS.md"
  fi

  if [ ! -f "$ROOT/AGENTS.md" ]; then
    if AGENTS_SRC="$(resolve_template "$AGENTS_TMPL")"; then
      cp "$AGENTS_SRC" "$ROOT/AGENTS.md"
      mark_touched "AGENTS.md"
      echo "✓ Materialized AGENTS.md (${RESOLVED_PROFILE:-default} profile) from $(basename "$AGENTS_SRC")"
      ACTIONS=$((ACTIONS + 1))
    elif AGENTS_SRC="$(resolve_template "AGENTS.md")"; then
      cp "$AGENTS_SRC" "$ROOT/AGENTS.md"
      mark_touched "AGENTS.md"
      echo "✓ Materialized AGENTS.md from $(basename "$AGENTS_SRC")"
      ACTIONS=$((ACTIONS + 1))
    fi
  fi

  # B. Playwright design assets (UI features only)
  if [ "$HAS_UI" = "false" ]; then
    if [ "$QUIET" = false ]; then
      echo "ℹ️  Non-UI feature/project (has-ui=false); skipping Playwright asset materialization."
    fi
  else
    if [ -z "$DESIGNS_DIR" ] && [ -d "$ROOT/specs" ]; then
      DESIGNS_DIR="$(find "$ROOT/specs" -mindepth 2 -maxdepth 2 -type d -name designs 2>/dev/null | sort -r | head -n 1 || true)"
    fi

    if [ -n "$DESIGNS_DIR" ] && [ -d "$DESIGNS_DIR" ]; then
      if [ ! -f "$ROOT/playwright.design.config.ts" ]; then
        if CONFIG_SRC="$(resolve_template "playwright.design.config.ts")"; then
          cp "$CONFIG_SRC" "$ROOT/playwright.design.config.ts"
          mark_touched "playwright.design.config.ts"
          echo "✓ Materialized playwright.design.config.ts from $(basename "$CONFIG_SRC")"
          ACTIONS=$((ACTIONS + 1))
        else
          echo "⚠️  [BOOTSTRAP WARNING]: no Playwright design config template found in $TEMPLATES_DIR."
        fi
      fi

      if [ ! -f "$ROOT/tests/design/design-audit.spec.ts" ]; then
        if SPEC_SRC="$(resolve_template "design-audit.spec.ts")"; then
          mkdir -p "$ROOT/tests/design"
          cp "$SPEC_SRC" "$ROOT/tests/design/design-audit.spec.ts"
          mark_touched "tests/design/design-audit.spec.ts"
          echo "✓ Materialized tests/design/design-audit.spec.ts from $(basename "$SPEC_SRC")"
          ACTIONS=$((ACTIONS + 1))
        else
          echo "⚠️  [BOOTSTRAP WARNING]: no design-audit spec template found in $TEMPLATES_DIR."
        fi
      fi
    elif [ "$QUIET" = false ]; then
      echo "ℹ️  No designs directory found; skipping Playwright asset materialization."
    fi
  fi
fi

# ------------------------------------------------------------------------------
# 3. Baseline package.json scripts (quality gate contracts)
# ------------------------------------------------------------------------------
PKG_SEEDED=false
if [ ! -f "$ROOT/package.json" ]; then
  if PKG_TMPL="$(resolve_template "package.json" 2>/dev/null)"; then
    cp "$PKG_TMPL" "$ROOT/package.json"
    PKG_SEEDED=true
    echo "✓ Materialized starter package.json from $(basename "$PKG_TMPL")"
    ACTIONS=$((ACTIONS + 1))
  fi
fi

# The shipped template is the single source of truth for the Vite+ pins.
TOOLCHAIN_TMPL=""
for candidate in "$ROOT/.specify/templates/package.json.tmpl" "$ROOT/.specify/templates/package.json"; do
  if [ -f "$candidate" ]; then
    TOOLCHAIN_TMPL="$candidate"
    break
  fi
done

# Same framework resolution as install.sh: the framework config file is the fact,
# a declared framework dependency is the fallback.
BOOTSTRAP_FRAMEWORK="vite"
for candidate in "next:next.config" "nuxt:nuxt.config" "astro:astro.config" "remix:remix.config" "sveltekit:svelte.config"; do
  CANDIDATE_NAME="${candidate%%:*}"
  CANDIDATE_GLOB="${candidate##*:}"
  if compgen -G "$ROOT/$CANDIDATE_GLOB.*" >/dev/null 2>&1; then
    BOOTSTRAP_FRAMEWORK="$CANDIDATE_NAME"
    break
  fi
done
if [ "$BOOTSTRAP_FRAMEWORK" = "vite" ] && [ -f "$ROOT/package.json" ]; then
  for candidate_dep in '"next"' '"nuxt"' '"astro"' '"@remix-run/dev"' '"@sveltejs/kit"'; do
    if grep -q "$candidate_dep[[:space:]]*:" "$ROOT/package.json" 2>/dev/null; then
      case "$candidate_dep" in
        '"next"') BOOTSTRAP_FRAMEWORK="next" ;;
        '"nuxt"') BOOTSTRAP_FRAMEWORK="nuxt" ;;
        '"astro"') BOOTSTRAP_FRAMEWORK="astro" ;;
        '"@remix-run/dev"') BOOTSTRAP_FRAMEWORK="remix" ;;
        '"@sveltejs/kit"') BOOTSTRAP_FRAMEWORK="sveltekit" ;;
      esac
      break
    fi
  done
fi

if [ -f "$ROOT/package.json" ] && command -v node >/dev/null 2>&1; then
  # The reconcile logic lives in reconcile-package-manifest.mjs (installed next
  # to this script), not in a single-quoted bash heredoc.
  DESIGN_SCRIPT=true
  if [ "$HAS_UI" = "false" ]; then
    DESIGN_SCRIPT=false
  fi
  RECONCILER="$SCRIPT_DIR/reconcile-package-manifest.mjs"
  if [ -f "$RECONCILER" ]; then
    PKG_OUT="$(node "$RECONCILER" \
      --manifest="$ROOT/package.json" \
      --template="$TOOLCHAIN_TMPL" \
      --profile="$RESOLVED_PROFILE" \
      --framework="$BOOTSTRAP_FRAMEWORK" \
      --design-script="$DESIGN_SCRIPT" \
      --playwright-deps="$DESIGN_SCRIPT" \
      --seed="$PKG_SEEDED" \
      ${ALLOW_TOOLCHAIN_DOWNGRADE:+$([ "$ALLOW_TOOLCHAIN_DOWNGRADE" = true ] && echo --allow-toolchain-downgrade)} \
      2>/dev/null || true)"
    PKG_STATUS="$(printf '%s' "$PKG_OUT" | head -n 1)"
    if [ "$PKG_STATUS" = "updated" ]; then
      echo "✓ Ensured baseline scripts and toolchain dependencies in package.json"
      printf '%s\n' "$PKG_OUT" | tail -n +2 | sed '/^$/d; s/^/  /'
      ACTIONS=$((ACTIONS + 1))
    elif [ "$PKG_STATUS" = "invalid" ]; then
      echo "⚠️  [BOOTSTRAP WARNING]: package.json is not valid JSON; scripts and dependencies were left untouched."
    fi
  else
    echo "⚠️  [BOOTSTRAP WARNING]: $RECONCILER not found; package.json was not reconciled."
  fi
fi

# ------------------------------------------------------------------------------
# 3c. Format the gate config the agent may not edit
# ------------------------------------------------------------------------------
# `vite.config.ts` and `vitest.config.ts` are PROTECTED_PATTERNS: the agent is
# forbidden to modify them, and `vp check` still formats them. An unformatted
# config therefore fails `code_quality` in about a second with no legal repair.
# A real run burned 13 gate attempts and a 30-minute repair window on exactly
# that: `vite.config.ts` and a `vitest.config.ts` it had just created, both
# missing a trailing newline.
#
# Formatting them here is the deterministic half of that pair. The alternative
# was to stop protecting the file, and the protection is the point.
#
# `vp fmt` is used rather than `oxfmt` directly because it reads the project's
# `fmt` block: bare oxfmt applies its own defaults and produces output that
# `vp check` then rejects, which is the same trap one level down.
if command -v vp >/dev/null 2>&1; then
  GATE_CONFIGS_FORMATTED=""
  for gate_config in vite.config.ts vitest.config.ts playwright.design.config.ts; do
    if [ -f "$ROOT/$gate_config" ]; then
      if ( cd "$ROOT" && vp fmt "$gate_config" >/dev/null 2>&1 ); then
        GATE_CONFIGS_FORMATTED="$GATE_CONFIGS_FORMATTED $gate_config"
        mark_touched "$gate_config"
      fi
    fi
  done
  if [ -n "$GATE_CONFIGS_FORMATTED" ] && [ "$QUIET" = false ]; then
    echo "✓ Formatted the protected gate config(s):$GATE_CONFIGS_FORMATTED"
  fi
fi

# ------------------------------------------------------------------------------
# 4. Commit untracked tooling baseline if repo already has HEAD
# ------------------------------------------------------------------------------
if [ "$DO_GIT" = true ] && command -v git >/dev/null 2>&1 && [ -e "$ROOT/.git" ]; then
  if git -C "$ROOT" rev-parse --verify HEAD >/dev/null 2>&1; then
    # When .specify/ was freshly installed or templates were materialized in an existing git repo,
    # uncommitted tooling files trigger false-positive scope violations in check-blast-radius.sh.
    #
    # The state paths below are excluded because they are machine-local and are
    # rewritten on every run. They are also NOT reliably git-ignored: the managed
    # `.specify/.gitignore` covers only `feature.json` and the extension overrides.
    # A real run left six identical `chore: baseline specify tooling snapshot`
    # commits whose entire content was `.repair-loop/` and
    # `.circuit-breaker-state` — pure bookkeeping in the project's history, and a
    # commit that also silently absorbs any pending edit to the extra tooling
    # files staged below. Excluding them keeps this snapshot to the tooling it was
    # meant to capture.
    SPECIFY_STATE_EXCLUDES=(
      ':(exclude).specify/.repair-loop'
      ':(exclude).specify/.repair-loop/**'
      ':(exclude).specify/.circuit-breaker-state'
      ':(exclude).specify/telemetry.jsonl'
      ':(exclude).specify/workflows/runs'
      ':(exclude).specify/workflows/runs/**'
    )
    # Everything this script is allowed to write, in one place, used by the
    # commit, by the trigger and by the post-commit verification below. It is a
    # NET, not the mechanism: `TOUCHED_PATHS` decides what gets committed, so a
    # template added later is covered the moment its write site calls
    # `mark_touched`. This list only has to catch a write site that forgot to.
    # `.gitignore` is deliberately absent: it is neither protected nor a gate
    # input, and a `.gitignore` works while untracked, so a pending edit there
    # changes no verdict. Including it would add a "baseline" commit and a false
    # warning to every repository that simply gained the bundle's ignore entries.
    BOOTSTRAP_OWNED_PATHS=(
      "AGENTS.md"
      "playwright.design.config.ts"
      "tests/design"
      "vite.config.ts"
      "vitest.config.ts"
    )

    SHARED_TOOLING_DIRTY=false
    if git -C "$ROOT" status --porcelain -- .specify vite.config.ts vitest.config.ts "${SPECIFY_STATE_EXCLUDES[@]}" 2>/dev/null | grep -q .; then
      SHARED_TOOLING_DIRTY=true
    fi

    # An UNTRACKED protected file is the bundle's own output, not agent tampering,
    # and leaving it behind fails `check-blast-radius.sh` on the next gate with no
    # legal repair (editing and deleting are both violations). A MODIFIED tracked
    # file stays dirty on purpose: that is tampering and the gate must see it.
    UNTRACKED_MATERIALIZED=false
    for owned in "${BOOTSTRAP_OWNED_PATHS[@]}"; do
      if git -C "$ROOT" status --porcelain -- "$owned" 2>/dev/null | grep -q '^??'; then
        UNTRACKED_MATERIALIZED=true
      fi
    done

    # Files created by THIS run: untracked now, absent from the opening snapshot.
    # No name list, so a future materialization is covered without an edit here.
    # `.gitignore` and `.specify/**` are skipped: the first works while untracked
    # and is not a gate input, and the second is committed on its own pathspec
    # above (with the machine-local state excluded).
    NEW_PATHS=()
    while IFS= read -r created; do
      [ -n "$created" ] || continue
      case "$created" in
        .gitignore|.specify/*) continue ;;
      esac
      if [ -n "$RUN_START_UNTRACKED" ] \
        && printf '%s\n' "$RUN_START_UNTRACKED" | grep -Fxq -- "$created"; then
        continue
      fi
      NEW_PATHS+=("$created")
    done < <(git -C "$ROOT" status --porcelain --untracked-files=all -- . 2>/dev/null \
      | sed -n 's/^?? //p' || true)

    if [ "$SHARED_TOOLING_DIRTY" = true ] || [ "$UNTRACKED_MATERIALIZED" = true ] \
      || [ "${#TOUCHED_PATHS[@]}" -gt 0 ] || [ "${#NEW_PATHS[@]}" -gt 0 ]; then
      git -C "$ROOT" add .specify "${SPECIFY_STATE_EXCLUDES[@]}" 2>/dev/null || true
      for touched in ${TOUCHED_PATHS[@]+"${TOUCHED_PATHS[@]}"}; do
        git -C "$ROOT" add -- "$touched" 2>/dev/null || true
      done
      for owned in .gitignore "${BOOTSTRAP_OWNED_PATHS[@]}"; do
        if [ -e "$ROOT/$owned" ]; then
          git -C "$ROOT" add -- "$owned" 2>/dev/null || true
        fi
      done
      for created in ${NEW_PATHS[@]+"${NEW_PATHS[@]}"}; do
        git -C "$ROOT" add -- "$created" 2>/dev/null || true
      done
      if git -C "$ROOT" \
        -c user.name="spec-kit bootstrap" \
        -c user.email="spec-kit@localhost" \
        commit -q -m "chore: baseline specify tooling snapshot" 2>/dev/null; then
        echo "✓ Committed baseline specify tooling (diff-based gates now see a clean tooling baseline)"
        ACTIONS=$((ACTIONS + 1))
      else
        echo "⚠️  [BOOTSTRAP WARNING]: could not record the tooling baseline commit."
        echo "    A dirty protected file makes the next gate report a blast-radius violation."
      fi
    fi

    # VERIFY THE INVARIANT, DO NOT TRUST THE STEPS ABOVE.
    #
    # The whole class of bug this replaced was a write site whose file never
    # reached the baseline commit. Enumerating profiles or frameworks cannot
    # prove it will not happen again; asking git is the only answer that scales to
    # react, vanilla, fullstack, api, Next, Nuxt, Astro, Remix, SvelteKit and both
    # `has_ui` values. Machine-local state is excluded, exactly as above.
    LEFTOVER_TOOLING="$(git -C "$ROOT" status --porcelain --untracked-files=all \
      -- "${BOOTSTRAP_OWNED_PATHS[@]}" \
      ${TOUCHED_PATHS[@]+"${TOUCHED_PATHS[@]}"} \
      ${NEW_PATHS[@]+"${NEW_PATHS[@]}"} \
      "${SPECIFY_STATE_EXCLUDES[@]}" 2>/dev/null || true)"
    if [ -n "$LEFTOVER_TOOLING" ]; then
      echo "⚠️  [BOOTSTRAP WARNING]: bootstrap's own output is still uncommitted:"
      printf '%s\n' "$LEFTOVER_TOOLING" | sed 's/^/   /'
      echo "    The next gate may report these as protected-file modifications."
      echo "    Commit them (or delete them) before running the workflow."
    fi
  fi
fi

echo ""
if [ "$ACTIONS" -eq 0 ]; then
  echo "✓ [BOOTSTRAP] Nothing to do; the environment is already in place."
else
  echo "✅ [BOOTSTRAP] Applied $ACTIONS deterministic fix(es)."
fi
exit 0
