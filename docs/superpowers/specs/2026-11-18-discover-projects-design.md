# Discover projects (design, 2026-11-18)

**Status:** approved by the owner 2026-11-19, being built; §7 added by the owner's second round the same day. Board: `docs/prototypes/2026-11-16-screens/projects-discover.html`
(states `#ready`, `#scanning`, `#suggestions`, `#details`, `#workspace`, `#info`, `#stopped`, `#adding`, `#done`,
`#nothing`, `#error`). Screen text follows `2026-11-13-screen-text-design.md`: the meaning is in the ⓘ overlay only.

## 1. Why

The owner asked (2026-11-18): "When I'm going to projects, can I not have 'Discover projects' as a function that
actually goes through past messages that were handled or stuff like that?" Activity already shows folders that are in
no project, with Make it a project… on each one. Discover projects puts all of them on one list in Projects and adds
the ticked ones with one button.

## 2. What it reads: the activity record only, content-free

Discover reads the agent sessions in the days the record holds (`<state>/activity/*.jsonl` and its day index). That is
30 days by default, set by the retention setting, so "Last 30 days" is what the record keeps, not a separate choice.
From each line it takes only these fields: the session's folder, key and client; the account's id and alias; the
channel; the kind and outcome; item ids, used for counting and never returned; and, for a Slack read, the
conversation's name. It never reads `subject`, `from`, `query`, `recipients` or any text.

- **A suggestion is a folder.** A folder is left out when it is null, when `sharedFolder()` is true for it (`/`, the
  home folder or a folder above it, system trees; the home folder itself is listed since §7.4), when it is inside a temporary tree, or when it is one of Agent
  Comms' own folders. Temporary trees are `/tmp/*`, `/private/tmp/*`, `/var/folders/*`, `/private/var/folders/*` and
  `os.tmpdir()`. This rule is new: `sharedFolder` covers `/tmp` itself but not what is inside it. Only sessions with an
  MCP client count. A command someone typed alone and the event service's own session do not.
- **The evidence on a row** is: the number of agent sessions; the messages read, meaning distinct message ids of `ok`
  read lines on Gmail and Slack, counted the way `search fill` counts them (`fillReads` in `search/fill.ts`); and the
  last session's `lastSeen`. **Behind the evidence:** for each account, its alias with Read N and Wrote N (`ok` write lines). For
  Slack, the conversation names it read, kept in the untrusted envelope like every conversation name; direct messages
  are counted, not named. Also Ran in, from client names (`appWords`), and the folders the row folded together.
- **Not in the record, so not drawn:** Linear. Agents reach Linear through Linear's own MCP server, and Agent Comms
  records none of those calls. Message text, subjects and senders are in the record but are never read.

## 3. The read it needs

- **Core:** `activityFolders` in `packages/core/src/operations/activity.ts`, run as `agentcomms activity folders
  [--since 30d] [--until <iso>]`. It is read-only, writes nothing and makes one pass over the days asked. For each
  folder it answers: `folder`, `folderShown`, `sessions`, `firstSeen`, `lastSeen`, `clients[]`, and `accounts[]` (`id`,
  `alias`, `channel`, `tenant`, `messagesRead`, `wrote`). It also answers `conversations[]` (enveloped) and how many
  folders each rule left out.
- **Parity:** a `capabilities.json` row `core.activity.folders` with `cli: "activity folders"`, `mcp: null`,
  `status: "exception"` and `operation: "activityFolders"`. **There is no MCP tool, on purpose.** The brief asked for
  one, but rule S3 of the activity design forbids it: a tool that listed every folder with its accounts and channels
  would hand one project's clients to another project's agent. This is the same reason `activity sessions`,
  `project scan` and `projects list` are exceptions (taking T7, workflows §8.1). Like `activity transcript`
  (`refuseTranscriptToAgents`), it refuses inside an MCP server's process and under an agent's marker. `pnpm
  verify:parity` checks the row.
- **Joining with projects, in the app.** Core cannot see projects, because the event service keeps them. For each new
  folder the app makes the same two reads Add a project makes today:
  - `project scan` rooted at the folder gives its repository and whether it is a checkout or a worktree. Worktrees and
    subfolders fold into their checkout, matched by repository.
  - `project folder` gives its state. `in-project`, `not-placed`, `moved` and `other-workspace` drop the row, and so
    does `not-allowed`, which covers home, `/`, system and Agent Comms folders. `outside-roots` keeps the row, marked
    Not allowed with Allow…. `checkout`, `inside-checkout` and `plain` make a suggestion.
  - A folder that is gone from the disk drops.
