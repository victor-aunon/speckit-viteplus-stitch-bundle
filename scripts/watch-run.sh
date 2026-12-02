#!/usr/bin/env bash
# ==============================================================================
# watch-run.sh — Thin CLI wrapper delegating to watch-run.mjs
# Supported flags: --help -h --resume --max-resumes --delay
# ==============================================================================

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ 'node' is required to parse the workflow's --json output." >&2
  exit 2
fi

exec node "$SCRIPT_DIR/watch-run.mjs" "$@"
