#!/usr/bin/env bash
# One-command MemoryDeck Native iOS setup (run after installing Xcode from the Mac App Store).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

if [ ! -d "/Applications/Xcode.app" ]; then
  echo "Xcode.app was not found in /Applications."
  echo "Install Xcode from the Mac App Store first, launch it once to accept the license, then re-run:"
  echo "  npm run ios:init"
  exit 1
fi

ACTIVE_DEV="$(xcode-select -p 2>/dev/null || true)"
if [[ "$ACTIVE_DEV" != "/Applications/Xcode.app"* ]]; then
  echo "Switching active developer directory to /Applications/Xcode.app/Contents/Developer..."
  sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
fi

if ! command -v pod >/dev/null 2>&1; then
  echo "Installing CocoaPods via Homebrew..."
  brew install cocoapods
fi

echo "Ensuring Rust iOS targets are installed..."
rustup target add aarch64-apple-ios aarch64-apple-ios-sim

echo "Building frontend + mobile bundle..."
npm run build

if [ ! -d "src-tauri/gen/apple" ]; then
  echo "Initializing Tauri v2 iOS Xcode project..."
  npx tauri ios init
fi

if [ -f "src-tauri/icons/ios-icon-1024.png" ]; then
  echo "Generating opaque iOS AppIcon asset catalog (App Store compliant)..."
  npx tauri icon src-tauri/icons/ios-icon-1024.png
fi

echo ""
echo "MemoryDeck iOS project is ready."
echo "Run in iOS Simulator:  npm run ios:dev"
echo "Build signed iOS IPA:  npm run ios:build"
