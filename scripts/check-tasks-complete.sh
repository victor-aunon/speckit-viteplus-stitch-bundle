#!/usr/bin/env bash
# ==============================================================================
# check-tasks-complete.sh — Thin CLI wrapper delegating to check-tasks-complete.mjs
# Supported flags: --help --feature-dir --tasks --evidence-dir --allow-incomplete --allow-missing --quiet
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [TASKS GATE ERROR]: node is required to execute check-tasks-complete.mjs" >&2
  exit 2
fi

exec node "$SCRIPT_DIR/check-tasks-complete.mjs" "$@"
