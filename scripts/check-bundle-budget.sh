#!/usr/bin/env bash
# ==============================================================================
# check-bundle-budget.sh — Thin CLI wrapper delegating to check-bundle-budget.mjs
#
# Supported flags (forwarded verbatim):
#   --help --dry-run --skip-build --strict --max-chunk-kb
#   --max-total-kb --baseline-total-kb --dist-dir --feature-dir --evidence-dir --no-cache
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
exec node "$SCRIPT_DIR/check-bundle-budget.mjs" "$@"