- **Progress and Stop.** The app reads a few days per call, newest first (`--since`/`--until`), so the bar shows
  "N of 30 days" and Stop takes effect between calls, the way Fill runs in batches. The app also needs one new
  allow-listed CLI call, `activityFolders`, added to `ipc.ts` and the Rust `Call` list beside `activitySessions`.
- **What each row proposes:**
  - **Workspace:** whichever workspace has the most of the folder's lines, by `tenantOfAccountId`. A tie, or no
    workspace, gives the workspace the person is in.
  - **Name:** the repository's name, else the folder's last part. Its id comes from `projectIdOf`. If that id is
    taken, the row says what Add a project says ("Another project has this id.").
  - **Ticks:** nothing is ticked at first.

## 4. What adding does

Today adding a project is **not an approved change**. `project add` is the person's own act: it is refused to an agent
session, the event service's MCP server, an agent's shell and, on macOS, any process the app did not start. It applies
at once, with no approval id and no macOS prompt (`events-daemon/src/runtime/projects.ts`, `projectControl`). So
**Add N projects** runs Add a project's own `project add` once for each ticked row, in order, in the workspace chosen.
The document is the one `projectDocument` builds: name, id, repository, one folder (the checkout or the plain folder,
whose worktrees are found from its worktree root as Activity finds them), an empty profile and empty hints. This needs
no batch operation and no new approval. Each add is checked as it is today: on disk, against the roots, for unsafe
git config, and against other workspaces. If one is refused, Done shows it on its row and the others are still
added. Stop ends after the add in hand. Allow… is Add a project's own allow step. If recording is off, Discover shows
an empty state with Settings in place of a scan. That state is not drawn.

## 5. Decided by the owner (2026-11-19)

1. **Slack channels a folder read:** Add leaves Routing empty, as Add a project does.
2. **Skipped folders:** nothing is kept. A folder left unticked is suggested again on every Discover.
3. **Folders outside the allowed folders:** listed, marked Not allowed, with Allow…, as drawn.

## 6. Batches and counts

The app reads the record in windows of a few days, newest first, so it can show "N of 30 days" and stop between calls.
Each call counts messages read as distinct ids within its own window, and the app adds the windows up. A message read
in two windows is counted twice. That is accepted: the count is evidence for a suggestion, not a measurement anyone
acts on.

## 7. Allowing folders, and the home folder (owner, 2026-11-19, second round)

