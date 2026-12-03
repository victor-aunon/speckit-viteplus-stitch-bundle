#!/usr/bin/env bash
# ==============================================================================
# check-quality-gate.sh — Thin CLI wrapper delegating to check-quality-gate.mjs
#
# Supported flags (forwarded verbatim):
#   --help --dry-run --fix --skip-tests --allow-no-tests
#   --require-git --allow-foreign-git --skip-build --scope
#   --feature-dir --evidence-dir --reset-breaker --no-cache
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
exec node "$SCRIPT_DIR/check-quality-gate.mjs" "$@"
