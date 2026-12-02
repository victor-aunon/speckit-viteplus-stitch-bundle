#!/usr/bin/env bash
# ==============================================================================
# check-dev-entrypoint.sh — Thin CLI wrapper delegating to check-dev-entrypoint.mjs
#
# Supported flags (forwarded verbatim):
#   --help --runtime --feature-dir --require-contract --cmd
#   --port --path --url --timeout --evidence-dir --dry-run
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
exec node "$SCRIPT_DIR/check-dev-entrypoint.mjs" "$@"
