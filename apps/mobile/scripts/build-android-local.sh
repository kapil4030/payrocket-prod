#!/bin/bash
# O17: local Android release build on a Mac — no EAS, no store account.
# Prereqs (docs/22 §0b): brew openjdk@17 + android-commandlinetools, SDK 35, AVD Payrocket_Pixel.
# Public EXPO_PUBLIC_* values come from the repo-root .env.local (same as deploy-web.sh).
# Output: apps/mobile/android/app/build/outputs/apk/release/app-release.apk (debug-key signed).
# ARCHS=arm64-v8a (default) builds only what the emulator/phones need — ~4× faster than all ABIs.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}
export ANDROID_HOME=${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}
export ANDROID_SDK_ROOT=$ANDROID_HOME
ENVF="${ENV_FILE:-$ROOT/.env.local}"
get() { grep "^$1=" "$ENVF" | head -1 | cut -d= -f2- | tr -d '"'; }
export EXPO_PUBLIC_SUPABASE_URL="$(get SUPABASE_URL)"
export EXPO_PUBLIC_SUPABASE_ANON_KEY="$(get SUPABASE_ANON_KEY)"
export EXPO_PUBLIC_SHARE_BASE_URL=https://app.payrocket.ai/s/
cd "$ROOT/apps/mobile"
CI=1 npx expo prebuild --platform android --no-install --clean
cd android
./gradlew assembleRelease --no-daemon -q -PreactNativeArchitectures="${ARCHS:-arm64-v8a}"
ls -la app/build/outputs/apk/release/
