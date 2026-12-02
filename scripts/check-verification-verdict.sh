#!/usr/bin/env bash
# ==============================================================================
# check-verification-verdict.sh — Thin CLI wrapper delegating to check-verification-verdict.mjs
# Supported flags: --help --feature-dir --verdict-file --evidence-dir --allow-missing
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [VERDICT GATE ERROR]: node is required to execute check-verification-verdict.mjs" >&2
  exit 2
fi

exec node "$SCRIPT_DIR/check-verification-verdict.mjs" "$@"
