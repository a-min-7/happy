# Moshi on the iPhone

How the [Moshi](https://getmoshi.app) app on LogansRun is configured against the
Emmy host, what was tested, and where Moshi's free tier ends. Screenshots of
each step are in `screenshots/`; the concrete host, user and key paths live in
`local/notes.md`, which is ignored — this file is tracked and says nothing a
public repository should not.

## Why SSH, and what is free

Moshi's pricing page (checked 2026-12-02) splits the app like this:

| Free | Pro (not bought, not used) |
|---|---|
| SSH terminal — keys, passwords, jump hosts | Mosh and ET sessions |
| Unlimited terminal sessions | Auto-attach tmux & Herdr |
| Agent notifications, Live Activities | tmux, Herdr and Zellij pickers |
| Two saved connections | Chat View, sidebar, file browser, diffs, browser preview |
| On-device dictation, clipboard, gestures | Unified push, custom themes |

So the only configured transport is **SSH**. `Auto` is not used because it
tries Mosh first, and Mosh is a Pro feature. The saved host's connection type
is set to `SSH` in the app (`screenshots/03-ssh-selected.png`,
`screenshots/04-home-ssh.png`).

## herdr-core: what the free tier does and does not give

Moshi's Herdr integration — the space/tab picker and auto-attach — is Pro. When
the saved host is opened, Moshi offers the Herdr picker with a trial counter
("10 free uses"): the trial is left untouched, and no purchase is made
(`screenshots/05-herdr-pro-chooser.png`).

The free way to reach Emmy's herdr-core terminals is the SSH session itself:
`hc ls`, `hc read <t>`, `hc attach <t>` work in the shell, exactly as they do
in any terminal. That is a herdr-core session without the Pro picker — the
picker is convenience, not access.

On connect, the picker appears as a sheet with **Herdr · Zuletzt ·
Überspringen**; `Überspringen` opens the plain shell, and it is a person's
tap (the sheet is not reachable from the UI-test harness, so this step is not
pictured as completed).

## Host (Emmy)

- `sshd` is enabled (Remote Login on). `mosh-server` is installed but is not
  used by this configuration.
- The app holds its own ed25519 key for this host (the form shows it by
  fingerprint); its public half is in `~/.ssh/authorized_keys` under a
  `moshi-pair:`-style entry. A spare key created during this setup was
  removed again once the app's own was found working.
- `moshi-hook` (installed via Homebrew) is present. `moshi-hook host setup
  --json` prints a `moshi://host/setup?...` deep link that expires within
  minutes; it is the Easy Pair path and is not needed for the SSH terminal.
- The host key was verified rather than trusted blindly: the fingerprint the
  app stores (`SHA256:R8uUJZBDz…`) equals
  `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the host.

## Phone (LogansRun)

One saved connection, named for the host:

- **Host**: Emmy's own Tailscale address (works on the LAN and away from it)
- **Port**: 22
- **Authentication**: key (the one above); the password route is unused
- **Verbindung (transport)**: **SSH**
- **Host key**: trusted on first connection, matched against the host's
  fingerprint as above

No second host is saved (the free tier allows two; a second machine would have
to be configured deliberately), and no Pro control was touched.

## Tests

Each step is an XCUITest that drives the Moshi app by bundle identifier and
keeps a screenshot; the pictures are in `screenshots/2026-12-02/`.

| # | Picture | What it shows |
|---|---|---|
| 01 | `01-home-before.png` | Home before the change: transport `Auto`, and a running session that used Mosh |
| 02 | `02-connection-menu.png` | The saved row's long-press menu — `Bearbeiten` is the edit path |
| 03 | `03-ssh-selected.png` | The edit form with `SSH` selected, key auth and the verified host key |
| 04 | `04-home-ssh.png` | The saved row now reads `SSH` |
| 05 | `05-herdr-pro-chooser.png` | The Herdr picker offered on connect — a Pro feature with a trial; not accepted |
| 06 | `06-chooser-on-connect.png` | The same sheet when connecting through the saved host, proving the transport change did not remove it |

What could not be completed from the harness: the chooser sheet is drawn
outside the accessibility tree and ignores synthetic taps, so the
`Überspringen` step and the `hc ls` line inside the session are a person's two
taps, not a test's. The SSH path itself is proven independently: the saved key
authenticates against the host, and the host's fingerprint matches the one the
app stores.

## Not done, on purpose

- No Pro purchase; the Herdr trial uses were not spent.
- Mosh and ET are not configured, although `mosh-server` exists on the host.
- `moshi-hook` pairing for agent hooks ("Hooks: Braucht Aufmerksamkeit" on the
  home screen) was left as found; the free SSH terminal does not need it.
- Kodaira is not configured in Moshi. The setup is Emmy only.
