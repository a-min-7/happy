# Happy Herdr — iOS plan (revised after upstream check)

Status: draft plan, revised 2026-11-29. Nothing implemented. Targets a **separate repository**
(`happy-herdr`); parked here until that repo exists, then moves to `happy-herdr/docs/PLAN.md`.

Supersedes [`herdr-machine-runtime.md`](herdr-machine-runtime.md) for the product.

## 1. Upstream check (slopus/happy, 2026-11-29)

Measured with `gh` against `slopus/happy` and compared with this clone (`origin` = `a-min-7/happy`):

- Local `main` is **2 commits behind `origin/main`** (`e48ad7c9`, `118b1046`: the selfhost iOS
  variant). Fork vs upstream: **2 ahead, 2,828 behind**, status `diverged`.
- **The React Native app is gone upstream.** `packages/happy-app/` no longer exists
  (`happy-ios/AGENTS.md`: "The React Native app has been removed").
- iOS is now **native Swift: UIKit only, never SwiftUI**, Swift 6.2, **iOS 26**, GRDB/SQLite,
  XcodeGen from `project.yml`, manual deterministic frame layout, sync always off the main thread
  (`packages/happy-ios/AGENTS.md`).
- The native code is split into SwiftPM targets: `HappyCrypto`, `HappyWire`, `HappyStore`,
  `HappyCore`, `HappyLayout`, `HappyIcons`, `HappyUI`, plus `HappyClientKit` shared with an
  **AppKit** Mac target (`HappyMac`).
- **Direct computer pairing already exists**: `happy://direct` → `DirectPairingLink` (X25519
  commit/reveal, four emoji, constant-time daemon MAC), then `AgentHTTPTransport` over **Tailcat**
  (a DERP relay) or HTTPS when the computer has a public URL (`docs/DIRECT-ACCOUNTS.md`). The app
  already pairs directly to a computer, not only through Happy's cloud.
- `packages/happy-push-server/` (Cloudflare Worker) and `packages/happy-server-rs/` now exist.
- Upstream daemon control is now authenticated and has stale-ownership recovery
  (2026-11-24 commits).

**Consequences for this plan**

1. The earlier Expo/React Native + xterm.js stack is obsolete. A new iOS app should be **Swift /
   UIKit**, matching upstream's conventions, or it will be the only RN client left in the world.
2. The fork's 2 local commits are built on the removed RN app. Syncing them onto upstream will not
   apply; treat them as lost work unless they are re-implemented natively.
3. Any reuse of Happy's client layer now means **Swift targets**, not the 22k-line TS sync module.
4. Connectivity is already solved upstream (Tailcat or HTTPS), and direct pairing already exists.
   A standalone app does not have to invent it — but it does have to either reuse it or copy it.

## 2. Product definition

**Happy Herdr** is an iPhone/iPad app that lists the terminals and agents running on your herdr
machines, attaches to them, and types into them. herdr owns execution, PTY lifetime, status, turn,
keep/restart and the machine mesh.

Not a chat client, not a Happy session client (unless P4 says otherwise), no agent harness of our
own.

## 3. Architecture

iOS cannot reach a Unix socket and herdr-core deliberately has no internet-facing relay. A bridge
on the Mac is mandatory and is the only herdr-protocol client.

```text
iPhone / iPad (Swift/UIKit)                   Mac / Linux box
┌────────────────────────────┐                ┌──────────────────────────────┐
│ machine + terminal list     │  HTTPS/WSS     │ happy-herdr-bridge (Rust)    │
│ terminal view (WKWebView    │◄──────────────►│  hc client copied from       │
│  + xterm.js, or SwiftTerm)  │  tailnet       │  herdr-app/src/hc.rs         │
│ keyboard, resize, input     │                │  run/attach/keys/kill/keep   │
└────────────────────────────┘                │  labels, status, turn        │
        ▲                                      └──────────────┬───────────────┘
        │  Tailscale (v1) or Tailcat (v2)                     │ Unix socket
        └──────────────────────────────────────────────►  herdr-core (Rust binary)
                                                                │
                                                          agents / PTYs
```

## 4. Stack decision

| Piece | Choice | Why |
|---|---|---|
| App | **Swift 6.2, UIKit, iOS 26** | Upstream's rules and conventions; AppKit/UIKit share `HappyClientKit`, so an iPad/Mac variant stays possible |
| Bridge | **Rust** (tokio + axum), single binary | `hc.rs` and `core_bin.rs` from `herdr-app` can be copied almost verbatim (Apache-2.0); no npm packaging; matches the fleet's Rust direction (`happy-server-rs`) |
| Terminal view | **WKWebView + xterm.js** for v1; native SwiftTerm or `libghostty-vt` as the fidelity upgrade | xterm.js has the most mature IME/keyboard handling on iOS; a WebView is one UIKit view, so it does not violate the "UIKit only" rule |
| Reachability | **Tailscale HTTPS/WSS for v1**; Tailcat or Happy relay in v2 | Tailscale is already how the fleet reaches machines; no new service to operate |
| Pairing | QR with a bearer token for v1; Happy Agent's X25519 commit/reveal contract in v2 | v1 is a token in a QR; v2 matches Happy's direct-pairing UX (`DirectPairingService`) and can reuse `HappyWire`'s link parsers |
| Push (later) | `happy-push-server`, or skip | "Agent blocked" notifications require a server; not v1 unless it is a launch requirement |

