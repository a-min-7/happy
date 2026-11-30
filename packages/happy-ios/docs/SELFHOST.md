# Selfhost build (`ai.mnck.happy`)

The `Selfhost` configuration in `project.yml` is this fork's own app: a personal relay in place of
Happy Cloud. It is the native replacement for the RN selfhost variant that lived in
`packages/happy-app/app.config.js` (commit `118b1046`, preserved at tag `fork-selfhost-2026-11-29`).

## What it leaves out

| Left out | How |
|---|---|
| PostHog, RevenueCat, ElevenLabs | the keys are absent from `App/Info-Selfhost.plist`; analytics and voice subscriptions stay off |
| Google sign-in | no `HAPPY_GOOGLE_CLIENT`, so no `GIDClientID` and no Google URL scheme |
| push | no `aps-environment` entitlement and no `remote-notification` background mode |
| associated domains | none: a personal relay has no domain whose site association Apple could verify |
| the voice agent | `HAPPY_RELEASE_WITHOUT_CALL_AGENT=1`, so a Selfhost build says voice isn't set up instead of failing |

There is **no entitlements file** for this configuration. Push, associated domains and Sign in with
Apple are capabilities a Personal Team cannot provision, and an empty entitlement set is what
actually signs.

## It behaves as a production build

`HappyAppVariant` is `production`: no Happy Cloud entry points offered by default, no subscription
granted, two hours of voice. A scanned server still signs in — `HappyCloud.isOffered` only hides
Happy Cloud's own ways in, and a server's sign-in opened any other way works.

## Build

```sh
xcodegen generate
xcodebuild -project Happy.xcodeproj -scheme "Happy (selfhost)" \
  -configuration Selfhost -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
```

For a device, pass your team on the command line. It is deliberately not in `project.yml`:

```sh
xcodebuild -project Happy.xcodeproj -scheme "Happy (selfhost)" -configuration Selfhost \
  -destination 'generic/platform=iOS' DEVELOPMENT_TEAM=XXXXXXXXXX build
```

## Point it at the relay

Nothing is baked into the binary. The app never takes a typed or pasted server address — it adds a
server only by scanning a code (`docs/SERVER-SIGN-IN.md`). Run the relay, have Happy Desktop (or the
CLI) show its server code, and scan it on the phone.

## Guarded by tests

`Tests/HappyCoreTests/AppConfigurationTests.swift`:

- `testTheSelfhostBuildLeavesOutTheUpstreamServices` — the plist stays free of the service keys, the
  Google client, push and the associated domains, and keeps the production ATS.
- `testTheSelfhostConfigurationIsWired` — the configuration keeps its own bundle id, Info.plist and
  call-agent flag, and gains no entitlements file or Google client.
