#!/usr/bin/env bash
# ==============================================================================
# pin-feature.sh — Thin CLI wrapper delegating to pin-feature.mjs
# Supported flags: --help -h --snapshot-before-specify --pin --set --print --clear
#                  --feature-dir --skip-specify
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [PIN FEATURE]: node is required to execute pin-feature.mjs" >&2
  exit 2
fi

exec node "$SCRIPT_DIR/pin-feature.mjs" "$@"
