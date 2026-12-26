#!/usr/bin/env bash
set -euo pipefail

# MemoryDeck macOS 1-line installer
# Usage: curl -fsSL https://raw.githubusercontent.com/lucaswychan/memory-deck/main/install.sh | bash

REPO="lucaswychan/memory-deck"
FALLBACK_VERSION="1.0.0"
NO_LAUNCH="${MEMORYDECK_NO_LAUNCH:-0}"
NO_SYNC="${MEMORYDECK_NO_SYNC:-0}"

for arg in "$@"; do
  case "$arg" in
    --no-launch) NO_LAUNCH=1 ;;
    --no-sync) NO_SYNC=1 ;;
  esac
done

log()  { printf "\033[1;34m==>\033[0m %s\n" "$*"; }
ok()   { printf "\033[1;32m  ✓\033[0m %s\n" "$*"; }
warn() { printf "\033[1;33m  !\033[0m %s\n" "$*" >&2; }
err()  { printf "\033[1;31m  ✗\033[0m %s\n" "$*" >&2; }

if [[ "$(uname -s)" != "Darwin" ]]; then
  err "MemoryDeck desktop is currently built for macOS (Apple Silicon)."
  exit 1
fi

RAW_ARCH="$(uname -m)"
if [[ "$RAW_ARCH" == "arm64" ]]; then
  ARCH="aarch64"
else
  err "Prebuilt MemoryDeck releases target Apple Silicon (arm64) Macs."
  warn "On Intel macOS (${RAW_ARCH}), build locally from source in ~1 minute:"
  echo "    git clone https://github.com/${REPO}.git && cd memory-deck && npm install && npm run build:dmg" >&2
  exit 1
fi

log "Checking latest MemoryDeck release..."
VERSION="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" 2>/dev/null \
  | sed -n 's/.*"tag_name":[[:space:]]*"v\([^"]*\)".*/\1/p' | head -n 1 || true)"
VERSION="${VERSION:-$FALLBACK_VERSION}"

DMG_NAME="MemoryDeck_${VERSION}_${ARCH}.dmg"
DMG_URL="https://github.com/${REPO}/releases/download/v${VERSION}/${DMG_NAME}"

TMP_DIR="$(mktemp -d)"
MOUNT_DIR="${TMP_DIR}/mnt"
cleanup() {
  if [[ -d "${MOUNT_DIR}" ]]; then
    hdiutil detach "${MOUNT_DIR}" -quiet 2>/dev/null || true
  fi
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

log "Downloading MemoryDeck v${VERSION} (${ARCH})..."
if ! curl -fsSL --retry 2 -o "${TMP_DIR}/${DMG_NAME}" "${DMG_URL}"; then
  err "Could not download ${DMG_URL}."
  warn "If the v${VERSION} release build is still finishing or you are on Intel macOS, build locally in 1 minute:"
  echo "    git clone https://github.com/${REPO}.git && cd memory-deck && npm install && npm run build:dmg" >&2
  exit 1
fi

mkdir -p "${MOUNT_DIR}"
hdiutil attach "${TMP_DIR}/${DMG_NAME}" -mountpoint "${MOUNT_DIR}" -nobrowse -quiet

if [[ -w "/Applications" ]]; then
  APP_DIR="/Applications"
else
  APP_DIR="${HOME}/Applications"
  mkdir -p "${APP_DIR}"
fi

APP_DST="${APP_DIR}/MemoryDeck.app"
log "Installing to ${APP_DST}..."
pkill -x memorydeck 2>/dev/null || true
rm -rf "${APP_DST}"
cp -R "${MOUNT_DIR}/MemoryDeck.app" "${APP_DST}"
xattr -dr com.apple.quarantine "${APP_DST}" 2>/dev/null || true
ok "Installed ${APP_DST}"

# Link CLI and MCP helper binaries
if [[ -w "/usr/local/bin" ]]; then
  BIN_DIR="/usr/local/bin"
elif [[ -w "/opt/homebrew/bin" ]]; then
  BIN_DIR="/opt/homebrew/bin"
else
  BIN_DIR="${HOME}/.local/bin"
  mkdir -p "${BIN_DIR}"
fi

ln -sf "${APP_DST}/Contents/MacOS/memorydeck-cli" "${BIN_DIR}/memorydeck"
ln -sf "${APP_DST}/Contents/MacOS/memorydeck-mcp" "${BIN_DIR}/memorydeck-mcp"
ok "Linked 'memorydeck' and 'memorydeck-mcp' in ${BIN_DIR}"

if [[ ":${PATH}:" != *":${BIN_DIR}:"* ]]; then
  warn "Add ${BIN_DIR} to your PATH (e.g. export PATH=\"${BIN_DIR}:\$PATH\" in ~/.zshrc)."
fi

if [[ "${NO_SYNC}" != "1" ]]; then
  log "Initializing local shared memory folder and connecting detected agents..."
  "${APP_DST}/Contents/MacOS/memorydeck-cli" init --auto-sync
fi

if [[ "${NO_LAUNCH}" != "1" ]]; then
  log "Opening MemoryDeck..."
  open -a "${APP_DST}"
fi

echo ""
ok "MemoryDeck v${VERSION} is ready."
echo "    CLI:      memorydeck status"
echo "    HTTP MCP: memorydeck-mcp --http --port 7842 --token <secret>"
