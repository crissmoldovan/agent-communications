# Every screen reworked — design

Status: the owner's decisions of 2026-11-16 are in; this spec is for the owner's go before anything is built.
Prototype: `docs/prototypes/2026-11-16-screens/` (plan `index.html`, 27 boards). Evidence: the four screen audits,
the Terminal inventory and the board rules, kept in the agent's notes (`backups/notes/screen-audit-2026-11-16/`:
`a-today-conversations.md`, `b-automations.md`, `c-agents.md`, `d-workspace-this-mac.md`, `terminal-inventory.md`,
`DECISIONS.md`). Where this spec and an earlier one differ, this is the later word for the screens it names; the rules it
relaxes are listed in §8 and each changes in the same branch as the code.

## 1. Why

The owner, 2026-11-16: "can you prototype other screens that may need changing so we can commit to something very
detailed … do a comprehensive go-through of every single screen". Four reviews at the owner's window (1200×780, dark
and light) found the same problems on most screens: configuration inside daily screens, the same thing in two or three
homes, stacked cards where a list beside its detail belongs, controls over several rows, set-ups that dump a form,
explanation lines, raw ids, and about 30 places that send the person to Terminal. The owner then asked for an Active
work page, settings as a second sidebar, info popovers, nothing done in Terminal, and set a hard rule: no left highlight
on a rounded container.

## 2. The owner's decisions (2026-11-16)

- **Navigation.** Workspace leaves the sidebar for a cog beside the switcher; its settings are a second sidebar beside
  the main one. Judges leaves the sidebar. Queue folds into Active work as "Waiting for you". Your agents becomes a
  Settings part; Updates and Doctor become Settings parts (Updates, Health). Event subscribers move into the
  workspace's settings.
- **Active work** is new: what is in progress or done, by time; the whole journey; the session's own live activity in a
  contained area with Open session, kept with its last status once done. Messages stays the record of every
  conversation (its story is the same journey, with "Open in Active work"); Activity stays the per-session log, linked
  both ways.
- **Nothing through Terminal.** On macOS everything is done in the app, including what a security rule keeps at
  Terminal today (§8). Windows and Linux keep Terminal as the fallback until those builds are signed. Claude's and
  Codex's sign-in run in the background through the browser; no terminal pane.
- **Info popovers** on terms (Judging, Describe it, Analyse, Lane, …).
- **Hard rule:** never a left highlight on a rounded container (AGENTS.md; `no-left-highlight.test.ts`).

## 3. Rules every screen follows

Normative; the boards draw them. Codes match the plan.

- **S1** Workspace settings: the cog beside the switcher (a dot while something is left to set up) opens the
  workspace's settings as a screen with its own rail beside the main sidebar: Set up · Accounts · Linear · AI · Profile
  · Event subscribers. A part that is itself a list beside its detail splits the content to the rail's right; the rail
  never folds (F1). With All workspaces chosen, the cog opens Workspaces.
- **S2** One home for each thing: per-account settings (what agents may do, exceptions, approved in advance, Taking, how
  messages look) only on the account; choosing what an AI job runs on only in the workspace's AI journeys; keys and
  sign-ins only in AI accounts; This Mac never filtered by the workspace switcher.
