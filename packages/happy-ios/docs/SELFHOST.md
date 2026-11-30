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

## Which server it talks to

The build names its own relay: `HappyDefaultServerURL` in `App/Info-Selfhost.plist`, read by
`ServerConfig.buildDefaultServerURL(bundle:)`. Only this variant carries the key — the three shipped
builds have none and keep `ServerConfig.defaultServerURL` (`https://api.cluster-fluster.com`). A
malformed value falls back to the hosted default rather than leaving the app without a server.

Currently pinned to `http://Emmy.local:3005`, the `happy-server` dev server on the LAN. The ATS
entry in `App/Info-Selfhost.plist` (`NSAppTransportSecurity` → `NSAllowsLocalNetworking`) is what
lets plain HTTP to a `.local` name through. Change the value when the relay moves off the LAN and
onto HTTPS.

The Server screen (`Route.server`, `ServerConfigViewController`) overrides it on a device without a
rebuild: the value is stored in the `server-config` suite as `custom-server-url`, a value that fails
validation is ignored, and clearing it returns to the build's own default. An RN install's
`server-config` imported on upgrade follows the same rule — a missing or empty entry confirms the
build's own server (`RNServerConfigImporter.read(directory:defaultServer:)`), never the global one.

Pairing itself carries no address: the code is only `happy://terminal?<public key>`. The server has to
be right *before* the scan, which is why it is a build default and not something the code supplies.

## Guarded by tests

`Tests/HappyCoreTests/AppConfigurationTests.swift`:

- `testTheSelfhostBuildLeavesOutTheUpstreamServices` — the plist stays free of the service keys, the
  Google client, push and the associated domains, keeps the production ATS, and names the relay.
- `testTheSelfhostConfigurationIsWired` — the configuration keeps its own bundle id, Info.plist and
  call-agent flag, and gains no entitlements file or Google client.
- `testOnlyTheSelfhostBuildNamesItsOwnServer` — the three shipped variants carry no
  `HappyDefaultServerURL`, so pinning the relay cannot leak into them.

`Tests/HappyCoreTests/ConfigAndAPITests.swift`:

- `testABuildCanBringItsOwnDefaultServer` — a build default is not a custom server, a custom one
  still wins over it, and clearing the custom one returns to it.
- `testTheBuildDefaultComesFromTheInfoPlistKey` — a usable key is taken, and a missing or malformed
  one falls back to the hosted server.

`Tests/HappyCoreTests/RNServerImportTests.swift`:

- `testAMissingRNConfigConfirmsTheBuildsOwnServer` — the importer's fallback follows the build.

## Running the relay on a Mac

`packages/happy-server` carries its own development server: PGlite, no Docker, `0.0.0.0:3005`, data
in `packages/happy-server/data/` (gitignored). On a host without `pnpm`, the same commands run from
the workspace's own binaries:

```sh
cd packages/happy-server
../node_modules/.bin/tsx --env-file=.env.dev ./sources/standalone.ts serve
```

A pending terminal code can be checked without the app:

```sh
curl --get --data-urlencode "publicKey=<base64 of the QR key>" http://127.0.0.1:3005/v1/auth/request/status
# {"status":"pending","supportsV2":true}
```

## Two traps a real run found (2026-11-30)

**An account pins its own server; the build default only governs new ones.** The pairing flow asks
*the signed-in account's* server for a terminal code's status, not `ServerConfig`. An account
inherited from the RN app (its Keychain item survives an install of the same bundle id) is imported
at first launch with whatever server that launch's build defaulted to. A launch from a build behind
this change froze `https://api.cluster-fluster.com` into the registry, and the next scan was answered
by the hosted server — `not_found`, shown to the person as "This code was already used or has
expired." The code was still `pending` on the relay the whole time. Fix: sign out that account
(long-press its row in Settings → red **Sign Out**), then scan again; the scan then creates an account
on the relay the build names.

**Device builds must originate in the GUI session.** `xcodebuild`'s `codesign` step needs the login
keychain, and a process started from a `Background` launchd session (`launchctl managername` says
`Background`) cannot reach SecurityAgent: every signature fails with `errSecInternalComponent`, which
also reproduces on a scratch copy of `/bin/echo` and is not a property of the project. Run the build
from Terminal.app or Xcode, or hand it there:

```sh
osascript -e 'tell application "Terminal" to do script "cd '$PWD' && xcodebuild …"'
```

## Verified end to end (2026-11-30)

On a device (`ai.mnck.happy`, Personal Team): the pinned build reached the relay, `happy auth login`
against `http://Emmy.local:3005` in an isolated `~/.happy-dev` paired, the daemon registered a machine,
a session started in a scratch directory appeared on the phone, and a message round-tripped — the
server suppressed the push because the phone was in the foreground. The hosted server received
nothing.

