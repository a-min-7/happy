# Integrating herdr-core into Happy — re-evaluated against upstream

Status: **v2, 2026-11-29**, re-evaluated against `upstream/main` @ `a68cf0051` (slopus/happy).
Supersedes the v1 draft, which was measured on the fork at `5795677c`.

- Product track for a separate app: [`happy-herdr-ios.md`](happy-herdr-ios.md).
- This document: herdr-core as the runtime behind Happy's own clients.

## 0. Executed

**P0 and P1 shipped 2026-11-30**, merged to `main` in PRs #4 and #5. Everything below P2 is still
a plan.

- **P0, four modules under `packages/happy-cli/src/herdr/`**: `frames.ts` (the 9-byte header and its
  reader), `core.ts` (where `hc` is looked for and which candidate counts), `connect.ts` (the hello
  line, then JSON-RPC on channel 0), and their tests. Verified against the real `herdr-core 0.1.22`
  on the development machine: the hello parses as `{core: emmy, generation: 1}` and `terminal.list`
  returns live data.
- **P1, behind `HAPPY_SESSION_HOST=herdr`, default off**: `sessionHost.ts` plus one branch in
  `daemon/run.ts`. Spawn runs the session in a kept core terminal, reads its pid with
  `terminal.get`, and tracks it by the pid the session's own webhook reports; stop kills the
  terminal. Verified end to end with the flag on: spawn → `t2j`/pid `28336` → webhook → session id →
  `/stop-session` → terminal `finished`.

What the reviews changed, recorded because each is a decision a later reader would otherwise re-open:

- **No fallback when the core is missing.** A spawn fails with a message the client can show, rather
  than quietly using the detached path and making the flag a lie.
- **Stop prefers `terminal.kill` and falls back to the pid** — both when no core can be found and when
  the core refuses the kill. Reporting a stop that did not happen is worse than a left-behind
  terminal record.
- **The terminal address is not persisted.** A daemon restart stops such a session by pid and leaves
  the terminal record for `hc rm`. Accepted for this slice; it is the first of the known gaps below.

### The three gaps, closed

Issues are disabled on this repository, so the gaps the reviews found were recorded here. PR #6 closed
1–3; PR #7 closes the lost-session half of P2.

1. ✅ **The terminal address did not survive a restart.** A pid-keyed registry
   (`src/herdr/terminalRegistry.ts`, in the daemon's home, never the session's record) remembers which
   terminal each session runs in. A stop reads the terminal back and kills it only when it still runs
   the pid the entry was recorded for, so a stale entry meeting a reused pid cannot take down someone
   else's terminal; otherwise it falls back to the pid.
2. ✅ **A webhook timeout left the session running.** The herdr path now stops the terminal before it
   answers, with a 2 s bound on the kill so a core that never replies cannot unbound the timeout. The
   tmux path is unchanged, since it is being removed a release ahead.
3. ✅ **`happy.machine` was set on no path.** No caller sends a machine id (measured: the phone's
   `spawn-in-directory` RPC arrives without one), so `sessionLabels()` falls back to the daemon's own.
4. ✅ **A lost session read as an exited one.** A core that restarts takes its terminals with it; the
   daemon now asks the core whether it answers, and a session whose core cannot be reached is recorded
   as lost with that reason, shown by `happy daemon status`. Judging by whether the terminal exists
   would have been wrong — a session that exits normally closes its own.

