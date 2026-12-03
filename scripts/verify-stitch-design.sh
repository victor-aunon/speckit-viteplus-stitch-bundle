#!/usr/bin/env bash
# ==============================================================================
# verify-stitch-design.sh — Thin CLI wrapper delegating to verify-stitch-design.mjs
#
# Supported flags (forwarded verbatim):
#   --help --feature-dir --tokens-only --calibrate --update-snapshots
#   --skip-orphans --require-ui --evidence-dir --scope --no-cache
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
exec node "$SCRIPT_DIR/verify-stitch-design.mjs" "$@"
