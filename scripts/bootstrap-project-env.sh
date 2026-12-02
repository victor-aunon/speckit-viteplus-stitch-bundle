#!/usr/bin/env bash
# ==============================================================================
# bootstrap-project-env.sh — Thin CLI wrapper delegating to bootstrap-project-env.mjs
#
# Supported flags (forwarded verbatim):
#   --help --root --designs-dir --profile --has-ui
#   --no-git --no-templates --allow-toolchain-downgrade --quiet
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
exec node "$SCRIPT_DIR/bootstrap-project-env.mjs" "$@"
