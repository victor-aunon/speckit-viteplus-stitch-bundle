#!/usr/bin/env bash
# ==============================================================================
# build-repair-brief.sh — Thin CLI wrapper delegating to build-repair-brief.mjs
# Supported flags: --help --feature-dir --evidence-dir --has-ui --scope
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [REPAIR BRIEF]: node is required to execute build-repair-brief.mjs" >&2
  exit 2
fi

exec node "$SCRIPT_DIR/build-repair-brief.mjs" "$@"
