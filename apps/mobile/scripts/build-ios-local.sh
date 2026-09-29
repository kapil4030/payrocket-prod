#!/bin/bash
# O17: local iOS Simulator release build — no Apple account, no signing, no EAS.
# Prereqs (docs/22 §0b): Xcode + iOS Simulator platform (xcodebuild -downloadPlatform iOS), CocoaPods.
# Public EXPO_PUBLIC_* values come from the repo-root .env.local (same as deploy-web.sh).
# Output: apps/mobile/ios/build/Build/Products/Release-iphonesimulator/*.app
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
export LANG=en_US.UTF-8
ENVF="${ENV_FILE:-$ROOT/.env.local}"
get() { grep "^$1=" "$ENVF" | head -1 | cut -d= -f2- | tr -d '"'; }
export EXPO_PUBLIC_SUPABASE_URL="$(get SUPABASE_URL)"
export EXPO_PUBLIC_SUPABASE_ANON_KEY="$(get SUPABASE_ANON_KEY)"
export EXPO_PUBLIC_SHARE_BASE_URL=https://app.payrocket.ai/s/
cd "$ROOT/apps/mobile"
CI=1 npx expo prebuild --platform ios --clean
cd ios
WS=$(ls -d *.xcworkspace | head -1); SCHEME="${WS%.xcworkspace}"
xcodebuild -workspace "$WS" -scheme "$SCHEME" -configuration Release -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build CODE_SIGNING_ALLOWED=NO -quiet
ls -d build/Build/Products/Release-iphonesimulator/*.app
