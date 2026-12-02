#!/usr/bin/env bash
# ==============================================================================
# check-blast-radius.sh — Thin CLI wrapper delegating to check-blast-radius.mjs
#
# Supported flags (forwarded verbatim):
#   --help --dry-run --scope --check-scope --check-breaker
#   --record-failure --record-success --reset --source
#   --max-failures --state-dir --require-git --allow-foreign-git
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
exec node "$SCRIPT_DIR/check-blast-radius.mjs" "$@"