- **F1** The stable frame (the owner, 2026-11-18, replacing S1's folded rail): main sidebar | the area's own
  sub-navigation (Settings, a workspace's settings, All workspaces) | content. The sub-navigation never folds into a
  menu, never goes and never moves when a part needs a list; a part that needs a list and its detail splits the content
  column. A part's tab switch sits at the right of the part's heading on every tab, and switching changes nothing to its
  left. One control per level of navigation: never a menu and a rail for the same choice. The main sidebar never folds
  by itself, only when the person folds it, and their choice is kept as it was ("the leftmost panel collapses
  automatically… That should not happen"). Where room is short the list and the detail narrow, to 240 px and 360 px, and
  the rail to 180 px; the window's least width is the sidebar with its names (224 px), the rail, the list and the detail
  at those least widths, with their seams: 1016 px (`MIN_WINDOW_PX`, `window.rs`). A sidebar the person widened past
  that shows a list and its detail one at a time beside the rail.
- **S3** The sidebar fits 780 px; "New" clears once a screen is opened; a long workspace name stays on one line.
- **L1** A list beside its detail wherever a list opens items. **L2** One-row list header: title at the list's top;
  fixed 28 px controls that never shrink; one menu combining where and show, labelled by its choice; other filters
  behind a filter icon. **L3** Detail header: title (≤ 2 lines) with actions on its row (primary, then ⋯); one quiet
  meta line with the state as a dot and a word; at most four tabs; no heading repeating the tab. **L4** Calm rows (no
  chips, no explanation lines; Active work's rows carry one preview line). **L5** Details are plain sections, not boxed
  cards; a question that waits on the person is the only card; **L5a** a session's live activity is the one contained
  area. **L6** One empty state per page with the action that starts things; one error state with Try again; skeletons
  shaped like the rows. **L7** A run, a review or an older version opens in the editor's frame at a readable zoom.
- **I1** A term gets an ⓘ popover (2–3 plain sentences: what, what it runs on, an example), never a line on the page.
- **J1** Every set-up is a journey: step N of M, done steps ticked above with Change, only unanswered questions, keys and
  sign-ins handled in place, ending where the thing now lives. **J2** One approve card: "Approve: what changes", Now →
  After or "Agents could then" in plain lines, the exact text folded, Cancel · Approve. **J3** Nothing sends the person
  to Terminal on macOS.
- **H1** No coloured stripe, thick left border or inset left stripe on a rounded container.
- **W1** No raw ids on screen (names; ids in ⋯ → Copy id). **W2** No explanation lines, glossaries or history (the
  screen-text design, `2026-11-13-screen-text-design.md`, still applies). **W3** One word per thing. **W4** Counts agree
  everywhere.

## 4. Navigation

- Sidebar: **Today** Overview · Active work · Approvals; **Conversations** Messages · People; **Automations** Workflows ·
  Deliveries; **Agents** Projects · Tools for agents · Activity; **This Mac** AI accounts · Settings. Switcher + cog at
  the top; the fold toggle lower on the seam.
- Workspace settings (cog): Set up · Accounts · Linear · AI · Profile · Event subscribers. Workspaces (cog in All):
  the workspaces, Add workspace…, accounts in no workspace with Move to….
- Settings: General · Appearance · Your agents · Updates · Health · Event service · Search · Integrations · Folders.
  No Taking part (it lives on the account).
- Removed screens keep their deep links: `workspace` → the cog; `queue` → Active work, Waiting for you; `judges` → the
  workspace's AI part; `agent` → Settings → Your agents; `updates` / `doctor` → Settings → Updates / Health; `accounts` →
  the cog → Accounts.

## 4a. Move to…: an account in no workspace (2026-11-16, follow-up)

Workspaces' Not in a workspace lists each account no workspace holds, with Move to… and the workspaces as its menu
(board `workspaces.html`). What core calls in no workspace: an account whose name has no organisation word and that no
stamp places (a version-1 plain name nobody stamped, `isPlaced` in `core/tenants.ts`). Every check still reads it as
`personal`'s, by default, until it is placed; `workspaces list` marks it `unplaced`, and the app lists it here as well as
under Personal's accounts. Every other account stays where it is (workspaces design WS3), and is offered no Move to….
*(2026-11-28: no longer; see below.)*

- **Core:** `agentcomms workspace move <account> <word>` and `comms_tenant_move`, one operation (`tenantMoveChange`), one
  `capabilities.json` row. It writes the account's `tenant` stamp. A workspace that is not there, `all`, an account that is
  not there and one already placed are refused, before and at the claim, which plans again from the file as it is then.
- **Approval (parity design §3.1):** a change approved first, every time, under the account's change policy: a loosening
  (the workspace's workflows, projects and agents may then use it) that also can't be taken back (once placed, it stays).
  Into `personal`, where nothing widens, it is approved because it can't be taken back. In the app on a Mac it is the
  app-prepared change path: Move to… prepares it, the J2 card shows "Approve: put <account> in <workspace>" with core's
  preview folded, and Approve runs `workspace move … --app-approval <id>`; elsewhere Approve in Terminal. Nothing takes an
  account out of a workspace, so there is no tightening of it.
- **Audit:** `tenant.move`, `<account> → <word>`, with the surface.

**2026-11-28: an account already in a workspace** (the owner's answers on board `move-account.html`; workspaces design
WS3, WS23). The rule above that every other account stays where it is no longer holds:

- **Where:** the account's page, ⋯ → Move to…, above Disconnect…. Not in a workspace keeps its own Move to… as above.
- **The sheet,** as the project move's (`MoveProjectSheet`): Move it to, the workspaces other than its own; Name, `acme/slack-2
  → globex/slack`, with its ⓘ; Goes with it (its settings, its sign-in, its messages); These workflows stop, every active
  workflow that watches it (`workflowsOnAccount`), each with "It watches this account."; Keep it in <workspace> · Move
  it, and stop N workflows (or Move it, with "No workflow uses it, so nothing stops."). What would stop could not be
  read: it says so, nothing has changed, and Move it is off.
- **Then the approve card** (J2): Approve: move <account> to <workspace>; Workspace Now → After, Name, Stops N workflows,
  and core's preview under Exact change. Approve answers it in the app (`--app-approval`), and macOS asks it's you; else
  Terminal.
- **Done:** the switcher moves to the new workspace and opens the account there, with one line: "<account> is now in
  <workspace>. a, b and c stopped."
- **Refused:** an account on an organisation's app (`ORGANISATION_APP`) shows one line in the sheet and stays; a
  workspace removed meanwhile, "Nothing was moved: no workspace called “globex”"; an older core, "Nothing was moved: a
  mailbox or account stays in its workspace".
- **Core:** the same `workspace move` and `comms_tenant_move` (`tenantMoveChange`). A placed account is no longer
  refused. In the same write it is stamped with the new word and renamed to it; a stamp it can't read, the workspace it
  is in already, and an organisation's app are refused. The preview's effects say what goes with it and name every
  workflow that stops, and are bound: a workflow switched on in between voids the approval, and the move is prepared
  again. At the claim the workflows are stopped with the event service's `workflow disable`, through its launcher, and
  then the file is written; if what stops can't be read or stopped, nothing is moved. The result says the new name and
  what stopped.
- **Its class:** approved first, every time: the new workspace's workflows, projects and agents may use it, and those it
  stops are approved again. An account in no workspace moved into one is placed for good, as nothing takes an account out
  of every workspace, so into `personal` too it is approved first. Moving an account in no workspace into another
  workspace stops its workflows the same way.
- **Audit:** `tenant.move`, `<account> → <word>`, then `as <new name>` and the count stopped when there are.

## 5. Shared parts to build first

One each, used everywhere (boards show them): the list header with the combined where·show menu; the detail header;
the journey shell (sheet/dialog with steps, ticks, Change); the approve card (J2); the info popover (I1); the page empty
and error states; the session area (L5a); a menu-button for sort and filters. The current `ListDetail`, `ScreenParts`,
`RailMenu` and `DetailHeader` are the starting points; the stop-gap one-row headers (af8a2603) are replaced.

## 6. Screens

Each row's board is the visual spec; priorities from the plan. "Reads" names what is new.

| Screen | Change | Reads |
|---|---|---|
| Sidebar, switcher, cog | §4; cog with dot; long names one line | — |
| Workspace settings | S1; Set up checklist (account → sign-ins → Judging → Linear, optional); Accounts list beside the account (About · Agents · Taking · Look); Linear (connect journey, "Not using Linear"); AI (rows + journeys); Profile; Event subscribers (list beside the subscriber, add journey, secrets in the app) | — |
| AI journeys | Judging, Describe it, Analyse as journeys; a missing key typed in place; Ollama not answering; "Stop using here" lists what stops; ⓘ on each | — |
| Workspaces, Add workspace | file or empty; a word derived from the name; from a file, what it brings — Google sign-in, Slack apps, Linear, Updates, a row for each it sets — before it is added | `org add`'s prepare gives `profile.brings` with its pending change (core's `bringsOf`): facts, no secret and no id, each string the file's own made safe, drawn as text from outside (follow-up, 2026-11-16) |
| Add an account | journey: kind → sign in (waits by itself) → done with defaults | Gmail/Slack `--start`/`--finish` (§9) |
| Overview | tiles open their lists (Approvals, Waiting for you, Messages waiting); set-up strip; "Needs a look" only when wrong | — |
| **Active work** (new; Queue folds in) | In progress · Waiting for you · Completed · All, by time; the journey; Queue's actions on waiting items; the session area | session list and live activity, transcripts (§10) |
| Approvals | list beside the approval; J2; plain words, names; Recent says which send | — |
| Messages | combined menu; one empty state; the story as plain lines, status once; "Open in Active work" | — |
| Ask about past messages | a mode of the list header, one row; short result rows; Fill in the empty state | — |
| People | Slack names, not ids; person page = header + "What they asked"; same-person as a question card; story's back names the person | Slack display names |
| Workflows, run, designer, Describe it, tests/suggestions, review | the boards; "Review and switch on…" on the page; run/review/old version in the editor frame; properties in words; Describe it only this workspace's accounts | — |
| Deliveries | one-row header; dry-run log as a Show choice; actions that fit each state; plain sections | — |
| Projects | a problem with its fix; Overview · Routing; Add as a journey; a row's last-active time ("2 d") | a project's last activity is its newest session — Claude Stream's, or one core's activity log saw in its folders — from the existing `activity sessions` read, now over 30 days (the log's default keeping) instead of one; Working now keeps the last day; nothing new stored (follow-up, 2026-11-16) |
| Tools for agents | one-row top; Overview · Parts with ⋯; Add in four steps with your projects as "where" | — |
| Activity | rows titled by project; links to project and connection; From outside once | — |
| AI accounts | list beside the account; Add (sign in or key) as a journey; Ollama with one action | — |
| Settings | the parts in §4; Your agents (how agents sign, Name, Word, Sessions with lanes); Updates (app + tools, level, pause, background job, roll back); Health (Doctor); Event service On/Paused/Off; Search across all workspaces | — |
| First run | install shown as progress in the app; then the first workspace | — |

## 6a. How agents sign: the name only once, and an icon

The owner, 2026-11-16: in an account's Look, when Slack posts as the person ("as you, tagged"), Slack shows their name
and the label repeats it — "I should be able to toggle on/off if my name is repeated"; and "apart from choosing a word:
I should be able to choose an icon, as an emoji, like a robot emoji … so we can know that's the agent."

Today the label is `<name> (<word>)` (`core/src/agent-label.ts` `labelPhrase`, L1), the word one of
`AGENT_LABEL_WORDS`, set in Your agents; a Slack account posts as the app or as the person, labelled (`SLACK_STYLES`).

- **Icon.** The label may carry one emoji, chosen beside the word in Settings → Your agents ("Icon: 🤖 · Change…",
  a picker of common emoji plus "None"). It is one emoji (a single pictographic grapheme, no text, no skin-tone-less
  rules beyond that), stored in `agentLabel.icon`, and leads the label: `🤖 Jo Example (agent)`. It counts toward each
  platform's limit, as the phrase does today; a name that would no longer fit is refused, not cut.
- **The name once.** Where the platform already shows the person's name beside the message (Slack, posting as the
  person), an account's Look offers "Repeat my name" (on by default, as today). Off, the label is the icon and the word
  only: `🤖 (agent)`. Stored per account as `agentLabel.repeatName[<accountId>] = false`. Mail keeps the name in the From
  line whatever the switch (it is the only place a recipient sees it), so the switch is offered on Slack accounts only.
- **Approving.** Changing the icon or the switch is a label change like the word: prepared, shown in the approve card
  with Now → After in each account's real look, approved in the app (0.34's label approval), applied at once when it
  only adds (an icon added, the name repeated again).
- **Parity.** `agentcomms label` gains `--icon <emoji|none>` and `--repeat-name on|off --account <account>`;
  `comms_label` the same fields; `capabilities.json` rows unchanged in operation, extended in arguments.
- **Where it shows.** Settings → Your agents → How agents sign (Name · Word · Icon), each account's preview using the
  icon; the account's Look tab (Slack) with the "Repeat my name" switch and its live preview.

## 7. Bugs fixed first (no design needed)

New workflow/Duplicate name hint cut mid-sentence; a workflow not switched on can't be switched on from its page;
Deliveries' dry-run chip names another workspace's workflow, Failed has no Try again, Stop trying on failed ones;
Describe it offers other workspaces' accounts; Your agents contradicts an account's look; Settings → Taking and Search's
accounts follow the switcher; the account's Taking tab can be blank; Slack names as raw ids; three Queue counts; Lanes
"No lanes yet" in one workspace; a long workspace name spills; Updates shows a version with no way to install it.

## 8. Approvals and secrets in the app (security)

The owner's call 6: on macOS, approve in the app what a rule keeps at Terminal today. Each kind keeps its protection —
the act still needs the person, now proven by the app's attested origin (`desktop-origin.ts`, codesign) and, for every
kind below, macOS's authentication of the device's owner (desktop design DA18, as amended after phase 7a's and phase
7b's security reviews: the window never holds an approval's code, and is never the proof of the person) — and gets one
security review before it lands.

| Kind | Today | In the app |
|---|---|---|
| A send or download an agent prepared | approved at a terminal (approvals.ts:1567-1572) | the preview read back (DA11), shown in full; Approve, then macOS's device-owner prompt (Touch ID or the login password), with words Rust builds; Rust answers with the code it kept — the window never has it — or the place picked; `via: 'app'` accepted for sends |
| A change an agent prepared | "the webview cannot have the app approve" (connections.rs:167-170) | attested approve of an agent-prepared change by id, the preview read back, then macOS's device-owner prompt; Rust answers only an approval it showed, with the code it kept, never trusting the webview's id alone |
| Standing approvals | made only at a terminal; use needs `approvedVia: 'terminal'` (S8, standing-use.ts:156) | approved in the app after macOS's device-owner prompt, Rust answering with its code (making one in the app waits for a board); use accepts `approvedVia: 'app'` from the attested app |
| Subscriber/target token, secret, secret address | shown once at a TTY (D2, W29) | after macOS's device-owner prompt, with words Rust builds: copied once by Rust to the pasteboard, concealed, cleared after a minute, and never shown in the window or kept in state or logs; the address typed into a password field → stdin |
| Binding a lane | only a person at an interactive terminal (B1) | attested origin + macOS's device-owner prompt; Rust hands the CLI the lane's checked name on stdin, nothing typed |
| Try again on a delivery that gave up | none: a dead letter could only be dropped (D7) | attested origin + macOS's device-owner prompt, `delivery resend` once |
| Slack own-app client secret, Resend key | typed at the terminal | the `provider_key_set` stdin pattern (`--secret-stdin`, `--key-stdin`, read only from the attested app); a bare password input kept out of React state; `--app-approval` in the channel |
| Laya enable | terminal | the judge-setup attested path, after macOS's device-owner prompt |

Rules that change, each in the same branch as its code: desktop design DA5, DA10, DA11, DA16 and its out-of-scope list;
0.34's off-Mac and standing lines; rules-that-act §… (off-Mac); workflows W29 and line 1520; event design D2; standing
approvals S8; routing B1; the Gmail design's terminal approval; SECURITY.md lines 29–32 and 95. Windows and Linux keep
every Terminal path until their builds are signed (DA8).

## 9. Nothing in Terminal — the new in-app paths

Already possible (use what exists): every change already approved in the app on a Mac; drop "Use Terminal…" duplicates;
fix the out-of-date "approve in the terminal" words. New paths, no rule against them: run the installer from the app
(first run: core's `install`, which puts the tools here, registers nothing and so asks no yes, then `mcp install` for
Claude Code approved on the card; desktop design DA4); Doctor's fixes as actions (structured fixes); Updates' level,
background job and roll back with `--app-approval`; Gmail and Slack sign-in through their two-step `--start`/`--finish`
(the app opens the browser and finishes by itself; Google's sign-in host joins the allowed links); Disconnect and an
account's send/change policy and mode with `--app-approval` in the channel CLIs; taking things away off-Mac applies at
once; activity retention from the app; `ollama pull` from the service; adding a webhook target. Claude's and Codex's
sign-in run in the background (`claude auth login`, `codex login` open the browser): "Finish signing in in your
browser", then ticked; Terminal only if one needs typing (not verified — test before relying on it).

## 10. Active work's reads

From what exists: the event service's messages, runs and deliveries; core's takes, activity and approvals. New, each on
screen only (never stored) and reviewed once for security:
- the agent sessions and their live activity from Claude Stream's relay (`/v1/sessions`, a session's snapshot and event
  stream; today read only inside workflow steps, `relay-client.ts`);
- a Claude Code session's transcript from its local file (`~/.claude/projects/<folder>/<session>.jsonl`), matched by the
  session id core already records;
- a Codex session's transcript (`~/.codex/sessions/…/rollout-…jsonl`), which needs Codex's session id recorded in
  activity first;
- Open session: hand off to Claude Stream's app for relay sessions (its link format to check), or the session's own
  app.

As built (phase 8, 2026-11-16), each read the person's alone — refused inside an MCP server's process, in an agent's
shell, and (for the event service's) from an origin not the person's — with no MCP tool, every text sanitised and
enveloped, nothing stored:
- `agent-events sessions list`, `session show <sess_id>`, `session events <sess_id>`: the relay's sessions (state,
  folder, own session id; title enveloped), a snapshot, and the latest turn's last lines — read in a journal window
  before the turn's end, at most 14 pages, 40 lines, cut texts, under the control frame. The app matches the work's
  session by the Claude Code session id its take recorded (`nativeSession`).
- `agentcomms activity transcript <key>`: the tail of `~/.claude/projects/<folder>/<session>.jsonl` (the take's
  session id and folder) or of Codex's `~/.codex/sessions/<day>/rollout-<time>-<conversation>.jsonl` (the
  `codexThread` activity now records from `CODEX_THREAD_ID`): the path derived, never given; no link below the agent's
  own folder; O_NOFOLLOW, a regular file of this user's, inside by its real path; 256 KiB, then 2 MiB at most.
- Open session: Claude Code's `claude-cli://open?cwd=<folder>&q=%2Fresume%20<session>`, opened only as a transcript
  read gave it. Claude Stream's app declares no URL type and Codex has no link that opens a conversation: no Open
  session for those.
- Open its folder (follow-up, 2026-11-16): Activity's session ⋯ and each of a project's folders reveal the folder in
  Finder, on a Mac. Rust's `reveal_folder` (desktop design DA19) reveals only a folder a read of the app gave, as it gave
  it, never a path the window types.

## 11. Order of work

Each phase is a build for the owner's live install, tested by the owner before the next; no release until the owner
confirms (standing rule).

1. **Bugs** (§7).
2. **Navigation and homes**: §4, the cog and workspace settings frame, Settings' new parts, deep links, S2 moves
   (Taking, exceptions, Search across workspaces).
3. **Shared parts** (§5) and the list screens on them: Messages, People, Ask, Approvals, Deliveries, Workflows' list.
4. **Active work** with today's data, Queue folded in, Overview's tiles.
5. **How agents sign** (§6a: icon, name once) and **workspace settings parts and journeys**: Accounts, AI journeys, Linear, Event subscribers, Add an account, AI
   accounts, Workspaces.
6. **Terminal-free paths** (§9).
7. **Approvals and secrets in the app** (§8), with the security review and the rule changes.
8. **Active work's session reads** (§10), with the security review.
9. **The remaining screens**: Projects, Tools for agents, Activity, the workflow run, designer, review, tests and
   suggestions, first run.

## 12a. The prototype as the reference

The boards stay in the repository (`docs/prototypes/2026-11-16-screens/`), and a Playwright setup beside them
(`reference/`) opens every board in every state at 1200×780 and keeps a reference image of each. Each phase compares
its screens with the references of the boards it builds (side by side in the look harness), and the owner's test of a
phase uses the same states.

## 12. Checks

Per phase: the app suite, lint and types; the root and package suites a change touches; `no-left-highlight.test.ts`;
the screen at 1200×780 dark and light through the look harness (port ≠ 4318, Claude Stream's relay default); a test per
rule that can be pinned (W4 counts, S2 homes, L2 one row). Security-edged phases (7, 8) get one review each.

## 13. Not in this spec

Renaming or removing a workspace (the app can't today; needs core); the info sheets' wording; Windows and Linux
signing; a Codex session id in activity beyond what §10 needs.
