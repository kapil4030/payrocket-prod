# Native e2e — Maestro

Decision (CLAUDE.md open question 1, O17): **Maestro**, not Detox. Maestro drives the real release
build through the accessibility tree with YAML flows — no native test harness compiled into the app, no
Jest/Detox config per platform, same flows on the Android emulator and the iOS Simulator. Detox would
buy grey-box sync we don't need for spine smoke tests.

```
maestro test apps/mobile/e2e/maestro/launch.yaml
maestro test apps/mobile/e2e/maestro/public-site.yaml
```

Flows never carry credentials. A signed-in spine flow takes `-e EMAIL=… -e PASSWORD=…` from the person
running it, against their own test business.
