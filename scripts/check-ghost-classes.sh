#!/usr/bin/env bash
# ==============================================================================
# check-ghost-classes.sh — Thin CLI wrapper delegating to check-ghost-classes.mjs
# Supported flags: --help --src-dir --css-dir --style-engine --dry-run --force
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ [GHOST CLASSES ERROR]: node is required to execute check-ghost-classes.mjs" >&2
  exit 2
fi

exec node "$SCRIPT_DIR/check-ghost-classes.mjs" "$@"
