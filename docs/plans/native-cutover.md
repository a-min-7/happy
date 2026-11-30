# Adopting the native upstream — cutover plan

Status: **executed 2026-11-30** — §0 records what was done. Decision taken: move the fork to
upstream's **native** iOS/Android/Mac clients. The cutover is done; the native selfhost variant
(§5) is not.

## 0. Executed

- Tag `fork-pre-upstream-2026-11-29` → `5795677c`, annotated, pushed to `origin`.
- Tag `fork-selfhost-2026-11-29` → `e48ad7c9`, pushed **before** the rewrite: the two selfhost
  commits are not in the fork-point tag, and `origin/main` was their only other remote reference,
  so the force-push would have orphaned them.
- Branch `chore/adopt-native-upstream` from `upstream/main` plus one commit `2ea133e45`
  (`.claude/skills` → `../.agents/skills`). `.claude/settings.json`, `.mcp.json` and
  `.codex/config.toml` restored as untracked files; `.claude/launch.json` deliberately not
  restored (it launches the removed RN web app).
- Read-only review by the `reviewer` template on `DeepSeek/deepseek-flash` with a bounded
  command list: one authored commit, tag does not contain `e48ad7c9`, branch published,
  `VERDICT: NO BLOCKER`.
- `git push --force-with-lease origin chore/adopt-native-upstream:main` → `main` = `2ea133e45`;
  local `main` fast-forwarded from `5795677c` to match.
- Verified on this host: `pnpm install`, `pnpm --filter happy test` (101 files, 1,057 tests),
  `swift build`, and `swift test` — 3,112 tests, 16 skipped, 0 failures with
  `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`. Xcode 27.2 is installed; the earlier
  "no XCTest" reading measured `xcode-select`, which points at Command Line Tools. That run found
  one macOS-only defect, fixed in `fix/call-history-macos-protection`:
  `.completeFileProtection` under `canImport(Darwin)` made `FileCallHistoryStore.write` fail with
  EPERM on the Mac, and `try?` hid it. **Not** verified: the app target (no XcodeGen on this host).

## 1. Starting state (at plan time)

- Tag `fork-pre-upstream-2026-11-29` on local `main` (`5795677c`), annotated (pushed since; see §0).
- Remote `upstream` = `https://github.com/slopus/happy.git`, fetched; `upstream/main` =
  `a68cf0051` (2026-11-29).
- Local `main`: 2 behind `origin/main` (selfhost iOS variant, 2026-09-07), 2,828 behind upstream.
- Working tree: two untracked plan docs. No other changes.

## 2. What "native" retires

| Removed upstream | Consequence |
|---|---|
| `packages/happy-app` (Expo/RN) | the RN client, its EAS config, OTA updates, web build |
| `packages/codium` (Electron) | the codium desktop shell |
| `packages/happy-app-logs` | app log viewer |
| `packages/happy-agent` (control CLI) | now the external `slopus/happy-agent` repo |
| `environments/` | moved to `packages/dev-environments`, same `pnpm env:*` scripts |
| `.claude/skills/*` | moved to `.agents/skills/*` (same skills + `dev`, `office-hours`) |
| `.mcp.json`, `.codex/config.toml` | deleted; both only pointed at the local `paper` MCP |
| RN `patches/*`, `Dockerfile.webapp` | deleted |

The selfhost work in `118b1046` and `e48ad7c9` is archived in the tag and must be re-expressed
natively (§5); it cannot be rebased.

## 3. Preserve first

