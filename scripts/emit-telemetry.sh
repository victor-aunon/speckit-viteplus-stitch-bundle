#!/usr/bin/env bash
# ==============================================================================
# emit-telemetry.sh — Thin CLI wrapper delegating to emit-telemetry.mjs
#
# Supported flags (forwarded verbatim):
#   --help --event --gate --step --role --agent --model --subagent
#   --status --duration-ms --exit-code --scope --feature-dir
#   --evidence-file --details --file --state --run-id
#   --import-state --summary
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
exec node "$SCRIPT_DIR/emit-telemetry.mjs" "$@"
