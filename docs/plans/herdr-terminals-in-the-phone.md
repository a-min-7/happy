# Terminals in the phone — the bridge, scoped

**Status: draft, 2026-11-30. Nothing implemented.** Written after the unread work and the
`herdr-app` reading; it exists so the next session does not re-derive the shape.

## 1. Why this is not "just list the sessions"

A Happy session is a chat with encryption keys owned by a live CLI process: messages, agent state,
a socket to the relay. A pa or piccr session in a herdr terminal has none of these — it is a
terminal. So the phone cannot list them as sessions without inventing chats that will never receive
a message.

What it *can* do is list them as **terminals**: rows with a folder, an agent, a state and an
attention mark. That is what `herdr-app` does, and copying its model is the cheapest way to be right.

## 2. The state already has an owner

`herdr-app/docs/labels.md` defines the shared vocabulary, carried in core terminal labels:

| fact | where it lives |
|---|---|
| the program's state word (`working`, `idle`, `done`, `blocked`, `error`) | core event `data.status.state` |
| the turn counter (increments each time it stops working) | core event `data.turn` |
| what a person has already looked at, across clients | label `herdr.seen=<turn>` |
| pinned | label `herdr.pinned=1` |

Its reading rule: `blocked`/`error` → **needs you**; `working` → **working**; otherwise **done** when
`turn > herdr.seen`, else **idle**. A missing `herdr.seen` is not `0` — fall back to local rules. The
attention order is `blocked > done > working > idle`.

⚠️ **Do not invent a second notion of unread.** PR #8 currently writes a `herdr:terminal-blocked`
entry into `agentState.requests`; that is fine as a waiting signal for a *Happy* session, but a
terminal row must read `turn` + `herdr.seen`, or the phone and the desktop will hold different
opinions about the same terminal.

## 3. Shape: terminals in `daemonState`, not `metadata`, not sessions

`DaemonState` is the schema for dynamic runtime facts, versioned separately from the static
`MachineMetadata`; terminal state changes constantly, so it belongs there.

```
DaemonState.terminals?: Array<{
  address: string        // 't4', 'kodaira/t2'
  cwd: string
  name?: string          // the core's name, when one was given
  agent?: string         // the program's own name ('claude-code', 'zsh')
  word?: string          // working | idle | done | blocked | error
  turn: number
  seenTurn?: number      // parsed from the herdr.seen label; absent: unknown, not zero
  launcher?: string      // from the labels added today: 'pa' | 'piccr'
  model?: string
  since: number          // when the state last changed, ms
}>
```

Additive and optional: a client that does not read it ignores it, and an old daemon simply never
sends it. Nothing about sessions changes.

**Producer.** The daemon already opens a core session (`getHerdrHost()`, which answers even with
`HAPPY_SESSION_HOST` off — the listing must not require the spawn flag). It subscribes with the
existing `subscribeEvents`, keeps a map keyed by address, and republishes on change, debounced (1 s)
because a busy agent emits events continuously. Publication goes through the machine-state path,
which is version-checked: a conflict re-reads and reapplies, as the existing state updates do.

**Bounds.** Live terminals only; finished ones leave the list (the core already hides them from plain
`hc ls`). Cap at 50 rows. The daemon's own spawned sessions are *also* terminals — they should
appear, because that is where they actually run.

## 4. Phone

One screen or section under the machine: rows sorted by attention, each showing name or cwd, the
agent, the launcher/model when present, and a state mark reusing the existing dot vocabulary
(blue = done, orange = blocked — the same tokens the session rows already use).

**Reading a row is what writes `herdr.seen`.** The phone must not claim attention was seen when the
screen is off or the row is not on it — the same rule `herdr-app` states. That needs a small RPC:
client → relay → daemon → `terminal.label`, raising `herdr.seen` only.

Version 1 of the screen shows rows and nothing else: no terminal text, no input. That keeps the
feature honest and small.

## 5. What this deliberately does not do

- **No sessions.** No chats without messages.
- **No interaction.** Answering a terminal from the phone is a different feature: it needs a session
  that *is* the terminal, streaming its screen as messages, and the reply path (`terminal.send` with
  `force` for a blocked program, measured 2026-11-30). That deserves its own plan.
- **No layout.** Spaces and tabs are `herdr-app`'s model; the phone lists flat, grouped by machine.

## 6. Risks

| risk | why it bites | mitigation |
|---|---|---|
| churn | a working agent emits events constantly; each would be a state update | debounce, and publish only when the rendered fields change |
| version conflicts | `daemonState` is optimistic-concurrency | the existing retry path; a lost update is corrected by the next event |
| encryption surface | terminal paths are user data | they are already inside the encrypted machine state; no new channel |
| a second unread notion | phone says done, desktop says idle | read and write `herdr.seen`; never keep a private flag for terminals |
| old clients | unknown fields | optional field, additive schema; verified by parsing on both sides |

## 7. Order of work

1. **P1 — producer only.** Daemon maintains and publishes `daemonState.terminals`; verified from the
   API (and a `happy daemon status` line), with no client change. Reversible by not reading it.
2. **P2 — the phone screen.** Rows, states, ordering. Still no writes.
3. **P3 — `herdr.seen` write-back** when a row is genuinely on screen.

## 8. Open questions

1. Rows under the machine, or folded into the session list with a distinct row type? (Rows under the
   machine is smaller and does not pretend a terminal is a chat.)
2. Should *all* terminals appear, or only those carrying a `launcher` label — pa and piccr — with the
   rest opt-in?
3. Does the phone need this at all while `herdr-app`'s desktop window already answers "what is
   running", or is the point precisely to answer it away from the desk?
