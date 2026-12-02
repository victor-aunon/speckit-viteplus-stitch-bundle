#!/usr/bin/env bash
# ==============================================================================
# reopen-repair.sh — Thin CLI wrapper delegating to reopen-repair.mjs
# Supported flags: --help --run --feature-dir --step --dry-run
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [REOPEN] node is required to execute reopen-repair.mjs." >&2
  exit 2
fi

exec node "$SCRIPT_DIR/reopen-repair.mjs" "$@"