5. ✅ **A terminal-blocked session now shows as a request** (PR #8), narrowed after measuring: a herdr
   terminal in local mode answers its own permissions, so the phone saw an idle chat while the agent
   waited. A `blocked` terminal becomes an agent-state request keyed `herdr:terminal-blocked`.
   `controlledByUser` is deliberately **not** written from the terminal: the agent integration owns
   it, and a terminal view must not second-guess the agent.

What P2 still owes, in order of value:

- ✅ **The blocked transition is verified end to end** (2026-11-30). A Happy session started in a
  herdr terminal, in local mode, hit Claude Code's trust prompt; within a second the core reported
  `blocked` and the session's own log said `terminal t2w reported blocked; shown as waiting: true`.
  What the check also taught: a blocked terminal **refuses `terminal.send`** (`t2w is blocked
  (permission)`) — deliberately, since typing would answer its dialog. The escape hatch is
  `force: true` on the same call (`crates/herdr-core/src/input.rs:471`, documented at `api.rs:112`);
  `terminal.keys` carries no such restriction. An earlier version of this paragraph said answering
  one "needs the permission path rather than `terminal.send`", which was wrong: it needs `send`
  with `force`.
- ✅ **`turn` → unread: decided against** (2026-11-30). The dot already works without the core:
  `claudeLocal`/`claudeRemote` call `updateThinking` around each turn, `session.ts` sends that as
  `session-alive`, and the phone's `LocalStore.settle()` turns busy → idle into `unread`. The blocked
  case is covered too, since PR #8's `herdr:terminal-blocked` entry is an `agentState.requests`
  member and that is all `hasPendingPermissionRequests` tests. Reading `status.turn_ended` would add
  a second source for a fact the agent already reports — two things that can disagree, not a gap
  filled. The core still supplies `data.turn` and `status.turn_ended`
  (`crates/herdr-core/src/status.rs:67`); it is simply not what unread should read. **Verified on a
  device, 2026-11-30**: with the flag on, a session spawned from the phone ran in herdr terminal
  `t2y` (pid 47969), the app was backgrounded before the turn ended, and the row came back with the
  blue dot — `sessionReadyDot` `#007AFF`, which is `unread`; the blocked dot is `#FF9500`, so the
  colour alone rules out the other reading. This is the first real run of the flag-on path from the
  phone.

  ⚠️ **`herdr.seen` does exist — as a label convention, not a core field.** An earlier version of
  this entry said it did not, which was wrong in a way worth recording: `herdr-app/docs/labels.md`
  defines **`herdr.seen=<turn>`** (and `herdr.pinned=1`) as *cross-client shared state* carried in
  core terminal labels, last-writer-wins. Its rule: `blocked`/`error` → needs you; `working` →
  working; otherwise **done when `turn > herdr.seen`**, else idle; a missing label is not `0`, and a
  client that does not know it keeps working. The lesson is about where a claim was checked — the
  core's Rust source has no such field, which is what was measured, while the protocol lives one
  layer up in the client. Anything that shows a terminal's state to a phone should read `turn` and
  `herdr.seen`, and write `herdr.seen` when a person is looking, rather than keeping a private
  notion — otherwise the phone and the desktop each hold an opinion and disagree. That applies to
  PR #8's `herdr:terminal-blocked` entry as much as to any future terminal rows.
- Nothing else from the original P2 table is required to make a lost session, or a waiting one,
  visible.

Corrections to the record:

- `USES` **does exist** (`herdr-app/src/hc.rs:209`), and `GENERATION`/`USES` is the handshake the
  client now enforces. An earlier commit message on the P0 branch claimed otherwise; the grep behind
  that claim was case-sensitive.
- A webhook timeout still leaves the session running while telling the caller it failed — true of the
  plain path as well, and P2's lost-session work is where it closes.

**The integration suite was run for the first time in this fork** (2026-11-30, `pnpm run
test:integration`, 137 s): **13 passed, 2 failed, 15 skipped.** Both failures reproduced on a rerun,
with different counts and, the second time, three additional model-behaviour tests red that had
passed the first time — so the suite is not a reliable gate here yet. The two:

- `planMode … ExitPlanMode` asserts that the model chooses to call `ExitPlanMode`; the other two
  tests in that file pass, so this is model behaviour, not the harness.
- `daemon … stress test: spawn / stop` stops 20 sessions — every stop reporting success — and then
  finds **20**, and on the rerun **13**, still listed. `stopSession` signals and returns; the removal
  happens later in `onChildExited`, and the test reads the list on the next line. The non-herdr stop
  branch is unchanged by the herdr work (`660af1213` adds only `killOwned`, inside a branch that needs
  the flag *and* a registry entry), so this reads as a pre-existing race exposed under load — **an
  inference from the code, not a measurement**: the suite has not been run at the pre-herdr tag.

P1 has still had exactly one real run, on this machine.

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