1. Push the tag to the fork: `git push origin fork-pre-upstream-2026-11-29`.
2. Recreate the local MCP files as untracked files if still wanted:
   `.mcp.json` and `.codex/config.toml` with the `paper` server at `http://127.0.0.1:29979/mcp`.
   Also recreate `.claude/settings.json` (the fork's five-rule permission allowlist). Do **not**
   restore `.claude/launch.json`: it launches the removed RN web app.
3. Restore project skills for Claude Code: `.claude/skills` → symlink to `../.agents/skills`
   (upstream keeps the same skills there; Claude Code reads `.claude/skills`, not `.agents`).
   Decide whether the symlink is tracked (one-line commit) or local-only.

## 4. Cut over `main`

1. Branch from upstream, not from the fork:
   `git switch -c chore/adopt-native-upstream upstream/main`
2. Apply §3 (skills symlink, local MCP files).
3. Verify the workspace:
   - `pnpm install`
   - `pnpm --filter happy build && pnpm --filter happy test` (CLI still owns the daemon)
   - `swift test --build-system native` in `packages/happy-ios` (runs without Xcode on macOS/Linux)
   - `xcodegen` + an Xcode build only when the app itself is touched
4. Review `git diff --stat fork-pre-upstream-2026-11-29..HEAD` before publishing anything.
5. Publish: `git push origin chore/adopt-native-upstream`, review, then
   `git push --force-with-lease origin chore/adopt-native-upstream:main`.
   The force is required (the fork's `main` has 2 commits upstream lacks). The restore points are
   the tag (`5795677c`) **plus `origin/main`** (`e48ad7c9`, the two selfhost commits) — the selfhost
   commits are not in the tag.

## 5. Reimplement the selfhost variant natively

**Done 2026-11-30** as the `Selfhost` configuration (`packages/happy-ios/docs/SELFHOST.md`): bundle id
`ai.mnck.happy`, `App/Info-Selfhost.plist` without the upstream service keys or Google client, no
entitlements file at all (a Personal Team cannot provision push, associated domains or Sign in with
Apple), `HAPPY_RELEASE_WITHOUT_CALL_AGENT=1`, and variant `production` so Happy Cloud's entry points
stay hidden. Verified by generating the project with XcodeGen 2.49 and building the `Selfhost`
configuration for the simulator, then reading the built Info.plist. The original plan follows.

The RN variant changed identity and keys (`app.config.js`): bundle id `ai.mnck.happy`, upstream
service keys undefined (PostHog, RevenueCat, ElevenLabs), no EAS/owner, production ATS, no
associated domains, no push entitlement, code signing disabled for a Personal Team.

Native equivalents, in `packages/happy-ios`:

1. Add a **`Selfhost` configuration** in `project.yml` (upstream has Development/Preview/Production):
   - `PRODUCT_BUNDLE_IDENTIFIER`: decide `ai.mnck.happy` (in-place upgrade path from the RN selfhost
     app) or `ai.mnck.happy.native` (clean install).
   - `INFOPLIST_FILE: App/Info-Selfhost.plist` — no associated domains, no `aps-environment`.
   - No `HAPPY_GOOGLE_CLIENT` (no Google sign-in against the personal relay).
   - `HAPPY_RELEASE_WITHOUT_CALL_AGENT=1` unless a personal ElevenLabs agent is wanted.
   - Signing: never commit `.xcodeproj` (upstream rule). Disable signing in the configuration's
     build settings or pass `CODE_SIGNING_ALLOWED=NO` on the command line for Personal Team device
     builds.
2. Keys: the native app reads `HAPPY_POSTHOG_API_KEY`, RevenueCat and call-agent values from build
   settings / `Config/*.xcconfig`. Leave them unset in `Selfhost`; confirm analytics is off rather
   than merely unkeyed.
3. Server URL: prefer the in-app custom-server flow (`ServerSignIn`) over baking an address into the
   binary. If a default is wanted, add an xcconfig key and read it in the same place production
   reads its URL.
4. Keep the variant as a tracked configuration in the fork, so the fork stays buildable without
   ambient files; keep signing overrides local/untracked.

Estimate: **1–2 days**, plus device-signing fiddling.

## 6. Decisions

1. Selfhost bundle id: `ai.mnck.happy` (upgrade in place) vs `ai.mnck.happy.native` (clean).
2. `.claude/skills` symlink: tracked or local-only.
3. Keep the selfhost configuration in the fork's `main` (recommended) or on a long-lived branch.
4. Push the tag to `origin` before rewriting `main` (recommended).

## 7. Risks

- **Baselines**: iOS 26, Swift 6.2, Xcode 26, macOS 14. Check the Mac's Xcode before promising a
  build.
- **Force-push to `main`** is a history rewrite of the fork; the tag is the only restore point.
  Push it first.
- **Features lost with the RN app**: web build, OTA updates, codium, app logs. Upstream considers
  these retired, not pending.
- **No terminal renderer** in any native client, so the herdr UI cost stays ×3 (see
  `herdr-machine-runtime.md` §4).
- **Upstream moves fast** (~1,200 commits/month). Track it with a scheduled fetch, not a manual one.

## 8. Execution order

1. Push the tag. (1 min)
2. Branch, restore tooling, verify CLI + `swift test`. (half a day)
3. Review the diffstat, force-with-lease `main`. (half a day)
4. Selfhost configuration as its own PR. (1–2 days)
5. Only then return to herdr: rebase `herdr-machine-runtime.md` P1 onto the new `main`.
