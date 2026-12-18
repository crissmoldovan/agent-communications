# The desktop app — design

Status: **written 2026-10-19**, to ship after spec 3, as 0.24.0. The owner set the direction on 2026-10-14: build it
on `@cueplusplus/ui`, and make it look, behave and be built like QuotaMate, or better, like Supbuddy. On 2026-10-19
they asked for the work to be done without further questions. So every decision the owner did not state is marked
**(lead's call)**.

This design **replaces** §D13 of the [local event emission design](2026-10-05-local-event-emission-design.md), and the
paused phase C built from it (branches `feat/events-c` and `feat/events-c-t7fix`). That work was for the events
service only, predates the owner's direction, and stays unmerged, as reference.

## 1. What was asked

> We should get started with implementing the desktop app, which should make use of the Q-UI library. And make sure
> that it looks, behaves, and has the same infrastructure as the QuotaMate app. And more specifically, a better one
> would be Subbody app.

"Q-UI" is `@cueplusplus/ui`, and "Subbody" is Supbuddy.

## 2. What is true (researched 2026-10-19, read-only)

**Supbuddy** (`cueplusplus/supbuddy`, `apps/desktop`, 3.7.8) is a Tauri v2 app, migrated from Electron.
- **The shell:** one main window, 1200×800 with a 1016×600 minimum (900×600 until 2026-11-18, raised so nothing in the frame folds by itself). On macOS it has an overlay title bar, with the
  traffic lights over the app's own header, which is the drag region.
- **The tray:** closing the window hides it to the tray, and Cmd+Q asks before quitting. The tray menu is live.
- **The rest of the shell:** clicking the dock icon reopens the window. It has a login item through SMAppService, and
  `supbuddy://` deep links.
- **It bundles a Node daemon** as a sidecar, with a watchdog.
- **Its UI** is React 18, Tailwind 3 and Radix, with its own tokens. It does not use `@cueplusplus/ui`.
- **Releases** are signed with a Developer ID and notarised by a local script. They update through
  tauri-plugin-updater, from a private GitHub release, using a token baked into the binary.

**QuotaMate** (`cueplusplus/quotamate`) has two parts:
- **A Next.js web app.**
- **A Tauri v2 menu-bar app** (`apps/menubar`, `ai.quotamate.menubar` 0.1.3), merged on 2026-10-11.
  - It is signed with a Developer ID and notarised.
  - Its release script says it is "Supbuddy release-tauri.sh, adapted for a universal menu bar app with no sidecar".
    It runs on the signing Mac, notarises and staples both the app and the DMG, and refuses a dirty tree or a commit
    that isn't the tag's.
  - It updates through tauri-plugin-updater, from private GitHub prereleases, using a baked read-only token.
  - It paints with `@cueplusplus/theme-quotamate` tokens, but doesn't use `@cueplusplus/ui`'s components or provider.

So the two siblings share one release mechanism, and Supbuddy is its source.

The **web** app's use of `@cueplusplus/ui` is the reference:
- the two-line stylesheet (`@import 'tailwindcss'` then `@import '@cueplusplus/ui/styles.css'`);
- a pre-paint script so the theme shows without a flash;
- `ThemeProvider` with theme, density and mode;
- an appearance menu.

**What the owner's direction comes to:** Supbuddy's shell and release model, with QuotaMate's way of adopting
`@cueplusplus/ui`. That reading is the lead's: neither repository states it.

**The paused phase C** (`feat/events-c`) has a Tauri v2 app with React 19, Vite 7 and `@cueplusplus/ui` 0.20.1.
- It has two windows and events-only screens, built from plain elements.
- It has a strict no-egress content policy, a typed allow-list of Rust commands, and a three-OS CI matrix.
- Its releases are unsigned, with no updater.

`@cueplusplus/ui` is at 0.29.0 on npm, and Tauri's CLI at 2.12.3.

## 3. Decisions

### DA1. What the app is (lead's call)

The app is **a control panel for agent-communications on this machine**. It shows:
- the accounts;
- what is waiting for the person's approval;
- how agents are labelled and what they may do (spec 2);
- the standing approvals (spec 3);
- updates;
- the events service;
- the doctor.

**It never sends or posts anything,** and never approves anything:
- **Tightening and revoking:** the app applies these, because they apply at once anyway.
- **Anything that needs approval** shows its full preview in the app. One button opens the system terminal with the
  approve command, and the person types the code there.

That keeps the core's approval routes exactly as they are: no new way to approve is added. The app also never calls a
change again with an `approvalId`, even under the `chat` change policy.

### DA2. Built like Supbuddy

- **Tauri v2.** The app lives in this repository at `apps/desktop`. It is a private workspace package, never
  published to npm.
- **One main window,** 1200×800, minimum 1016×600 (900×600 until 2026-11-18). On macOS the title bar overlays the app's header, which is the drag
  region.
- **The tray:**
  - its icon shows the number of approvals waiting;
  - its menu has Open, Pause update notices for a day, End every standing approval (from 0.23.0), and Quit.
- **Window behaviour:** closing the window hides it to the tray, and Cmd+Q (or Quit) quits.
- **Start at login** is off by default, and switched on in Settings.
- **Deep link `agentcomms://`:** `agentcomms://approvals/<id>` opens the app on that approval. The CLI may print the
  link beside an approve command.
- **No bundled daemon (lead's call).** Supbuddy ships its daemon. agent-communications has no daemon of its own: its
  servers are started by MCP clients. So the app drives what is already installed (DA4), and there stays one
  installation and one verified update path.

### DA3. Looks like QuotaMate, on `@cueplusplus/ui`

- React 19, Vite and Tailwind v4, with `@cueplusplus/ui` at its latest (0.29.x) and `@cueplusplus/theme-cue`.
- The two-line stylesheet, a pre-paint script, and `ThemeProvider` with theme `cue`, density `compact` and mode
  `system`. An appearance menu changes all three, and the choice is kept in local storage.
- **The layout:** a sidebar, with Overview, Accounts, Approvals, Agent, Updates, Events and Doctor; then the page.
  **(lead's call:** QuotaMate's top bar fits few sections, and this app has seven.**)**
- **Only `@cueplusplus/ui` components.** A builder uses the `cue-ui` skill and follows its rules on colour, spacing
  and control size. No component library of the app's own.

### DA4. How the app talks to agent-communications

**It runs the installed CLIs,** through this installation's stable launchers: `<data>/launch/core`, and
`<data>/launch/events-daemon` for the events service. It always runs them with `--json` and the folder pins, from Rust.
- **A fixed allow-list** of command shapes, each with its arguments checked against the product's own grammars
  (account names, approval ids, channel ids).
- **No shell.** No argument is passed that the allow-list didn't build.
- **Output** is parsed as JSON, and handed to the UI as data.

**When nothing is installed:** First run (screens rework design 2026-11-16 §9, board `first-run.html`), in two steps.
Step 1, Install, runs core's `install` in the app and shows its progress as a short list of steps: it puts the tools on
this Mac — core's runtime, verified as a first `mcp install` verifies one, and its launcher — and registers nothing, so
it asks no yes (core refuses it wherever a launcher or its pointer is there already; changing an install is an update).
Step 2, Add Agent Comms to Claude Code, is core's `mcp install --client claude-code`, run by the installed launcher as
every other call is (`McpInstall`, then `McpInstallApproved`), approved by the person on the approve card (J2), as
Connections adds a server. Where the app cannot run step 1 it shows the exact command it would run, to copy. Either way
the app notices by itself that `<data>/launch/core` is there.
- **One fixed command for step 1:** `npx -y @agentcomms/core@<the app's version> install --json` and the folder pins
  every call carries, built in Rust (`installer.rs`). The window names only the run (a UUID it made) and whether to stop
  it. The folder pins are Settings → Folders', which the person sets in the window: they are the folders the app uses
  for every call, and the command shown to copy carries the same ones, so it installs where the app then looks.
- **Never the app's child:** `/bin/sh` starts it in the background and waits for it (`"$@" & wait "$!"`, as a Claude or
  Codex sign-in is started), so nothing it runs has the app as its parent and core's `desktopAppOrigin` takes none of it
  for the app; `--app-approval` from anything under it is refused. No shell parses the words: they are `sh`'s
  arguments. The filtered environment every child of the app gets (`runner::child_env`), with
  `AGENT_COMMS_UPDATE_CHECK=off`, so core hands no update check to a detached child, and `/` as its folder, so no
  `.npmrc` or `node_modules` of the folder the app was started in is read.
- **`npx` and `node` found only where nobody else can put a program:** side by side in a folder of `PATH` as the app has
  it, then of Homebrew's and the official installer's folders, the folder held to the rule a launcher is (M1: yours or
  root's, closed to others, not a temporary folder); then each one's real file, every link followed, and every folder
  above it up to where its path meets that folder's, held to the same rule. `npx` must be npm's own `npx-cli.js`; what
  runs is that `node` running that script, by their real paths. Never a path from the window. None found: the command
  is shown. (Homebrew leaves its `bin` and `lib` writable by the `admin` group, so on such a Mac its Node is passed over
  and the command is shown.)
- **Its output is data:** each stderr line is matched against a closed list of what core's `install` says of its steps;
  the window gets a step and its state. Its answer is stdout's last line, kept whole: core's envelope. Only a failure's
  message from it reaches the window, cleared of control and direction characters and cut short; an answer that is not
  an envelope is a plain failure, and no raw JSON is shown.
- **One run at a time.** Stop ends its whole process group, whatever its first program did; so do a 15-minute bound and
  quitting the app (SIGTERM, then SIGKILL after two seconds). Refused in the test build, and wherever anything is at
  `<data>/launch/core`, in the command and in `installer::run`.
- **macOS only** for now. Elsewhere the command is shown.

What it replaces, and why: "the app shows the documented install command and stops there; it never installs anything
itself (lead's call: one install path, the verified one)". The screens rework moves every step a person took in Terminal
into the app (§9, "run the installer from the app"). The README's one command does both steps, and its second is a
change core asks the person's yes for, which a run with no terminal cannot ask and the app never answers for them (DA1).
So the app runs the two halves: the first, which changes nothing that exists, with no yes; the second through the path
every approved change in the app takes. Both are core's own verified install, held as above.

**Refreshing:** on focus, and every 15 seconds while the window is visible. The tray badge refreshes every 60 seconds.

**Untrusted text:** a preview's sender-controlled text arrives from the CLI already inside its untrusted-content
envelope. The app shows it as plain text, never as HTML or Markdown.

### DA5. The screens (v1)

1. **Overview:**
   - the version and the update status: level, background job and pause;
   - doctor's result for each channel;
   - approvals waiting;
   - standing approvals active;
   - the events service's state.
2. **Accounts:**
   - Gmail mailboxes, Slack workspaces, Resend accounts and WhatsApp;
   - each one's mode and policies, its label style, what agents may do there (spec 2), and its writing profile files;
   - the profile files open in the default editor, after `profile init` makes any that are missing.
3. **Approvals:**
   - each waiting approval with its full preview;
   - Revoke, which applies at once;
   - Approve in Terminal. **On a Mac, from 0.37.0, Approve in the app (DA18):** the approval read back and shown with
     its preview, and approved once macOS confirms the device's owner (Touch ID or the login password); Windows and
     Linux keep Approve in Terminal (DA8).
4. **Agent:**
   - the label: word, name, rules and Slack style;
   - the behaviour rules: a form that adds or changes a rule; a tightening applies at once, and a loosening returns its
     preview with Approve in Terminal;
   - standing approvals: list, revoke, and end them all; on a Mac, from 0.37.0, one an agent prepared is approved in
     the app once macOS confirms the device's owner (DA18).
5. **Updates:**
   - level; pause for 1, 7 or 14 days; resume;
   - the background job, its status and its last run;
   - rollback, through Terminal when it needs approval.
6. **Events,** mostly read-only: status, pause and resume, rules, recent deliveries. Everything else stays in the CLI
   and MCP, which carry the events service's secret-handling rules. **(lead's call)**
7. **Doctor:** every check. A fix that is a command has Copy and Run in Terminal.

**Sign-ins and secrets** (adding a mailbox or workspace, pasting a bot token) are "Run in Terminal" only. The app never
handles a secret. **(lead's call)** *(Narrowed: a provider's key from 0.32.0 (DA10's note); sign-ins on a Mac (DA17); a
Slack app's client secret and a Resend key on a Mac, on stdin from the app itself (DA18).)*

### DA6. Opening the terminal

The command is the located command, the stable launcher with its arguments, quoted for the platform.
- **macOS:** Terminal through `osascript`.
- **Linux:** `x-terminal-emulator`, then `gnome-terminal`, then `konsole`.
- **Windows:** `wt.exe`, then `cmd /k`.
- **Fallback:** copy the command and say so.

The command is built in Rust from the allow-list. It is never text taken from the CLI's output.

### DA7. Security

- **The webview's content policy:**
  - nothing remote: `default-src 'self'`, with no `connect-src` beyond Tauri's IPC;
  - no inline scripts beyond the pre-paint script, which is pinned by hash;
  - no remote images.

  Copy it, and the bundle check, from phase C.
- **Tauri capabilities,** the fewest that work: the tray, notifications, the opener (only for Terminal, and for
  `https://` links to slack.com and google.com that doctor fixes name), autostart, the deep link and the updater.
- **Rust:** the allow-list (DA4) and argument checks are unit-tested, including refusals of every argument that
  doesn't match.

### DA8. Packaging and release

- **Identity:** `com.cueplusplus.agentcomms`, product name **Agent Comms**. **(lead's call)** Its version follows the
  repository's: `sync-versions` writes `tauri.conf.json`.
- **CI:** `.github/workflows/desktop.yml` builds on macOS (Apple silicon and Intel), Windows and Linux, for any pull
  request that touches `apps/desktop`, and runs the app's tests.
- **The macOS release follows the siblings (lead's call).** `apps/desktop/scripts/release-desktop.sh` is adapted from
  QuotaMate's `release-menubar.sh`. On the owner's signing Mac it:
  - builds a universal binary;
  - signs it with the Developer ID certificate in the login keychain;
  - notarises and staples the app and the DMG;
  - refuses a dirty tree, or a commit that is not the tag's.

  Then `publish-desktop.sh` makes the GitHub release `desktop-vX.Y.Z` in this repository, with the DMG, the updater's
  `.app.tar.gz` and `latest.json`. The signing identity, the notary profile and the updater key stay on the owner's
  Mac, as they do for Supbuddy and QuotaMate. An agent may run these scripts once the owner has said so, as Supbuddy's
  `/release` does, with the version confirmed on the command line instead of typed back at a terminal:
  `release-desktop.sh desktop-vX.Y.Z --confirm X.Y.Z [--updater off]` and `publish-desktop.sh desktop-vX.Y.Z --confirm
  X.Y.Z`. **(the owner, 2026-10-21; 0.26.0 design R1, which replaces "An agent never runs these scripts")**
- **The updater** follows the siblings: tauri-plugin-updater with `requireSignedVersion`, a silent check 60 seconds
  after launch and then every 24 hours, and Check for Updates… in the tray. It reads `latest.json` from this
  repository's releases. **No token is baked into the app,** because this repository is public. An app built without
  the updater key (any CI build) has its updater off, and says so in Settings.
- **Windows and Linux:** `desktop-release.yml`, on a `desktop-v*` tag, builds an unsigned NSIS `.exe`, an AppImage and
  a `.deb`, and attaches them to that release. The release notes say they are unsigned. **(lead's call:** the siblings
  ship macOS only; these come at no cost from CI.**)**
- **Owner steps** go in `docs/RELEASING.md`: generate the updater key (`tauri signer generate`) into
  `~/.agentcomms/tauri-updater.key` with mode 600; put the signing environment in a `.env.desktop-release.local` that
  git ignores; then run the two scripts.

### DA9. Tests

- **The UI:** Vitest with a fake runner that returns recorded CLI JSON, covering every screen's loading, empty, error
  and populated states.
- **End to end:** Playwright against the Vite build, with Tauri's IPC mocked: the main flows of Overview, Approvals
  (revoke, Approve in Terminal), Agent (a tightening applied, a loosening sent to Terminal) and Updates.
- **Rust:** unit tests for the allow-list, the arguments, the terminal command for each platform, and the locating of
  launchers.
- **CI:** the three-OS build.
- **Never:** a real account, a real send, or the network from tests.

## 4. Out of scope (v1)

- Approving in the app. *(Narrowed: changes the app prepared from 0.32.0 (DA10's notes, DA16, DA17); on a Mac, from
  0.37.0, an approval an agent prepared — a send, a download's question, a change, a standing approval (DA18).)*
- Sign-ins in the app. *(Taken out by DA17 on a Mac.)*
- Managing the events service beyond what is listed.
- A bundled runtime.
- Auto-installing agent-communications.

## 5. Settled after the builder check (2026-10-19)

A fresh reader checked this design against the code at v0.21.0. Its findings are settled here. Where this section
and DA1 to DA9 differ, this section is the later word. All of it is **(lead's call)**.

### DA10. Approving and applying

`agentcomms approve <id>` only approves: the change applies when something runs it again with `--approval <id>`. So
the app works in two ways.

- **A change the app prepares** (the Agent form, update level, rollback, background job on, …):
  1. The app first gets the preview with `--json`, which exits 10 with `APPROVAL_PENDING`.
  2. It shows that preview with its own header, "Approve this in Terminal", in place of the CLI's.
  3. On the button, the app **revokes its own pending approval**, so the tray count is not inflated.
  4. It opens the terminal with **the change command itself**, without `--json`, built by the allow-list. The person
     confirms there, and the change applies there.
- **An approval an agent prepared** (a send, or a change): the button opens the terminal with that channel's
  `approve <id>`, through its own launcher. The agent that is waiting on it (`approval wait`) applies it, as today.
  *(On a Mac, from 0.37.0, the app approves it itself once macOS confirms the device's owner: DA18. Windows and Linux
  keep this.)*
- **The app never runs a change with `--approval`.**

**Note, 2026-10-26 (0.32.0; owner decision of 2026-10-26: judges set up in the app).** For judges only, two rules
loosen. **The app approves a judge's enablements:** Events → Judges → Set up… runs the events service's `judge setup`,
which turns the kind on, and the judge budget when it has none for the judge's provider, as the person's own act —
recorded as approved through the app (events design, D2's note of the same day). The app still runs no change with
`--approval`, and still opens the terminal for every other approval. **The app handles one secret:** Settings → AI
providers takes a TypeSafe or OpenRouter key in a password field the window never keeps in its state, empties the field
as it sends it, and hands it to the twenty-second command, `provider_key_set`, which gives it to `provider key set` on
stdin — never argv, an environment variable, a log, a setting or a file — and overwrites its own copy when the call
ends. Every other token or secret stays at the terminal. Turning a judge off, and removing a key, apply at once.

**Note, 2026-10-26 (0.32.0; owner-approved prototype and spec 2026-10-26-owner-feedback-0320 §3.3, §5 question 3:
adding a server to an app).** A second approval is the person's in the app, by the judges' mechanism. Connections →
Change… → Save runs core's `mcp install --client <c> --server <s>` with `--json`, which comes back `APPROVAL_PENDING`
with its preview, as every change the app prepares does; the app shows that preview with its own confirm, **Approve
and add**. Only that press runs `mcp install … --app-approval <id>`, which issues the change's code and answers it at
once, so core records the approval `approvedVia: app` (its audit line `approvedBy: desktop-app`, surface `app`) and
the same command claims it and applies. Core refuses `--app-approval` to an agent's shell and inside an MCP server's
process, and its claim voids it for any change but the one prepared; Rust runs `mcpInstallApproved` only for an
approval the app itself recorded for an equal `mcpInstall`, once. Cancel and leaving revoke it, as before. A core older
than 0.32.0 keeps Approve in Terminal. Every other change the app prepares still opens the terminal.

### DA11. What a preview shows

- **Each waiting approval:** the summary `approvals list` gives (its kind, the enveloped recipients, subject and
  files), shown as plain text.
- **Changes the app prepared itself:** the full preview.
- **A command that reads back a stored preview** is future work: no release keeps the preview today, and keeping
  sender text at rest needs its own design. *(0.37.0, DA18: nothing new is kept. The channel's `approve <id>
  --app-show` reads the approval back from where it already is — a Gmail send from its draft, a Slack act or a Resend
  email from its record and prepared message, a change, a standing approval or a download's question from its record —
  and renders the preview the terminal prints, whole, inside the untrusted-content envelope, with the record's digest.
  The app shows it as text, open, in place of the summary.)*

### DA12. Launchers, folders, versions

- **Launchers:** all six, `<data>/launch/{core,gmail,slack,resend,whatsapp,events-daemon}`.
  - The app counts as having agent-communications when `launch/core` exists. Each channel's section appears when its
    launcher exists.
  - **On Windows** a launcher is a Node script. The app starts it with the Node path that this installation's managed
    receipt records, falling back to `node` on PATH.
- **Folders:** a Rust port of `resolvePaths`'s defaults from `packages/core/src/paths.ts`.
  - An app started from the Dock or Start menu sees no shell variables, so Settings offers overrides for the data,
    config and state folders.
  - **Every** CLI call passes all four folder pins, so the app and the CLI always agree.
- **Versions:** the app reads the installed version with `--version`. A section that needs a later CLI says "Update
  agent-communications to use this", rather than failing:
  - behaviour rules and profiles need 0.22.0 or later;
  - standing approvals need 0.23.0 or later;
  - the update status needs 0.24.0 or later.

  The app is built after 0.23.0 ships.

  **Only a version that was read and is older says "update"** (addendum, the owner, 2026-11-15). A version that could
  not be read is not an old one: the section says "The installed version could not be read." with **Try again**, and
  the app reads the installation again every 15 seconds while the window is visible, until it has a version. On a busy
  Mac the read had run out of time, and every gated screen, Updates too, told the person to update a current install.

### DA13. Commands this release adds, and fixes

- **`agentcomms update --status`,** read-only, with `comms_update` `status: true` beside it. It returns as JSON:
  - the level and pause, and the last check, latest and running versions;
  - the background job's state and its last run.

  It asks npm nothing. It gets a `capabilities.json` row and tests.
- **`doctor --json`** prints exactly one envelope when a check fails. Today it prints a success envelope and then an
  error envelope.
- **The events CLI** keeps its bare JSON. The app reads both shapes.

### DA14. Doctor fixes and polling

- **A doctor fix** is shown with Copy. Running it from the app needs structured fixes, which are future work. This
  replaces "Run in Terminal" in DA5.
- **Polling:**
  - every 15 seconds, while the window is visible, only local reads:
    - `approvals list --state pending` for core and each channel;
    - `update --status`;
    - `agent-events status`;
  - every 60 seconds, for the tray badge: the approvals lists.
- **Doctors** run once when the app starts and whenever the Doctor screen is opened or refreshed. Slack's and Resend's
  run `--offline`. Gmail's only runs when the person asks, because it calls Google. Core's doctor never runs on a
  timer, because each run writes to the keychain.
- **The pre-paint script** is pinned in the content policy by its hash. That is new work: phase C had no inline script.

### DA15. Settled while planning (2026-10-19)

The plan (`docs/superpowers/plans/2026-10-19-desktop-app.md`) settles what writing it found against the code. Where it
differs from DA1 to DA14, the plan is the later word.
- **Approvals are polled through core only.** Every channel writes to one shared store, and only core lists it.
- **Windows Node** is read from the Windows launcher's second line.
- **Five folder pins,** where DA12 said four. Downloads is left to its default.
- **Stylesheet:** `@cueplusplus/ui` 0.29 also needs its theme stylesheet line and a `themes` prop.
- **Updates** are found through the GitHub API, among `desktop-v*` releases published with `--latest=false`.
- **The events CLI's** `--version` takes no folder pins.
- **Plugins:**
  - notifications are dropped;
  - clipboard, single-instance and opening files are added.
- **On Windows,** the tray shows the count in its tooltip.
- **Updater artifacts** are switched on only by the release script.

**Licence notices (lead's call).** The app ships a `THIRD_PARTY_LICENSES` file, as phase C did. A script in
`apps/desktop/scripts/` writes it from two sources: the JavaScript dependencies the bundle includes, read the way
`scripts/third-party-licenses.mjs` reads the packages; and the Rust crates in the build, read from `cargo metadata`
(name, version, licence expression), with the licence texts taken from each crate's own files. No new tool is
installed. A check in CI fails when the file is out of step.

### DA16. Settled after review (2026-10-19)

Two independent reviewers read the app, its CI and core's additions before 0.24.0. Where this list and DA1 to DA15, or
the plan, differ, this list is the later word.

- **Folders are on this machine's own disks.** Settings refuse a network share for every folder, in any form:
  `\\server\share`, `//server/share`, `\\?\UNC\…`, `\\.\UNC\…`, and an address such as `smb://…`; on Windows only a
  drive's root starts a folder. A drive letter mapped to a share looks local, and is not told apart. **(lead's call,
  after review)**
- **A launcher runs only when it is safe to.** Never one on a network share, whatever named the folder. On macOS and
  Linux, the launcher and its `launch` folder must belong to this user and be writable by nobody else, as core writes
  them; otherwise the run and the terminal line are refused (`APP_UNSAFE_LAUNCHER`), saying `chmod go-w <path>`. The
  data folder above it is not checked. Settings show `<data>/launch/core` and why the app would not run it.
  **(lead's call, after review)**
- **Windows Node:** the PATH fallback skips every entry that is not a full path. **(lead's call, after review)**
- **What a child gets of the app's environment** — a CLI run, or the terminal — is an allow-list: `HOME`,
  `USERPROFILE`, `PATH`, `LANG`, `LC_*`, `TMPDIR`, `TMP`, `TEMP`, `SystemRoot`, `SYSTEMDRIVE`, `APPDATA`,
  `LOCALAPPDATA`, `XDG_*`, `USER`, `USERNAME`, `LOGNAME`, `SHELL` and `TERM`, as the review listed, and four it needs
  besides: `WINDIR`, `COMSPEC` and `PATHEXT`, which Windows programs read, and `DBUS_SESSION_BUS_ADDRESS`, through which
  Linux reaches the keyring and gnome-terminal its server. A terminal also gets `DISPLAY`, `WAYLAND_DISPLAY` and
  `XAUTHORITY`, since it opens a window. Never, whatever else allows it: a name with `_AGENT` in it, `CI`,
  `CLAUDECODE`, `CODEX_HOME`, `AGENT_*` (the pins name the folders), `NODE_*`, `LD_*`, `DYLD_*`, `GIO_*`. Names are
  compared without case on Windows. **(lead's call, after review)**
- **The updater finds its release through the tags.** It lists `desktop-v*` with `git/matching-refs/tags/desktop-v`,
  takes only `refs/tags/desktop-v<major.minor.patch>`, and asks for the release of each by tag, highest first, at most
  five; a release counts only when it is that tag's, published, and carries the `latest.json` this repository serves
  for it. This replaces DA15's search of the releases list, which held 30 to a page, and so lost the app's release
  once thirty CLI releases came after it. **(lead's call, after review)**
- **A change opens only with the approval the app prepared for it.** `cli` records each `APPROVAL_PENDING` id a
  change the app prepares comes back with, and its call; a `Change` is refused unless its `revoke` id was recorded for
  an equal call, and takes it once. A fourteenth command, `revoke_preview`, revokes only such a recorded id, for a
  preview that is cancelled or left behind, and keeps the record when the revoke did not happen. **(lead's call, after
  review)** *(0.37.0, DA18 part 1: an approval an agent prepared is answered in the app only for one `cli` recorded as
  shown, with the approver and the digest core gave for it.)*
- **A preview left behind revokes its own approval** when it goes — the screen changed, or the next change replaced
  it — unless Approve or Cancel already did, so the tray never counts an approval nobody will look at again. Cancel
  says "Cancelled" only once the revoke worked, and otherwise shows why and keeps the preview. **(lead's call, after
  review)**
- **A word that starts with `=` or `~` is quoted** for a POSIX shell, by the app and by core: zsh reads `=ls` as a
  command's path. **(lead's call, after review)**
- **No single-instance plugin on macOS.** Launch Services keeps one copy and hands it each later link, which the
  deep-link plugin's open-url takes; the plugin's socket in a shared temporary folder would let another local user stop
  the app. It stays on Windows and Linux, where a second launch is how a later link arrives. **(lead's call, after
  review)**
- **Windows is tested on Windows.** `cfg(windows)` tests hand cmd.exe the line as the app does, with Node — the
  program that runs a launcher there — printing its words. The folder parity fixture holds Windows cases recorded from
  core's own `resolvePaths` with `node:path` answered by `path.win32`; they run on every host, since the port builds
  paths for the platform it is given, and a vitest file re-checks them against core. **(lead's call, after review)**
- **Open link takes three hosts, exactly:** `api.slack.com`, `myaccount.google.com` and `console.cloud.google.com`,
  the pages doctor fixes, and the hints a failing check carries into one, send a person to. Never another host of
  Slack's or Google's, and never a `/url` path, Google's redirect. This replaces DA7's "slack.com and google.com".
  Copy is unchanged: it keeps line breaks and tabs, since a fix is often several lines, and refuses every other
  control or format character; a line or paragraph separator is not refused there, as it is in a terminal line.
  **(lead's call, after review)**
- **A signed release may have its updater off.** With `plugins.updater.pubkey` empty, `release-desktop.sh` still
  builds, signs and notarises the DMG, with no updater artefacts and no key in the build's environment, after the owner
  types `off` (or, run with `--confirm`, is given `--updater off`; 0.26.0 design R1); `publish-desktop.sh` then
  publishes without `latest.json`, and says the updater stays off until the key is committed and the next version
  released. With a pubkey, the key must be there, mode 600 and the pubkey's, or the release is refused — checked before
  the signing environment is read. **(lead's call, after review)**
- **The DMG is notarised with a notarytool keychain profile** (`agentcomms-notary`, or `AGENTCOMMS_NOTARY_PROFILE`),
  so no password is on a command line. Tauri still reads `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID` from its
  environment to notarise the app. **(lead's call, after review)**
- **Only a draft is written to.** CI's bundle legs build with read-only access and hand their files on as artifacts;
  one `attach` job, which checks nothing out, uploads them, and only while `isDraft` is true. The draft job, and
  `publish-desktop.sh`, refuse a release already published. **(lead's call, after review)**
- **npm's publish job builds the packages alone** (`pnpm -r --filter "./packages/**" run build`): the app is never
  published, and is not built where npm's OIDC identity is held. **(lead's call, after review)**
- **Rust is pinned** by `apps/desktop/src-tauri/rust-toolchain.toml`, at 1.94.1, the version used locally; both
  workflows install it, and the signing Mac adds its targets to it. `desktop.yml` also runs for every file outside
  `apps/desktop` that the app's checks read. **(lead's call, after review)**
- **`update --status`:** a background job that cannot be read is `job.state: "unreadable"`, with a `reason`, and the
  rest is read all the same; the app shows the reason. Over MCP, `status: true` neither carries the update notice nor
  starts the server's own check. `--status --no-verify` is a usage error, as `--status --approval` is. **(lead's call,
  after review)**
- **Smaller things.** Only the latest-started read of the approvals, the update status or the events service is kept,
  so a slow poll cannot put back a revoked approval. A rollback with nothing to go back to (`ok`, exit 69) shows what
  the CLI said. Ending every standing approval shows core's `partial` notes. Base UI writes no `<style>` element
  (`CSPProvider disableStyleElements`), and the scrollbar rule it would have written is in the app's stylesheet.
  Playwright never reuses a server already on its port. **(lead's call, after review)**
- **Laya, the local judge, on the Events screen,** when the events service's phase E2 ships it. This replaces D13's
  Judges screen for Laya, which approved in the app.
  - **Its state is shown read-only:** the events service's `idle | installing | downloading | verifying | ready |
    failed | unavailable`, the bytes verified of the total, and its stable reason codes, as plain text. A new call in
    the allow-list, `eventsJudgeModelStatus`, reads them: `judge model status`, through `<data>/launch/events-daemon`.
  - **Enable opens the terminal** with `judge kind enable laya`, through the same launcher. The service's preview and
    its approval happen there; the app never approves. (From 0.37.0, on a Mac, the app turns Laya on itself: DA18
    part 2.)
  - **Disable applies at once,** through another new allow-listed call, `eventsJudgeKindDisable` (`judge kind
    disable laya`): it is a tightening.
  - Removing the model files stays in the CLI and MCP.
  - **No model, runtime, worker or Laya artifact ever enters the app's bundle,** and the bundle check refuses one.

  E2's plan, Task 11, builds this. **(lead's call, 2026-10-19)**

### DA17. Nothing in Terminal on a Mac (2026-11-16)

The screens rework (`2026-11-16-screens-rework-design.md` §9, the owner: "the point of the app is to not do them through
the terminal, but to do them here") adds these paths. Where this list and DA5, DA14, DA16 or §4 differ, this list is the
later word. Windows and Linux keep every Terminal path until their builds are signed (DA8).

- **Sign-ins in the app.** This takes "Sign-ins in the app" out of §4 and replaces DA5's Run in Terminal for them.
  - **Gmail and Slack** sign in through their two-step `--start` / `--finish`. The app runs the start, opens the link
    and runs the finish itself. The token goes to the channel and never through the app.
  - **Access that widens** goes through the approval the app prepared, as any change does (DA16): Gmail asking for
    more, or Slack's `send` mode.
  - **Claude and Codex** sign in in the background (`ai_sign_in`, the app's 33rd command). The app runs the same words
    as Sign in… in Terminal, with no terminal and no stdin, for at most 20 minutes. It stops on Stop. Sign in… in
    Terminal stays for a sign-in that asks a question there. After the security review of 2026-11-16 (M1, L1):
    - **Never the app's child.** `/bin/sh` starts the program in the background and waits for it, so its parent is
      `sh`. Core's origin check (`desktopAppOrigin`) asks about the parent of the process that carries
      `--app-approval`, so neither the program nor anything it runs can approve as the app. A test pins that the
      program's parent is `sh` and not the app.
    - **Found only where nobody else can put a program.** A `PATH` folder or a candidate is passed over when it is
      relative, temporary (`/tmp`, `/var/tmp`, `/var/folders`, `$TMPDIR`), not the person's or root's, or writable by
      group or others. The program found, with every link followed, and its folder must pass DA16's owner and mode rule
      for a launcher, with root also trusted, as a program under `/usr/local/bin` may be root's. Otherwise it is
      refused with `APP_UNSAFE_LAUNCHER`.
    - **Stop names the run** by an id the window makes, so a Stop that comes before the run starts is kept, and nothing
      runs. `sh` and the program share a process group of their own: Stop, the 20 minutes and quitting the app
      (`RunEvent::Exit`) each end the whole group.
  - **On a Mac only.** Off macOS, Rust refuses `ai_sign_in`, `signInStart` and `signInFinish`, and opens no sign-in
    page.
- **Open link takes two sign-in pages**, beside DA16's three hosts, and only for a sign-in the app runs:
  `https://accounts.google.com/o/oauth2/v2/auth?` and `https://slack.com/oauth/v2/authorize?`.
  - **Only the link the app's own sign-in printed** (security review M2). Rust records the `authUrl` a `signInStart`
    or a `slackModeSet` returns through `cli`. Open link opens a sign-in page only when the URL equals one it recorded,
    takes it once, and forgets it after ten minutes, a sign-in flow's life. A page the window names on its own never
    opens.
  - **Its shape.** The query is `name=value` pairs, each name one its page writes and each once: Google's
    `client_id`, `redirect_uri`, `response_type`, `scope`, `state`, `code_challenge`, `code_challenge_method`,
    `access_type`, `prompt`, `login_hint` and `hd`; Slack's `client_id`, `scope`, `user_scope`, `redirect_uri`,
    `state`, `code_challenge`, `code_challenge_method` and `team`. A name with `%`, `.` or `[` in it is refused, so
    nothing passes as a second `redirect_uri`. That one address must be the channel's own listener on this Mac:
    Gmail's at `http://127.0.0.1:<port>/`, Slack's at `http://localhost:<port>/slack/callback`. A fragment is
    refused. Every other host and path stays refused.
- **Changes approved in the app** (`--app-approval`, the rule DA10 and DA16 set for core) now include:
  - in the channels: Disconnect, an account's send and change policy, and Slack's mode;
  - in core: the update level, the background job and a rollback, and how long activity is kept;
  - in core, from the screens rework's follow-ups: an account in no workspace moved into one (`workspace move`, §4a of
    the screens rework design), on the J2 card beside Not in a workspace's list.

  Keeping activity for less time, and every other tightening, applies at once. Every call that carries the app's
  approval is given 300 seconds at least (security review L6), since core's origin check can take two minutes on a
  busy Mac.
- **A webhook target added in the app** has a plain URL only, and no field that is a secret, a token, a password or a
  key. An address whose path is its secret is refused as a plain URL, here and in the event service, which names
  `target url set` (security review L3): Slack's incoming webhooks, Discord's, Microsoft Teams', Zapier's, IFTTT's and
  Telegram's bot API.
- **A local model pulled in the app** (`judge local-pull`) is one of Ollama's library: a name whose first part, before
  a `/`, has a `.` or a `:` or is `localhost` names a registry, and is refused here and in the event service (security
  review L4).
- **Doctor's fixes as actions.** This replaces DA14's "future work". A check carries `actions` the app can make as
  its own calls: update, the background job, and a sign-in started again. A fix that needs a terminal, a restart or
  another program's settings stays text with Copy.
- **Not here:**
  - sending again a delivery the event service gave up on;
  - a webhook target's signing secret or secret address;
  - approving a send or a download, standing approvals, and binding a lane.

  These change rules elsewhere (§8 of the screens rework) and come with their own review. *(Each is in the app on a
  Mac from 0.37.0: DA18.)*

### DA18. On a Mac, in the app: what a rule kept at Terminal (2026-11-16)

The screens rework (`2026-11-16-screens-rework-design.md` §8, the owner's call 6) moves what a rule kept at a terminal
into the app, on a Mac, each keeping its protection: the act still needs the person. It comes in two parts: approvals an
agent prepared (part 1), and four of the event service's acts (part 2). Where this and DA5, DA10, DA11, DA16, DA17 or §4
differ, this is the later word. Windows and Linux keep the terminal for every one of them until their builds are signed
(DA8): Approve in Terminal, or Do it in Terminal.

#### 1. Approvals an agent prepared

Each is proven by the app's attested origin and macOS's own authentication of the device's owner.

**Amended after the security review of phase 7a (MED-1, 2026-11-16).** As first built, the window received each code and
the person typed it back there. That made the window the only proof the person was there: any script in it — the owner's
live install is a `tauri dev` window served by Vite with hot reload from a worktree, so an agent that edits a `.tsx` file
runs script in a window that passes codesign — could approve any waiting approval with the code it was handed, and a
desktop-control agent could read the code off the screen and type it. It also reversed 0.33.0's rule
(`rule_editor::without_challenges`: nothing but the CLI, at the person's press, answers one). Now the person's presence is
proven by macOS, not by the window: **the code never leaves Rust**, and Rust answers with it only after
LocalAuthentication has confirmed the device's owner. The steps below are the amended ones.

- **What:** a send an agent prepared (Gmail; Slack's post, reply, reaction, edit, deletion and files; Resend), a
  download's question (where a stranger's files are saved, Gmail and Slack), a change an agent prepared, and a standing
  approval. Each was approved at a terminal by typing its code. In the app the person presses Approve, and macOS asks
  for the device's owner — Touch ID, a paired watch, or the login password where there is none; for a question they also
  choose the place there.
- **Two steps, each the same `approve` the terminal runs**, through the approver's own launcher — the channel's for a
  send, core's for the rest (`app_approvals.rs`):
  1. `approve <id> --app-show` reads the approval back (DA11's note), renders the terminal's preview inside the
     untrusted-content envelope, and issues the code, as the terminal does. Its answer carries the record's digest and
     what the approval is about (its recipients or conversation, its one line, a question's files, and a Slack act's
     conversation by the name Slack gives it, `where`, from Slack's own read — each enveloped).
     **Rust keeps the code, the digest, the approver and the words macOS will show (`SHOWN`)**; the window gets only the
     preview, the kind and a question's places (`app_approvals::for_window`, tested as `without_challenges` is).
  2. The window's answer is the id alone, and for a question the place picked. Rust asks macOS for the device's owner
     (`OwnerCheck`, `LAContext evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reply:`, through objc2 and
     block2 with the LocalAuthentication framework linked), with words it builds from its own record and never from the
     window: "approve sending to jo@example.com", "approve a Slack message or reaction in “#general”" (or "in a
     Slack conversation" when Slack gave the app no name: never its id), "approve the
     change: …", "approve the standing approval: …", "approve saving plan.pdf on this Mac". An agent or a sender chose
     those names, so each is taken out of its envelope, stripped of control, format, private-use and unassigned
     characters, line separators and blank fillers, kept to one line and 60 characters, and the whole to 160. On a
     cancel, a failure or no way to ask, nothing is answered and the card says so in one line. Only on macOS's yes does
     Rust run `approve <id> --app-answer <digest>`, with the code it kept — or the place — on stdin as one small JSON
     object, never in argv. It approves through the terminal's own function (`finishApproval`, `finishSendApproval`,
     `finishChangeApproval`, the standing flow, `answerDownloadInForm`), recorded `approvedVia: 'app'`, its audit line
     `approvedBy: desktop-app`, surface `app`. Every check the terminal makes is made again: the draft or message read
     again, the rules as they are now, three wrong codes void it.
  3. The CLI checks who called before it reads stdin (security review LOW-1): an agent's shell is refused and audited
     whatever it put there, and a stdin left open never holds a refusal up.
- **What proves the person:** the attested app (below) and macOS's authentication of the device's owner. The window
  never holds the code, so neither a script in it (a dev or compromised window) nor a desktop-control agent reading the
  screen can answer one; an agent would have to pass Touch ID or type the login password into macOS's own prompt.
- **Nothing the window says is believed about what is approved.** Rust records, from each show's answer, the id, the
  approver, core's digest and the code (`SHOWN`); an answer runs only for an id this app showed, and is taken once
  approved or once core says it can no longer be (a cancelled prompt or a wrong code keeps it). Core voids an approval
  answered with a digest that is not its record's. The record's digest binds what the preview showed to what is
  approved.
- **Who may:** only a process the app started, on macOS, by its running code (`desktopAppOrigin`, as `--app-approval`
  is checked: DA10's notes, DA16, DA17). Both steps are refused, before anything is read, under an agent's marker and
  inside an MCP server's process, and where nothing attests the app (Windows, Linux: `ORIGIN_UNATTESTED`, with the
  terminal's `approve` named); each refusal is audited (`approval.app`). Rust refuses both calls off a Mac. No MCP tool
  reaches either step: approving in the app is a person's act, as at a terminal. A speed bump against agents, not a
  boundary against code running as the person, as the terminal's check is.
- **Approving sends nothing.** The agent waiting on it (`approval wait`) sends it, as after a terminal's approval; only
  `send.execute` calls Gmail's send endpoints and only `executeSend` Resend's. A change is applied by the agent's own
  call again with the approval; a standing approval is in force once approved (its use accepts `approvedVia: 'app'`,
  S8); a question's answer saves where it says when the download is made again with its id.
- **A Slack app's client secret and a Resend key typed in the app.** The app takes either in a bare password input,
  outside Base UI's Field, whose validation would keep the value in React state (security review LOW-2), and never in
  its own state (`SecretField`); it empties the input as it hands the secret on, and Rust gives it to the channel on
  stdin, as `provider_key_set` gives a provider's key (DA10's note): Slack's `workspace add|reauth … --with-client-secret
  --secret-stdin`, Resend's `account add <name> --key-stdin`, never argv, a variable, a log or a file. The channel reads
  stdin only in a process the app started (`secretFromApp`, the same origin check), and refuses, before it reads
  anything, an agent's marker, an MCP server's process and an unattested origin, naming the terminal command instead;
  each read and refusal is audited without a byte of the secret. Adding a Resend account stays a change: it takes the
  app's approval (`--app-approval`) as any other the app prepares. This replaces DA5's "The app never handles a secret"
  for these two.
  - **Rust's calls.** `channel_secret_call` (the app's thirty-eighth command, shaped like `linear_key_call`) runs only
    Resend's `resendAccountAdd` — `account add <name> --key-stdin [--mode] [--send] [--domain] [--app-approval]` — and
    a Slack `signInStart` with `clientSecret`, which adds `--with-client-secret --secret-stdin` beside its `clientId`
    (adding only, with its port) and `port`; the secret is a checked argument of its own, on stdin, overwritten when
    it goes; `cli` refuses both. Every word is checked in Rust: a Client ID is digits, a dot, digits; a port 1024
    to 65535; a domain lowercase labels. On a Mac only. A change either comes back with is recorded and approved as
    `cli` records one, and a sign-in's link as `cli` records one.
  - **Add an account** takes Resend's key where its board draws it (`add-account.html`, Resend · its key): a
    `SecretField` and Check key; the add comes back waiting, and its approve card has Approve alone. *(Follow-up,
    2026-11-16, the owner's decision: the key is asked once.)* Rust keeps the key in memory (`provider_keys::HeldKeys`),
    bound to the approval the add came back with and to that very call, only until that approval is answered —
    whatever the answer came to — the app revokes it (`revoke_preview`), or ten minutes pass (a timer purges it then),
    whichever is first, and then overwrites it; at most four at once, the oldest dropped first. Approve answers with no
    secret (`null`), and Rust hands the one it holds to `--app-approval`'s run on stdin, once. An answer for another
    change, or with nothing held, takes nothing and runs nothing, and the card asks for the key again. The key is never
    written to a file, a setting or a log, never in argv, never in a result to the window, and its `Debug` shows none of
    it. The board draws no client secret, so no screen takes one yet.
- **A channel installed from Add an account (2026-11-17, board `add-account.html`, `#kind-missing` to `#resend-after`).**
  On a Mac with a 0.37.0 core, step 1 offers every account channel, and one whose launcher is not here says Not on this
  Mac. Choosing it prepares core's `channel install <channel>` (parity design §3.1, Channel install), whose preview comes
  back with the release verified; the approve card's Approve and install is a change the app prepared, answered with
  `--app-approval` as every such change is, and, because it fetches code and puts a program on the Mac, Rust first asks
  macOS for the device's owner (`app_approvals::guard`, the same `OwnerCheck`), with words it builds from the closed
  channel alone: "install Resend on this Mac". Declined, or with no way to ask, nothing runs. Rust's call is
  `channelInstall` (`channel_install.rs`): the channel one of three closed words, answered only for the approval the app
  prepared for that channel, once. The installation is read again after it, and the channel's usual steps follow. Off a
  Mac, and before 0.37.0, only the channels here are offered, as before.
  *(After its security review, 2026-11-17: the same prompt now comes before every change the app prepared that puts code
  on the Mac or lets it start — a server added to an app (`mcpInstallApproved`: "add Agent Comms to Claude Code"), an
  update, and a change to how updates come (`update*Approved`) — each worded from the call's closed words alone; and macOS
  is asked only once Rust has found the app's own record of that approval for that very change
  (`terminal::Prepared::holds`), so an approval the app did not prepare is refused with no prompt. Declined, the record is
  kept and the card can approve it again.)*
- **A change to how agents sign (2026-11-17, How agents sign's rows, label design L9; boards `settings.html#inline-macos`,
  `workspace-settings.html#acc-agents-approve`).** Every label change the app prepared and the person approves in the app
  — a part's switch, an account's own name, word or icon, a part or an account back to the defaults, the defaults' word,
  name and icon, the name once, an exception, and a Slack workspace's style (`labelStyleApproved`) — is answered the same
  way: only for the approval `Prepared` holds for that very change, and only once macOS has confirmed the device's owner,
  with words Rust builds from the call's closed values alone (`label::label_reason`), each change in its own words, so a
  script in the window cannot have one change approved in another's: "stop showing the agent word for acme/gmail",
  "sign as "Jo Ops" for acme/gmail", "put acme/gmail's label back to the defaults", "turn off the agent word on every
  account" — a name and an account each cleaned and cut to the prompt's fact limit (after the security review, 17 Nov).
  Its approve step opens under the row it came from; Cancel and ✕ revoke it, and nothing applies.
- **Default and Custom (2026-11-18, the owner: "Show only the top, and add 'custom' for an account via a button").** How
  agents sign shows Default first, the main setting: the tag's three rows and one preview of the default tag, with its
  meaning behind ⓘ. Below it, Custom lists only the accounts with a tag of their own (core's `custom`), with their count
  and Add custom, a menu of the other accounts by workspace. It starts empty, with one line and Add custom. Choosing an
  account calls `labelCustom` (core `label custom <account>`), which applies at once and takes no approval, and opens it
  beside the list. A custom account's panel has its rows, Posts, Goes as you, its preview and Remove custom
  (`labelReset`, approved where it loosens). An account's Agents part says Uses the default with Make custom, or shows its
  rows and Remove custom.
- **Not here:** making a standing approval in the app (no board draws its form yet); a screen for an own Slack app's
  client secret, which no board draws. Binding a lane, a target's or a subscriber's secrets, Laya's enablement and Try
  again are part 2. **(the owner's call 6, 2026-11-16; lead's call on the shape)**

#### 2. The event service's four acts

Four acts a rule kept at a terminal move into the app on a Mac. Each keeps its protection — the act still needs the
person, now proven by the app's attested origin (core's `desktopAppOrigin`, which the events CLI runs to check with
`codesign` that the Agent Comms app started it, as judge setup and `--app-approval` already do) and macOS's
authentication of the device's owner, as for part 1. The app offers Do it in Terminal off a Mac, and wherever the CLI
refuses the app as unattested.

**Amended after the security review of phase 7b (H1, M2, 2026-11-16).** As first built, the window was the only proof
of the person: the owner's live install is a signed `tauri dev` window that hot-reloads code from a worktree an agent
could edit, so script in it passes the origin check, and a name typed in the window proved nothing a script could not
type. Now each act is its own command — `event_secret`, `lane_bind`, `laya_setup` and `delivery_resend`, never a `cli`
call, which refuses all three of the latter whatever their shape (`app_approvals::guard`) — and Rust asks macOS for the
device's owner (`OwnerCheck`, the same `DEVICE_OWNER` as part 1) before anything runs. The words macOS shows are built in
Rust from the call's checked arguments alone (`app_approvals::act_reason`, `EventSecret::reason`), stripped and capped
as part 1's are, and never name an id: "create an access token for an event subscriber" (or "replace the access token
…"), "create a signing secret for an event subscriber" (or a webhook target; "replace the signing secret …"), "set an
event subscriber's secret address" (or a webhook target's), "bind the lane <lane> to an agent session" (the lane's name
has passed its grammar), "send a webhook delivery again", "turn on Laya on this Mac". Declined, or with no way to ask,
nothing runs and the screen says so in one line (`APP_NOT_CONFIRMED`, `APP_OWNER_UNAVAILABLE`); while macOS asks, it
says that. Off a Mac nothing changes: the calls run as before and the event service refuses the app as unattested.

- **A subscriber's or target's secret.** A live subscriber's token, a webhook subscriber's or target's signing secret
  (made or made again) and a webhook's secret address go through `event_secret`, the app's thirty-fourth command, never
  `cli`. A generated value is copied once and never shown in the window (after the security review of phase 7b, H1 and
  L7): Rust takes it out of the CLI's answer, puts it on the Mac's pasteboard marked `org.nspasteboard.ConcealedType`
  so clipboard managers skip it, clears the pasteboard 60 seconds later only if its change count says it still holds
  that value, and overwrites its own copy (`pasteboard`, behind a trait a test fakes). The window gets the receipt —
  what was made, for which subscriber or target — and "Copied: paste it within a minute."; no app state, log, setting,
  file, tray or screen keeps the value, and Rotate makes a new one if it is lost. A secret address is typed into a
  password field React never holds, read once, handed to the CLI on stdin, and overwritten in Rust when the call ends.
  A hosted judge's key and the secret store's migration stay the terminal's (events design D2's note of 2026-11-16).
- **Binding a lane.** Sessions' approve card has Bind, and the person types nothing: after macOS's yes, `lane_bind`
  runs `lane bind <lane> --window <id>` with the lane's name on stdin from Rust's own checked argument, so the CLI's
  check that the name it reads is the lane's stays as it was (routing design B1's note).
- **Laya.** Turn on, after macOS's yes, runs `judge setup laya` (`laya_setup`), judge setup's path: the event service
  approves Laya's enablement as the person's act on the origin the CLI declares once it has checked the app (events
  design D2's note). The window's Laya
  calls are four: status, disable, this, and `judge kind enable laya` at the terminal; E2's static rule and the daemon's
  desktop contract say so.
- **Try again on a delivery that gave up.** A failed webhook delivery's Try again, after macOS's yes, runs `delivery
  resend` (`delivery_resend`), one more try now, once per delivery, which the event service takes only on a person's
  origin (events design D7's note); a second is refused, and the page says Already sent again (M4).
- **Who checks what, plainly** (after the security review of phase 7b, M3). The app checks the device's owner: Rust
  runs nothing until macOS says yes. The CLI checks the app's origin: it refuses an agent's marker and an MCP server's
  process, and off a terminal runs `desktopAppOrigin`, which asks `codesign` about the process that started it. The
  event service trusts the CLI's check: the origin is a label the control client declares in its hello
  (`person-setup:desktop-app`), compared as a string, and lane bind's wire checks none. So an agent that can read the
  event service's control token, or edit a launcher, runs as the person and is outside this boundary, as SECURITY.md
  already says of code running as the person: it can claim the label itself. No tool does any of the four, and a
  `cli` call never reaches one. Each is given `APP_APPROVAL_TIMEOUT` (300 seconds), as the origin check can take two
  minutes on a busy Mac.
- **Where they are.** The secrets sheet (`EventSecretSheet`) opens from the workspace's Event subscribers part: a
  subscriber's Secrets tab has one row, a live subscriber's access token or a webhook's signing secret, with Create…
  and Rotate… (`subscribers list` does not say whether one is set); its ⋯ has Change its address… for a webhook, into
  the version after its newest; and + Add's journey opens its token or signing secret once its subscription is
  approved. Laya's sheet (`LayaEnableSheet`) opens from Laya's row in This Mac's AI accounts, as Turn on on a Mac with
  the events service's 0.37.0; elsewhere the row keeps E2's Turn on in Terminal, whose frozen mutants and contract
  tests stand as they were.

### DA19. Open its folder: a folder a read gave, revealed in Finder (2026-11-16)

The screens rework's follow-ups (boards `activity.html`, Open its folder in a session's ⋯; `projects.html`, a project's
folders) reveal a folder in Finder. **(lead's call on the shape)**

- **Only a folder a read gave.** `links::RevealFolders` records, from each result `cli` returns, the folders four reads
  give: `activitySessions` and `activityShow` (a session's `folder`, the full path core recorded, not the `~` form the page
  shows) and `eventsProjectsList` and `eventsProjectShow` (each `folders[].folder`), as `SessionLinks` keeps a session's
  link: for 30 minutes, at most 256 at once, the oldest dropped first, each read giving them again. A path the window types,
  or one no read gave, is refused, and nothing opens.
- **Its shape, and the disk as it is now.** An absolute path of at most 1,024 characters, no control character, no `.` or
  `..` step and no empty one; there, and a folder, as `fs::metadata` says at the press (a file, or one gone since, is
  refused).
- **How.** The app's fortieth command, `reveal_folder`, runs `/usr/bin/open -R <folder>` from Rust: no shell, the folder its
  own argument, the child's environment the allow-list every child of the app gets (DA16). Not the opener plugin, whose
  capabilities stay as DA7 and DA16 set them.
- **On a Mac only.** Elsewhere Rust refuses it, and the window offers it nowhere.

