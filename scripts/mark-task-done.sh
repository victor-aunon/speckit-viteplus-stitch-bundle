#!/usr/bin/env bash
# ==============================================================================
# mark-task-done.sh — Thin CLI wrapper delegating to mark-task-done.mjs
# Supported flags: --help --id --feature-dir --tasks --evidence-dir --source-roots --dry-run --quiet
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [MARK TASK] node is required." >&2
  exit 2
fi

exec node "$SCRIPT_DIR/mark-task-done.mjs" "$@"
