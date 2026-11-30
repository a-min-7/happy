# Integrating herdr-core into Happy — re-evaluated against upstream

Status: **v2, 2026-11-29**, re-evaluated against `upstream/main` @ `a68cf0051` (slopus/happy).
Supersedes the v1 draft, which was measured on the fork at `5795677c`.

- Product track for a separate app: [`happy-herdr-ios.md`](happy-herdr-ios.md).
- This document: herdr-core as the runtime behind Happy's own clients.

## 1. Repository state at re-evaluation

- Tag **`fork-pre-upstream-2026-11-29`** created on local `main` (`5795677c`).
- Remote **`upstream`** added (`https://github.com/slopus/happy.git`) and fetched.
  `upstream/main` = `a68cf0051` (2026-11-29).
- Local `main` is **2 behind `origin/main`** (the selfhost iOS variant, 2026-09-07) and **~2,828
  behind `upstream/main`**. Those two local commits were built on the React Native app that
  upstream has since deleted.
- No merge, rebase or push was performed.

## 2. What changed upstream that matters to this plan

| Area | Fork (v1 plan) | `upstream/main` |
|---|---|---|
| Clients | one React Native app | **native Swift iOS** (UIKit only, iOS 26), **Kotlin/Compose Android**, **AppKit Mac**; `happy-app` removed |
| Terminal UI | none | **still none**: iOS has `TerminalSyntax`/`TerminalLink` only; Android's `TerminalFullView.kt` is a tool-call view |
| CLI daemon | spawn + optional tmux + `happyTerminalBoot` | **same shape**, v1.2.7; `daemon/run.ts` still 1,171 lines with 46 tmux references; still boots `@slopus/happy-terminal` 0.3.5 |
| Daemon control | unauthenticated local HTTP | **bearer-authenticated** (`controlServer.ts` generates a 32-byte token, returns 401), with legacy compatibility fixtures |
| Session liveness | PID checks | new `sessionLiveness.ts`: only `ESRCH` proves absence |
| Pairing / connectivity | cloud only | **direct computer pairing** (X25519 commit/reveal, four emoji, MAC) over Tailcat/DERP or HTTPS, already in the native clients (`PairingService`, `TailcatClients`) |
| Machine model | CLI daemon + Happy Agent as two rows | clients already treat both as one "computer" (`MachineScreen`, `MachineOpsTypes` with `agent: … rig`, `happyAgentTarget`) |
| Backend | TS server | TS server **plus** `happy-server-rs` and `happy-push-server` |

## 3. Re-evaluated findings

1. **The runtime seam survived.** `daemon/run.ts` still spawns one Happy CLI process per session and
   still optionally hosts it in tmux. `happyTerminalBoot` still starts the second machine runtime.
   The v1 P1 "host swap" remains the correct, smallest integration point.
2. **The client cost tripled.** There is no terminal renderer in any native client. Anything that
   shows a terminal inside Happy now means Swift **and** Kotlin **and** AppKit work. Under the RN
   app it was one change.
3. **The native clients already pair directly to a computer** implementing Happy Agent's connector
   contract. A herdr bridge could present itself as such a computer — but the chat UI still has no
   terminal surface, so this buys the machine row and status, not attach.
4. **New contracts to respect:** authenticated daemon control (do not weaken it; keep the legacy
   fixtures green), and `sessionLiveness`'s ESRCH-only rule (do not replace it with PID checks that
   assume anything less).
5. **Two runtimes already share the machine** (CLI daemon and Happy Agent). Adding herdr-core makes
   three unless `happyTerminalBoot` is retired in the same change.

## 4. Scope ladder (revised)

| Scope | What | Effort | Client/server changes |
|---|---|---|---|
| **A. Runtime host swap** | Sessions run in herdr terminals; tmux path removed; daemon liveness from terminal records | **2–3 weeks** | none |
| **B. Status mapping** | herdr `status`/`turn`/`labels` feed existing `agentState` and machine metadata | **+1–2 weeks** | none |
| **C. Terminal UI, iOS only** | Swift/UIKit terminal screen (xterm.js in WKWebView or SwiftTerm), layout tests | **+3–5 weeks** | iOS only |
| **D. Terminal UI everywhere** | iOS + Android + Mac | **+8–12 weeks** | three clients |
| **E. Replace Happy Agent's runtime** | herdr as its compute backend | months | separate repo |

