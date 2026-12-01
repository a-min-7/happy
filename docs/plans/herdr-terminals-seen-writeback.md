# The phone writing `herdr.seen` — the write-back, scoped

P3 of [`herdr-terminals-in-the-phone.md`](herdr-terminals-in-the-phone.md) §7. P1 (the daemon
publishes terminals, `353e1aeed`) and P2 (the phone draws them, `74e1d6a21`) are merged. This is the
first path that writes *to* a terminal instead of reading from it, so it is scoped before any code.

Scoping only, 2026-11-30. Nothing here is built.

## 1. What the shared contract asks for

From `herdr-app/docs/labels.md`, which every herdr client follows:

- **When a person is looking at an agent, write `herdr.seen=<turn>`.** Looking means really in front
  of someone: the app in the foreground and that agent drawn on screen; a covered pane does not count.
- **Write only to raise it**, and also when it is missing, so terminals started elsewhere join in.
- **Write once per turn while it stays on screen**, not on every update — so a "mark unread" from
  another client is not overruled by a screen nobody watches.
- Last writer wins. `herdr.seen = turn - 1` is the one lower write, and that is a separate gesture
  (mark unread), not this call.

## 2. Why the write travels through the daemon

The phone has no core connection. Its Happy socket reaches the relay; the daemon holds the one
`hc connect` session and already watches every terminal (`watchTerminals`,
`packages/happy-cli/src/herdr/terminals.ts:188`). "I looked" is therefore an instruction to the
daemon, which writes the label — the same division of labour the machine state already uses.

**The watch never starts a core.** `hc connect` starts one when none is running, and so does
`hc server status` (measured 2026-12-01, `hc 0.1.22`) — a core is the operator's decision
(`launchctl kickstart` or `hc server start`), not a side effect of a Happy daemon. So the daemon
probes the core's socket first, using herdr-core's own path rule (`coreIsRunning` in
`packages/happy-cli/src/herdr/core.ts`), and attaches only when something is already listening.
With no core there are no rows; and because the rows outlive the core that produced them, a mark
checks the same thing before it connects — a write-back can never be what brings a core back.

## 3. Transport

A machine-scoped RPC, `machine:<id>:terminal-seen`, on the machinery `stop-daemon` already uses:

- **Phone:** `MachineActions.call(machineId:method:params:)`
  (`packages/happy-ios/Sources/HappyCore/Machines/MachineActions.swift:196`) sends
  `"\(machineId):\(method)"` with the params encrypted under the machine's data key.
  `stop-daemon` is the closest existing verb (`:71`).
- **Daemon:** `setRPCHandlers` (`packages/happy-cli/src/api/apiMachine.ts:168`) is the seam;
  `run.ts:1295` builds it and already owns the rows (`getTerminals: () => terminalRows`,
  `run.ts:1225`) and the core session (`sessionHost.connection()`,
  `packages/happy-cli/src/herdr/sessionHost.ts:51`).

Payload: a **batch**, because the screen shows several rows at once and each call is a relay round
trip.

```json
{ "rows": [ { "address": "t4", "turn": 100 }, { "address": "t1y", "turn": 18 } ] }
```

Reply `{ "applied": 2 }` is informational; the phone must not depend on it. A batch larger than the
daemon's 50-row cap is truncated, and a row the daemon does not know is skipped rather than failing
the call.

Addresses are whatever the core names them. A federated terminal is `kodaira/t2`, and the whole
string is the key — the per-address queue, the visit's written map and the label call — so a mark for
`kodaira/t2` never addresses a local `t2` (measured: `hc ls` on Emmy lists `kodaira/t2` next to
`t4`).

