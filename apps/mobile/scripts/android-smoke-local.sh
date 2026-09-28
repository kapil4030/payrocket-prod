#!/bin/bash
# O17: boot the Payrocket_Pixel emulator, install the local release APK, open sign-in and the public-site
# deep link, and save screenshots + app logcat to ./native-smoke/. Then run the Maestro flows if installed.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
export ANDROID_HOME=${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}
ADB=$ANDROID_HOME/platform-tools/adb
OUT="$ROOT/native-smoke"; mkdir -p "$OUT"
APK="$ROOT/apps/mobile/android/app/build/outputs/apk/release/app-release.apk"
[ -f "$APK" ] || { echo "no APK — run build-android-local.sh first"; exit 1; }
pgrep -f qemu-system >/dev/null || nohup "$ANDROID_HOME/emulator/emulator" -avd Payrocket_Pixel -no-audio -no-boot-anim -no-snapshot-save >/tmp/payrocket-emu.log 2>&1 &
"$ADB" wait-for-device
until [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do sleep 3; done
"$ADB" install -r "$APK"
"$ADB" shell am start -n com.payrocket.app/.MainActivity; sleep 15
"$ADB" exec-out screencap -p > "$OUT/sign-in.png"
"$ADB" shell am start -a android.intent.action.VIEW -d 'fieldos://site/payrocket-demo' com.payrocket.app; sleep 12
"$ADB" exec-out screencap -p > "$OUT/public-site.png"
"$ADB" logcat -d -s ReactNativeJS:* AndroidRuntime:E > "$OUT/logcat.txt"
if command -v maestro >/dev/null; then maestro test "$ROOT/apps/mobile/e2e/maestro/"; else echo "maestro not installed — flows skipped"; fi
echo "screens + logcat in $OUT"