**Recommendation: A + B, feature-flagged.** That is the only scope that stays small and is invisible
to the clients, because the clients already drive the daemon through machine RPC.

## 5. Revised phases for A + B

### P0 — herdr client (3–5 days)

`src/herdr/` in `happy-cli`: frames, connection, events, core discovery and version check. Port
`herdr-app/src/hc.rs` + `core_bin.rs` 1:1 (Apache-2.0, attribution). Conformance test against a real
`hc` with scratch XDG dirs.

Reason unchanged from v1: the CLI ships as pure JS on npm; a Rust sidecar would mean six prebuilt
targets, signing and a release matrix for ~570 lines of logic.

### P1 — host swap (2–3 weeks)

- `spawnSession` → `terminal.run {argv: [node, happy.mjs, …same args], cwd, env, keep: true,
  labels: {"happy.session", "happy.machine"}, size, display}`. The session process still owns the
  encrypted session stream — unchanged.
- Tracking keys on herdr address + session id; `/session-started` webhook still identifies the
  session.
- `stop-session` → `terminal.kill`.
- Liveness: terminal record `state`, not `process.kill(pid, 0)`; keep `sessionLiveness` for
  persisted-session conflicts.
- Remove the tmux spawn path; `TMUX_SESSION_NAME` becomes a deprecation no-op one release ahead.
- Keep the control server's bearer token and legacy fixtures untouched.
- Flag: `HAPPY_SESSION_HOST=herdr`, default off.

### P2 — status and labels (1–2 weeks)

- `status.state === 'working'` → `controlledByUser`; `blocked` (and `kind: permission`) → a
  `requests` entry; `turn` + `herdr.seen` → unread; `title` → session title.
- Labels `happy.session`, `happy.machine`; never write `herdr.*` labels owned by other clients.
- Doctor and daemon status report the core, its terminals and lost sessions.
- A core restart or crash is a **lost session** path, not "exited".

### P3+ — deferred

- Terminal UI in one native client (scope C) only if A+B prove the value.
- herdr as Happy Agent's compute backend (scope E) only in the separate repo.

## 6. Why the daemon, not the native clients

- The clients call the daemon's machine RPC for spawn/stop/list (`MachineOpsTypes` mirrors
  `ops.ts`). A host swap is therefore invisible to them.
- The session process owns the encrypted message stream, resume state and RPC handlers. Moving that
  ownership into herdr or into a bridge would require rewriting the sync path in Swift **and**
  Kotlin — the expensive half, three times over.

## 7. What changed in the estimate

- P1 stays 2–3 weeks.
- v1's "machine identity/catalog" phase **shrinks**: upstream clients already coalesce the CLI
  daemon and Happy Agent into one computer. We feed that model with labels/metadata; we do not
  replace it.
- The total to "herdr runs Happy's sessions" is **~4–6 weeks** (P0–P2).
- The total to "Happy shows terminals" starts at **+3–5 weeks for iOS alone** and **+8–12 weeks for
  all three clients** — that is the delta caused by the native rewrite.

## 8. Risks

1. **Three native clients** make any in-app terminal a ×3 project.
2. **Third runtime on the machine** unless `happyTerminalBoot` is retired alongside.
3. **Authenticated daemon control** and its legacy fixtures constrain any new control surface.
4. **herdr 0.x preview**: pin the minimum core version, gate on `hello` generation/methods.
5. **tmux removal** breaks profiles relying on `TMUX_SESSION_NAME`; deprecate first.
6. **Windows** named-pipe transport is untested in Happy's CI.
7. **Fork staleness**: do this on a branch rebased onto `upstream/main`, never on the fork's main.
8. **Duplicate clients**: if the separate Happy Herdr app also proceeds, its Rust bridge and this TS
   client implement the same protocol twice; decide which one is canonical before building both.

## 9. First step

Branch from `upstream/main` (not from the fork), add `src/herdr/` with the P0 port, and prove
`terminal.run` → `attach` → `kill` → reattach against a real core. Nothing user-visible until P1 is
behind a flag.
