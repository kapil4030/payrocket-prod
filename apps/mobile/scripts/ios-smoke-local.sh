#!/bin/bash
# O17: boot an iPhone simulator, install the local release build, screenshot sign-in and the public-site
# deep link into ./native-smoke/ios-*.png. Runs the Maestro flows if Maestro is installed.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
OUT="$ROOT/native-smoke"; mkdir -p "$OUT"
APP=$(ls -d "$ROOT"/apps/mobile/ios/build/Build/Products/Release-iphonesimulator/*.app | head -1)
[ -d "$APP" ] || { echo "no .app — run build-ios-local.sh first"; exit 1; }
DEV=$(xcrun simctl list devices available | grep -m1 -E 'iPhone 1[6-9]|iPhone [2-9][0-9]' | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')
xcrun simctl boot "$DEV" 2>/dev/null; xcrun simctl bootstatus "$DEV" -b >/dev/null
open -a Simulator
xcrun simctl install "$DEV" "$APP"
xcrun simctl launch "$DEV" com.payrocket.app; sleep 12
xcrun simctl io "$DEV" screenshot "$OUT/ios-sign-in.png"
xcrun simctl openurl "$DEV" 'fieldos://site/payrocket-demo'; sleep 12
xcrun simctl io "$DEV" screenshot "$OUT/ios-public-site.png"
if command -v maestro >/dev/null; then maestro --device "$DEV" test "$ROOT/apps/mobile/e2e/maestro/"; else echo "maestro not installed — flows skipped"; fi
echo "screens in $OUT"
