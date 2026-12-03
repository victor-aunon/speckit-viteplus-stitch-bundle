#!/usr/bin/env bash
# ==============================================================================
# install.sh
# ------------------------------------------------------------------------------
# Remote-capable bootstrap for the viteplus-stitch bundle.
# Handles `--zip` and `curl ... | bash` GitHub archive retrieval before
# delegating local idempotent installation to `scripts/install-bundle.mjs`.
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
BUNDLE_ROOT="$(cd "$SCRIPT_DIR/.." 2>/dev/null && pwd || pwd)"

GITHUB_REPO="victor-aunon/speckit-viteplus-stitch-bundle"
REMOTE_BRANCH="${SPECIFY_BUNDLE_BRANCH:-main}"

RELEASE_TAG=""
ZIP_FILE=""
TARGET_DIR="."
PROFILE=""
TOOLCHAIN_DOWNGRADE_ARGS=()

for arg in "$@"; do
  case "$arg" in
    --target-dir=*)
      TARGET_DIR="${arg#*=}"
      ;;
    --profile=*)
      PROFILE="${arg#*=}"
      ;;
    --branch=*)
      REMOTE_BRANCH="${arg#*=}"
      ;;
    --allow-toolchain-downgrade)
      TOOLCHAIN_DOWNGRADE_ARGS+=(--allow-toolchain-downgrade)
      ;;
    --release=*|--version=*)
      RELEASE_TAG="${arg#*=}"
      ;;
    --zip=*)
      ZIP_FILE="${arg#*=}"
      ;;
    --help)
      echo "Usage: install.sh [options]"
      echo ""
      echo "Options:"
      echo "  --target-dir=<path>    Target directory of the project (default: current directory)"
      echo "  --profile=<profile>    Project profile: api, react, vanilla, or fullstack (default: auto-detected)"
      echo "  --branch=<branch>      Install from a specific GitHub branch when piped (default: main)"
      echo "  --release=<tag>        Install from a specific GitHub Release tag (e.g. v1.0.0)"
      echo "  --zip=<path>           Install from a locally downloaded release .zip file"
      echo "  --allow-toolchain-downgrade  Move vite back to the bundle pin even when the"
      echo "                         project already runs a newer core (default: keep it)"
      echo "  --help                 Show this help message"
      exit 0
      ;;
    *)
      ;;
  esac
done

TARGET_DIR="$(cd "$TARGET_DIR" 2>/dev/null && pwd || echo "$TARGET_DIR")"

# 1. If a local zip file was supplied, unpack and use as bundle root
if [ -n "$ZIP_FILE" ]; then
  if [ ! -f "$ZIP_FILE" ]; then
    echo "❌ Error: Zip file '$ZIP_FILE' does not exist."
    exit 1
  fi
  TEMP_UNPACK_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t 'speckit-bundle-zip')"
  trap 'rm -rf "$TEMP_UNPACK_DIR"' EXIT
  echo "Unpacking release archive from: $ZIP_FILE..."
  unzip -q -o "$ZIP_FILE" -d "$TEMP_UNPACK_DIR"
  BUNDLE_ROOT="$TEMP_UNPACK_DIR"
# 2. If local assets are missing (e.g. running via `curl ... | bash`), download from GitHub
elif [ ! -f "$BUNDLE_ROOT/workflows/viteplus-stitch/workflow.yml" ]; then
  TEMP_DOWNLOAD_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t 'speckit-bundle')"
  trap 'rm -rf "$TEMP_DOWNLOAD_DIR"' EXIT

  DOWNLOAD_URL="https://github.com/$GITHUB_REPO/archive/refs/heads/$REMOTE_BRANCH.tar.gz"
  REF_LABEL="branch: $REMOTE_BRANCH"
  if [ -n "$RELEASE_TAG" ]; then
    DOWNLOAD_URL="https://github.com/$GITHUB_REPO/archive/refs/tags/$RELEASE_TAG.tar.gz"
    REF_LABEL="release: $RELEASE_TAG"
  fi

  echo "Downloading bundle assets from GitHub ($GITHUB_REPO @ $REF_LABEL)..."
  if command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1; then
    curl -fsSL "$DOWNLOAD_URL" | tar -xz -C "$TEMP_DOWNLOAD_DIR" --strip-components=1
    BUNDLE_ROOT="$TEMP_DOWNLOAD_DIR"
  else
    echo "❌ Error: 'curl' and 'tar' are required to download bundle assets remotely."
    exit 2
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "❌ Error: 'node' is required to install viteplus-stitch."
  exit 2
fi

NODE_ARGS=(
  "--bundle-root=$BUNDLE_ROOT"
  "--target-dir=$TARGET_DIR"
)
if [ -n "$PROFILE" ]; then
  NODE_ARGS+=("--profile=$PROFILE")
fi
if [ ${#TOOLCHAIN_DOWNGRADE_ARGS[@]} -gt 0 ]; then
  NODE_ARGS+=("${TOOLCHAIN_DOWNGRADE_ARGS[@]}")
fi

node "$BUNDLE_ROOT/scripts/install-bundle.mjs" "${NODE_ARGS[@]}"
