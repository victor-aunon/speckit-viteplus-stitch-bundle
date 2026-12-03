#!/usr/bin/env bash
# ==============================================================================
# check-contracts.sh — Thin CLI wrapper delegating to check-contracts.mjs
#
# Supported flags (forwarded verbatim):
#   --help --feature-dir --manifest --check-orphans --check-atomic
#   --require-ui --evidence-dir --scope --dry-run --no-cache
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
exec node "$SCRIPT_DIR/check-contracts.mjs" "$@"
