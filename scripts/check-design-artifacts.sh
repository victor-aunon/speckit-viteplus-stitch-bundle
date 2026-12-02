#!/usr/bin/env bash
# ==============================================================================
# check-design-artifacts.sh — Thin CLI wrapper delegating to check-design-artifacts.mjs
# Supported flags: --help --feature-dir --designs-dir --allow-missing --evidence-dir --dry-run
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [DESIGN GATE ERROR]: node is required to execute check-design-artifacts.mjs" >&2
  exit 2
fi

exec node "$SCRIPT_DIR/check-design-artifacts.mjs" "$@"