The owner, testing Discover: a folder outside the allowed folders could not be ticked and offered no way in, because
Claude Stream sets the allowed folders on that Mac; and the session that handles a client's requests runs in the home
folder, which §2 left out. Decided: allow from the row and in bulk, through Claude Stream when it sets the folders; and
the home folder can be a project, holding every folder under it that no other project holds ("everything not in another
project", owner's pick over "this folder only"), for grouping only (§7.4, after the security review).

### 7.1 Rows and the bar

- Every row says its folder and its repository, or "A folder", as now.
- A folder outside the allowed folders shows a **warning triangle** button in place of the Not allowed mark, named
  "Allow <folder>". The row can be ticked. Pressing the triangle allows that one folder (§7.2); once it is allowed the
  row is ticked.
- Select all ticks every row, outside ones too. With rows ticked, the bar shows **Allow N folders** while any ticked row
  is outside, and **Add N projects** counting the ticked rows that are allowed (disabled at 0). Allow first, then Add.

### 7.2 Who allows

- **Agent Comms sets the folders** (the person's list in Agent Sessions): Allow adds each folder to that list
  (`integration allow-folder`, one confirm in the app naming every folder), as Allow… does today.
- **Claude Stream sets the folders:** Agent Comms opens the link Claude Stream's relay advertises (§7.3) with the
  folders. Claude Stream asks in its own Mac dialog and restarts its relay once. Agent Comms then watches the allowed
  folders for up to 2 minutes (§7.3), and enables the rows now inside; the rest stay outside, with no error. Agent Comms never writes Claude Stream's settings, and the yes is Claude Stream's dialog, never Agent Comms'.
- **A relay that advertises no link** (a Claude Stream from before §7.3): the triangle opens the ⓘ that says where to add
  the folder (Hosts › This Mac › Settings › Working folders), and Allow N folders is not offered.

### 7.3 The link (Claude Stream)

- Each Claude Stream app registers its own scheme: Pilot `claude-stream-pilot`, Dev `claude-stream-dev`. Its relay
  advertises its own app's link on `GET /v1/workspace`, to a control token only, as `addWorkingFoldersLink`
  (`claude-stream-pilot://working-folders/add`). A relay its app did not start advertises none.
- **A single-use ticket** (security review, finding 4): `POST /v1/workspace/add-folders-ticket`, control token only,
  answers `{link, ticket, expiresAt}` (two minutes, used once). The link is `<link>?ticket=<t>&folder=<absolute path>&…`,
  at most 20 folders. Claude Stream's app has its own relay consume the ticket; a link with no valid ticket is dropped
  without a dialog, so a web page or another app cannot raise one.
- Claude Stream takes nothing else in the link on trust. Each folder is resolved to its real path. It drops, and names in
  the dialog, any folder that is not a directory, is `/`, is the home folder or holds it, is a system folder or
  `~/Library`, is or holds a protected path or one of Claude Stream's own folders, is already inside a working folder, or
  has control, format or bidi characters in its path. The rest are asked in one Mac dialog, each real path on its own
  line, with **Cancel as the default button** ("Add and Restart Relay" / "Cancel", warning level when runs would be
  interrupted). On yes they are written as Save writes them and the relay is restarted once; Cancel writes nothing. One
  dialog at a time: a link that arrives while one is open is dropped.
- Agent Comms: the person-only `integration folders-ticket agent-sessions` asks for a ticket; `integration show
  agent-sessions` says `relay.addFoldersLink` (null unless it equals one of the two links exactly). The app's Rust side
  accepts a link only when it equals one of the two exactly, percent-encodes every value, sends only folders its last
  `project folder` read answered `outside-roots` for, and opens the link with that Claude Stream app by its bundle id,
  never with whatever else claims the scheme. While waiting it reads `integration show agent-sessions` every 2 seconds,
  and each waiting folder again only when the allowed folders change.

### 7.4 The home folder as a project: grouping only (owner, 2026-11-19)

- Discover lists the home folder: `sharedFolder()` no longer covers it for this read. `/`, folders above the home,
  system trees, temporary trees and Agent Comms' own folders stay left out; Agent Comms' own now include
  `~/Downloads/agentcomms`, `~/.claude` and `~/.codex`.
- A project may have the home folder as its folder, **for grouping only** (the owner's pick, after the security review
  found that nothing confines a session working in the home: it could read Agent Comms' records, Claude Stream's relay
  key and every workspace's session records). It holds every folder under the home that nothing nearer holds, for
  Discover, Active work, Activity and routing's which-project. No session is ever started in, or delivered to, the home
  folder or a folder that holds one of Agent Comms' own; a workflow that names one is refused. Since nothing runs there,
  the home folder itself needs no allowed folder, and is never sent to Claude Stream.
- **The nearest holder wins**, and the holders are every project's folders, its worktree root (named, or the default
  `<checkout>-wt`) and the worktrees its runs made or kept. The home project never holds Agent Comms' own folders, the
  relay's home, `~/.claude` or `~/.codex`.
- **The wall's exemption is narrow:** the wall ignores one entry only, the project folder that is the home's real path,
  and only when it holds the path being checked. Any folder that equals or holds another workspace's project folder,
  worktree root or run-made worktree still stops, whichever project holds it. Only the home folder may hold another
  workspace's project; any other folder that does is still refused.

### 7.5 Not built: allowing the whole home

Allowing the home folder as a working folder, so that workflows could drive a session there, was weighed and declined by
the owner (2026-11-19). A relay root at the home folder, or any folder holding it, still means the relay's roots are not
used (security review of 0.33.0, finding 4), compared by real path.

### 7.6 Names

A row with a repository is named from it, as now. A folder with no repository may show its newest session's title, when
Claude Code has one core can find (the session's own transcript, found as `activity transcript` finds it, through a
take whose folder is the row's folder by real path; only its last `custom-title`, else `summary`, record in the tail
read), enveloped as untrusted, since a title can carry a message's words. The name field is filled from it cleaned
(letters, digits, space and `-_.`, at most 40 characters), else from the folder's name; the home folder falls back to
"Home". Bulk Add uses the repository or folder name unless the person edited the name. This is the one place Discover
reads a transcript, and only that record; it stays refused to agents, as the whole read is.