Reuse policy:

- **Copy** `herdr-app`'s Rust client into the bridge with attribution (Apache-2.0 → the new repo can
  be Apache-2.0 or MIT with NOTICE).
- **Do not fork** `packages/happy-ios` for v1. If pairing/account integration is wanted, add
  `slopus/happy` as a pinned git submodule and depend on the SwiftPM package at
  `packages/happy-ios` by path; never track upstream `main`.
- herdr-core is an unmodified binary, discovered and version-checked exactly as `core_bin.rs` does.

## 5. Repository layout

```text
happy-herdr/
  app/                      # XcodeGen project + Swift package (UIKit, iOS 26)
  bridge/                   # Rust daemon (tokio, axum; herdr client from hc.rs)
  shared/                   # API types; Rust schema → Swift Codable
  docs/PLAN.md
```

Bridge surface, mirroring Happy Agent's terminal API shape:

```text
GET  /v0/machines                 POST /v0/terminals        (terminal.run)
GET  /v0/terminals                DEL  /v0/terminals/{t}    (kill)
GET  /v0/terminals/{t}            PATCH /v0/terminals/{t}   (keep, labels)
GET  /v0/events                   (SSE/WS: status, turn, labels)
WS   /v0/terminals/{t}/attach     (binary bytes, resize, credit)
POST /v0/pair                     (v1: QR bearer token; v2: X25519 flow)
```

## 6. Phases

| Phase | Content | Estimate |
|---|---|---|
| **P0 spike** | Rust bridge reusing `hc.rs`: run/attach/kill, one WS stream. Swift app: one screen, WKWebView + xterm.js, attaches and types. Measure input-to-render latency (wifi/cellular), CPU, battery, foreground reattach | 1–2 weeks |
| **P1** | Bridge complete (list/run/attach/kill/keep/labels/pairing/credit). App: pair via QR, machine list, terminal list (status/turn badges), open, type, resize, hardware keyboard | 3–4 weeks |
| **P2** | Product quality: reconnect/foreground reattach, scrollback, selection/copy, fonts, iPad layouts, templates, `herdr.seen` unread convention | 2–3 weeks |
| **P3 (optional)** | Push via `happy-push-server`; Tailcat reachability; Happy account integration | +2–3 weeks |
| **P4 (optional)** | Agent orchestration UI on `terminal.wait --children`, subagent trees from `parent` | later |

**v1 (P0–P2): 6–8 weeks, one engineer.**

## 7. Strategic alternative (one line, because it is cheap to consider)

Upstream `happy-ios` already has the app shell, direct pairing, Tailcat connectivity, push, machine
list and iPad layout. Adding a herdr terminal screen to `packages/happy-ios` would be far less work
than a new app and would inherit all of it — at the cost of not being a separate product. If the
separate app exists to keep herdr experiments out of upstream, this plan is right; if it exists
because the terminal should feel native to Happy, contributing it upstream is cheaper.

## 8. Risks

1. **WKWebView + xterm.js input latency and battery** on iPhone; P0 measures before anything else.
2. **Upstream churn**: 2,828 commits in ~2.5 months. Any reuse of `happy-ios` must be pinned; a fork
   would rebase constantly.
3. **iOS 26 / Swift 6.2** is the upstream baseline; older devices are out.
4. **iPad multi-window (Scene support)** needs explicit UIKit configuration; decide in P2 whether it
   is required.
5. **Bridge distribution/update**: a signed `.pkg` later; brew/curl + launchd for v1.
6. **herdr 0.x preview**: pin the minimum core version and gate on the `hello` generation/method
   check.
7. **Security**: bearer token + tailnet TLS; bridge binds the tailnet interface only; the herdr
   socket is never exposed.
8. **Two runtimes on the Mac** (happy-cli daemon and the bridge) stay independent; use a `happy.*`
   label prefix.

## 9. Open decisions

1. **Standalone vs Happy-integrated app** — decides whether `HappyWire`/pairing is vendored and
   whether the app speaks Happy's account model at all.
2. **Bridge in Rust (recommended) vs TypeScript** — Rust reuses `hc.rs` verbatim and ships as one
   binary; TS reuses nothing from the now-Swift app.
3. **Terminal renderer**: WKWebView + xterm.js (v1) vs native SwiftTerm vs `libghostty-vt`.
4. **Reachability**: Tailscale (v1) vs Tailcat (matches Happy Agent) vs Happy server relay.
5. **Push at launch?** Yes ⇒ P3 moves into v1.
