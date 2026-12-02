# What configuring Moshi teaches Happy

Observations from setting up Moshi against one host and using its free tier,
each tied to a Happy decision. No host details here; see `local/notes.md`.

## Connection and trust

- **Easy Pair carries the host's key fingerprint**, so the first connection is
  verified rather than trusted on sight. Happy's own pairing could show how a
  computer was paired and when, and say plainly when its identity changed,
  instead of reconnecting to whatever answers.
- **A changed host key stops the app** before anything is sent, with cancel
  and accept as explicit choices. Happy has no equivalent for a computer whose
  daemon identity changes; worth a check when a machine's keys do.
- **Transport is a per-host choice** (Auto/SSH/Mosh/ET/Osewa, Auto trying in
  order). Happy has one path (the relay); showing *how* a machine or terminal
  is reached (relay, LAN, direct) would explain latency and outages the same
  way, without changing the data path.

## Friction

- Moshi **asks on every connect** which multiplexer to use, and the useful
  answers are Pro. Happy's inbox row → terminal screen is one tap with no
  chooser; keep that as the front door and treat any prompt on the way to a
  terminal as a regression.
- The chooser is also a reminder that **a paid gate in front of a per-connect
  step is the wrong place for one** — Happy's terminal tier should stay free
  and direct.

## Terminal interaction

- **Sticky Ctrl** on Moshi's key row is the one control Happy's terminal key
  row lacks: `^C` is covered, `^D`, `^Z`, `^L` are not. A small, high-value
  addition to the key row.
- Moshi's **"use an input field"** and **"send presses Enter"** switches map to
  what Happy's composer already does (composer + send-and-enter). Worth a
  long-press on Send later if an editor needs a bare newline.
- **Detach semantics**: Moshi detaches with `Ctrl+\`, or simply by closing the
  session. Happy's screen already cancels its attach on leave or backgrounding
  — document that closing the screen is a detach and the prompt stays.

## Agent awareness

- Moshi's **hooks are a second configuration plane** (a host-side bridge with
  its own pairing and a "needs attention" badge). Happy's daemon injects its
  hooks, so there is no second plane to keep healthy; keep capability and
  health in the machine's published state (as the terminal watch does).
- **Agent notifications are free** in Moshi, and its per-connect state is
  derived from the same terminal facts Happy publishes (`word`, `turn`,
  `seenTurn`). The inbox model is the right shape; nothing new is needed for
  push beyond what sessions already send.

## Chat versus terminal

- Moshi's **Chat View parses an agent's TUI into a phone-native conversation**.
  Happy's chat is the real conversation, so the plan's rule stands: do not
  become a terminal app, and never scrape a TUI for content.
- Moshi charges for a sidebar, file browser, diff viewer and browser preview.
  Happy's planned P7 (files into a terminal) and P8 (repo browsing) would be
  the same ideas over the real data path — free differentiators if built.

## Details worth copying

- **Settings label paid rows inline** ("Theme, Moshi, PRO"), so nothing needs a
  paywall to be discoverable. If Happy ever gates a feature, say so on the row.
- **Localization follows the phone**, and a missing key renders the raw key
  (`native.inbox.tabSessions`). Happy's native catalog test catches the same
  class; the ten-language catalog must stay complete.
- Moshi's free plan caps **two saved hosts** while sessions are unlimited.
  Happy's CLI machines are unlimited by design; keep subscription pressure out
  of the connection list.
