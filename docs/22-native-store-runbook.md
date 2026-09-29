# 22 · Native apps to the stores — runbook (O15)

*Opus, Sep 28. The same Expo codebase that serves app.payrocket.ai builds the iOS and Android apps. This page
covers taking the app from this repo to TestFlight and the Play internal track, in order.*

**Blocked on Kapil:**

- An Apple Developer Program membership ($99/yr).
- A Google Play Console account ($25 one-time).
- An expo.dev account.

Everything else below is done or scripted.

## 0. Already in place

- **Deep-link association files** at `https://app.payrocket.ai/.well-known/`, copied by `deploy-web.sh` on every
  deploy from the templates in `apps/mobile/wellknown/` (Sonnet S14), with the real IDs substituted from `.env.local`.
  - `apple-app-site-association` covers `/s/*`, `/p/*`, `/sign-in?mode=join` and `/reset-password`, and is served
    as `application/json`.
  - `assetlinks.json` keeps an `ANDROID_SIGNING_CERT_SHA256` placeholder until the Android signing fingerprint exists.
  - Both are inert placeholders until the IDs below are set.
- `eas.json` profiles. Sonnet's S14 adds icon, splash, bundle id `com.payrocket.app`, `associatedDomains` and
  `intentFilters`.

## 0b. Local builds on the Mac — no store accounts needed (O17)

Android works today. iOS waits on Xcode.

**Android, one-time setup** (done Sep 28, with Kapil's OK and the SDK license accepted):

1. `brew install openjdk@17`, then `brew install --cask android-commandlinetools`.
2. `sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0" "emulator" "system-images;android-35;google_apis;arm64-v8a"`.
3. `avdmanager create avd -n Payrocket_Pixel -k 'system-images;android-35;google_apis;arm64-v8a' -d pixel_7`.

**Every build:**

1. Run `apps/mobile/scripts/build-android-local.sh` (arm64 only by default; `ARCHS=armeabi-v7a,arm64-v8a,x86,x86_64` for every ABI). It does `expo prebuild --clean` and then `gradlew assembleRelease`, with
   the public `EXPO_PUBLIC_*` values read from `.env.local`. The output is
   `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`, signed with the debug key; fine for the
   emulator and internal testers.
2. Run `apps/mobile/scripts/android-smoke-local.sh`: it boots the emulator, installs the APK, screenshots sign-in and the public-site deep link into `native-smoke/`, and runs the Maestro flows if Maestro is installed.

**iOS works too** (Sep 29): Xcode 27 plus the iOS 27 Simulator platform (`xcodebuild -downloadPlatform iOS`) and CocoaPods.

- `apps/mobile/scripts/build-ios-local.sh` builds a Release simulator app. It needs no Apple account and no signing.
- `apps/mobile/scripts/ios-smoke-local.sh` installs it on an iPhone simulator and screenshots it.
- **Gotcha that the first build caught:** the iOS 27 SDK refuses to launch an app that hasn't adopted the UIScene
  life cycle. Expo 57's template launched straight back to the home screen. The local config plugin
  `apps/mobile/plugins/with-uiscene-lifecycle.js` (in app.json, tested against the real template) fixes every
  prebuild, EAS included. Remove it once Expo's template adopts scenes.
- **If the Simulator says "Download the … runtime"** right after the platform install, the runtime's disk image
  remounted at a new path. Quit Simulator, run `killall -9 com.apple.CoreSimulator.CoreSimulatorService`, then boot again.

## 1. Accounts → IDs

1. **Apple:**
   1. Enroll (individual, or LLC with a D-U-N-S number).
   2. Note the **Team ID**; it is 10 characters, on the Membership page.
   3. In App Store Connect → Apps → + , create **Payrocket** with bundle id `com.payrocket.app`.
2. **Google:**
   1. In Play Console, create the app **Payrocket** with package `com.payrocket.app`.
   2. Turn on Play App Signing and copy the **app signing key SHA-256** (Setup → App integrity).
3. **Expo:** run `npx eas login`, then `npx eas init` in `apps/mobile`. This writes the projectId into app.json;
   commit it.

## 2. Wire the IDs (one deploy)

1. Add these to the root `.env.local`:
   - `APPLE_TEAM_ID=XXXXXXXXXX`
   - `ANDROID_CERT_SHA256=AA:BB:…`
2. Run `apps/mobile/scripts/deploy-web.sh`. The association files are now real.
3. Verify:
   ```
   curl -s https://app.payrocket.ai/.well-known/apple-app-site-association   # appIDs = <TEAM>.com.payrocket.app
   curl -s https://app.payrocket.ai/.well-known/assetlinks.json              # your fingerprint
   ```
   Apple's CDN caches the AASA file for up to a day, so re-check tomorrow if links don't open the app yet.

## 3. Build and ship to testers

EAS builds don't read `.env.local`. Set the app's public build values once as EAS environment variables. Without
them the build ships with `eas.json`'s `SET_FROM_…` placeholder and every screen fails to load.

```
npx eas env:create --environment production --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value <same value as the web build> --visibility plaintext
npx eas env:create --environment production --name EXPO_PUBLIC_SENTRY_DSN --value <app DSN>  --visibility plaintext   # optional (docs/20)
npx eas env:create --environment production --name EXPO_PUBLIC_POSTHOG_KEY --value <key>     --visibility plaintext   # optional
```

```
cd apps/mobile
npx eas build --profile production --platform all        # cloud builds; the free tier queues
npx eas submit --platform ios --latest                     # → TestFlight
npx eas submit --platform android --latest                 # → Play internal testing track
```

- **iOS:** once processing finishes (about 10–30 min), add yourself and your techs as TestFlight testers.
- **Android:** add testers by email on the internal track and share the opt-in link.

## 4. Store listing (Opus prepares; Kapil approves)

- **Screenshots:** 6.7" iPhone and one Android phone size: Home, a job with "Getting there", a quote, Money, the
  Inbox. Use the demo tenant, never a real customer's data.
- **Copy:** the name is **Payrocket — jobs, quotes & pay**; the subtitle is *Run your trade business from your
  phone*. The description uses the marketing site's truth-passed claims only. "Coming soon" items stay out.
- **Privacy labels** follow docs/20:
  - Contact info (the account's email and phone), used for app functionality.
  - Diagnostics (crash reports, which carry no personal data).
  - Usage data (screen views by route, linked to an internal ID and not used for tracking).
  - No ads, no tracking across other apps.
- **Payments:** customers pay businesses for real-world services, so Apple's in-app purchase rule does not apply
  (App Review Guideline 3.1.3(e)). Keep card payment in the web and share flows as today.

## 5. Every later release

1. JS-only changes go to web through `deploy-web.sh` as usual.
2. Native changes (plugins, permissions, icons) need `eas build` again, then `eas submit`.
3. Bump `version` in app.json for each store submission.
4. Run the live suites before submitting.