The write lands across hosts. `named()` tests machines before peers
(`crates/herdr-core/src/remote.rs`), and both cores list each other as machines, so the address
resolves to `To::Machine`: the call is forwarded with the terminal localized, and the labels event
comes back qualified (`mirror_event` → `localize_in`). The stricter `CALLS_BACK` / `from_machine`
rules — a dialled-in core may only send, get, read and wait, and only on terminals it started
here — apply to a prefix that resolves to a peer and is not in `machines`, and no host in this fleet
is that today (Emmy's `hc machine ls` lists `kodaira`, connected). A `denied`, if one ever arrives,
is a deterministic answer on the same connection: the marker drops it like any other failure and
never treats it as a reason to reconnect.

## 4. The daemon's side

Handler in `run.ts`, passed through the `MachineRpcHandlers` seam:

1. **Validate each row.** `address` a non-empty string, `turn` a non-negative integer below
   `2^53`. A malformed row is dropped; one bad row never fails the batch.
2. **Keep only known addresses.** A row the watch no longer lists was killed or lost; writing a
   label to it is noise.
3. **Clamp: `turn = min(turn, row.turn)`.** A phone that claims "I saw turn 999" must not swallow
   the next 900 turns as seen. The highest turn the daemon has observed is the highest that can
   honestly be seen. This is the only guard that matters against a hostile or stale client.
4. **Raise only.** Skip when `row.seenTurn !== undefined && clamped <= row.seenTurn`, and equally when
   `clamped` is at or below the highest turn this daemon has already written for that address: the row's
   label has not come back yet, and a stale retry must not undo a write still in flight.
5. **Serialise per address** with an in-flight map, so two quick visits cannot interleave; the core
   is the final arbiter and last writer wins.
6. **Write** `terminal.label { terminal: address, labels: { "herdr.seen": String(clamped) } }` on
   the core session. `terminal.label` is already in `USES`
   (`packages/happy-cli/src/herdr/connect.ts:36`), so every core this client accepts can serve it.
7. **On failure** (core gone, timeout): log at debug and drop. No queue and no retry — the next
   time the rows are on screen the phone sends them again, and a stale write is worth less than a
   simple failure path.

Nothing new is needed to read the result back: the watch already consumes the core's `labels`
event and folds it into the row (`terminals.ts:142-149`), which is what the phone draws.

For exercising the path without a phone, add `POST /terminal-seen` to the daemon control server
beside `/terminals` (`packages/happy-cli/src/daemon/controlServer.ts:131`), and let `happy doctor`
print what is marked.

## 5. The phone's side — the one real decision

What counts as "a person looking"?

| | Rule | What it gets wrong |
|---|---|---|
| **A** | The machine screen is frontmost and the row intersects the list's visible rect | A row flicked past is marked seen — the phone's version of a covered pane |
| **B** (recommended) | A, after the row has stayed visible for ~2 s without scrolling away | Needs a timer; marks a row the person read for 1 s as unseen |
| **C** | Rows that were visible are marked when the screen disappears | "You left" is not "you looked": an accidentally opened screen clears everything |
| **D** | Tapping a row marks it seen | Gives the tap a meaning before it has an action; the row does nothing today |

**Recommendation: B.** The contract's test is "really in front of someone", and a two-second dwell
is the smallest thing that distinguishes reading from scrolling past. It also keeps the indicator
meaningful: under A the blue dot clears the instant it is drawn, so the phone could never show it —
the dot would exist only for clients you are not looking at.

### A worked example

One row, `t4` (`personal-assistant`), last seen at turn 100. The machine screen is closed.

| Time | What happens | State |
|---|---|---|
| 20:45:00 | The agent finishes: `turn` 100 → 101, `status` event then `turn` event. | row: `done`, turn 101, seen 100 → **blue dot** |
| 20:45:03 | The person opens the machine screen; the Terminals section is above the fold; the row is drawn. | dot still lit |
| 20:45:04 | They scroll to the sessions. The rows leave the visible rect. | timer cancelled, nothing written |
| 20:45:06 | Scrolling stops; the row is visible again. | timer restarts at 0 |
| 20:45:08 | Two seconds up. The phone sends `{rows:[{address:"t4", turn:101}]}` and sets `written[t4]=101`. | dot clears **optimistically** |
| 20:45:08.4 | The daemon clamps 101 to its own 101, sees `seenTurn` 100, writes `terminal.label {terminal:"t4", labels:{"herdr.seen":"101"}}`. | — |
| 20:45:08.5 | The core emits the `labels` event; the watch sets `seenTurn` 101 and republishes state. | — |
| 20:45:09.5 | The phone's model catches up; the row is already drawn as seen, so nothing moves. | herdr-app's pane now reads **idle** |

Now the same row under the four candidate rules, and what the dwell changes:

| Scenario | A: on screen | **B: 2 s dwell** | C: on leaving | D: on tap |
|---|---|---|---|---|
| Row visible for 0.4 s while scrolling past | marked seen — **wrong** | nothing | marked when the screen is left — **wrong** | nothing |
| Screen opened by accident, left after 1 s | marked seen — **wrong** | nothing | marked — **wrong** | nothing |
| Row read for 2 s | marked | marked | marked on leaving | nothing unless tapped |
| Person opens the screen and puts the phone down | cleared after the first frame — the dot is never seen | cleared after 2 s | cleared on leaving | never cleared |
| Turn 101 → 102 while the row stays on screen | marked on the next frame | marked 2 s after the new turn ends | marked when they leave | nothing |

The two rows in the middle are the reason for B: A erases the dot before anyone can see it, and C
records "left the screen" as "looked", which is the accidental-open case. B is the only one of the
four that both keeps the dot meaningful and refuses the peek.

One consequence worth naming: the phone only ever needs to send rows it can raise — `turn > seenTurn`,
or no `seenTurn` at all. A row already seen is skipped before the call, so a screen left open costs
nothing after the first write.

Implementation notes, measured against the current screen:

- `GroupedListView` is a plain `UIScrollView` (`packages/happy-ios/Sources/HappyUI/Components/ItemGroupView.swift:239`)
  with **no** scroll callback. Either give it one (an `onScroll` closure like other list types have)
  or make the machine screen its delegate; the dwell check runs after layout and when scrolling
  stops.
- Visibility is `row.convert(row.bounds, to: list)` intersected with `list.bounds`.
- The check is also gated on the app being active. A locked screen, or a screen behind another
  view controller, marks nothing.
- The machine screen rebuilds only when the model changes, so the dwell timer must live on the
  controller, keyed by address, and be cancelled on scroll, on `viewWillDisappear`, and when the app
  resigns active.
- Once per `(address, turn)` per visit: a `written: [address: turn]` map cleared in
  `viewWillDisappear`, mirroring herdr-app's `written_seen` (`herdr-app/src/window.rs:446`).
- **Optimistic clear.** The round trip is phone → relay → daemon → core → daemon → relay → phone.
  While the screen is up, a row whose turn was written draws as seen immediately: the row rule takes
  `max(seenTurn, written[address])`.

## 6. Security and blast radius

- The call is machine-scoped and encrypted exactly as `stop-daemon`; only the account's own devices
  can make it.
- It writes one label on a terminal the daemon already watches. It cannot start, type into, or kill
  anything.
- The clamp in §4.3 is the guard that keeps a buggy or hostile client from hiding every future turn.

## 7. What this does not do

- **Mark unread** (`herdr.seen = turn - 1`) — a separate explicit gesture, and it needs a row action
  that does not exist yet.
- **Pinning** from the phone (`herdr.pinned`), attaching to a terminal, or typing into one.
- Any wire or store change: the payload is RPC params, not a record.

## 8. Tests

**CLI:** malformed rows dropped; unknown address skipped; clamp to the observed turn; raise-only
skip; the exact `terminal.label` payload; one call per address per batch; a core failure does not
throw to the phone; the control route behaves like the RPC.

**iOS:** the seen rule (dwell reached, scroll cancels, background cancels, once per turn); the
optimistic `max`; the batch payload shape and the 50 row cap.

## 9. Effort

Roughly 60 lines in the CLI plus tests, 80 lines in the iOS app plus tests, and a control route. No
schema change. One branch, one PR, as P1 and P2 were.

## 10. Open questions

1. **Dwell length.** 2 s is a starting number, not a measurement. herdr-app has no dwell because a
   desktop window is stable by construction; a phone is not.
2. **Rows below the fold.** Recommendation: not marked. A row the screen never drew was not seen,
   however long the screen stayed open.
3. **Leaving mid-dwell.** Recommendation: nothing is marked. That is the peek the contract says does
   not count; the person can look again.
