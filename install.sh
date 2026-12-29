#!/usr/bin/env bash
set -euo pipefail

# MemoryDeck macOS 1-line installer (fail-closed SHA-256 + atomic APFS swap)
# Usage: curl -fsSL https://raw.githubusercontent.com/lucaswychan/memory-deck/main/install.sh | bash

REPO="lucaswychan/memory-deck"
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
API_JSON="$(curl -fsSL --proto "=https" --proto-redir "=https" --connect-timeout 10 --max-time 20 \
  -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/${REPO}/releases/latest" || true)"
VERSION="$(printf '%s\n' "${API_JSON}" | sed -n 's/.*"tag_name":[[:space:]]*"v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' | head -n 1 || true)"

if [[ ! "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  err "Could not resolve the latest MemoryDeck release version from GitHub (rate-limited or offline)."
  warn "Please retry in a moment or download directly from https://github.com/${REPO}/releases"
  exit 1
fi

DMG_NAME="MemoryDeck_${VERSION}_${ARCH}.dmg"
DMG_URL="https://github.com/${REPO}/releases/download/v${VERSION}/${DMG_NAME}"
SUMS_URL="https://github.com/${REPO}/releases/download/v${VERSION}/SHA256SUMS.txt"

TMP_DIR="$(mktemp -d)"
MOUNT_DIR="${TMP_DIR}/mnt"
STAGED_APP=""
PREV_APP=""
cleanup() {
  if [[ -d "${MOUNT_DIR}" ]]; then
    hdiutil detach -force -quiet "${MOUNT_DIR}" 2>/dev/null || true
  fi
  if [[ -n "${STAGED_APP}" && -d "${STAGED_APP}" ]]; then
    rm -rf "${STAGED_APP}" 2>/dev/null || true
  fi
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

log "Downloading MemoryDeck ${VERSION} (${ARCH})..."
if ! curl -fsSL --proto "=https" --proto-redir "=https" --max-redirs 5 --retry 2 \
  -o "${TMP_DIR}/${DMG_NAME}" "${DMG_URL}"; then
  err "Could not download ${DMG_URL}."
  exit 1
fi

if ! curl -fsSL --proto "=https" --proto-redir "=https" --max-redirs 5 --retry 2 \
  -o "${TMP_DIR}/SHA256SUMS.txt" "${SUMS_URL}"; then
  err "Could not download SHA256SUMS.txt for v${VERSION}; refusing unverified install."
  exit 1
fi

EXPECTED_SHA="$(awk -v f="${DMG_NAME}" '{if (NF == 2) { gsub(/^\*|\.\//, "", $2); if ($2 == f) { print tolower($1); exit } }}' "${TMP_DIR}/SHA256SUMS.txt")"
if [[ ! "${EXPECTED_SHA}" =~ ^[0-9a-f]{64}$ ]]; then
  err "Missing valid SHA-256 entry for ${DMG_NAME} in SHA256SUMS.txt; refusing install."
  exit 1
fi

ACTUAL_SHA="$(shasum -a 256 "${TMP_DIR}/${DMG_NAME}" | awk '{print tolower($1)}')"
if [[ "${ACTUAL_SHA}" != "${EXPECTED_SHA}" ]]; then
  err "SHA-256 verification failed for ${DMG_NAME} (expected ${EXPECTED_SHA}, got ${ACTUAL_SHA})."
  exit 1
fi
ok "Verified SHA-256 checksum"

mkdir -p "${MOUNT_DIR}"
hdiutil attach "${TMP_DIR}/${DMG_NAME}" -mountpoint "${MOUNT_DIR}" -nobrowse -readonly -noautoopen -quiet

if [[ -w "/Applications" ]]; then
  APP_DIR="/Applications"
else
  APP_DIR="${HOME}/Applications"
  mkdir -p "${APP_DIR}"
fi

APP_DST="${APP_DIR}/MemoryDeck.app"
STAGED_APP="$(mktemp -d "${APP_DIR}/.MemoryDeck.app.updating.XXXXXX")"
PREV_APP="${APP_DIR}/.MemoryDeck.app.previous.$$"

log "Installing to ${APP_DST}..."
ditto "${MOUNT_DIR}/MemoryDeck.app" "${STAGED_APP}"
xattr -drs com.apple.quarantine -- "${STAGED_APP}" 2>/dev/null || true

if ! codesign --verify --deep --strict -- "${STAGED_APP}" 2>/dev/null; then
  err "Downloaded MemoryDeck.app failed signature verification; aborting install."
  exit 1
fi

pkill -x memorydeck 2>/dev/null || true
sleep 0.4

if [[ -e "${APP_DST}" ]]; then
  rm -rf "${PREV_APP}" 2>/dev/null || true
  mv "${APP_DST}" "${PREV_APP}"
fi

if ! mv "${STAGED_APP}" "${APP_DST}"; then
  if [[ -e "${PREV_APP}" ]]; then
    mv "${PREV_APP}" "${APP_DST}" 2>/dev/null || true
  fi
  err "Failed to move updated MemoryDeck.app into ${APP_DST}."
  exit 1
fi
STAGED_APP=""
rm -rf "${PREV_APP}" 2>/dev/null || true
ok "Installed ${APP_DST}"

# Refresh local helper binaries atomically (new inode + mv: Apple Silicon AMFI-safe, zero ENOENT gap)
if [[ -d "${HOME}/.memorydeck/bin" ]]; then
  for bin_name in memorydeck-cli memorydeck-mcp; do
    tmp_bin="$(mktemp "${HOME}/.memorydeck/bin/.${bin_name}.tmp.XXXXXX")"
    cp "${APP_DST}/Contents/MacOS/${bin_name}" "${tmp_bin}"
    chmod 755 "${tmp_bin}"
    xattr -ds com.apple.quarantine -- "${tmp_bin}" 2>/dev/null || true
    mv -f "${tmp_bin}" "${HOME}/.memorydeck/bin/${bin_name}"
  done
  ok "Updated ~/.memorydeck/bin helper binaries"
fi

# Restart local HTTP MCP LaunchAgent if installed (never touches cloudflared tunnel)
if [[ -f "${HOME}/Library/LaunchAgents/dev.memorydeck.http-mcp.plist" ]]; then
  launchctl kickstart -k "gui/$(id -u)/dev.memorydeck.http-mcp" 2>/dev/null || true
  ok "Restarted local HTTP MCP service"
fi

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
ok "MemoryDeck ${VERSION} is ready."
echo "    CLI:      memorydeck status"
echo "    Update:   memorydeck update"
