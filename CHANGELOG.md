# Changelog

All notable changes to this project are recorded here, newest first. Every package in this repository is released
together under one version.

## Unreleased

**What.** Session Board's app can answer your approvals. On macOS, an approval only you may give was accepted from a terminal or
from the signed Agent Comms app; it is now also accepted from the signed Session Board app
(`com.crissmoldovan.session-board`, the same Apple team). Session Board can then run Agent Comms with no Terminal: your yes
is given in a Session Board window.

**Why.** Session Board builds Agent Comms into its board (its accounts, rules and inbound messages) and opens no Terminal.
It needs a place where only you can approve, and its own signed app is that place.

**Impact.** Nothing changes for Agent Comms' own app or for a terminal.
- **What Session Board's app may do:** show you an approval and answer it with its code — a send (Gmail, Slack, Resend), a
  change, a standing approval — and approve a workflow, or the event service's switching on, for the preview it showed.
- **What it may not:** anything else that asks for the Agent Comms app. No secret, token or key; no `--app-approval`; no
  setting up of judges, AI accounts, Linear, projects, lanes or agent sessions; no backup restored; nothing that is kept from
  agents; and it can show where a download may go, but only Agent Comms' app or a terminal answers it. A command added later
  refuses it until it says otherwise, and a test holds the whole list.
- **The record says which app:** an approval given in an app has `approvedBy` — `desktop-app`, `desktop-app (test build)`
  or `session-board` — beside `approvedVia: app`, and so does its line in the audit log. Slack now writes that line too
  (`slack.approve`). Approvals from before read as they did, and 0.38.0 reads the new ones.
- **Refusals say which apps may,** and when it was Session Board's app that asked, that it may only answer approvals.
- **What this check is not:** a boundary against programs running as you. One can start the command and then turn into either
  signed app, or skip the command and write Agent Comms' files. It stops an agent's ordinary shell, and that is all it is
  for; and it cannot see whether the app showed you the preview or asked macOS for you (SECURITY.md). That was so before,
  with one app; now it is so with two.
- Only Session Board's signed release counts: its Dev app and any build not signed by the team are refused, as any other
  program is. A refusal that ends with neither app costs one more `codesign` check.

## 0.38.0

**What.** Workspaces you can see. Each organisation is now a workspace: a switcher at the top of the sidebar shows one or
all of them, and Accounts, Messages, the Queue, Approvals, People, Workflows, Deliveries and Activity follow it. A
Workspace page shows what belongs to each, and All workspaces rolls them up. Accounts now sit under their workspace, and
Add an account asks which one first. At a terminal, `agentcomms workspaces list` and `agentcomms workspace show` read
them, and over MCP `comms_tenants_list` and `comms_tenant_show`.

**Why.** An account's name already says which organisation it belongs to, but only the name knew. The design is
`docs/superpowers/specs/2026-11-06-workspaces-design.md`.

**Impact.** Nothing stops, and no account changes.
- **Migrations:** seven event service migrations run on their own the first time the new service starts:
  - 35: a workflow's test cases;
  - 36: a record of each workflow you remove;
  - 37: key slots for Vercel AI Gateway and OpenAI;
  - 38: the decision-model judge kind;
  - 39: Linear connections, each with a key slot;
  - 40: a project's workspace, and projects that are any folder. Every project you have starts in `personal` until adoption
    places it;
  - 41: whose key each Linear connection holds.

  No stored workflow, target or subscriber document changes. They can't be undone: after that first start an older release
  refuses the database and names both versions, and nothing keeps a copy for you. If you may want to go back, copy the event
  database before updating.
- **The app offers to move you over, once:** it lists each account and the workspace its name says, and writes a mark on
  each only if you say yes. `agentcomms workspace adopt --dry-run` shows the same list at a terminal.
- **The move-over sheet** shows each workspace as a card with its accounts by address, asks about your Linear key with a
  Decide later choice, keeps its explanation behind the info button, and ends on a Done view that says what was placed.
- **An account can move to another workspace.** On its page, ⋯ → Move to…, or `agentcomms workspace move <account>
  <word>` (`comms_tenant_move`). You approve it first; in the app on a Mac, macOS asks it's you.
  - Its sign-in and settings go with it, so nothing is signed in again.
  - Its name for agents takes the new workspace's word: `acme/slack-2` becomes `globex/slack`, or the next free number.
    The old name tells agents the new one.
  - Every workflow that watches it stops, and you approve it again in the new workspace. The move lists them first. If
    they can't be read or stopped, nothing moves.
  - An account signed in through an organisation's app stays where it is.
  - An account in no workspace keeps its Move to… under All workspaces → Not in a workspace. Moving it into a workspace
    stops its workflows the same way.
- **A rename still keeps an account in its workspace.** Renaming one to another organisation's word is refused: move it
  instead.
- **The switcher only looks.** It changes what the app shows, and nothing a workflow can reach.
- `agentcomms workspace add`, `remove` and `label` make, take and name a workspace. The word `all` is kept for the view of
  every workspace, and a workspace can't be called All workspaces. A workspace you named or gave a job can't be removed by an
  agent: only you can.
- **Accounts can be named by who they are.** `agentcomms account name <kind> <id> <label> [--identity <identity>]` gives an
  account a name for your own screens, kept with the identity it was given for, so an account connected again as someone
  else never inherits it; `--reset` takes it away and `account names` lists them. Its name for agents never changes, and
  naming is yours alone: no tool offers it, and an agent's shell is refused. The channels now say who each account is:
  Slack keeps your Slack name at connect (`you`, read again by `doctor`, with no new permission), Resend a full-access
  key's verified sending domains and `keyAccess`, and WhatsApp which app it reads (`app`, `mac` or `business`).
- **Wherever you choose a workspace,** a label that differs from its word shows the word beside it, as a label can say
  anything.
- **Inside one workspace the app says so.** "Nothing is waiting" says it of that workspace, with how many wait in others; a
  person's page keeps to it, and Search's From lists who is in it. A queue count read from a list that was cut shows `3+`.
- **While something is still being read, the app says so:** placeholder rows stand where its rows will go, and "nothing
  here" or a 0 shows only once the read has answered. Messages draws its list as soon as the messages are read, and fills
  in names, how far each got, who has it and its runs as those answer. A read that failed says it could not be read, never
  a 0 or "none".
- **Messages folds a workflow's empty dry runs into one quiet row:** messages that kept no sender or subject and only went
  to a dry run's log, from the same workflow and channel, are one line saying how many, where, which days and which
  workflow ("(off)" when it is switched off, "(removed)" when it is gone), opened on demand. They read Dry run only, not
  Not seen, and leave No agent has seen's count.
- **Add an account…** is on each workspace's page too, and **Disconnect…** on each mail and Slack account's row, on Accounts
  and the workspace's page. Disconnecting first lists the workflows that stop, then shows what it does, and you approve it in
  Terminal.
- **Add an account offers a channel that isn't on this Mac.** Gmail, Slack and Resend are always on its first step, and one
  that isn't here says Not on this Mac. Choosing it adds a step that installs it, at core's release with its release
  checked: you approve it in the app, macOS asks that it's you, and then the channel's usual steps follow. At a terminal it
  is `agentcomms channel install <channel>`, and over MCP `comms_channel_install`: a change approved first, which registers
  the channel with no app and is refused where it is installed already.
- `search people --json` gains `accounts`, the accounts a person's kept messages are in.
- **Search on this Mac keeps several accounts with one approval.** Switching an account on under From these accounts now
  only chooses it, and says it isn't kept yet. Keep them…, on the line under the list, asks once, in a dialog, for all of
  them; Cancel there, or closing it, takes the approval back. Taking an account out still applies at once, said on its own
  row, and the rest of the list stays usable meanwhile: it no longer greys out. At a terminal,
  `agentcomms search accounts add <account>…` takes one account or several, and its approval covers exactly that set, in
  any order. With one account it works as before. A core before 0.37 keeps one account per change.
- **Accounts are named by who they are.** In the app each account shows its email, or what the service says of it when it
  has none: a Slack workspace and your Slack name, a Resend sending domain, WhatsApp for Mac or Business, the email a Linear
  key belongs to, the email Claude is signed in as, how Codex is signed in. A click on the name opens its details: who it
  is signed in as, its name for agents, which never changes, and Rename…, kept for that identity only, with the way back to
  the email. Claude and Codex say Signed in on this Mac, and after Sign in… their row checks by itself until you're done.
- **Accounts connected before 0.37 fill in who they are on their next check,** with nothing to add again and no new
  permission. A Resend account keeps its verified sending domains from the list `agent-resend doctor` already reads, and
  a Slack workspace your Slack name from `agent-slack doctor`; both report what they did before, and `--offline` asks
  nothing. A Linear connection asks Linear whose key it holds from your own `agent-events linear list --teams`, which
  the app's Accounts and Linear pages read, at most once a day while Linear names nobody; an agent's list never asks.
  The app runs Slack's and Resend's doctors offline, so for now run those two once at a terminal.

**Profiles in the app.** Add workspace takes your organisation's profile, chosen from anywhere on this Mac or dragged into
a small drop area that opens for it, shows what it brings with its fingerprint to compare, and approves it in the app. Each
workspace's profile has a page: whether its file still matches, what is different if it doesn't, a repair, a newer file,
and removing it. Agent Comms now keeps a private copy of the file, without its secret, so nothing stops if the original
goes away.

- **`agentcomms org check <organisation>`**, and `comms_org_check`, say whether a profile's file, and each file beside it,
  still matches what you approved, or that one can't be read. They read the files again, and apply nothing.
- **A private copy:** `<config>/profiles/<word>.json`, owner-only, holding only what is known not to be secret: of an
  extension this release doesn't know, just its name. `org add` names it in its preview, and a profile you added before
  this release gets one on its next `org update`.
- **With the file gone or unreadable, an update reads the copy, reports, and changes nothing at once:** whatever differs
  waits for your yes. A copy that isn't the one approved here isn't used, nor one whose client isn't the one the row holds,
  and the page says to pick the file again.
- **`org add` makes the workspace,** labelled from the profile, or joins one of that word, and its preview says which, and
  that new mailboxes and Slack accounts there will sign in through this profile's apps. Accounts already there keep their
  own. The words `personal` and `all` can't be a profile's. `org remove` leaves the workspace.
- **A profile may suggest a Linear workspace** (the `suggests` extension). It draws a row and connects nothing, and a
  string in it that looks like a key, anywhere in it, refuses the profile.
- The app's file dialog adds one Rust dependency, `tauri-plugin-dialog`, which the page is granted nothing of.

**AI accounts in the app.** This Mac has a new page, AI accounts, which takes over from Settings → AI providers: your Claude
and Codex subscriptions, your keys and Ollama, and where each may be used. A workspace's page lists what is available there,
and lets you choose what Judging, Describe it and Analyse run on, from that.

- **Available in** says All workspaces, which covers ones you add later, or Only these. Ticking a workspace is your own act:
  nothing asks you to approve it again, and an agent has no way to do it. One with no key or sign-in says Set it up first,
  and a key you add starts enabled nowhere.
- **Taking one out shows what stops first.** The sheet lists the workflows, and then it applies at once. Remove key lists the
  same across every workspace, as it takes the account out of all of them.
- **A program that can't be asked says so.** Its row says Couldn't check, with Check again, rather than staying on Checking…
  or saying it needs setting up. It isn't asked again until you press that.
- **Your programs are asked less often.** Checking starts Claude and Codex, which can take a while on a busy Mac. AI accounts
  checks when it opens. A workspace's page shows what was last checked since you opened the app, and checks only if nothing
  has been, or when you press Check again. So if you sign in somewhere else, press Check again to see it.
- **Sign in… on Claude and Codex.** A subscription that isn't signed in has a Sign in… button. It opens Terminal with the
  program's own sign-in, `claude auth login` or `codex login`, found where the check looks for it; you sign in there, and the
  row offers Check again. The app runs neither and sees nothing of the sign-in. A program that isn't on your Mac says so.
  The sign-in clears `CODEX_HOME` (Codex) or `CLAUDE_CONFIG_DIR` (Claude) for itself, as the check never has them, so a
  setting in your shell no longer signs you in where Check again doesn't look. The test build refuses it, and says why on
  the row: it would sign in your real Claude or Codex, and the test build changes nothing of your real apps.
- **Describe it is held to one workspace.** It names the workspace on each turn, so a Mac with accounts in two workspaces gets
  a draft, not "say which". It offers what is enabled there, starts on what the workspace chose, and looks only in that
  workspace's accounts. New workflow asks which workspace in All.
- **Analyse says why it didn't run** when no AI account it can use is enabled in the workspace, with the way to enable one.
- **Judges' setup says** when a route's account isn't enabled in the workspace shown, as it says when there's no key. You can
  still set it up, as judge setup is for the whole Mac.
- **Judging on your own Claude or ChatGPT plan.** In a workspace's AI part, judging's Which account? now lists Claude and
  Codex beside the keys, signed in or with Sign in, and says one line when chosen ("Every message judged uses your
  Claude plan."). The event service runs the signed-in `claude` or `codex` for each judgement, with no tools, MCP servers
  or hooks, and reads back only the probability; anything else is a failed judgement. Each judgement counts against your
  plan; the judge budget is unchanged. Turning it on is an approval of its own: one given before for hosted decision
  models does not cover your plan. It runs only on the versions it was checked with, Claude Code 2.1.311 and Codex
  0.157.0, and says so otherwise. At a terminal: `agent-events judge setup decision-model --route subscription-claude`
  (or `subscription-codex`). A program in a folder others may write, by its mode or an access-control entry, is refused.
- **Codex installed by Homebrew runs without changing Homebrew's folders,** when you and root are the only members of
  their group (`admin`) on this Mac. With another admin account, judging, Analyse and Sign in… still refuse it, and Sign
  in… says why, with the `chmod g-w` that fixes it.
- **Analyse can run on your own Claude or ChatGPT plan too.** What should suggest changes? lists Claude and Codex first,
  then OpenRouter and Anthropic, and Suggestions' Run on offers your Local Claude and Local Codex accounts when they're
  signed in and allowed in the workspace. Each part is sent to the signed-in `claude` or `codex` exactly as a judgement
  is, with the same brief and data a key's model gets, and only while that account is enabled in the workspace. When one
  can't run or doesn't answer, Suggestions says so in a line, with Check the sign-in in AI accounts where that is the fix.
  Neither Analyse's nor Describe it's choice picks Claude or Codex for you any more: you pick them. At a terminal:
  `agent-events workflow analyse <id> --provider claude` (or `codex`).
- **A `claude` or `codex` left running by a crash is stopped.** Each run's process group is written down while it runs
  (`<state>/events/run-groups`, no prompt or answer in it). When the event service starts again after it, or the CLI
  running Describe it, was killed mid-run, it stops each group still running, but only one whose program is still the
  process that was written down: the same process id, started at the same moment, under its name. Anything else is left
  alone.
- **Adoption runs in two halves in the app:** core's, then the event service's, which enables each AI account where a
  workflow already uses it, fills in jobs, and offers what your workflows don't say. If the second half can't run, the first
  stands, and it says so.

**Linear in each workspace.** A workspace can have no Linear connection, one or several, each with its own key, and Linear
leaves Settings for a page of its own, reached from the workspace.

- **Add a connection:** paste a key, press Check key to see which Linear workspace it sees, tick the teams workflows may use,
  and save. Nothing is stored until you do.
- **One Linear workspace belongs to one workspace.** Connecting it again is refused, and says where it is, with Go to acme.
- **A workflow's Add an issue step** uses the only connection in its workspace, asks you to choose among several, and offers
  to connect one when there are none. A stored step that names none keeps working, by its team, until you change it.
- **A workflow's text says the connection** on a line of its own under the step: `connection lnc_…, in Linear workspace …`. They
  are the two ids the workflow already holds. A step that names none prints as it did.
- **Taking a team out or disconnecting lists the workflows that stop,** then applies at once.
- **A profile's suggestion draws a row and connects nothing.** A key that sees another Linear workspace than it suggests gets
  a warning, and you decide.
- **`agent-events linear list --teams`** also gives each connection's Linear id and URL key, for you and the app. The list
  over MCP doesn't change.
- **Which account each one is, for you alone.** A Linear connection now says whose key it holds, the email and name Linear
  gives for it, read in the same check as before with no new permission: `linear add --check`, `linear key` and `linear list
  --teams` say it. `agent-events ai list --check`, run by you at your terminal or in the app, says which account each
  subscription is signed in as: Claude's email, with its organisation and plan, and whether Codex uses a ChatGPT account or
  an API key. An agent's list and the MCP tools never carry either, and a subscription's account is never written down. A
  connection made before this says whose key it is from your next `linear list --teams`.
- Until the old slot goes in a later step, `provider key set linear` still works as it did.

**Safeguards at the hand-off and at send.** A session keeps access to everything, so these are about saying which workspace
the work is in, and asking you before a send crosses from one to another.

- **Every hand-off says its workspace.** A session's prompt says "This is about the workspace acme.", a lane's pointer says it
  too, and `events_lane_item` returns `workspace`. It is the workspace's word, never its label or anything a sender wrote, and
  no approved workflow needs approving again.
- **A send from another workspace asks you first.** When a session is working on a message of one workspace and prepares a send
  from an account of another, the preview's first line says so, and it needs your yes at your terminal, on Gmail, Slack and
  Resend: "This session is working on a message in acme. This would send from northwind/gmail, in northwind." The approval
  carries the flag `other-workspace`, and Approvals in the app leads with that line. When they match, not one byte changes.
- **Approvals in the app shows what that send says.** Its card has a What it says part, marked as from outside: the first 500
  characters of the message you can see, as its preview shows them, with invisible characters taken out first. Your terminal
  still shows the whole message before you approve. Only the app gets it: `agentcomms approvals list` gives it as
  `bodyExcerpt`, inside the untrusted-content envelope, only when the Agent Comms app itself started it (on a Mac, checked as
  the app's own approvals are), and `comms_approvals_list` and `comms_approval_wait` never do, since every agent can list
  approvals. Only a send that crosses workspaces keeps any of what it says, and only while it can still be sent: once it is
  revoked, expires or is sent, its record keeps none of it.
- **Approvals in the app says which session prepared that send.** Its card's first row, The session, shows that session's
  folder, such as `~/work/acme/site`, or "Not known" when Agent Comms can't tell which session it was or where it ran. It
  reaches the app the same way, and only the same way, as What it says: `agentcomms approvals list` gives it as
  `sessionFolder` only when the Agent Comms app itself started it, and no agent ever sees it.
- **What counts as working on a message:** taken, offered or handed. A hand-off lasts until the item is done or dismissed, or the
  take ends, and 24 hours at most. It refuses nobody.
- **What can't be known asks you too.** A record that can't be read, an agent caller that can't be told from the session a
  message of another workspace was handed to, and an account whose workspace nobody can name each go up to you, with a line that
  says which. A reply or a reaction on a record that can't be read stays refused with `TAKE_UNREADABLE`, and the doctor names the
  record.
- **A crossing that appears after the prepare** refuses the send at the claim, and the session prepares it again. A Slack standing
  approval doesn't cover a crossing: it is refused before any count is spent, and the agent stops and asks you.
- **Requiring a take stays a switch,** off by default, and each account's page now says what it gives.
- **To use it:** start new sessions, so they load the new Gmail, Slack and Resend servers.

**A workflow can only use what is in its own workspace.** A workflow's workspace is the one its trigger accounts are in. A
project, a target, a subscriber, a lane and a Linear connection each belong to one workspace, and an AI account is enabled in
some. A workflow that reaches outside its own is refused when you approve it, and stops if what it uses leaves its workspace.
A session you open yourself is not limited: it keeps access to everything.

- **Refused at approval, with the fix right there.** Review and approve… first asks the workflow's own check, and lists what
  reaches outside, step by step, with what fixes it: Enable OpenRouter in acme, or Use TypeSafe instead; Connect one here…;
  Create a project from this folder; and for a worktree whose Which project? step can choose a plain folder, Take scratch out
  of Which project? or Work in the project's folder instead. `agent-events workflow check` says the same at your terminal;
  over MCP it names only the kind and the step.
- **What stops, and how it comes back.** A workflow that runs and then reaches outside its workspace, because an AI account was
  taken out or a project moved, stops: a message that arrives meanwhile is let go, a run ends at its next step, and a delivery
  waiting to go out is cancelled. Nothing is retried, and nothing is revoked. Workflows says Stopped and why, with the fix where
  the app can make it (Enable it here), and once it is fixed it is "Back on. It picks up the next message." Until this Mac has
  moved over to workspaces, a workflow that only waits for that says Waiting: nothing goes out, and it starts again by itself.
- **A project is a GitHub repository or any folder.** Add a project asks which workspace it is in, and offers A folder on this
  Mac, chosen or typed, beside a repository found here. In a plain folder a workflow can't make a worktree, and a session there
  asks before acting. A project can't be `/`, a folder above your home folder, a system folder or one of Agent Comms' own,
  and can't hold or sit inside another workspace's project, your home folder aside (below). `project scan` still finds
  GitHub checkouts only.
- **Make the project on the spot.** A session step whose folder isn't in a project says so, and offers Create a project from
  this folder, or from the checkout it sits in, or Allow this folder when a session may not work there yet. The workflow's
  draft stays open behind it. A folder in another workspace's project, or one that can't be a project, says why and offers
  nothing to make.
- **Move a project:** its ⋯ menu lists the workflows in the old workspace that stop, then moves it at once, with its worktrees
  and hints. Workflows don't move: Copy to another workspace… makes a draft there, and says what it left out for you to fill in.
- **Projects** shows the workspace in view, or each one's under its name, says A folder where a repository would be, No longer
  allowed for a folder a session may no longer work in, and what is wrong with a folder that moved, is gone, or meets another
  workspace's project.
- **Discover projects…** in Projects lists the folders agent sessions worked in that are no project yet, one row per folder or
  repository with its worktrees folded in, each with the workspace and name it proposes. It reads the activity record a few days
  at a time, with Stop, and only folders, counts and account and Slack conversation names, never a message's text. Add N
  projects adds the ticked ones as Add a project does, with Routing empty; nothing is ticked at first, and nothing is kept about
  the folders left unticked. A folder outside the allowed ones is listed as Not allowed, with Allow….
- **Discover lists your home folder,** as `~`. `/`, folders above it, system and temporary folders, Agent Comms' own, the
  folder your downloads are saved to, and `~/.claude` (or `CLAUDE_CONFIG_DIR`) and `~/.codex` stay out.
- **`activity folders` gives each folder a `title`:** its newest Claude Code session's name, as outside text, or null.
- **Discover allows folders from the row and in bulk.** A folder outside the folders sessions may work in shows a warning
  triangle named Allow and the folder, and can be ticked; Select all ticks every row. With rows ticked, the bar shows Allow N
  folders while any of them is outside, and Add N projects counts only the ticked rows that are allowed. Allow asks once,
  naming every folder, then adds each to the folders sessions may work in and reads it again; only a folder that is now a
  checkout, a folder inside one or a plain folder is ticked.
- **A link that asks Claude Stream to add working folders is built, and unused while Claude Stream is off** (below):
  `integration folders-ticket agent-sessions` and the app's `open_working_folders_link` refuse or never run.
- **Discover lists your home folder,** named Home, for a project that groups what no other project holds; no workflow works
  there. It comes allowed, with no triangle, and is never allowed from Discover nor sent to Claude Stream. A folder with no
  repository, the home folder too, keeps its folder's name; its newest session's title is offered beside it and fills the
  name only when you press it, as a project's name reaches a judge's prompt as it is. A title is cleaned first: letters,
  digits, spaces and `-_.`, at most 40 characters, nothing invisible.
- **The nearest project wins in the app:** Activity, a project's Working now and Settings → Integrations put a folder in the
  project whose folder holds it nearest, its worktrees included where they go by default (`<checkout>-wt`), so a project at
  the home folder holds only what no other project does. Tools for agents still names a connection by a project only for that
  project's own folder.
- **Your home folder can be a project, for grouping only.** It holds every folder under it that no nearer project holds, never
  the folders no session works in (below), and it is the one folder that may hold another workspace's projects, whichever
  came first. No session is ever started in it or sent to it, so `project folder` and
  `project add` don't ask whether a session may work there, and a workflow's session target or step that names it is refused
  in plain words. It gives workflows nothing: a folder it holds that no nearer project does is as loose as before, and
  `project folder` answers what that folder is, with `heldBy: "home"`, so Discover and Add a project still offer it. The
  wall still stops a workflow at your home folder itself, or at any folder that is or holds another workspace's project,
  worktree root or a run's worktree.
- **Whose a folder is goes by the nearest project that holds it:** its folders, where its checkouts make worktrees, and the
  worktrees runs made of it, alike in `project folder`, the wall, `project uses` and adoption. A folder in your own checkout's
  worktree root now reads as that project's.
- **A root that confines nothing is read where it leads.** A relay root, or a folder you allow, that is `/`, your home folder,
  a folder that holds it, or a link to one of them is ignored (the relay's: then none of its roots is used, and
  `relay.rootsIgnored` says `too-wide`) or refused (yours).
- **Folders no session works in.** No session is started in, or sent to, your home folder itself, or a folder that is or
  holds one of Agent Comms' own, your Downloads folder (and the one you set, and Agent Comms' downloads folder), Claude's or
  Codex's folders (`~/.claude`, `~/.codex`, or where `CLAUDE_CONFIG_DIR` and `CODEX_HOME` say), or the relay's home: checked
  by the folder's words and its real path when a workflow is approved, and again where the session is started or sent to,
  whatever found it, a lane's window too. `lane bind` refuses a window working in your home folder itself, and a lane whose
  window works there gets nothing, even one bound before this release: its watch, wait and item reads are refused, the
  items it already had wait in your queue, and each new delivery ends, saying why. No file part is read from those
  folders, and no project's folder, worktree root, scan or folder you allow is one of them. A setting that names `/` or
  your home folder keeps nothing out, rather than every session.
- **Adding a target, a subscriber or a project says its workspace.** With several workspaces the event service refuses an add
  that says none, unless the target only writes to the dry-run log. In the app a workflow's new targets take its accounts'
  workspace, and a new subscriber asks which in All. One from before workspaces is refused until this Mac has moved over, in
  plain words.
- **Adoption's second half** places each project, target and subscriber by its name, else by the workflows that use it. What it
  can't place goes in Personal and is listed as Unplaced, and any workflow that crosses is listed, by name and step, and stops.
- **Settings → Integrations** lists the folders a session may work in, each "In acme" through its projects. One that holds
  several workspaces' folders is in none of its own, and a workflow still needs a project there.

**No Claude Stream, for now.** The event service no longer uses Claude Stream at all: it doesn't read its relay, its
token, its sessions or its Working folders. Work goes only to the sessions you run, through their lanes. Nothing in the
app or at a terminal turns Claude Stream back on in this release. The design is
`docs/superpowers/specs/2026-11-19-no-claude-stream-for-now-design.md`.

- **The folders a session may work in are your own list,** in Settings → Integrations → Agent sessions, or
  `agent-events integration set agent-sessions --allow-folder`. Claude Stream's Working folders no longer count.
  Adding a project, Discover's Allow and a workflow's checks all use your list, and `project folder` answers a folder
  outside it with `relayRoots: false`. The rules on that list stay: never `/`, your home folder or a folder holding it,
  and never a folder no session works in.
- **A lane hands its work to its session at once.** A delivery to a lane wakes the session bound to it through the
  lane, as 0.31.0 did, with no try through Claude Stream first, so it never waits, retries or fails over Claude Stream.
  A session working in your home folder is still handed nothing.
- **What only Claude Stream could do stops, once, saying why** (`CLAUDE_STREAM_OFF`):
  - a workflow with Start a session, Find a session, or a Wait for a session's turn to end or for it to be free is
    refused when you approve it or turn it on. One already on stops at that step, once, and Active work says why;
  - a workflow whose delivery finds its session by its folder, or by the session the flow found, is refused the same
    way; one that finds it by lane is not. A delivery like that already on its way isn't made, and a match that was
    waiting for a busy session when you update goes to its lane if it has one, and otherwise ends, once;
  - Describe it doesn't draft these steps, and hands work to a lane instead.
  Narrowing a workflow that is already on (fewer accounts, a lower cap) still applies at once.
- **`agent-events integration show agent-sessions` keeps its shape:** the relay is not found and not ready, its folders
  and link are null, its problem is `CLAUDE_STREAM_OFF`, and nothing waits. `sessions list` says the same problem, and a
  session's snapshot and events are refused with it. `integration folders-ticket` is refused too.
- **In the app,** the workflow editor no longer offers Find a session, Start a session, Deliver to a session, or a Wait
  for a session's turn or for a free one; a workflow that has one marks it Needs Claude Stream and can't be approved.
  Settings → Integrations → Agent sessions says Claude Stream: not used, beside the folders sessions may work in. A
  dead letter, a failed step or a run's session part says Claude Stream isn't used; a refused approval shows the event
  service's own words.
- **What you may want to change:** the folders Claude Stream allowed no longer count, so add the ones sessions work in
  to your own list (Discover's Allow, or `integration set agent-sessions --allow-folder`); a folder you had added only so
  a file part could be read from it now counts as one sessions may work in too. Workflows that send to lanes work as before. One that starts, finds or waits on a
  session does nothing useful now: change it to send to a lane, and approve it again.

**Native sessions, the event service's half (not switched on yet).** A workflow will start Claude Code itself, on this
Mac, on your own sign-in, in a fresh worktree of a project, with no Claude Stream
(`docs/superpowers/specs/2026-11-21-native-sessions-design.md`). This build has the parts behind it and the commands;
the screens are still to come, and nothing runs until you turn Start sessions on.
- **Off until you turn it on.** Start sessions is a new switch, off. Until it is on, no session starts.
- **Claude Code only, on 2.1.311 and 2.1.332 only.** Codex isn't offered yet. Any other Claude Code version is refused
  until it has been checked.
- **In the designer and the review.** The session steps are in the palette again. Start a session says where it works,
  that it runs Claude Code, which AI account it runs on, and what it may do: Plan only, Ask first or Edit files. Edit
  files without a worktree the run makes is marked, and the workflow can't be saved until it's fixed. Find a session
  can go on when the session it finds is one you run. Review and approve shows Claude Code in What leaves this Mac and
  what the session may do under The session it starts. If a version is refused, for example because this version of
  Claude Code isn't checked yet, the refusal and its fix show where Approve would be.
- **A fresh worktree every time.** Plan only and Ask first work in a worktree made from your project's last commit:
  committed files only, so nothing you keep beside the code, such as a `.env`, is there. Edit files works in the
  worktree the workflow makes.
- **No commands, no web, none of your setup.** A session can read, and in Ask first or Edit files write, files in its
  worktree. It runs no commands, reaches no web page, and gets none of your hooks, plugins, MCP servers or
  `~/.claude` instructions. It reads no instruction files at all, the project's own CLAUDE.md and AGENTS.md neither.
- **Every turn is checked.** If a file it must not change does change (CLAUDE.md, package.json, CI files and the
  like), or anything changes in Plan only or Ask first, the session stops and comes to you. The files each turn
  changed are listed.
- **Limits:** at most 6 turns an hour per workflow, 20 an hour on this Mac, 3 at once, 3 an hour from one sender,
  5 messages waiting for one session, and 20 minutes a turn.
- **A summary that looks like a password or key waits for you** before it's sent on, for example as a Linear comment.
  You release it or drop it. This works already.
- **Who steers it is kept, not who they are.** A session remembers a hashed form of the sender, never the sender. A
  Gmail sender counts as verified only when Google says DMARC passed.
- **Migration 45** adds the sessions' own records and the new switch and limits. As with the others, an older release
  then refuses the database.
- **Your commands.** `agent-events sessions started` lists the sessions Agent Comms started, and `session show <id>`
  shows one: its turns, the files the last one changed and what it wanted and was refused, its summary and the last
  lines of its conversation. `session stop <id>` stops a turn, `session summary release|drop <run> <step>` answers a
  held summary, and `integration set agent-sessions --start-sessions on|off` with `--turn-minutes` and the other limits
  sets the switch. Turning sessions on, raising a limit or releasing a summary is refused where nothing can tell it's
  you. `sessions list`, `session events` and `session show` of a `sess_…` id still read Claude Stream's sessions, and
  say it isn't used.
- **Handing a session over keeps its work.** `session hand-over <id>` gives you a session between turns: anything still
  waiting for it goes to Waiting for you, it gets no more work from Agent Comms, and it's noted as yours to work on in
  its workspace, so a send from it in another workspace asks you first. A session someone opened since its last turn
  counts as handed over too.
- **Find a session finds the one that took the thread.** In this conversation, Find also finds the session that took
  an earlier message of the same thread, where it worked, as one you run.
- **Settings › Integrations › Agent sessions** has the Start sessions switch (turning it on asks macOS it's you),
  Claude Code's version and sign-in, the sessions running now with Stop, the limits, and the folders a session may
  work in; `integration show agent-sessions` says the same.
- **Active work shows them.** A started session's work says how it stands, with Claude Code's latest line; open it to
  follow its turn, Stop it, see what it changed and wrote, release or drop a held summary, and Open session in
  Terminal, in Plan mode, after a card that says what you're taking over.
- **Rules that send to a session in a folder work again, with Claude Code.** When no session it started takes the
  message, one starts in a fresh worktree of that folder's project, as Start a session does. Approve them again.
- **What a held summary shows is what Release sends**, and only on its own run's work; Open session checks it can open
  the session before handing it over; on a Mac, Start sessions on, Try again and Release go only through macOS's
  prompt (off a Mac, Release can be done in Terminal); and Settings says when Claude Code is on this Mac but in a folder
  Agent Comms won't run it from.
- `verify:skills` now reads its secret patterns from core, the same list the summary check uses.
- **After a security review of the code** (not yet safe to turn Start sessions on before it):
  - **Switching off stops sessions.** `disable-all` turns Start sessions off as well, ends every turn still waiting
    and drops what it held, and stops a running one at once. Turning a workflow off, removing it or cancelling its run
    does the same for its sessions' turns. Before every turn the event service must be on, the run that sent the work
    still going and the workflow still on the version the session was started under.
  - **A session's instructions are approved only by your yes.** Preparing a workflow for approval, as an agent can,
    no longer records its project's CLAUDE.md and AGENTS.md as approved; your approval does, and only if they haven't
    changed since you were shown them. Nested `.claude/rules` files count as instructions too, and an instruction file
    that is a link is refused.
  - **The approval says what the session may do.** Review and approve, and `approval view` at a terminal, list for
    each session the workflow starts who runs it, who steers it, where, what it may change, what it reads, its limits
    and what opening it means.
  - **The wall holds between turns.** Each turn reads its project again: one moved to another workspace, or no longer
    holding the session's folder, gets no further turn. Find only returns a session of the same workflow version.
  - **No way out through a link.** A session's file tools won't read through a committed link that leads outside its
    worktree, and a link to a secret is refused (links, as you decided on 28 Nov, below).
  - **Tighter edges.** The sessions' own files live in a folder of yours alone, checked each time. `.npmrc`,
    `.yarnrc.yml`, `.pnpmfile.cjs`, `bunfig.toml` and `.gitmodules` may not be edited. Summaries that hold an
    Anthropic, Slack, AWS or Stripe key, or a `KEY=value` line, wait for you. Messages with no readable sender share
    one sender's limit. A turn's time limit is the one set when it starts. A turn with no transcript after it, or that
    grows the worktree too large to check, hands the session to you. A message for a session you run goes to its lane.
- **After a confirming review of those fixes:**
  - **A Stop is never lost.** One given while a turn is still getting ready stops it before Claude Code starts, and that
    turn doesn't count as one of the session's. A turn still running a second after its Stop is ended through the
    processes it started.
  - **No instructions through a link.** A committed link at a `.claude` folder, or anywhere inside one, is refused at
    approval, at start and before every turn, even when it leads somewhere inside the worktree.
  - **The sessions' own files are never in `/tmp`,** where another user of the Mac could get there first: they go in
    your own temporary folder, or `~/Library/Caches`.
  - **An approval never leaves out what a session may do.** If the details of a session a workflow starts can't be
    read, Review and approve and `approval view` say so, and that version can't be approved until you prepare it again.
- **After live checks on this Mac, and a second security review:**
  - **It starts on the Claude Code you have.** 2.1.332, which this Mac updated itself to, is checked too, and Claude
    Code's start-up is read as it really is: its own built-in plugins for each version, its `claude` agent, and the
    report tool it adds when a step asks for a report. Before, every turn would have been refused.
  - **A turn that breaks a rule reports nothing.** When a turn fails or is stopped — it changed a file it may not, say —
    the word it reported and its summary go nowhere: a Wait for its end says failed, and nothing sends the summary on.
  - **Your Claude Code memory is left alone.** A turn no longer puts back Claude Code's memory folder for the
    repository when it changed meanwhile, which deleted notes your own sessions had just written and ended the session.
    The session's own memory goes elsewhere and its files stay in its worktree, so what changes there is yours: the
    turn names it with its work and goes on.
  - **Look-alike names count as the names they open.** On a Mac's disk `confteſt.py`, with a long s, opens
    `conftest.py`. Names are folded the way the disk folds them, the rules name the look-alike letters too, and any
    file name outside plain ASCII that a turn makes or changes is treated as one it may not change.
  - **No git repository made of ordinary names.** A folder holding `HEAD` beside `objects` and `refs` is one to git,
    which runs what its config names when you use git there. A session may not edit a `HEAD` file, and anything in such
    a folder counts as a file it may not change.
  - **Every `@` import counts,** in code blocks too, so a block Agent Comms took for code and Claude Code doesn't can't
    hide an instruction file.
  - **More files a session may not change or read.** lefthook's configs, mise's, code configs for ESLint and Prettier,
    `*.config.mts` and `.cts`, gulp and Grunt files may not be edited; Terraform variables, service-account keys and
    `.git-credentials` may not be read. The folder your git config names for hooks (`core.hooksPath`), when it's
    inside the project, counts as one it may not change. A committed link to any of these, under another name, gets no
    session.
  - **A moved checkout makes no worktree.** Start a session checks the project's checkout is still a real folder where
    it was before git runs there, as Make a worktree does.
  - **No `@` file in your own words to a session.** Claude Code attaches the file an `@` names, so a workflow whose
    words to a session it starts have an `@` before a name, such as `@notes.md` or an address, is refused at review,
    with how to fix it. An `@` with a space after it is fine.
  - **The review says the session reads no instruction files.** Claude Code loads none under the settings a session
    runs with, the project's CLAUDE.md and AGENTS.md neither, and the review said it read them. They are still kept
    as you approved them, since your own sessions in that project read them: a change still needs your approval again.
  - **The review says only where a summary can go.** It no longer says a session's summary goes to an event the
    workflow raises, which can't carry one: only a Linear comment can, and that is where a summary that looks like it
    holds a secret waits for you. It's a match against the shapes of keys and passwords, no more.
- **Links in a project, as you decided on 28 Nov:**
  - **Skills installed as links start.** A project whose `.claude/skills` holds links, as the skills tool makes them,
    no longer refuses every session: a link to your original checkout, to an `.agents/skills` folder that isn't
    committed, or to one that is. A session can never open `.claude` or `.git`, so links inside them aren't checked
    for where they lead. Your own Claude Code does read through them once you take a session over, so a file a turn
    changes or makes behind one counts as a file it may not change, and the session comes to you.
  - **Still refused:** a `.claude` folder that is a link, a link at `.claude/rules` or inside it, or a `.md` link
    directly in `.claude`, since Claude Code reads instructions through those. A link in `.codex`, which a session can
    open, is checked like any other.
  - **A link to a plain file is allowed.** `CONTRIBUTING.md` or `SECURITY.md` linking into `.github` now starts. A
    change made through such a link is still caught after the turn, as a change to the file it leads to.
  - **A link to a secret or to something that runs is still refused:** `.env`, keys, anything in `.claude` or `.codex`,
    `package.json`, a `Makefile`, a script, a hook, a workflow or action in `.github`, build and CI files.
- **Links that lead outside the project, or nowhere, as you decided later on 28 Nov:**
  - **A link that leads outside the project starts.** Full paths to your original checkout, as one of your projects
    has, are allowed. A session's file tools won't read through such a link, and nothing it does can change what's
    out there.
  - **Unless it leads to a secret.** A link out to a `.env`, a key (`id_rsa`, `*.pem`, `*.key`), `credentials`,
    `.npmrc`, `.mcp.json`, or anything in a `.ssh`, `.claude` or `.git` folder is refused, by the same names a session
    is never let read, plus `.ssh`. It says "A link in the project leads to a file it may not use".
  - **A link that leads nowhere is judged by where it would lead.** `skills/<name>` linking to
    `../.agents/skills/<name>`, which isn't committed, as another of your projects has, now starts. Where it would lead
    is checked like any link inside the project, and a file a turn makes there counts as a file it may not change, so
    the session comes to you. Where it would lead outside the project, it's a link out, as above.

**Discover people.** People finds who you talk with in a workspace, joins each person across mail, Slack and Linear,
and asks an agent which of the rest are the same person (`docs/superpowers/specs/2026-11-20-discover-people-design.md`):
people become profiles, four sources can be read for who you talk with, Slack can say people's addresses, and an agent
can propose who is the same person. Each new command
is yours alone, from the app or your terminal: an agent is refused, and none has an MCP tool.

- **A person is a profile.** Search's store moves to schema 3, keeping every person, handle, name and join. A person
  has identities by provider (mail, Slack, and now Linear), names they also go by, and the pairs you kept apart.
  `search add --workspace <word>` keeps a person you only know from Linear or a conversation, with no kept message, in
  that workspace: an identity another workspace's account or Linear workspace saw is refused; `search aka` adds or
  hides a name; `search apart` keeps two apart, or forgets that. `search unlink` remembers the two it separated, and
  `search link` forgets them. `search person` and `search people` say identities, also-known-as names and where each
  was seen.
- **Who you talk with, from four sources:** `gmail people` (the people in threads you wrote in, from their headers, at
  most 500 threads), `slack conversation-people` (who your conversations hold, with their addresses where the
  workspace allows it), `activity people` (whom sessions read from and wrote to), and `agent-events linear people`
  (a Linear workspace's members and the people on its issues). Names and addresses come as outside text; never a
  subject, a message or an item id.
- **Slack can say people's addresses.** Both manifests ask for `users:read.email`. A workspace signed in before it keeps
  working as it was, and says Emails off until you sign in again (`slack workspace reauth`); doctor says the same. An
  own app has its manifest updated first. `slack people` and `slack_people` still never say an address.
- **Who is the same person:** `agent-events people match` asks the workspace's Analyse account, with no tools, which
  people are the same. It is sent names, handle words and counts, never what anyone wrote, and answers only groups of
  rows with a reason and a confidence; anything else is refused whole, and a pair you kept apart is never proposed.
- **In the app, People has Discover people:** an icon at the end of its title row. Choose this workspace's mailboxes,
  Slack, Linear and past sessions and how far back; it reads them with Stop, joins the same address at once, and asks
  Same person? for the rest, with Join them and Not them; Add puts each in People. A person's page is their profile:
  identities by provider, the names they also go by, Join with…, Separate on each identity, and who is kept apart. A
  Slack workspace without emails says so, with Sign in again… (an own app is updated first). Discover projects moves
  into the Projects title row the same way, as an icon beside + Add.
- **Activity keeps a Slack poster's user id**, beside the name, so past sessions can say who they read in Slack.

**Discover workflows.** Workflows finds what you do again and again, and offers to make each a workflow
(`docs/superpowers/specs/2026-11-22-discover-workflows-design.md`). It reads the messages you wrote and what each
answered, and what your sessions did with a workspace's messages; an AI account you pick finds what came at least three
times and what you did each time. Each new command is yours alone, from the app or your terminal: an agent is refused,
and none has an MCP tool.

- **What you wrote, from three sources:** `slack your-threads` (your messages in a span, at most 300, each with the
  message it answered: the thread's parent or the reply before yours, else the message before it; it spaces its reads
  under Slack's limits), `gmail your-threads` (the threads you wrote in, at most 200, each message of yours with the one
  before it, its HTML through the sanitiser; mailing lists left out), and `activity writes` (what sessions posted,
  replied, drafted, sent or asked approval for, and what they read, by conversation; never a subject or a text). Texts
  come as outside text, cut to 600 characters.
- **What repeats:** `agent-events workflow discover -` asks the workspace's Analyse account, or the one you pick, with no
  tools, about one conversation or correspondent at a time, within the limits every ask already has. It answers at most
  three findings, each with its messages, the steps a workflow would take and the words to start from; anything else is
  refused whole. `workflow discover dismiss` and `undismiss` remember Not useful by a fingerprint that holds the next
  time, and keep nothing else.
- **In the app, Workflows has Discover workflows:** an icon beside + New, and the first button when a workspace has no
  workflows. Choose this workspace's Slack, mailboxes and past sessions and how far back; it reads them with Stop, then
  looks at the busiest twelve conversations one after another. Each finding says how often and when, the steps it would
  take and its messages; one a workflow does already, and one that needs a set time, show apart. **Make it a workflow…**
  opens Describe it with the words written, marked From Discover until you edit them (sent as someone else's words until
  then), and its messages waiting as real examples once the first draft is there. What it found stays until the app
  quits; no copy of a message is kept.
- **Find real examples** finishes its look in a dev build too (StrictMode mounted it twice and it gave up).
- **A judge set-up refused to an agent** now sends the person to Workspace settings, AI, Judging, where judging is set
  up, rather than to Judges.
- **Find real examples says a draft that doesn't read once, plainly**, rather than the event service's refusal twice and
  "Nothing found"; and Describe it's grammar now says what an `if` step reads (a kept field, a step's output, a chained
  run's trigger), so its drafts stop checking a message field a run doesn't hold.

**Discover → Describe it.** Make it a workflow… now writes up what was seen before Describe it starts, and keeps the
finding's messages with the workflow as test cases
(`docs/superpowers/specs/2026-11-22-discover-handover-design.md`).

- **What was seen:** `agent-events workflow discover writeup -` asks the AI that found it, once more and with no tools,
  about that finding's own messages and past sessions: what starts it, who and where, how often, what you did each time
  (counted from the messages, never the AI's own number), what was different, what it would need and what isn't
  settled. An answer cut short is asked again with the newest half. Yours alone, from the app or your terminal.
- **You read it first:** What was seen opens before Describe it, to read and change. Start makes it Describe it's first
  message, folded; the parts you changed are your words, the rest are marked as the AI's, and Describe it asks only
  what isn't settled. When no write-up could be made, the start page says why, with Try again.
- **The messages become test cases:** up to 50, each read again in full from Slack or Gmail (never the cut copy Discover
  had), kept on this Mac with where it came from, and what it should do proposed from what you did until you confirm
  it. Test cases shows them as From Discover; one the draft doesn't start on is flagged, not given an expectation; a
  message deleted at its source shows Gone. The same message is never kept twice.
- **Test runs go in small batches**, halved when one is too large for the event service's frame, which now says so
  rather than failing as malformed.

**You already have this.** When you press Start in Describe it, it first checks the workflows you already have in that
workspace (`docs/prototypes/2026-11-16-screens/describe-already.html`).

- **When one is close,** your words are shown beside that workflow's steps. **Use this one** drops your words and opens
  the workflow, with Undo for 8 seconds. **Build a new one** goes on with Start. **Make a variation** opens an unsaved
  copy in the designer, with your words ready under Describe it; the original isn't touched. **Back** returns to your
  words.
- **Matched by meaning** through the local model. Without it, a workflow, or something Discover found, is matched
  only when at least 4 of your words, and 8 in 10 of them, are in its name and steps.
- **A workflow saved in the designer** now shows in the Workflows list when you go back, without opening another page
  first.

**The main button reads first, everywhere.** Next to another button, the main one is purple words in a thin purple
edge, and the others are grey words with no edge; neither is filled. Before, the other buttons' grey box made them
look heavier than the main one, such as Start from scratch beside Start.

**Describe it, with Linear.** Describe it now connects Linear when it needs it, reads the teams you tick, and drafts
issues that carry what you'd fill in by hand (`docs/superpowers/specs/2026-11-22-describe-linear-design.md`).

- **Connect from the question:** when Describe it asks where issues go, the question offers Connect Linear… — the same
  three steps as Workspace settings, over the conversation — and, once one is connected, Connect another Linear
  account…, as often as you like. A Linear workspace already connected on this Mac is still refused a second key.
- **Teams you tick, read for real:** several connections and teams (at most 8); a team is read when you tick it — its
  statuses, projects and people (`integration show linear --team`, yours alone, no MCP tool) — and only what you
  ticked reaches Describe it, as outside text. Describe it reads no Linear on its own.
- **One issue in the team that fits:** with several teams, a Which team? step asks a judge about your own description
  of each team (never a Linear name) and sends the message to that team's issue step.
- **The issue, filled in:** a Linear issue step now sets project, starting status, priority (fixed, or by up to four
  rules over the message's kept fields), labels, assignee (by name) and due date, all checked against the team when the
  workflow is switched on; the step shows the issue a real example would make. Update the issue gains priority and a
  status menu grouped by Linear's kinds. A status or label gone from Linear is marked on the step.
- **A later message moves the issue on:** each issue a workflow makes is remembered by its conversation (a keyed hash,
  sealed, kept 90 days), so Find the thread's issue lets a later message — "fixed" in the thread — update it. The
  approval says which issue a change acts on.
- **Fixed on the way:** the events export list and the rule-text fixtures are current again, and a retained try's
  test expects the sender a session flow now keeps.

**Linear through your organisation's app.** An organisation profile can now name its Linear app, and Connect Linear then
approves that app in your browser instead of asking for a key
(`docs/superpowers/specs/2026-11-26-linear-app-connect-design.md`).

- **Approve in Linear:** Continue in Linear opens Linear's own approval page; you approve there, choosing the teams, and
  come back. Issues the agents make show as your agent (via Agent Comms). Use a key instead stays as the other way, and
  is the only way when the profile names no app, or off a Mac. At a terminal, `agent-events linear connect` does the
  same, and is yours alone.
- **Offered where Linear is needed:** Describe it's question, a workflow's Linear step, the designer, Discover's finding
  and a kept finding, and Workspace settings › Linear all open the same sheet, in the workflow's own workspace.
- **In the profile:** `extensions.linear-app` names the app's Client ID, the port its approval comes back to, and its
  client secret, which Linear requires for an app's approval. `org update` keeps the secret in this Mac's secret store;
  the profile's private copy and `org show` never hold it (`hasSecret`). A release before this one skips the extension.
- **Kept fresh:** the approval lasts a day and is renewed with its 30-day refresh. One Linear refuses to renew says
  Needs approving again, with Approve again in Linear… in its place.
- **Why one failed, said:** a refusal carries Linear's own word, for example "Linear refused the approval
  (invalid_client)".
- **Teams, easier to pick:** the teams step and Change teams list the teams by name with each one's key, under one bar
  with Select all (part ticked when some are), how many are ticked, and Find a team from nine teams on. The list scrolls
  inside the sheet, so its buttons stay in view.
- **Migration 49:** a Linear connection records how it connects and who you are in that Linear workspace.

**Describe it, as an agent at work.** New workflow now opens on one large box, Describe your workflow: say what should
happen in your own words and press Start. Your Claude works on it in front of you and looks things up in your accounts
rather than asking you for ids. Once its first draft reads, the page splits: the conversation on the left, the graph in
the middle, and the selected step's properties on the right. The panes can be resized, and their widths are kept. Start
from scratch instead opens the empty designer.

- **What you see:** your words, then its turn as it happens: a Thinking row you can open, a card for each look-up in
  plain words ("Searched Slack (rgc) for 'deploy' from David"), and its words. A turn still running ends in a Working
  row with the time. What a look-up found is shown as outside text, never as a link or formatting. Questions come one at a
  time, as choices.
- **What it may look up:** 31 read-only look-ups, through your own Agent Comms connection started for the turn as
  `agentcomms mcp --describe`: Slack's and Gmail's searches and reads, your workflows, examples, judges and targets, and
  checking or trying a draft. It looks only in the accounts left ticked under the box ("It can look things up in: …"),
  and says once that what it reads goes to your Claude and stays in this conversation's history on this Mac.
- **What it can't do:** send, prepare, draft, react, change, take or approve anything. It has no shell, files or web, and
  none of your own skills, settings or MCP servers. Each turn checks how Claude started and stops it at once if it was
  given more: "Claude started with more than Describe it allows, so it was stopped." A `CLAUDE.md` or Claude settings in
  a folder above its own stop it too, and the app names the file.
- **What it knows:** the Describe skills, shipped with the event service and given to it as text. They cover writing a
  workflow, finding what a description refers to, making test cases, and how each channel's messages arrive.
- **A conversation is a Claude session,** kept in Claude's history on this Mac, in one folder of Agent Comms' own, so the
  next message carries on from it. Open in Claude copies the command that opens it to read, with no tools. **Forget this
  conversation**, and `agent-events workflow describe --forget`, remove it from that history.
- **No two-minute limit.** A turn ends when the answer is complete or you press Stop. It also ends after 2 minutes with
  nothing from Claude, or 15 minutes in all: "Claude stopped answering for 2 minutes. Your conversation is kept: send a
  message to carry on."
- **It fixes its own mistakes.** A draft that doesn't read or pass the check goes back to it, at most twice a turn, and
  the conversation says what it fixed. Anything it couldn't fix is said in plain words, with the step it concerns.
- **Talk about one step:** pick a step on the draft and your next message is about it. A question about a case plays the
  case out on the draft, and keeps your answer as a test case.
- **On a saved workflow,** Describe it in the toolbar opens the conversation beside it, with the saved version as the
  draft. Compare with saved shows the two side by side. Each step is marked in words as new, changed, still being decided
  or asked about.
- **With an OpenRouter or Anthropic key,** Describe it drafts as before, without looking anything up. The start page
  says it "Looks things up only with your Claude".
- **A draft stays a draft.** Nothing is saved until you save it, and nothing runs until you approve it.

**Test cases.** A workflow now keeps test cases: a message it might get, and what it should do with it. In the app, Test
replaces Try it in a workflow's toolbar and opens the cases in the right panel, each with ✓ or ✗. Run all runs every case
on the draft, and the toolbar says "8 of 9 cases pass". Nothing is sent, started or written in a test.

- **A case** is one message, built on an example from Agent Comms' own catalogue with the fields you set (from, where, a
  subject for mail, the text, attachment names); the answer each step that looks outside gives; and what should happen:
  it shouldn't start, or it should end at a step, passing others on the way. New case starts from the example, so a quick
  try is one press.
- **A run plays it out on the draft.** The trigger and the conditions are checked for real. A judge answers as the case
  says, or yes; the steps that look outside answer as it says, or with their first outcome, and never run; a notice or a
  raise says what it would do. Pressing a case opens its page, Run plays its steps out one at a time as the canvas lights
  them, and each step has a page of its own. A case that didn't start says what the trigger looks for, and a failed one
  says where it went another way, with **Ask Describe it to fix the draft**.
- **A test never asks a judge in this release.** Asking for real is refused: "A test answers for the judges in this
  release; it doesn't ask them."
- **Describe it suggests cases** once the workflow is finished, each saying what it should do, and keeps the ones you take.
  A Slack case writes its sender as `Name <U…>`, as a trigger picks people out by id, and the panel shows the name, with the
  id on hover.
- **A case made from a real message keeps a copy of it,** sealed, on this Mac, for as long as the case exists, and says
  "real message". **Forget real messages** removes every one of the workflow's.
- **The review before approval** says how many cases pass on that version, or "No test cases". It isn't part of what you
  approve.
- At a terminal, `agent-events workflow cases list`, `show`, `add`, `update`, `remove` and `forget-real` keep them, at most
  200 a workflow, and `workflow cases run` runs them. They are yours: a case can hold a real message, so no MCP tool reaches
  them.

**Real examples.** In a workflow's Test panel, **Find real examples** looks for messages the workflow might be for, in
its trigger's accounts. It searches your mail or Slack first, read-only, over the last 90 days, using the channel's own
search and any words you add. Then it looks at what the event service saw itself. The messages come one at a time, as
outside text, with the ones that might start it first. Each offers **Yes, it's one of those** (run on the draft, then
"Is that right?"), **No, it shouldn't start it** and **Skip**. Each answer becomes a test case that keeps a sealed copy
of the message.

- **These messages stay on this Mac.** Describe it reads only the ones you said yes to, and only once you let it. It asks
  first, names who will read them (your Claude, OpenRouter or Anthropic), and says a copy stays there, so Forget real
  messages doesn't remove it there.
- At a terminal, `agent-events workflow examples <workflow>` lists what the event service saw in the trigger's accounts.
  No MCP tool reaches it.

**A simpler version.** **Simplify…** in a workflow's toolbar shows A simpler version beside yours (Yours | Simpler). Each
change is numbered on both sides, with a line saying why. It finds four kinds:
- a step nothing reaches;
- a condition or judge whose outcomes all go to the same step;
- the same step twice in a row;
- a split with one branch.

A change is offered only when every test case gives the same result on both versions. With no cases, it offers only a
change that can't alter what the workflow does, and says so. **Keep mine**, **Use ① only** and **Use the simpler
version** put your choice in the draft; nothing is saved until you save. You can also ask Describe it for a simpler
version, which is offered once you have test cases. `agent-events workflow simplify -` and `events_rule_simplify` over
MCP find the same changes.

**Analyse in the workflow designer.** **Analyse…**, beside Simplify… in a workflow's toolbar, suggests changes to its
judge's question, its condition, what a session is told and a Linear title, as the old editor's Analyse did. It runs
only when you press Analyse: the pane first says what it sends (the workflow's own text and counts of its last 30 days,
never a message) and to which AI account, this workspace's choice for Analyse when it has one. Apply puts the
suggestions you keep in the draft, and Undo takes them out again; nothing is saved until you save, and nothing runs
until you approve it.

- **It looks inside a workflow's steps too:** each judge step's question and bar, and how each judge, route and
  condition step answered in the last 30 days, and it says when a step gave the same answer every time. A suggestion
  about a step names it; press the name to see the step on the canvas. `agent-events workflow analyse` gives each one's
  step as `step`.

**One layout for every page.**
- **The sidebar is grouped** under the workspace switcher: Today, Conversations, Automations, Agents and This Mac.
- **Workflows, Judges and Deliveries are pages of their own,** no longer tabs of Events. Deliveries shows who gets events,
  then what was delivered. The event service's own controls moved to Settings → Event service.
- **One banner when the event service isn't running.** It reads "The event service is stopped, so …", ends with what that
  means on that page, and offers **Start it** and **Details**. The raw `EVENTS_NOT_RUNNING` text no longer shows.
- **The event service comes back after any stop you didn't ask for.** While its switch is on, the app restarts it after a
  signal, an exit that isn't 0, or a process that vanished, with the usual waits (1 s, 5 s, 30 s), and gives up after 5 in
  10 minutes. That now includes a service started at a terminal: stopped there with Ctrl-C while the switch is on, the app
  starts its own. Only a stop you asked for (the switch, `agent-events stop`, the events_stop tool) turns the switch off.
  After a window restart on a busy Mac, the app no longer takes its own service for one started elsewhere. Each decision
  is a line in `service.log`.
- **Discover people offers Start the event service** where the event service being off is why it couldn't read Linear or
  past sessions, or ask an AI account. Once it runs, Try again goes on from what was already read.
- **Every page fills the window and is left-aligned.** Text and forms keep a readable width.
- **Page help is an info button** beside each page's title. About this page opens what the page is for, how to use it and
  where to learn more. The paragraphs that used to sit at the top of pages moved there.
- **The workflow designer is three panes under one toolbar:**
  - the steps to add, on the left;
  - the canvas, filling the rest;
  - the selected step's properties on the right, or the workflow's settings when nothing is selected.

  Each pane can be resized. The toolbar holds the view switch, Describe it…, Test, Simplify…, Analyse…, undo, the
  problems, and Save and Review and approve…. Each outcome's Goes to choice connects an arrow without dragging.
- **Dropping a step on the canvas works in the app.** Before, the window's own drop handling caught the drop, so nothing
  happened.

**Removing a workflow.** Remove… in the app, and `agent-events workflow remove`, now take a workflow off the list. On
0.37.0 they only switched it off, and it stayed in the list.

- **What goes:** it stops at once, anything it had waiting to be passed on is cancelled, and its test cases are deleted.
  What it already did stays in Messages and Deliveries, and so do its versions: `workflow show` still reads every one, with
  when it was removed.
- **`workflows list --removed`**, and `removed: true` on `events_rules_list`, list removed workflows too, each row saying
  whether its workflow was removed.
- **A removed workflow stays removed.** Its name can't be used again ("A removed workflow had this name. Choose
  another."), it can't be switched back on ("This workflow was removed."), `workflow check` says so before a save, and no
  case can be added to it.
- A workflow that is off, or was never switched on, is removed the same way, and removing one again changes nothing. Turn
  off (`workflow disable`) still keeps a workflow in the list.

**Decision models as judges.** A judge can now use a decision model other than Jev, and reach Jev another way.
`agent-events judge routes`, and `events_judge_routes`, list every model and route, with where the fields go and what the
provider keeps.

- **The new routes:** Jev 1.14 straight from TypeSafe or through Vercel AI Gateway; Perplexity's Decider V1.2 27B and
  Decider Flash V1.2 4B through Vercel AI Gateway; Upstage's Solar Decide through OpenRouter; and GPT-6 Luna through
  OpenAI's Decisions API. Jev 1.13 from TypeSafe and Jev 1.14 through OpenRouter stay.
- **In the app,** Judges has **Set up a decision model**: a model, then a route whose provider has a key, saying where a
  message goes and what is kept. AI accounts takes a Vercel AI Gateway or OpenAI key, as `agent-events provider key set
  vercel` or `openai` does at your terminal. There, `agent-events judge setup decision-model --route <id>` sets one up, and
  `judge setup typesafe --route <id>` sets up Jev on a route.
- **An approval of its own.** The models other than Jev are a new judge kind, `decision-model`, turned on by its own
  approval, whose preview lists the hosts a workflow may then send to. Jev stays the `typesafe` kind on every route.
- **A route through a gateway is held to one company.** OpenRouter and Vercel AI Gateway are told, by a field fixed in the
  routes table, to pass the fields only to the company the preview names, and an answer that names another company or
  model is refused. No route is an alias, a router model or a fallback chain.
- **A workflow's approval names every judge it asks,** in its flow as well as its gate, with where its fields go and what
  is kept. It says nothing leaves this Mac only when no hosted judge is asked.
- **A judge version keeps its route.** Changing the route or the model makes a new version, and a workflow keeps the
  version it names until you update it.
- **A judge step made in the app** starts with an output limit of 64, as Jev can take about 20 tokens to answer one
  question. A stored judge keeps the limit it was approved with.
- **A local judge** is any System One server at a loopback address on this Mac. It never names a cloud model (`…:cloud`
  or `…-cloud`, with any tag after it). A model the server says it runs elsewhere is refused at `judge setup`, at `judge
  add` and `judge update`, at a workflow's approval, and again before each message's fields go to it, which believes a
  ready answer for ten minutes. A server that can't be asked stops nothing, and the approval says nothing checked it.

**A message's text on Messages.** A card that said only "A Slack message. No workflow kept its sender or subject" now
shows who sent it, its first three lines and "Read from Slack just now · not saved". Opening it shows all of it.

- **Read on your screen, kept by the app nowhere.** Once its card is on screen, the app reads the message through the
  channel's own read: `agent-gmail read`, or `agent-slack thread` for a Slack message, one page wide for a reply. The
  app keeps the text in memory while it is open, and writes it nowhere. No agent, workflow or judge is given it. Where
  you turned on Search on this Mac for that account, Search keeps what the read had in hand, as it does for any read.
- **What the sender wrote stays marked From outside,** as it comes from the channel's sanitiser and its
  untrusted-content envelope.
- **Gentle on Gmail and Slack.** Each message is read once while the app is open, at most three at a time, and only
  while its card is on screen. A read that fails keeps the old line, says why in plain words, and isn't tried again.
- **Never an agent's read.** The channel records the app's read in the activity log, as it does any command's.
  `agentcomms activity items` now names the processes above a command as `ancestors`, so Messages leaves out what the
  app read itself, and the status stays what agents did. This also leaves out a workflow's Test panel searching for
  real examples, which until now could count as an agent's read. It needs this release's core.
- **A step in your home folder says so:** "Taken by the agent in your home folder", not "in ~".

**Less through Terminal, underneath.** What the app needs to do on a Mac what sent you to a terminal before. The screens that
use it come in their own change; each of these asks you first exactly as it did, now in the app.

- **Sign in to Gmail and Slack from the app.** The app runs the channel's own two-step sign-in (`inbox add|reauth … --start`,
  `workspace add|reauth … --start`), opens the link, and finishes by itself. The token goes from Google or Slack to the
  channel on this Mac, never through the app. The app opens only Google's consent page and Slack's authorize page, and only
  when they return to this Mac.
- **More approved in the app.** On a Mac, the app's own approval (`--app-approval`) now also covers: Disconnect; an account's
  send policy, change policy and mode (Gmail, Slack and Resend); signing in again with more access; the update level, the
  background update job and a rollback; and keeping activity longer. Each is checked as core's are: only the change the app
  prepared, only from the app itself, and never from an agent or where nothing can check the app (Windows and Linux).
  Tightening still applies at once.
- **Doctor's fixes the app can carry out say so.** A check whose fix is installing an update, setting up or removing the
  background job, or signing an account in again now lists it under `actions`, for a button beside the words.
- **`agentcomms doctor` leaves the keychain alone when you don't use it.** It writes and deletes a test item in the
  system keychain only where secrets are kept there, or would be by default, as `agent-gmail doctor` already did. With
  secrets in files its keychain check says "not used: secrets are kept in files"; with a configuration it can't read,
  "not checked".
- **`agent-slack channels --ids`** (and `ids` on `slack_channels`) names Slack conversations by their ids, so the app can
  show names instead of `C…` ids.
- **`agent-events judge local-pull`** gets a local model onto this Mac, as `ollama pull` does, and reports each step. It is
  yours, at a terminal or in the app, and no MCP tool. Only a model from Ollama's library: a name that starts with a
  registry's host (`registry.example.net/…`, `localhost:5000/…`) is refused, there and wherever a local model is named.
- **A webhook target with a plain URL** can be added from the app. Its signing secret, and a secret URL, are still made at a
  terminal. An address whose path is its secret — Slack's incoming webhooks, Discord's, Microsoft Teams', Zapier's,
  IFTTT's, Telegram's — is now refused as a plain URL, for a target or a subscriber, from anywhere: add it with
  `target url set` (or `subscriber url set`).
- **Claude's and Codex's sign-in can run in the background,** with no terminal, on a Mac: the app runs `claude auth login`
  or `codex login`, which opens the browser, and waits. It runs the program only from a folder nobody else can write, and
  never as its own child, so the program can't approve anything as the app.
- **On a Mac only.** These sign-ins, and opening a sign-in page, are refused on Windows and Linux, which keep Terminal. A
  sign-in page opens only when a sign-in the app just ran printed it, once.

**Approve in the app what an agent prepared.** On a Mac, what waited for you to type a code at a terminal is approved in the
app: a send (Gmail; Slack's post, reaction, edit, deletion and files; Resend), where a download's files are saved, a change
an agent prepared, and a standing approval. Approve reads it again and shows its preview, open; for a download you choose
the folder. Approve again, and macOS asks for your Touch ID, or your login password where there is none, saying what you
approve: "approve sending to jo@example.com", or for Slack "approve a Slack message or reaction in “#general”", by the
name Slack gives the channel and never its id. Once it's you, it is approved; cancel the prompt and nothing is, and the card
says so. Approving still sends nothing: the agent waiting on it sends it, as after a terminal's approval.

- **The same approval, in two steps.** Each is the channel's (or core's) own `approve <id>`: `--app-show` reads it back and
  issues the code, as the terminal does; the app keeps that code to itself and never puts it on screen. After macOS has
  confirmed it's you, `--app-answer <digest>` takes the code on stdin and approves it with the terminal's own checks — the
  draft read again, the rules as they are now. It is recorded as approved in the app.
- **macOS proves it's you, not the window.** As first built, the window was handed the code and you typed it back, so a
  script in the window, or a program reading the screen, could have approved anything waiting. Now the window never has
  the code, and the words macOS shows are the app's own, from what it read back: a name an agent or a sender chose is
  kept to one line of plain characters there. The command checks who called before it reads its input, so an agent is
  refused and logged whatever it sends.
- **What you read is what you approve.** The app answers only an approval it showed, with the digest core gave for it; a
  window that names another, or an approval whose draft or record changed since, approves nothing, and core voids it.
- **Only you, only from the app.** Both steps run only when the Agent Comms app started them, checked by its signature, and
  are refused, and logged, for an agent, inside an MCP server's process, and where nothing can check the app. No tool
  reaches either: an agent can't approve its own send. A standing approval approved in the app is in force as one approved
  at a terminal; a client's form still never approves one.
- **Approvals say who and where.** A message keeps its address, beside the name you gave that person in People, never a
  name the sender gave themselves; a Slack act says what it does where — Post, React, Edit or Delete in #channel — by the
  name Slack gives the channel, boxed as from outside, never its id. Recent says which send it was, and
  ends in the board's words: Turned down, Not known if sent.
- **A Slack app's client secret and a Resend key can come from the app.** `agent-slack workspace add|reauth …
  --with-client-secret --secret-stdin` and `agent-resend account add <name> --key-stdin` read it on stdin, and only when
  the Agent Comms app started them: an agent, an MCP server or any other program is refused before anything is read, and
  told the terminal command instead. The secret is never echoed or logged, and the field it's typed into keeps no copy of
  it. On a Mac, Add an account takes a Resend key that way: type it, Check key, then approve the add with the key typed
  once more, since nothing keeps it in between. No screen asks for a Slack app's client secret yet.
- **A mistyped Slack client secret no longer replaces the one that works.** `agent-slack workspace reauth <name>
  --with-client-secret` keeps the secret you type apart until Slack accepts it, and a sign-in that is refused, cancelled
  or runs out of time leaves the kept one as it was and the typed one nowhere. Slack refusing it now says to check the
  secret and type it again, not to look at PKCE.
- **Windows and Linux keep Approve in Terminal** for every one of these, until their builds are signed. An older install
  keeps it too. The rules that changed are in the desktop design (DA5, DA10, DA11, DA16, §4, and the new DA18), 0.34.0's
  design, the standing approvals design (S8), the send gate (2026-09-18 design §8.3), and `SECURITY.md`.

**Secrets, lanes, Laya and Try again, in the app.** On a Mac, four things a rule kept at a terminal are now done in the
app, as your own act. macOS asks it's you first; the command the app runs checks that the signed Agent Comms app started
it, and the event service trusts that check. An agent's shell, an MCP server and the app on Windows and Linux are
refused, and no tool does any of them. As before, these are checks against agents using this project's tools: a program
that can read the event service's control token, or change what the app runs, already runs as you.

- **Try again** on a webhook delivery that gave up sends it once more, now (`agent-events delivery resend`). It is one
  try, once: a delivery that fails again gives up again at once, what it kept still goes at its first dead-letter
  deadline, and a second Try again says Already sent again. At a terminal you type the delivery's short id to send it.
  A subscriber's delivery and the installation-reset notice can't be sent again this way.
- **A subscriber's or a target's secret:** a token or signing secret is copied for you, never shown: the app puts it on
  the clipboard, marked so clipboard managers skip it, and clears it after a minute if it's still there, so paste it
  straight away (lost, Rotate makes a new one); a secret address is typed into a password field and goes to the event service on stdin, never in a
  command's words. A hosted judge's key and `secrets migrate` stay at the terminal.
- **Binding a lane:** Settings → Your agents → Sessions' Bind binds it; nothing to type.
- **Laya** is turned on with Turn on, through judge setup's path (`agent-events judge setup laya`).
- **macOS asks it's you first,** for each of the four, as for an approval: Touch ID, or your login password, saying what
  you do — "bind the lane billing to an agent session", "send a webhook delivery again". Cancel it and nothing happens,
  and the screen says so. As first built, a lane's name typed in the window was the only proof it was you, and a script
  in the window could have done any of the four; now the window proves nothing, and each is its own command the window
  can't reach any other way.
- **Windows and Linux** keep the terminal for all four; the app offers Do it in Terminal.

**What the agent label shows, by default and per account.** The label has three parts: your name, the word, and the
icon. Each one can now be switched off for every account, or for one: `agentcomms label show word off --account
acme/gmail`. With the word off the label is `🤖 Jo Example`; with the name off it is `🤖 (agent)`. Each account can also
have its own name, word and icon, in place of the defaults: `label word twin --account acme/slack`, `label name "Jo
Ops" --account acme/gmail`, `label --icon 👻 --account acme/gmail`. `label show reset --account acme/gmail` puts an
account back to the defaults. Over MCP, `comms_label` takes `show`, `values` and `reset`.

- **A label keeps the word or an icon.** An account left with neither sends as you, with no label. Its previews say so,
  and a message there that asks to be labelled is refused.
- **What waits for your yes:** the word or the icon switched off; an account's own name or word; an account's icon
  changed or taken away; any change to an icon that is a Slack emoji by its name, since it is the app post's picture;
  your name off in a Slack workspace whose agent posts as the app; and a reset that leaves an account showing less or
  something else. A part switched on, the name off elsewhere, and an icon where there was none apply at once, even beside
  a part that waits.
- **An icon must show as an emoji.** A symbol that can read as text, such as ™ or ✔, is refused from now on; a stored
  one keeps working while the word is on. With the word off, only such an emoji marks the label: a Slack emoji by its
  name doesn't, and that account sends as you. With the word off the icon always leads, even before a name that starts
  with it. A name can't hold a tab or a line break.
- **An account's own name comes first.** It is used there before the name the channel has for you.
- **Changed:** a Slack workspace that left your name out before this release now leaves it out of the app's own posts
  too. A Slack
  workspace's agent emoji now counts as its icon, so what an agent posts there as you is led by that emoji. Mail can now
  leave the name out with `label show name off`.
- **Kept:** nothing on disk is moved.
- **Read safely:** anything about an account that this release can't read makes that account show every part, with the
  defaults. The report lists it.

- **In the app,** Settings → Your agents → How agents sign shows Default first: the tag every account uses, a row for
  each part — its switch at the left, its value, Change… — and one preview. Below it, Custom lists only the accounts with
  a tag of their own. It starts empty: Add custom picks an account, adds it and opens it beside the list, with its own
  rows, how it posts in Slack, what goes as you there, its preview and Remove custom. An account's Agents part says Uses
  the default with Make custom, or has its rows and Remove custom. Change… edits a row in place: type the name, or pick
  the word or the icon from one sideways strip, then ✓ (Enter) or ✕ (Esc). A custom account's row says Default while it
  follows the default. The preview beside the list is core's own label for that account: `agentcomms label`'s report now
  says each account's look, and whether it is custom.
- **Changes wait until you apply them, together.** A switch, ✓, Add custom, Remove custom and Posts change a draft only:
  the rows and previews show it, marked Changed, and a banner at the top counts the changes not applied, with Discard and
  Review and approve. Leaving — the sidebar, Settings' parts, the Sessions switch, the workspace switcher, an account's
  tabs or another account — asks first: Stay, or Discard and leave. Review and approve lists every change under Default
  or its account, Now → After, marks those that need your approval, and shows core's own words under Exact change.
  Approve applies the set: on a Mac macOS asks for you once, naming every part that waits in core's words ("change how
  agents sign: what the agent label shows on acme/gmail: name off; the agent label on acme/gmail: the name Jo Ops"). If
  what core prepared is not what you reviewed, nothing is approved and the review is read again. If a change is
  refused, the review names it and the rest of the draft stays.
- **A Slack workspace moved back to posting as the app while its name is off** now waits for your approval: its posts
  would carry no word of whose agent it is.
- **The same draft on an account's page, Updates and Search on this Mac.** An account's What agents may do, Goes as you,
  Look and Taking share one draft across its tabs, its tag with them; Updates' level and background job, and Search's
  switch and the accounts it keeps, each keep one too. The switch that runs the event service still acts at once. Moving
  between an account's tabs keeps the draft; leaving asks first. Approve prepares each change as before — what only takes
  away applies there and then — and answers every one that waits together: on a Mac macOS asks for you once ("apply 3
  changes: …"), naming each in core's words, every part of a label change that waits among them. A set with nothing
  that waits asks nobody. Elsewhere, each change that waits is approved in Terminal.
- **Switching on a workflow, watching or a subscriber's events in the app now asks macOS that it's you first,** on a
  Mac, as every other approval there does ("apply 1 change: switch on the workflow invoices, version 3"). Declined,
  nothing is switched on and Approve stays; a name too long for the prompt is approved in Terminal.
- **Your signed-in Claude and Codex read as your own accounts.** Where a job picks what runs it, they are "Local Claude
  account" and "Local Codex account", with the email they are signed in as under the name.
- **Fill from the past 30 days shows its progress in a banner.** Over the People list (and under Search's controls) a
  banner pinned to the top shows a spinner, how far it is as a percentage and a bar, how many messages are read again,
  and Stop; once it ends it says Done or Stopped with what it came to, until you put it away.
- **`agentcomms label apply <change>…`** (`comms_label` with `apply`) takes several label changes as one, each one word —
  `show.word=off`, `word=twin`, `acme/slack:icon=🦉`, `acme/slack:custom`, `acme/gmail:reset`,
  `acme/slack:style=labelled`. What only adds applies at once; the rest is one preview and one approval, bound to the
  exact set, so a claim for another set is refused and writes nothing. `--dry-run` (`dryRun`) says what each would do and
  writes nothing.
- **`agentcomms label custom <account>`** (`comms_label` with `custom`) gives an account a tag of its own that follows the
  default until you change it. It applies at once, since nothing that goes out changes. `label show reset --account`
  takes it away. An account keeps its tag of its own when you set its parts back to the default's values.
- **Every change to how agents sign approved in the app** — these, the word, the name, the icon, the name once, an
  exception and a Slack workspace's style — now asks macOS for the device's owner first, in words the app's native side
  builds for that one change ("stop showing the agent word for acme/gmail"), and only for the approval the app prepared
  for it.
- **What goes as you** names each Slack conversation as Activity does — `#channel`, `DM with <name>`, else a Slack DM or
  a Slack channel — never by its id.
- **Removed:** a Slack account's Look tab no longer has its own Repeat my name switch: the Name row of the account's tag
  is the one place for it.

The design is L9 in `docs/superpowers/specs/2026-10-15-agent-label-design.md`.

**Backups before updates.** `agentcomms update`, the background update job and the app's own updater now back up
Agent Comms' data before they change anything, and stop if the backup fails. A failed backup is never silent:
`update --status` and the doctor say so until one is made.

- **What a backup holds:** all of it — your settings and the app's own, the secrets folder file for file, and the whole
  state folder: approvals, the audit log, standing approvals, takes, activity, Search, and the event service's
  database and secrets. Databases are copied whole while they run. Only what is in flight is left out: locks, temporary
  files, the running service's own files, sign-ins in progress. Keys in the macOS Keychain are never read or copied.
- **Where:** `~/.local/share/agent-communications/backups/`, private to you and left out of Time Machine. The last 3 are
  kept; the oldest goes only after the new one is complete.
- **A key change no longer leaves your backups' event data unreadable.** Changing a judge key, a subscriber's token, a
  target's secret, an AI provider's key or a Linear key starts a new event master key, and the old one used to be
  deleted at once — the event data in every earlier backup could then never be opened again. Now the old key is kept,
  never used to seal anything again, while a backup you keep was taken under it, and deleted once none is: when that
  backup is pruned, or Delete everything removes it. `backup list` shows nothing new.
- **At a terminal:** `agentcomms backup list` and `backup create [--reason <words>]`. Putting a backup back is not in
  this release: `backup restore` says so and changes nothing, and Settings › Updates shows no Restore. Your backups are
  kept for when it ships (design 2026-11-20, "Restore: held after 0.37's reviews").
- **Only you:** these, and `update --no-backup` to go on without one, are refused to an agent and inside an MCP server, and
  no tool reaches them; a restore and `update --no-backup` also need your own terminal or the app.
- **Search's Delete everything deletes every backup too,** since each holds a copy of what Search kept.

The design is `docs/superpowers/specs/2026-11-20-backups-before-updates-design.md`.

**Stopping without a signal.** Two things Agent Comms used to stop by sending a signal to a process number it had
written down now ask instead. A number written down can belong to another program by the time it is used.

- **The Gmail and Slack sign-in helper ends itself.** The small process that waits for your browser after
  `inbox add|reauth … --start` or `workspace add|reauth … --start` now stops on its own when the sign-in finishes, is
  refused or is thrown away, and after its ten minutes. Its port is free within a second, as before.
- **Switching the event service off asks it to stop, twice at most.** The app asks through the service's own control
  connection, waits, and asks once more. If the service is still running after that, Settings → Event service says "The
  event service didn't stop when asked." with Try again, and `service.log` has a line about it. The app no longer stops
  it by force. The same goes for Restart to use it, a new version and Quit's Stop it.

**Security fixes, from code scanning.**

- **A crafted message no longer stalls whatever reads it.** Finding addresses in its text, a host in a link's text, a
  style rule's selector, the end of each statement in a stylesheet whose rules leave a bracket open, and the text above
  a quoted reply each took time growing with the square of a long run of some characters: 40,000 took half a minute.
  Each is read in one pass now, and so is a Gmail draft's own text with a long run of spaces. A hiding rule naming a
  class or id past ASCII (`.café`) is now applied, where it was counted as one that could not be read.
- **A Gmail or Resend attachment is the file the folder check admitted.** A link put in its place, or a folder above it
  swapped for one, after the check was followed, and what it led to was attached under the file's name. Now the draft,
  or the send, is refused: the file moved while it was being read.
- **Two libraries that read and write email addresses take their security releases.** postal-mime 4.2.1, which reads
  every sender's address and the send gate's recipients, no longer slows down on deeply nested mail and reads a domain
  with a space or a comment beside a dot the safe way. Nodemailer 10.6.1, which builds every Gmail message you send,
  includes 10.4.1's fix for mail that could go to a different domain than the one checked. Installing core now takes
  postal-mime 4.2.1 at least.

## 0.37.0

**Security fix.** On 0.36.0, a coding-agent session that a workflow started in a worktree could make the event service
run a program as you, outside the session. The worktree shares its repository's git config, and git runs a program
that config names (`core.fsmonitor`, or a filter beside a `.gitattributes`) the next time the event service makes a
worktree of that repository or cleans one up. Anyone who approved a workflow that makes a worktree and starts a session
in it, on 0.36.0, should update. Nobody else was exposed: no workflow made a worktree before 0.36.0.

**What.** The fix, and the five other items 0.36.0's security review left:
- git runs with every fixed-name program setting switched off, never reads the system's git config, and refuses a
  repository whose own config names a filter, diff or merge program, or pulls in another file, saying which key;
- a slow workflow step no longer holds up the event service: steps run beside it, four runs at a time;
- `runs cancel --interrupt` interrupts the session's turn at once;
- the record of a worktree an old run made is cleaned up once its folder is gone;
- Describe it's questions show your own values, and your answers go back to the model hidden;
- an approval ends with one line naming the workflow's limits.

**Why.** An independent review of the git surface (2026-10-28), which 0.36.0's own security review had left open,
confirmed the flaw against the real code. The owner, the same day: "let's make progress on all". The design is
`docs/superpowers/specs/2026-10-28-0370-design.md`.

**Impact.** A minor release, and a security fix: the background update installs it after 24 hours rather than 72, and
announces it at once.
- **A repository can now be refused.** If its own git config names a filter, diff or merge program, or an include, a
  run's worktree step is `refused` with `REPO_CONFIG_UNSAFE`, naming the key. `project scan` shows the folder as
  `unsafe-config`, and `project add` refuses it. If the key is yours (Git LFS set up with `git lfs install --local`,
  say), move it to your global config (`git lfs install`) or remove it. LFS in your global config keeps working.
- **Steps of different runs now overlap,** up to four at once. A run's own steps keep their order. A delivery or chain a
  step asks for goes out at the event service's next cycle, a few seconds later.
- **Approvals gain a line,** and the app's "This workflow does N things" counts it.
- No stored data migrates, and nothing is removed.
- **To use it:** update with `agentcomms update` and the app's own update, then restart your MCP clients.

**In detail**
- **Security fix: git in a folder a session can write to** (an independent review, 2026-10-28). On 0.36.0, anyone who
  approved a workflow that makes a worktree and starts a session in it was exposed. The worktree shares its checkout's
  git config, so the session could write a key there that names a program — `core.fsmonitor`, or a filter's `smudge`,
  `clean` or `process` beside a `.gitattributes` it committed — and git ran that program as you, outside the session,
  the next time the event service made a worktree of that project or cleaned one up. Turning off the repository's hooks
  didn't stop it. Update to 0.37.0. Now:
  - every git the event service runs overrides each fixed-name key that names a program, and never reads the system
    git config;
  - before it adds, checks out, checks or removes a worktree, it reads the repository's git config, and refuses a
    repository whose own config names a filter, diff or merge program, or an include (`REPO_CONFIG_UNSAFE`, naming the
    key and its scope, never its value);
  - a worktree is added with nothing checked out, and the config is read again before the checkout, so a filter planted
    in between never runs.

  **A refused repository** shows in the run view and the message's story as "the repository's own config names a
  program git would run (filter.x.process, local)". `project scan` passes its folders over as `unsafe-config`, with the
  key, and `project add` refuses them. If the key is yours — Git LFS set up with `git lfs install --local`, say — move it
  to your global config (`git lfs install`, or `git config --global`), or remove it (`git config --unset <key>` in the
  checkout). Then the folder works again. LFS in your global config, where `git lfs install` puts it, keeps working.
- **A slow workflow step no longer holds up the event service (§1).** The event service now starts a workflow's steps
  and goes on without waiting for them, so a find step whose relay is slow to answer, a worktree being made or a judge
  still thinking no longer delays new mail being read, other deliveries going out or the next round of work. Steps of
  different runs now run side by side, four at most; a run's own steps still run one at a time, in their order. A round
  of steps takes no new step after 5 seconds, and a key rotation still waits for the steps that are running.
- **`runs cancel --interrupt` interrupts the session's turn at once (§4).** It no longer waits for the step the engine
  is running to finish before it asks the relay, so its answer comes at once and says whether the turn was
  interrupted. Only the cleanup — removing a worktree that is still clean — waits for that step.
- **The worktrees of purged runs (§2):** once a run's history is purged, the event service looks at each worktree it
  made or kept, every 10 minutes and at most 100 at a time. One whose folder is gone, or is no longer a worktree of its
  checkout (`git worktree list --porcelain`, through the same git runner), loses its record, so Projects stops showing
  it. A worktree still on disk keeps its record, for you to remove, and one whose checkout can't be read is looked at
  again next time. The worktree itself is never touched.
- **Describe it's questions say your own values (§5):** a question or a choice the model writes about your draft shows
  your folder, address or template, never a placeholder such as `/redacted/folder-4821390712`. When you answer, your answers go back through the same
  placeholders as that round's draft, so a choice that names your folder reaches the model as its placeholder.
- **An approval names the limits (§6):** a workflow's approval ends with one numbered line of its limits, every one,
  defaults included, in the app's Approve view and the terminal preview alike: "At most 6 runs an hour, 2 at a time; at
  most 2 sessions started, 30 Linear writes and 120 events an hour; at most 5 worktrees a day; a run ends after 3
  days."
- **An MCP install reads all of what the client said.** When a client refused a server it already had, core could read
  the client's words only after it had settled, and report the client as unavailable (`PROVIDER_UNAVAILABLE`) instead
  of the refusal (`CONFIG`, "already has an MCP server called …"), depending on timing. It now waits for the client's
  output to end. Found by the release dry runs of 0.36.0 and 0.37.0 on macOS.

## 0.36.0

**What.** Workflows that branch, wait, finish the job and tell others, in the command line, the agents' tools and the
desktop app:
- **One list of workflows.** What were rules are workflows; a straight line is one shape a workflow can have, not a
  kind of its own. `agent-events workflow …`, and Events → Workflows in the app.
- **A workflow can be a graph of steps.** A condition or a judge; **Which project?**; find a session (in a project, a
  worktree, or the one that took this conversation); start one; make a worktree; hand the message over; wait for a
  turn's end, a free session or a time; a Linear issue, then a comment, a change or closing it; tell me; split; and
  raise an event. You draw it in the app's designer, write it as text, or describe it in your own words and have a
  model draft it (**Describe it**). Each run is shown step by step, and you can cancel it.
- **Projects.** A GitHub repository, its folders on this Mac, a profile and hints, found by a scan. **Which project?**
  chooses among them.
- **Events from workflows.** You tick, step by step, the events a workflow raises, or add a **Raise an event** step.
  Each is a CloudEvent named `<namespace>.<workflow>.<step>.<event>`. A subscriber you approve receives them live on
  this Mac (SSE or WebSocket) or by signed webhook, and a raised event can start another workflow about the same
  message.

**Why.** The owner, 2026-10-27: "a workflow designer based on a node-style thing: 1. An event comes in. 2. Conditions
are set. 3. If they are met, it continues. 4. It can search for the session and determine which session it is. 5. If
it's about that session, it goes there. 6. If the session is found, it goes there. 7. If not, search for another one. 8.
If no session was found, it goes to create a new session. 9. If it has to create a new session, you should check what
project it is in. 10. It should be creating a separate work tree, optionally or not. 11. On completion, I may also want
to say add part of this behaviour to this workflow, like create a Linear ticket. 12. … create instructions on what the
Linear ticket should contain. 13. When it finishes work, it should actually close the Linear ticket, and so on."
Then, on the prototype: "I may want to raise an event … Third-party things can listen to them"; "I don't think I
understood the difference between workflows and rules"; and "Emit events for every single node … It should be able to
raise custom events as well." The prototype is `docs/prototypes/2026-10-27-workflows/`, and the design is
`docs/superpowers/specs/2026-10-27-workflows-design.md`.

**Impact.** A minor release. Your workflows keep working as they are:
- **Nothing you have changes its bytes.** Every stored workflow version keeps its document and digest, and a version
  with no `flow` runs exactly as before. On its first start the event service's database moves to schema 34. That adds
  the tables for runs, projects, events and subscriptions, and rebuilds the deliveries table, copying every row, to
  admit the new kinds. An older `agent-events` then refuses to open the database, as after every schema change.
- **The word is "workflow".** `agent-events workflow …` and `workflows list` are the names, and `agent-events rule …`
  still works. The MCP tools keep their names (`events_rule_*`). The text's first line is `workflow <id>, version <n>`,
  and `rule …` still parses. Every message, preview and refusal says "workflow", so a script that matched the word
  "rule" in the output has to change.
- **Live streams now listen.** Before 0.36.0 nothing listened for a live-stream target: its frames were kept and never
  served. Now the event service starts a loopback listener for each subscriber version an active workflow's live-stream
  target binds, or one with an approved subscription, and closes it when that ends. A port another program holds shows
  as `PORT_IN_USE` in `subscribers list`. Frames reach an open stream as they are delivered, and replay from
  `Last-Event-ID`.
- **Webhook signing secrets made before 0.36.0 never signed.** They were made in base64url, which the signer refuses.
  So every delivery to a webhook target whose secret was generated failed with `BAD_DATA`. New secrets are standard
  base64. Rotate each webhook target's secret (`agent-events target secret rotate <target-id> --version <n>`) and give
  the receiver the new one. The old secret is left out of the overlap, so the new one signs at once.
- **Approving a workflow while the event service ran could undo it** (since 0.16.0). When the service's tick picked up
  the activation an approval was completing, the approval could report it cancelled when it was on. Or the workflow
  stayed on but refused every delivery until it was approved again. Now each tick resumes an activation only under its
  approval's own serialisation, from a fresh read.
- **A flow does nothing until you approve its version.** Its limits start low: 10 runs an hour, 2 at a time, 2 sessions
  started an hour, 5 worktrees a day. A session starts in the mode its step names (`manual`, `acceptEdits` or `plan`),
  never `bypassPermissions`.
- **Projects, runs and Describe it are yours alone.** No tool reads or runs them. An agent can check a workflow, read
  the step event catalogue, and propose a subscriber and prepare its approval, never approve it.
- **To use it:** update with `agentcomms update` and the app's own update. If you have webhook targets, rotate their
  secrets as above.

**In the desktop app**
- **Events → Workflows:** one list of every workflow with its version, approval, runs this week and last run; **New
  workflow…** from your words, an empty canvas or a copy.
- **The designer:** the canvas (drag a step from the palette, wire its outcomes), the text and the JSON, three views of
  one document, with the checks under them. Each step's settings have its events to tick, and the workflow's settings
  its limits, event names and chain. **Describe it…** drafts the workflow on your Claude subscription, or with the
  OpenRouter or Anthropic key you keep for Analyse. It marks each step with the words it came from and asks up to five
  questions.
- **Approve and try:** the approval lists the workflow's numbered effects. **Try** walks the flow with the outcomes you
  choose, or runs it on a recent message, as a "would".
- **The run view:** the version's graph lit along the path the run took, each step's time, outcome and wait ("Needs you
  in claude-stream"), the events it raised and who received them, and Cancel.
- **Projects** in the sidebar: the repositories found on this Mac, their folders, the sessions working in each (busy
  or idle), the profile and hints.
- **Events → Subscribers:** who receives which events, live or by webhook, its listener or address and backlog;
  **Add a subscriber…**, **Approve…**, **Remove**. Tokens and secrets are made at the terminal.
- **Messages:** a message's story follows its workflow: the project, the issue, the session, the turn's end, the events
  and the close. The lists say each run's story in a few words.

**In detail**
- **`@agentcomms/events`:** the `flow` document (`checkFlow`, `flowOf`, which draws a straight-line workflow as its
  graph) and `describeFlow`, the numbered effects an approval lists. The text grammar gains steps, arrows, events,
  Raise and chains, round-tripped. Appendix W is the step event catalogue v1, with `matchesEventPattern` and the
  CloudEvent's fixed attributes.
- **`@agentcomms/events-daemon`:**
  - **The engine and its steps:** one run per match; steps claimed and settled once, adopted after a crash, never two;
    splits, skips, limits (64 executed steps), expiry and cancel.
  - **What a step reaches:** git runs as you, without the repository's hooks, inside the project's worktree root.
    Linear changes reach only the issue the run made.
  - **Commands:** `runs list|show|cancel`, `projects list`, `project show|add|update|remove|scan`, `workflow
    check|describe|test-retained`, `workflow-events list|show`, `subscriber enable|approve|secret|url`, and `workflow
    show --version`.
  - **Delivering events:** a sealed event outbox; one dispatcher, at least once and in order per subscriber, apart from
    the run, bounded per workflow, overall and per subscriber. Live listeners serve SSE and push-only WebSocket (no
    library, the same token, origin and replay rules), and webhooks go out signed (Standard Webhooks). Chains stop at
    depth 3. A shadow version's events are dry-run records.
- **`@agentcomms/core`:** `TakeStore.threadHolder`, the session that took an earlier message in a conversation.
  Approvals gain the `subscription` activation kind.
- **Security review fixes before release** (an independent review of this release, 2026-10-27):
  - "The session that took this conversation" could be named by an agent: a command run from an agent's shell states
    its own Claude Code session id, so it could take a message as any session and send the conversation's next
    messages there. Now only a take by an agent window's own session counts, and the session found must work in the
    folder that window worked in, inside the relay's allowed roots and outside Agent Comms' own folders.
  - A live listener the event service no longer needs closes within a moment, whatever its clients do. Before, a
    request left half-sent on its port — which an agent could open from its shell before removing the subscriber —
    stalled the whole event service until that client went away. A listener also cuts a request whose headers take
    more than 10 seconds, and takes at most 64 connections.
  - A live stream whose reader leaves more than 1 MiB unread is closed rather than buffered for; it replays what it
    missed when it reconnects. A stream opened with the previous token closes when that token's five-minute overlap
    ends, not at its next frame, and a listener writes only its own subscriber's frames.
  - More than 64 subscribers waiting out a retry, or being sent to, no longer keep a later subscriber's events from
    going out.
  - A raised event's charge leaves after its hour, as other charges do, so raising stays quick however many events
    came before. A run's history — its steps, its events and their deliveries — goes when its decision's metadata does
    (90 days by default) instead of being kept for ever; a live run, an event still being delivered and a worktree that
    may still be on disk stay.
  - One workflow's held runs no longer stop another's. A sender could give one workflow a hundred held runs (its
    own runs-at-a-time kept them waiting, and a held run is never dropped), and every other workflow's runs then stayed
    held until they expired. Now each workflow's oldest held runs start as its own limits allow, and a workflow its
    limits hold is passed over.
  - `runs cancel` applies at once. It waited behind the engine's pass, which could first go on to the run's next
    steps: start a session, make a worktree, raise a notice. Now the run ends straight away; a step already under way
    settles nothing, so nothing after it runs, and the cancel answers without waiting for it.
  - A cancel stops the run's event being sent, and its frames aren't replayed. An event between its last check and
    its send still went out, and a live subscriber reconnecting without `Last-Event-ID` got the cancelled run's frames
    again. Now the send is stopped and the frames are deleted; the run's own `cancelled` event still goes out.
  - A run that ends at its 64th step cancels its deliveries still waiting, as every other ending does: a prompt
    queued on another branch could reach a session after the run had failed. And a step a limit holds is no longer
    counted again each time it wakes, so a limit that stays reached can't end a run at 64.
  - An agent could read your projects' folders and worktree roots in a Which project? step, through
    `events_rule_show` and the approval view. Now an agent sees each project's id and name, with `folders: []`,
    `worktreeRoot: null` and how many folders it has; you still see them in the app and at your terminal. Enabling a
    workflow whose projects changed is refused in one wording that names the step, not the project or its folders;
  - A webhook subscriber's approval named only the host, so on a shared host such as `hooks.zapier.com` you could
    approve events going to someone else's hook. Now it names the whole URL (a secret one by its host and port), the
    addresses it may connect to and how many times each event is tried, at the terminal and in the app;
  - Describe it's "Draft it again" sent the current draft as written, with your projects' folders, judge endpoints,
    webhook addresses and Linear, notify and session templates, though the box said it never does. Now the event
    service replaces each with a placeholder before the model reads the draft and puts your values back in its
    answer; a draft that does not read as a workflow goes as you wrote it, and the box says so;
  - A model's draft could write a step or a condition as `raw` JSON in a form the refusal missed (`raw{…}`, `match
    raw`, `match not raw`, a step's `if raw`). Now the parser reports every raw site (`ruleTextRawSites`, new in
    `@agentcomms/events`), and any one refuses the draft;
  - A two-letter quote such as "to", or the words of a choice the model itself offered, showed as "From your words".
    Now a note counts only when it quotes at least 12 characters and three whole words of your description or of an
    answer you typed.
- **Fixed while building it:**
  - a raised event goes out in the tick that raised it, and a subscriber's queue drains in order at once;
  - a subscriber that hangs slows no run;
  - a held message let through into a workflow keeps its thread;
  - a message whose hold ran out or was cancelled can be read, and its story says so in words.

## 0.35.0

**What.** Three things, each in the command line, the agents' tools and the desktop app:
- **Sessions take a message before they act on it.** When you turn it on for an account, one session takes a message
  and no other can act on it; it can hand it back ("not mine", with a reason) or mark it done, and you see who has
  each message. A rule's delivery offers the message to the window or session it names, which must still take it, and
  a message nobody takes within the time you set can remind you.
- **Search on this Mac.** What your agents read in Gmail and Slack, and the replies Agent Comms sent, kept on this Mac
  and searchable by words and, with a local model through Ollama, by meaning; a page per person. Off until you turn it
  on.
- **One MCP connection per app.** An app (Claude Code, Codex, Cursor, VS Code, Claude Desktop, or Manual) gets one
  entry, `agentcomms`, that brings every part you choose — Agent Comms itself, Gmail, Slack, Resend, WhatsApp, Events —
  through one gateway, with its own key. Several connections per app (one per project or profile), each changed later.

**Why.** The owner, 2026-10-26: "David messages me, the session checks and acknowledges it… The acknowledgement should
be mandatory so no other sessions are getting it… the session got the message and it determined this is not for me, so
it was just handed back"; "where can I find the place where I can see things like David messages me", with a local
vector database; and on the MCP screen, "I honestly thought I would have one single MCP server… what I want is
instances… add a new connection… choose the type… give it a name… generate a token… I could have multiple instances".
The screens were drawn first and approved (`docs/prototypes/2026-10-26-messages-lifecycle/`, and the connection boards in
`docs/prototypes/2026-10-26-0340-rework/`). The designs are `docs/superpowers/specs/2026-10-26-taking-messages-design.md`,
`2026-10-26-local-search-design.md` and `2026-10-26-single-server-design.md`.

**Impact.** A minor release. Nothing changes until you turn it on, except one default:
- **A channel's own `mcp install` now joins the app's connection** (`agent-gmail mcp install --client claude-code`
  adds Gmail to Claude Code's connection, or makes one with Agent Comms itself and Gmail). `--standalone` keeps the
  old separate entry; `--force`, `--print`, `--name` and `--client json` now need it.
- **Your existing MCP entries keep working.** `agentcomms connection migrate` moves an app's separate entries into one
  connection, when you ask, and `--undo` puts them back.
- **Taking is off for every account** until you turn it on (Settings → Taking messages, or `agentcomms taking`). Turning
  "must take" off again, a 👀 on taking, quieting the reminder and making it wait longer are approved like any
  loosening.
- **Search is off** until you turn it on; what it keeps follows Activity's days, and Delete everything removes it and
  its key. Its text is encrypted at rest; its words index holds keyed hashes of words, never the words; the vectors are
  not encrypted, and the screens say so.
- **Approvals say which connection asked** (`preparedBy`); 0.34 reads these records unchanged.
- **To use it:** update with `agentcomms update` and the app's own update, then restart your MCP clients. To move an
  app to one connection: the app's MCP connections → Move to one entry…, or `agentcomms connection migrate`.

**In the desktop app**
- **Messages:** who has each message — Taken by an agent, Handed back, Nobody took it — with the story's **Who has it**:
  Take back, Give to… and I'll handle it, applied at once; filters for Nobody took it and Handed back.
- **Queue:** a **Not taken** tab, counted in its badge.
- **Settings → Taking messages,** mirrored in each account's Agents here.
- **People,** **Ask about past messages** (Messages' second tab) and **Settings → Search on this Mac.**
- **MCP connections:** each connection with its status and last use; **Add a connection** step by step, ending with
  what was written and what to restart (for Manual, the snippet with its key, shown once); a connection's page with
  Rename, Rotate key, Change parts (narrowing at once, widening approved) and Remove; **Move to one entry…** with Undo;
  and "Used by" in Activity.

**In detail**
- **Taking** (`@agentcomms/core`, the channels, `@agentcomms/events-daemon`): `agentcomms taking <account> …` and
  `comms_taking`; `gmail_take`/`gmail_taken`, `slack_take`/`slack_taken`, `resend_take`/`resend_taken`; `agentcomms
  takes list|release|give|keep` for you. A rule's delivery offers the message to the lane's window (until it is woken,
  at most the account's reminder time) or to the session it posts to (15 minutes); the session still takes it itself.
  A session's prompt says until when. `events_lane_item` says who has the message, in closed words. Over MCP, other
  sessions are never named. An agent's shell that joined no window is never you: where a take is required it is
  refused with `NO_SESSION`. Turning "must take" off, a 👀 on taking, notify off and a longer wait are approved; the
  rest applies at once. A `done` lapses after 30 days.
- **Search** (`@agentcomms/core`): `agentcomms search status|query|people|person|show|index|rebuild|link|unlink|label|
  on|off|accounts|model|delete`. No agent searches, over MCP or from its shell, and Delete everything is yours alone.
  The words index holds keyed hashes of words, not the words, and keeps no word order; a pruned message's words leave
  the file. Gmail's send-as addresses count as you. More of Activity's days, while Search keeps words, says so in its
  preview. Meaning comes only from Ollama at a loopback address, with a model from the reviewed list.
- **Connections** (`@agentcomms/core`): `agentcomms connection add|list|show|change|rename|key replace|remove|migrate`,
  with matching `comms_connection_*` tools and `agentcomms mcp --connection <id>`, the gateway. A connection's key is
  stored only as its SHA-256 and checked in constant time; the parts start without it. It is not a password: any
  process running as you can read it from the app's config, and the gateway's own environment shows it while it runs.
  `connection list` says which connections a migration made, and `migrate --undo` refuses the rest and pins by id.
  `activity sessions` names the connection a session used; `channels --json` says what each part takes. Approvals say
  which connection asked (`preparedBy`), as the gateway reports it.
- **Security review fixes before release** (an independent review of this release, 2026-10-27):
  - Removing a connection whose entry shadows a wider one (one project's, over the app's every-folder connection) is
    approved like any loosening; its preview says what agents there would use instead.
  - An agent can rename, re-key or remove only its own connection; every preview names a connection by app, place and
    id; the gateway's instructions no longer carry a connection's name.
  - The gateway stops serving when `config.json` becomes unreadable; a re-key never writes back an entry you removed.
  - An agent can change the parts of only its own connection, narrowing included; a remove checked while the app's
    config can't be read waits for you; a new connection name can't hold brackets or "…".
  - A refusal caused by an agent's marker in your own shell names the variable and how to clear it (`CODEX_HOME` is
    one people export).
  - When Activity's settings can't be read, Search keeps words 30 days, not a year.
  - The take and search fixes above (`NO_SESSION`, lapsing offers, hashed words, the retention line, Delete
    everything).
- **Gmail's setup** joins the connection like `mcp install`, and leaves a Gmail part kept to another mailbox alone,
  printing the `connection change` command that would reach the new one.

## 0.34.0

**What.** The desktop app explains itself, and wears cue-ui's soft look:
- **Your agents** (was Agent): what people see when an agent writes for you, a Slack message and an email From line
  with your tag, then your name, the word after it and the exceptions, each changed in the app.
- **Each account has a page,** with **Agents here**: what agents may do there, how their messages look in a Slack
  workspace, and the replies you approved in advance.
- **Events → Service in plain words,** with **Switch on…** approved in the app and **Switch off**; **Deliveries** says
  when a rule is in dry-run, and what can reach an agent.
- **Connections in plain words:** "starts an older Agent Comms", by the same yardstick as `update`, with **Bring
  everything up to date**; several servers added to an app in one approval.
- **The soft look from cue-ui 0.34.0,** with gliding marks, a two-finger swipe between tabs, and a **Typeface** choice:
  Inter or SF Pro.
- **Doctor's checks** keep their names readable beside a long result.

The command line and the MCP servers gain what these need: `--app-approval` on `label`, `behaviour` and `update`,
`mcp install --server <a,b,c>`, `agent-events collection approve`, and `disable-all` saying what it did.

**Why.** The owner tried the 0.34 test build and could not read it: "I don't understand what it says behind
'core'", "It says it's running, but below it says 'collecting off.' Why?", "the agent itself is not really
understandable". The screens were redrawn first, as a prototype the owner approved ("the UI looks good"), kept in
`docs/prototypes/2026-10-26-0340-rework/`. cue-ui shipped the soft look the 0.28.0 redesign had drawn locally (CUE-571).
The design is `docs/superpowers/specs/2026-10-26-desktop-0340-design.md`.

**Impact.** A minor release. Everything is added; nothing is renamed or removed, and nothing needs migrating.
- **More is approved in the app, on macOS:** your agents' word, name and exceptions, a Slack workspace's style, what
  agents may do on an account, switching the event service on, and updating Agent Comms. On Windows and Linux each
  still goes to the terminal, and anything that only narrows still applies at once.
- **The test build changes only its own test profile:** it refuses to approve anything that would touch your real
  folders or apps, and its event service accepts the test build only on the test profile's own state.
- **Agents see less:** the approval view an agent gets, through its tools or its own terminal, carries no challenge;
  a refusal is audited as the app's only when the app it really was.
- **Your look resets once:** a look picked in 0.28 to 0.33 is not carried over; the app opens once on soft at the
  normal rung. Pick cue or terminal, a density, a mode or a typeface again, and it stays.
- **To use it:** update with `agentcomms update` and the app's own update, then restart your MCP clients.

**In the desktop app**
- **Your agents** replaces Agent: the previews, Your name and The word after it (each Change… approved in the app),
  Exceptions with Add… and Remove, and one line per account opening its page.
- **Accounts:** each account opens its page, with About and **Agents here**:
  - **What agents may do here:** a switch per act; off applies at once, on asks you to approve it in the app. Slack
    adds overrides for one conversation, Gmail for some people.
  - **How their messages look here** (Slack): as the Agent Comms app, or as you, tagged, each with a preview.
  - **Replies approved in advance** (Slack): each one's contents, places, limits and end, with End and End all.
- **Events → Service:** Switched off, On or Paused, each in a sentence that says what it means, with Switch on…,
  Pause, Resume and Switch off where each does something. **Deliveries:** a dry-run line for a rule in dry-run, a
  Dry-run log filter, removed records folded, and **Something reached your agent?**.
- **Connections:** older entries said in plain words, Bring everything up to date, Change… adding several servers in
  one approval, and the test build's banner.
- **The look:** cue-ui's soft preset (the `soft` style set and the `glaze` finish) in place of the app's own copy; the
  chosen tab, segment and sidebar item glide; two fingers swipe between tabs; reduced motion is respected; the palette
  menu's **Typeface** offers Inter (bundled) and SF Pro (macOS's own face).
- **Doctor:** a check's name keeps a third of its row beside a long result, and a fix has its own line.

**In detail**
- **App approval in core** (`@agentcomms/core`): `--app-approval <id>` now works on `label word|name|rule|icon|style`,
  `behaviour allow|clear` and `update`, as on `mcp install` since 0.32.0. It counts only from the attested app on
  macOS; elsewhere, or from an agent, the command refuses with `APPROVAL_REQUIRED` (exit 10) and names the words to
  type. An approval handed another change than the one it previewed is void (`APPROVAL_VOID`). The test build's
  approval counts only when every folder the command touches is inside its marked test profile, judged from the
  account's own home, not from the environment.
- **Several servers in one install** (`@agentcomms/core`): `mcp install --client <c> --server core,gmail,events` and
  `comms_server_install` with `servers`: one preview, one approval bound to that list and order, registered in order
  and stopped at the first that fails, naming what was and was not registered.
- **Switch on, approved in the app** (`@agentcomms/events-daemon`): `agent-events collection approve <approval-id>
  --digest <digest>` approves the pending `enable-all` from the attested app; the terminal's `approve <id>` still
  works. `disable-all` returns `said`, a sentence of what it did. The event service accepts a test-build approval only
  on the test profile's own state folder.
- **No challenge for an agent** (`@agentcomms/events-daemon`): `events_approval_view`, and `approval view` in an
  agent's shell, return the preview without a challenge, so nothing an agent holds can approve, and an agent's look no
  longer replaces the challenge you are typing.
- **Audit:** a refusal is recorded as the app's only for an attested app; a mismatched digest is `refused`.
- **cue-ui 0.34.0:** `@cueplusplus/ui` and `@cueplusplus/tokens` 0.34.0, `@cueplusplus/theme-soft` 1.0.0, with
  `@fontsource-variable/inter` and `@fontsource/ibm-plex-mono` 5.3.0 (OFL-1.1) bundled. The approved mockup is kept in
  `docs/prototypes/2026-10-24-soft-look/`.

## 0.33.0

**What.** Rules you can edit, analyse, and have act:
- **Edit a rule in the app,** visually or as text. Each mistake is shown as you type, with its line.
- **Analyse** suggests how to sharpen each part of a rule, and changes nothing until you say so.
- **Two new things a rule can do:** add an issue in Linear, or hand the message to a coding-agent session that your
  claude-stream relay runs. If that session is busy, the message waits its turn.
- **What a target is told** can be fixed text, fields mapped from the message, a model's words, or a file.

The command line and the MCP servers gain the commands behind these: `rule analyse`, `judge show`, `integration show
linear`, `session-queue list|drop`, and the `linear` and `anthropic` provider keys.

**Why.** While reviewing the 0.32 prototype, the owner asked for four things:
- to edit a rule "visually or as text";
- an Analyse that gives "a more enriched version of the rules";
- targets that "add to Linear" and "post message to session … if it's not present, create a new session … if the
  session is busy, enqueue it";
- context that is "generated by an LLM, fixed by us, or just something derived from the inputs … Currently, we cannot
  handle that."

The screens were prototyped first and approved, in `docs/prototypes/2026-10-26-0320/`. The design is
`docs/superpowers/specs/2026-10-26-rules-that-act-0330-design.md`. The Agents screen and the digital twin were
prototyped and specified there too, and are not built: the Agents screen waits on claude-stream.

**Impact.** A minor release. Everything is added; nothing is renamed or removed.
- **Migrations:** five event service migrations run on their own:
  - 29: a key slot for Anthropic;
  - 30: a key slot for Linear;
  - 31: a delivery's Linear issue;
  - 32: the session target and its busy queue;
  - 33: a judged decision's sending domain.
- **Behaviour changes to know about:**
  - **On Windows and Linux, these changes are made at a terminal:** `judge setup`, `provider key set|remove`,
    `integration set agent-sessions` and `mcp install --app-approval`. Nothing there attests that the app started
    them, so from anywhere else they refuse with exit 10, `ORIGIN_UNATTESTED`, and change nothing. The app offers Do it
    in Terminal. Nothing changes on macOS.
  - **A judged decision keeps the sender's domain,** never the address, encrypted. It is kept only while the rule keeps
    the message's content.
  - **New addresses the event service may reach,** each only when you use it:
    - `api.linear.app`, for a rule that adds Linear issues;
    - OpenRouter or Anthropic, when you press Analyse;
    - your own claude-stream relay on this machine, for a session target.
- **Agent sessions need claude-stream.** It is not part of Agent Comms. A session target does nothing until you name
  its relay in Settings → Integrations, or with `integration set agent-sessions`.
- **To use it:** update with `agentcomms update` and the app's own update, then restart your MCP clients.

**In the desktop app**
- **Events → Rules:**
  - **New rule… and Edit…** open the rule editor. You can edit as Visual, Text or Advanced: JSON. Visual has five
    parts:
    - When;
    - Which messages;
    - Ask a judge;
    - Then do;
    - What's kept, and the limit.
  - **Text is checked as you type.** A part the visual editor has no control for stays as text, and is never dropped.
  - **The judge picker** offers every live judge.
  - **Then do** can:
    - put a message in the Queue;
    - send it to an agent session;
    - add an issue in Linear;
    - send it to a webhook;
    - stream it to subscribers;
    - write it in the dry-run log.
  - **Analyse** suggests changes to each part, using your OpenRouter or Anthropic key. You see every change before it
    is made.
  - **Review and approve** says everything a target is given:
    - a session's every context part;
    - a Linear issue's team, labels, assignee, title and description;
    - where each mapped field comes from;
    - that claude-stream journals each prompt.

    On Windows and Linux it offers Approve in Terminal.
- **Settings → AI providers:** a row for an Anthropic key, for Analyse.
- **Settings → Integrations** (new):
  - **Connect Linear…** with a personal API key;
  - **Agent sessions:** where your claude-stream relay is.
- **Events → Deliveries:**
  - **Waiting for a session** shows each match waiting for a busy session, and since when. Drop… asks first.
  - **A Linear delivery** names the issue it added, with Open in Linear.
- **On Windows and Linux:**
  - **Do it in Terminal** for judge setup, provider keys, Linear and the relay;
  - **Approve in Terminal** in Connections.

**In detail**

- **A rule as text** (`@agentcomms/events`): `printRuleText` writes a rule as the short language the app's text editor
  shows (`when a new message arrives in cue/gmail, in the inbox`, `match any`, `ask`, `then`, `keep`, `at most`), and
  `parseRuleText` reads it back to the same document, with each mistake's line and column. Anything the text has no
  words for is kept as `raw` JSON, so nothing is dropped. The grammar is in `packages/events/src/rule-text/GRAMMAR.md`.
- **Analyse** (`@agentcomms/events-daemon`): `agent-events rule analyse <ruleId> [--draft -] --json` suggests how to
  improve a rule part by part — from its own text and content-free counts of its last 30 days (a sending domain the
  judge always refused, a bar between kept and dismissed scores, a rule that never matched), and from a model on your
  own OpenRouter or Anthropic key for the judge's question, a session's text and a Linear title — and never applies
  one. It reads and sends no message content, and runs only at your terminal or in the app. `provider key set` takes
  `anthropic`; a judged decision now keeps its sender's domain, never the address, encrypted and apart from its
  metadata, only as long as the rule keeps the message's content. Two automatic migrations: 29 gives Anthropic a key
  slot, and 33 keeps the sending domains.
- **A rule can add a Linear issue** (`@agentcomms/events-daemon`, `@agentcomms/events`):
  - **The key:** your Linear personal API key is kept beside the AI provider keys: `agent-events provider key set
    linear`, from the app or your own terminal, never from an agent. `provider list` names Linear too.
  - **What it can see:** `agent-events integration show linear [--team CUE] --json` gives the workspace and teams the
    key can see, and a team's labels — the person's read for Settings → Integrations, refused inside an MCP server.
  - **The target:** `{ kind: "linear", team, title, description, labels, assignee }`. The title and description are
    text with `{{field}}` slots, each naming one of the rule's mapped fields, checked when the rule is activated; a
    model-written one comes with the session target. The approval preview names the team, the labels, the assignee
    and which fields fill the title and description. The rule text says it: `linear issue billing-issues, version 1,
    in team CUE, label Billing, assigned to me`.
  - **A slot's value stays text:** in the description every slot's value — what the sender wrote, or a constant the
    rule's mapping sets — is a block quote labelled with who wrote it, inside a code block, where Linear makes no link
    or mention from a URL, `@name` or issue id; in the title it is flattened to one line.
  - **Checked against Linear:** when you enable the rule with a Linear key kept, each team key must be the team its id
    names in Linear, and each label name its id's (`LINEAR_TEAM_MISMATCH`, `LINEAR_LABEL_MISMATCH`), so the approval
    cannot name one team and send to another. With no key the check is skipped, and the approval says so.
  - **Delivery:** one `issueCreate` through the pinned connection to `api.linear.app/graphql`, the one Linear address
    the event service may reach. A rate limit or a 5xx is tried again as a webhook's failure is; Linear refusing it
    fails at once with Linear's code. A retry never adds a second issue: each try looks for the issue by its own id
    first. `deliveries list` and `delivery show` name the issue (`linear: { identifier, url }`), never what it says.
  - **Migrations:** two event service migrations run on their own: 30, a key slot for Linear, and 31, a delivery that
    can record its Linear issue.
- **Agent sessions, through claude-stream** (`@agentcomms/events`, `@agentcomms/events-daemon`): a rule's `session`
  target hands each match to a coding-agent session your claude-stream relay runs — the one working in a folder,
  started there with Claude Code or Codex if there is none, or the one behind the window you bound to a lane — in the
  mode the rule fixes (`manual` by default; `bypassPermissions` is refused). Its context is fixed text, the mapped
  fields, a model's words (on your OpenRouter or Anthropic key) and a file (at most 64 KB, under an allowed folder), in
  a fixed frame with sender material in the untrusted-content envelope. A busy session queues the match until its run
  ends; `session-queue list|drop` show and drop what waits, and a bound window sees its own lane's with
  `events_session_queue_list`. `integration show|set agent-sessions` says where the relay is — yours to set, from the
  app or your terminal. The rule text prints and parses the `session` block. One automatic migration, 32, admits the
  session kind and adds the content-free busy queue.
  - **From the security review:** the control token goes only to a port your own process listens on (checked with
    `lsof` on macOS and `/proc/net/tcp` on Linux; not on Windows), and is read from the opened file itself. Only a live
    run's 409 is busy. A busy session never fails a match: it waits until the session is free or the match expires,
    tried further apart the longer it has waited (at most every five minutes), and only other failures count towards
    the 12 that fail it. A session since watched, fenced or moved is left, and a match starts at most one session: if
    the relay fences or moves it, the match fails (`SESSION_FENCED`, `SESSION_MOVED`). The context is resolved once for
    each match, so a model part runs once; a waiting match sends a file's text only while its folder is still allowed,
    and a failed one keeps none of it. A record that does not open ends its delivery. A file part is read only when it
    is a plain file of yours with no other name, never from Agent Comms' own folders, under a deadline; a relay root of
    `/` or your home folder is ignored. A file's text goes inside the untrusted-content envelope. A lane session
    target's counts stay out of an unbound window. The approval preview and the README say that claude-stream journals
    each prompt, the sender's words included, under its own retention.
- **A judge's exact document** (`@agentcomms/events-daemon`): `agent-events judge show <judgeId> [--version <n>] --json`
  and the MCP tool `events_judge_show` give one judge version's canonical document — kind, provider, model, endpoint,
  prompt template, protocol — with its digest and whether it is live or revoked, so the app's rule editor can embed any
  judge in a rule, not only one another rule already carries. A judge's key is never part of its document.
- **On Windows and Linux, changes go through a terminal** (`@agentcomms/events-daemon`, the security review's second
  look): nothing there attests that the app started a command, so `judge setup`, `provider key set|remove` and
  `integration set agent-sessions`, as `rule approve` already did, refuse an origin nothing attests with
  `APPROVAL_REQUIRED` (exit 10, `ORIGIN_UNATTESTED`), naming the words to type at your terminal; the event service
  refuses it too and audits the refusal. The app offers Do it in Terminal. On macOS nothing changes, and
  `approvedVia: app`, judge setup's included, now always means the attested app. `rule analyse` changes nothing and
  keeps its rule.
- **Adding a server to an app is approved at a terminal on Windows and Linux** (`@agentcomms/core`, the desktop app;
  the same second look): `mcp install --app-approval` from an origin nothing attests is refused with
  `APPROVAL_REQUIRED` (exit 10, `ORIGIN_UNATTESTED`), audited, and changes nothing; the approval still waits.
  Connections there offers Approve in Terminal from the start, and on macOS too whenever core answers exit 10.
- **Tests never look in your real home** (repository): under the test preload, the event service and core refuse the
  account's own home wherever they would look for user state — the claude-stream relay, the apps' MCP configs, a
  client's command, the update job, the managed shims, Agent Comms' own folders — and a test process that caught that
  refusal fails at exit. Every test that starts the event service gives it a temporary home.

## 0.32.0

**What.** The app answers the owner's feedback of 2026-10-26, item by item:
- **Judges and keys in the app:** Jev and a local model server are set up in Events → Judges, and Settings → AI providers
  keeps the TypeSafe and OpenRouter keys.
- **Readable rules and deliveries:** Rules and Deliveries read in plain words, and each one opens to show its details.
- **The 1970 date is gone.**
- **Messages:** a new screen shows what happened to each message that came in.
- **Connections:** a new screen shows which apps have which servers.
- **The test build tells you it is one.**

The command line and the MCP servers gain the reads and fields these screens need.

**Why.** The owner installed 0.30.0, opened the app and found it hard to use:
- turning a judge on meant the Terminal;
- a key had no home;
- rules and deliveries were raw database rows ("mail subject version 1 state active and approval and activation", "the
  next try is always 1970");
- nothing answered the question they care about most: "something has come in. Did we acknowledge it? Did we reply to
  it? Is it something that has been passed over to a session, or was it proactively read by a session?"

The screens were drawn first, as a prototype the owner approved ("perfect"), kept in the repository at
`docs/prototypes/2026-10-26-0320/`.

**Impact.** A minor release. Everything is added; nothing is renamed or removed.
- **Migrations:** three database migrations in the event service run on their own: provider keys, a queue item's
  history, and clearing `next_at`.
- **Behaviour changes to know about:**
  - **The dry-run log** (`dryrun list` and `dryrun show`) is now readable with `--json` outside an MCP server, so the
    app can show it, like the queue's content since 0.30.0.
  - **`delivery drop`** also stops a delivery that is waiting or will be tried again.
  - **Every MCP server marks its own process,** so commands only the person may run refuse inside any of them.
  - **Approvals from the app:** a change can now be approved in the desktop app. That covers turning a judge on, and
    adding a server to an app from Connections. The audit records it as approved in the app. Everything else stays at
    the terminal, as before.
- **To use it:** update with `agentcomms update` and the app's own update, then restart your MCP clients.

**In the desktop app**
- **Events → Judges:**
  - **Set up…** for Jev, choosing OpenRouter or TypeSafe directly (a provider without a key is greyed out), and for a
    local model server (Ollama's System One, on this Mac).
  - Turn off applies at once.
  - Laya reads "Not available yet".
- **Settings → AI providers:** add, replace or remove the TypeSafe and OpenRouter keys. A key is never shown again
  once saved, and removing one a judge uses names that judge first.
- **Events → Rules:**
  - one card per rule, with the rule as a sentence, its state and its week;
  - opening it shows what it watches, which messages, the judge, where they go, what's kept, the limit, its versions
    and, folded away, the technical ids explained.
- **Events → Deliveries:**
  - "rule → where it went", with the state in plain words, and no 1970;
  - a delivery's page shows the message, why it was passed on, a dry run's record (the sender's words marked as
    outside text) and its tries, with Try now and Stop trying.
- **Messages** (new): each message that came in, how far it got, and the steps on the way. Opening one shows its story,
  built from what Agent Comms saw.
- **Connections** (new):
  - Claude Code, Claude Desktop, Codex and Cursor against the six servers, and when each was last used;
  - who can reach the servers: local windows yes, cloud sessions no;
  - Change… adds a server once you approve it in the app, and removes one at once.
- **The test build:** an orange "TEST BUILD" band naming its branch and commit, the name "Agent Comms Test" and the
  test profile's folder, and its tray says so too. A released app looks as before.

**Activity ties a reply to the message it answers** (Task E of the owner's 2026-10-26 feedback, for the app's Messages
screen).

- **New ids on existing activity lines.** Every field is new, and none was removed or renamed.
  - Gmail: a reply draft (`gmail.draft.reply`) names the message it answers and its thread (`replyTo`), and the draft
    it made (`draftId`). A forward answers nothing, so it has no `replyTo`.
  - Gmail: preparing a send (`gmail.send.prepare`) names its `draftId`. When the draft answers a message in this
    mailbox, it also names that message (`replyTo`). The prepare already proves this, so Gmail is asked nothing more.
  - Gmail: a send (`gmail.send.execute`) names the draft it sent (`draftId`) and the thread Gmail filed it in
    (`threadId`).
  - Slack: a post (`slack.post.send`) names its conversation by id (`channelId`) and the thread it went into
    (`thread`: the parent's ts, or null for a new message).
  - Slack: a history read (`slack.read`) names its conversation by id (`channelId`), beside the name it already kept.
  - Slack: an acknowledgement under a standing approval (`slack.ack`) says what it did (`act`: `reply` or `reaction`),
    so a message an agent answered reads apart from one it only marked seen.
- **`agentcomms activity items [--since <ms>] [--ids <id,…>] --json`** lists every call that names an item, grouped
  by the item. A Gmail message keeps its id, and a Slack message is `<channelId>/<ts>`. Each line names the window
  (key, folder, client), the operation, when it ran and how it ended, with `replyTo`, `thread`, `draftId` and `act`
  where it has them. A line appears under each item it names and each item it links to, so a message leads to its
  reply draft, and that draft to its send. Subjects and senders are the sender's words, returned in the
  untrusted-content envelope. It is the person's view: refused inside an MCP server's process (exit 10), with no MCP
  tool, like `agentcomms activity show`.
- **Every MCP server marks its own process as it starts.** Core's server and the Gmail, Slack, Resend and WhatsApp
  servers now set `AGENTCOMMS_MCP_SERVER`, as the event service's already did, and `@agentcomms/gmail-mcp` does too.
  Every program a server starts inherits the mark, so `agentcomms activity items` and the event service's person-only
  reads refuse there as well. Your terminal is not marked, and nor is a shell an agent's client runs itself.
- **`agentcomms mcp uninstall --client <c> --server <s>`**, and `comms_server_uninstall` from a chat, take one server
  out of one client. They remove every user-scope entry that starts it, whatever it is called. This is a tightening:
  it applies at once and asks nobody. Each removed entry is saved first, owner-only, and the change is audited.
  - A project's own entry is left in place, and the result says where it is.
  - A config file with comments is left as it was, and so is an entry whose client command can't be found. The result
    names each.
  - The client keeps the server running until it restarts. `agentcomms mcp prune` is unchanged: it removes
    runtimes, never a registration.

**What happened to a message, in the event service.** The owner asked: "something has come in. Did we acknowledge it?
Did we reply to it? Is it something that has been passed over to a session, or was it proactively read by a session?"
The event service now keeps and gives the part it sees; the app's Messages screen comes after the owner's feedback on
its prototype.

- **`agent-events messages list --json`** gives each message the event service observed, newest first: what each rule
  decided and what its judge answered, where each delivery went, the queue item it became and what happened to that
  item. It looks back 30 days and gives 100 at a time by default (`--since`, `--before`, `--limit`), with a `next` to
  pass back for the page after.
- **`agent-events message show <event-id> --json`** gives one of them, with every line of its queue item's history.
- **Each message carries its source's own ids:** a Gmail message id, a Slack channel and ts, a WhatsApp chat and
  message id, a Resend email id. These are what the app joins a message to its Gmail or Slack link and to the activity
  log with. When the queue kept a summary, it also carries the sender and subject, marked as from outside.
- **Queue items keep a history:** woken (a lane's bound window was woken for it), read (that window read it), done,
  dismissed and reopened, each saying whether an agent window did it, and which, or you did, at the terminal or in the
  app. It goes when the item goes.
- **Only you see it.** Both commands refuse inside the event service's MCP server, and no MCP tool returns a message's
  story or an item's history. The history never enters the activity log, so no agent's activity view can name an item
  in a lane bound to another window.
- **One automatic database change** adds the history table and two indexes. Nothing is asked of you.

**Rules and deliveries you can read.** The owner opened the app's Events screens and found raw database rows: "mail
subject version 1 state active and approval and activation", and a next try "always 1970".

- **No more 1970.** A delivered dry-run, queue or SSE delivery kept the "due now" time it started with, which the app
  showed as a next try on 1 January 1970. Delivering now clears it, and a migration clears it on the rows already
  delivered, cancelled or expired.
- **A rule in plain words.** `agent-events rule show <rule-id>` (and `events_rule_show`) gives each version with when
  it was switched on, replaced or revoked, a one-sentence `summary` such as "When mail arrives in cue/gmail with
  'invoice' in the subject, ask Jev '…'. If it says yes, put it in the Queue, lane billing.", and what it did in the
  last 7 days: matched, judged yes and no, held, delivered and failed (over MCP, not for a lane the window isn't
  bound to). Every word the rule's author wrote is marked as theirs. The approval preview at the terminal says the rule the same way, above the JSON you approve, the author's
  text in escaped double quotes it cannot close. These fields
  are added: nothing is renamed or removed.
- **Deliveries say where they went.** `deliveries list` rows gain the target's kind, the last try's answer, the
  decision and event they came from, when they were delivered where a log keeps that, and when one failed for good.
- **One delivery's details:** `agent-events delivery show <delivery-id>` gives its decision and the judge's answer, the
  message it came from by its own ids (a Gmail message id, a Slack channel and ts), and where it went (a webhook by its
  host only). It is yours, at a terminal or in the app: inside the event service's MCP server it is refused, and no
  tool reads it.
- **Stop trying.** `agent-events delivery drop <delivery-id>` (and `events_delivery_drop`) now also stops a delivery
  that is waiting or will be tried again: it is cancelled at once, its payload and next try gone, and no later tick
  tries it. A dead letter's drop is unchanged. One being sent right now is refused with the reason
  `DELIVERY_IN_FLIGHT`. Stopping is yours, at a terminal or in the app, like clearing the queue: over MCP a window
  may stop only a delivery in the lane it is bound to (it can't even see another lane's), and `delivery drop` inside
  the event service's MCP server stops none. A dead letter's drop works over MCP as before.
- **The dry-run log in the app.** `dryrun list` and `dryrun show` worked only at an interactive terminal, so the app,
  which reads with `--json`, could not open the log the design gives it. They now refuse only inside the event
  service's MCP server, like the queue's own content reads; `dryrun show --json` gives the record as data, each field
  the sender controls, addresses included, inside the untrusted-content envelope, for the app to show as outside text. As with the queue, a shell an agent runs as you is not refused. The log keeps each entry 24
  hours at most.

## 0.31.0

**Routing: a lane wakes the agent window you bind to it.** The third step the owner asked for, after activity and the
queue: "when David is messaging me on Slack", route it to the right agent session.

- **A lane is a queue with a name.** A rule can send its matches to lane `david`, as it sends them to a queue. You
  approve that the lane's items may be read by the window you bind, with the rule, as every target is approved.
- **You bind a window to a lane, at a terminal:** `agent-events lane bind david --window <id>`. The app's Queue screen
  has a Lanes tab, with **Bind a window…**, which lists your recent agent windows and opens Terminal with the command,
  and **Unbind**, which applies at once. An agent can ask for its own window's id (`events_lane_whoami`) to tell you
  what to bind, but it can't bind itself through MCP.
- **The bound window wakes on its own.** In Claude Code, `events_watch` waits as an MCP task. When a new item arrives,
  the idle window starts working without you typing, told only "1 new item in lane david (Slack, rule …): read it with
  events_lane_item". It never gets the sender's words in that notice. It reads the item through `events_lane_item`,
  marked as from outside, and then watches again. `events_wait` waits up to 50 seconds for clients without tasks.
- **Who sees what:** only the bound window may read a lane's items, and only those that arrive after it was bound.
  Every other agent window sees no lane items at all, not even in the queue tools. You see everything in the app and
  at the terminal.
- **The event service's MCP server now speaks the newer MCP protocol (2026-07-28)** that tasks need, and still serves
  clients on the older one.
- **What doesn't change:** a queue without a lane works as in 0.30.0. Windows that can't be identified (on Windows, or
  a server started in your home folder without a Claude Code session id) can't bind yet, and are told why.

## 0.30.0

**The action queue: matches you work through, in the app.** The second step the owner asked for, after activity: a
rule can now send its matches to a **queue**, and each match becomes an item you mark done or dismiss.

- **A new target kind, `queue`,** in the event service. Like the dry-run target, it makes no network call: each match
  is kept encrypted on this machine, for 7 days by default and 30 at most.
- **Each item says:**
  - where it came from (channel and account), from whom, and the subject or first words, all marked *From outside*;
  - which rule matched;
  - **what the judge said:** Jev's or your local model's answer and how sure it was, "no longer kept" once the
    decision's record has expired, or "you let it through" for one you released from a hold.
- **The Queue screen,** first in the sidebar after Overview, with the open count:
  - tabs for Open, Done and Dismissed;
  - filters by rule and channel;
  - Done, Dismiss and Reopen on each item, and Open in Gmail or Open in Slack when the item has a link;
  - Clear, which removes done and dismissed items now.
  
  Overview gains a Queue tile.
- **At a terminal:** `agent-events queue list`, `show`, `items`, `counts`, `done`, `dismiss`, `reopen` and `clear`.
- **What an agent may do:** see the content-free list (`events_queue_items`: ids, rules, states and times) and the
  counts, and mark items done, dismissed or reopened. It never reads who sent an item or what it says: that is for
  you, in the app or at a terminal.
- **A rule that sends to the queue must keep the sender and the subject** (or the first words), or it is refused,
  naming what is missing. Nothing is fetched to fill an item in.
- **Tightening a rule removes its items,** as it always removed its deliveries; the change says first how many open
  items will go.
- **What doesn't change:** every other target, and the approval for every new rule and target.

## 0.29.0

**Activity: what your agents read, were told about, did and sent, by agent window, kept private on this machine.**
The owner asked for an audit of what agent sessions read and sent, as the first step towards an action queue and
routing. Until now only writes were recorded, with no way to tell one agent window from another.

- **What is recorded:** one line for every call that reads or changes an account, made through Gmail, Resend, Slack or
  WhatsApp, and one line for each delivery the event service makes.
  - Each line says when it happened, the channel, the account, what was done (search, read, download, send, post,
    approval…) and how it ended (ok, refused or failed, with the reason).
  - Each line also says which **agent window** did it: the project folder, the client as it names itself (for
    example Claude Code), and the process. The servers and commands one window starts are grouped together.
  - It records subjects, senders, file names, conversation names and the query an agent wrote, so a line reads like
    "Read 'Invoice March' from David".
  - **It never records** a message body, a preview, an attachment's contents, a token or a secret.
  - **WhatsApp is recorded only as counts**, with no chat, name, number or text. **The event service's lines** name
    the rule, the target, how many events and the outcome, never what the events said.
- **Where and for how long:** `<state>/activity/`, one private file a day, kept 30 days. The audit log is unchanged,
  and is still the small record you can share when asking for help.
- **Seeing it:**
  - the desktop app's new **Activity** screen lists agent windows by project folder, each with its timeline and
    filters by channel, account, kind and outcome;
  - **Approvals → Recent** lists what was approved, refused, expired or revoked in the last 30 days;
  - `agentcomms activity sessions` and `agentcomms activity show <session>` give the same at a terminal.
- **What an agent sees:** only its own window's lines, through `comms_activity` (or `agentcomms activity mine`), never
  another project's mail.
  - WhatsApp's lines stand on their own: its package starts no process, and grouping a window needs one. So they
    show in the app and at the terminal, but not to the agent.
- **Turning it off:** `agentcomms activity record off`, or `comms_activity_settings`, stops recording at once.
  `agentcomms activity retention <days>` keeps it for less. Turning it back on, or keeping it longer, is a loosening
  you approve, as every other is. `doctor` reports when lines can't be written.
- **What doesn't change:** a call never fails because its line couldn't be written, and the send gate is untouched.

## 0.28.0

**The desktop app, `desktop-v0.28.0`, has a new look: calm, soft and quiet, in the way of Linear and QuotaMate.** The
owner asked for it after using 0.26: the old look was clunky, its fonts big and its monospaced labels terminal-like.
The design is the mockup the owner approved on 2026-10-25.
- **A theme of its own, `soft`, is the default.** It has soft filled panels in place of ruled boxes, three surface
  shades, rounded corners, and one quiet accent, in dark and in light.
  - The app opens on it once after the update, whatever you picked before. The appearance menu still offers `cue` and
    `terminal`.
- **One sans-serif face:** SF Pro on macOS, Inter elsewhere where it is installed. Body text is 13 px and secondary text
  12 px. Monospace is kept only for literal values: paths, ids, commands.
- **Every screen is reworked,** with nothing taken away. Every status, warning, number and action is still there.
  - Each screen says what is true in a few words. Explanations move into hints or behind "Learn more".
  - Where a screen has distinct views, it has a tab bar: Accounts by channel, Agent (Label, Behaviour rules, Standing
    approvals), and Events (Service, Judges, Rules, Deliveries). A tab holding a warning or something waiting shows its
    count, so nothing hides behind a tab. Approvals shows what is waiting, with its count.
  - Settings puts updates and Start at login first. The folder overrides sit behind "Change folders…".
- **Built on `@cueplusplus/ui` 0.30.0.** A few pieces of the look aren't in cue-ui yet: a gliding highlight on tabs,
  swiping between tabs, a soft panel, and labels that all follow the label face (cue-ui-77 to 80 and 82). Until cue-ui
  ships them, the app fills the gaps with a small amount of its own CSS, and its tab highlights move without gliding.
  Each gap closes in a later release, when cue-ui has its piece.
- **What doesn't change:** what the app may do. It still sends nothing, approves nothing at the app, and shows what a
  sender wrote only as plain text, marked *From outside*.

The npm packages are re-released at 0.28.0 with the app. Nothing in them changes.

## 0.27.1

**The desktop app, `desktop-v0.27.1`: Start shows that it is starting, and Events shows every judge, Jev among them.**
Both came from the owner's first run of 0.27.0.
- **Start answers at once.** Clicking **Start** in "Start the event service?" used to leave the question on screen,
  its buttons greyed, for several seconds: the app asked the service for its status before starting it, which took
  3.7 s on the owner's Mac. Now the question closes as soon as you answer, and the start happens in the background.
  Events shows "Starting the event service…" with a spinner until the service answers, and "Stopping the event
  service…" from the moment you switch it off until it has stopped. Every screen that shows whether the service runs
  updates when that changes.
- **A Judges section on Events.** It lists the event service's three kinds of judge, says where each sends what it
  reads, and shows whether each is off, on or unavailable, with the judges of each kind:
  - **Jev, by TypeSafe:** a hosted judge. The fields a rule names are sent to TypeSafe, with your TypeSafe API key.
  - **Laya:** runs on this Mac, and nothing leaves it. Laya is still not offered in this release, as before.
  - **A local model server:** a model server you run on this machine, at 127.0.0.1 or ::1.
- **Turning a judge on stays yours, at the terminal.** **Turn on in Terminal** opens your terminal with the
  enablement for you to approve, as Laya's Enable did. **Turn off** applies at once, after you confirm it, because it
  only takes something away. A kind that is on but has no judge yet links to how to add one and its key.
- **What doesn't change:** the app still approves nothing, enters no API key, and calls no judge itself.

The npm packages are re-released at 0.27.1 with the desktop app, and nothing in them changes.

## 0.27.0

**The desktop app, Agent Comms, now runs the event service for you, and updates itself.** Until now the event service
ran only while `agent-events run` held a terminal open, and every desktop release had to be installed by hand.

**The event service, run by the app** (`desktop-v0.27.0`, macOS and Linux):
- **On by default.** The Events screen has "Run the event service", and the app starts the service in the background
  through this installation's launcher. A service already running from a terminal is used as it is, never started
  twice. The service still collects nothing until you approve a rule at your terminal.
- **It outlives the app.** Quitting asks once, in the window, "Keep the event service running?", with **Keep running**
  (the default), **Stop it** and "Remember my answer". It starts at login when the app does.
- **A crash is restarted; a stop is not.** If a service the app started crashes, the app starts it again after 1 s,
  5 s, then 30 s, and shows "Restarted 2 min ago". After 5 failed starts in 10 minutes it stops trying, and Events
  shows the last lines of `service.log` with **Try again**. A service stopped on purpose (`agent-events stop`, the
  `events_stop` tool, or the switch) stays stopped, and Events says "Stopped from outside at <time>". A logout, a
  restart or a `kill` is not a stop on purpose: the service comes back with the app.
- **A new version takes over.** When the background update installs a newer event service, the app moves a service
  it started onto it within a minute. A service started from a terminal gets **Restart to use it** instead.
- **The first start after the upgrade asks** "Start the event service?" if the service has run on this Mac before,
  because it resumes whatever it was set to do. **Not now** leaves it off until you switch it on. On a fresh Mac it
  starts without asking.
- **WhatsApp needs Full Disk Access for Agent Comms.** macOS counts the service as the app's, so the access Terminal
  had no longer covers it. Events says so, with **Open System Settings**, and every other source keeps running.
- **Not on Windows yet:** the switch is absent there, as the service refuses to run on Windows.
- **What doesn't change:** the app still approves nothing. Rules, enable-all and judges are approved at your terminal,
  the service owns its database, and Laya stays off. The service's log, `<state>/events/service.log`, stays under
  1 MB.

**The app updates itself on macOS** from `desktop-v0.27.0`. It checks a minute after it starts, then daily, and at
once from Check for Updates… in the tray. A newer release shows as a dot on Settings and in the tray menu, never a
pop-up, and installs only when you choose Install and restart, after its signature is checked. Install
`desktop-v0.27.0` over an older copy by hand, once; the copies before it have their updater off. The Windows and Linux
files are still built by CI without the updater key, so theirs stays off: install a newer release over them.

**`@agentcomms/events-daemon`:** a clean stop now writes `last-stop.json` beside the event database, with the owner's
PID, the time, and whether it was asked to stop or got a signal. Whatever runs the service can then tell a stop from a
crash, and a requested stop from a logout. Nothing else about `agent-events`
changes, and nothing is needed from you.

This release is not a security fix: 0.26.2's declaration ends with it, so the background update treats 0.27.0 as an
ordinary release.

## 0.26.2

**Security fix.** The libraries that verify every update now come from sigstore-js's 3.x line: `@sigstore/verify`
3.1.1, `@sigstore/bundle` 4.0.0, `@sigstore/tuf` 4.0.2 and `@sigstore/protobuf-specs` 0.5.2, with `@sigstore/core`
3.2.1 beneath them. They fix two weaknesses in the versions 0.20.0 to 0.26.1 used:
- **A time nobody signed.** A provenance bundle whose transparency-log entry carries only an inclusion proof gives no
  time that Rekor signed, yet `@sigstore/verify` 2.1.1 took that entry's integrated time and checked the release's
  signing certificate against it (GHSA-xgjw-pm74-86q4, moderate). No hold ever counted from that time. Such a bundle
  is now refused, where before it verified and was held from the time this machine first saw it.
- **The envelope's type** (GHSA-jfc7-64v2-mr8c, moderate, in `@sigstore/core` up to 3.2.0, which included the 2.0.0 we
  shipped). agentcomms was never exposed: it refuses any provenance envelope that is not exactly an in-toto statement
  before verifying it. Tools such as `npm audit` stop reporting it.

What doesn't change:
- **Releases keep verifying.** npm's provenance for every agentcomms release carries both a signed promise and an
  inclusion proof, and verifies exactly as before. The hold still counts from the time Rekor signed.
- **No Node upgrade is needed.** The packages still run on Node 22.12 or later. The newer 4.x line needs Node 22.22.2
  or 24.15, so it waits for a release that raises the Node floor on purpose.
- **The Sigstore cache in the state directory stays valid.**

A test now holds `@sigstore/verify` at 3.1.1 or later and `@sigstore/core` at 3.2.1 or later, as it holds 0.26.1's
fixes. Because this release is declared a security fix too, the background update installs it 24 hours after it is
published, past a pause, and it is announced where it would not install on its own, as 0.26.1 was.

**The desktop app, `desktop-v0.26.2` (added 2026-10-24): Settings no longer freeze the app when macOS stops
answering about login items.**
- **What happened:** opening Settings asked macOS whether Agent Comms starts at login, and asked it on the app's main
  thread. On a Mac whose login-items service had stopped answering (macOS 14's `backgroundtaskmanagementd` restarting
  every few seconds, which Apple's own `sfltool dumpbtm` hangs on too), that question never returned. The whole window
  stopped responding, and only quitting the app ended it.
- **What changes:** Settings ask on a thread of their own and wait 3 seconds at most. If macOS has not answered by then,
  Settings open as usual, the "Start at login" switch is off and disabled, and a line says macOS is not answering and
  that restarting the Mac usually brings it back. Switching it, and saving the folders, work the same way.
- The app also takes `lucide-react` 1.61.0, its icons.

**Upgrading.** Nothing to change, and nothing to migrate. `agentcomms update` (or `comms_update`) moves each client's
managed runtime to 0.26.2. Restart the client afterwards, and restart a running `agent-events run`.

## 0.26.1

**Security fix.** Three libraries agentcomms ships had published advisories against the versions in 0.26.0. This
release moves each one past the version that fixed it:
- **Reading mail: `postal-mime` 4.1.4** (at least 4.0.11). Core reads every sender's address and encoded-word
  headers with it. A header made of many joinable encoded words made it spend CPU quadratically, so anyone who could
  send you mail could make reading their message stall (GHSA-f2hq-32vh-53cc, high).
- **Building mail: Nodemailer 10.1.7.** The Gmail channel builds every message it sends with it. Its address parser
  could end an address early at a nested comment, at a `>` inside a quoted local part, or at a `;` inside a quoted
  string or comment, and so read the address differently from how it was written (GHSA-8c8m-p3m8-cjg8,
  GHSA-85x2-q946-cp5h, GHSA-m943-m63m-w62w, moderate).
- **Checking input: Zod 4.6.7.** Every MCP tool's input is checked with it, and so is the desktop app's reading of
  each CLI answer. An oversized input could exhaust its memory (GHSA-mrhx-c7xc-m3w5, high).

Because the release declares itself a security fix, the background update installs it 24 hours after it is
published instead of 72, and a pause does not hold it. Where it would not install on its own, it is announced at
once, and the next Gmail or Resend send preview, or Slack post preview, opens with a line about it until you answer
one. A test now holds each of the three libraries at or above its fixed version, in every declared range and in every
copy the lockfile resolves, so none of them can slip back.

Also updated:
- the Google client libraries: `@googleapis/gmail` 22.0.2 and `google-auth-library` 11.3.1, whose HTTP client,
  gaxios 8, requires Node 22, as agentcomms already does;
- the keychain binding, `@napi-rs/keyring` 2.1.2;
- Playwright 1.64.1, which uses the same browser builds;
- `lucide-react` 1.60.0 in the desktop app;
- tsdown 0.23.1.

The desktop app's licence check now names the command that rewrites its notices,
`pnpm --filter @agentcomms/desktop run licenses`; the command it named before ran pnpm's own `licenses` command
instead. The desktop app follows as `desktop-v0.26.1`, with the same Zod.

**Not in this release,** although the same dependency proposal offered them:
- the Sigstore libraries' new majors (`@sigstore/verify` 4, `@sigstore/bundle` and `@sigstore/tuf` 5). Every
  update's verification rests on them, so they get a review and a release of their own. No advisory affects the
  versions in use.
- `@types/node` 26. Node 22 is the oldest Node the packages support, so their typings stay on Node 22.
- Laya's runtime 0.2.0. Laya stays off, and its runtime is pinned by its reviewed lock, which moves only with a new
  review.

**Upgrading.** Nothing to change, and nothing to migrate. `agentcomms update` (or `comms_update`) moves each client's
managed runtime to 0.26.1. Restart the client afterwards, and restart a running `agent-events run`.

## 0.26.0

**An update now believes what a release says about itself only from the release's own verified files, and holds it
from a time the registry cannot set** (CUE-495). Since 0.20.0 every `@agentcomms` release has been checked with
Sigstore before it installs, but some things were still taken on the npm registry's word: whether a release is a
security fix or needs a decision from you, which a registry or a mirror could add or remove on a genuine release; how
old a release is, which starts its hold; and what `npm install -g` fetched once the check was done. And on a machine
where only a channel had run the day's check, a security fix was told as an ordinary release. None of that holds any
more.

**What changes when you update:**
- **What a release declares comes from the release itself.** Whether it is a security fix, and whether it needs a
  decision before it installs, is read from the `package.json` inside its own tarball, once its provenance verifies, and
  only from bytes whose SHA-512 is the digest that provenance signs, wherever the registry or a mirror serves them. The
  registry's copy of the manifest decides nothing, and nor does which releases it lists: only the release an update
  would install is read, and a decision a release before it needed is carried forward in that release's own declaration.
  So a registry that leaves out the release needing a decision, adds one that does not verify, or lists hundreds changes
  nothing and costs no request. A declaration once read is remembered in `release-declarations.json` in the state
  directory; one check reads it once, and stops 30 seconds into its claim. One whose declaration cannot be read is
  unknown: the background run installs nothing that run and tries again the next (`its declaration could not be read
  from its verified release`), no notice or preview says it is a security fix or that it is not, and `agentcomms update`
  still shows its preview, saying so.
- **A channel's check no longer hides a security fix.** Gmail's, Slack's and Resend's servers and commands carry no
  Sigstore, so their day's check used to record every release as ordinary, over what core had verified. Now each hands
  the check to core's CLI at its own version, installed beside it, which verifies. Where that core cannot be found or
  started, or ends at once with an error before it has asked (a launcher whose Node was removed), the channel checks
  as before, records the latest release and keeps what core verified of it; it never records a release as not being a
  security fix. WhatsApp still never reaches the network.
- **A global package is installed from its verified file, and checked afterwards.** `agentcomms update` (and
  `comms_update`) hands `npm install -g` the verified tarball itself, from a private temporary file, instead of a name
  npm would look up again. Then every file of what npm installed, and of each `@agentcomms` package inside it, must be
  its verified tarball's, byte for byte, with nothing extra outside its own `node_modules/`, and a package that is a
  link is a mismatch. On a mismatch, every `@agentcomms` package of the global install that does not match is removed
  — the global package itself when it is the one — and the step fails saying what went: `the global <package> does not
  match its verified release (…), so @agentcomms/core was removed from it: run <update> again`. Left there, it would
  run: npm fetches a global channel's core from the registry, and the channel hands its day's check to that core. A
  removal follows no link and touches nothing outside `npm root -g`. A channel carries core's code, so with its core
  removed it still works and checks on its own. Running the update again installs it again: each global package a
  mismatch was found in is recorded in `removed-globals.json` in the state directory (its name, the release, and when),
  and the next update reinstalls it from its verified file, even at its latest release or no longer listed by npm,
  until an install of it checks out.
- **A first `npx` install through core verifies the release it registers.** `agentcomms mcp install --launcher npx`
  and `comms_server_install` with `launcher: "npx"` now verify the package the entry's client will fetch, at that
  version, before the preview and again when the approval is claimed, as `agentcomms update` already did for an npx
  registration. One that does not verify is refused with the same `nothing was installed or changed: … could not be
  verified` and nothing is written: registering it would be installing it. The preview is unchanged, so an approval a
  channel's own command prepared, which cannot verify, is still claimed through core's, and checked then. What stays a
  limit is that npx fetches the package again each time a client starts the entry, which nothing here verifies: the
  managed launcher is the verified one.
- **Holds count from Rekor's signed time.** The background run's 72 hours, or 24 for a security fix, now start when
  Sigstore's transparency log signed for the release, the latest among its packages, and every package is verified
  before the hold is decided. A release whose provenance carries no signed time is held from when this machine first
  saw it, recorded in `release-first-seen.json`. The registry's `time` counts for nothing, so a registry can no longer
  make a release look older to skip its hold. `update --background` says which time its hold counts from, and its
  result's `release` gains `heldFrom` (`signed` or `first-seen`) beside `publishedAt`, which now holds that time.
- **The desktop app's signed release can be run by an agent** once the owner has said so: `release-desktop.sh
  desktop-vX.Y.Z --confirm X.Y.Z` (with `--updater off` while the updater is off) and `publish-desktop.sh
  desktop-vX.Y.Z --confirm X.Y.Z` run without a terminal. Every other refusal stays, and the signing identity, the
  notary profile and the updater key stay on the signing Mac. Its install, build and bundle check run under `CI=true`,
  which a non-CI install had made pnpm refuse on the first real run.

**What doesn't change:** nothing that worked before now fails, except an install or a hold that rested on the
registry's word alone.
- **Mirrors keep working.** A tarball may come from any `http` or `https` address the registry or a mirror names,
  through up to five redirects, with one try at npm's own address after, because its SHA-512 must be the verified
  digest wherever it came from. A machine whose registry serves no tarball, and that cannot reach npm's own address,
  installs nothing in the background until it can: each run says so, and after 48 hours the notices come back, as for
  a job that does not run.
- **There is still no way past verification, and none was added** (the owner's decision). A release whose provenance
  does not verify cannot be installed by hand, by the background run or at a first install, on the managed launcher or
  the npx one, whatever the flag, setting, environment variable or approval. A broken release is replaced by a new one
  that verifies.
- The levels, the pause, the notices' words, the background job and the commands are as they were. Packages that are
  not `@agentcomms` are still checked by npm alone, against the registry's integrity.
- Machines on 0.20.0 to 0.25.0 read what a release declares from the registry, as before, until they update to this
  one.

**A release can now declare that it is a security fix or needs a decision**, in core's `package.json` as
`"agentcommsRelease": { "security": true, "needsDecision": true }` (either key, or both). The release refuses one
whose changelog section does not say the same with its marker line, both ways, so a flag left from one release cannot
reach the next. A needed decision is carried forward: `"needsDecisionSince"` names the newest release that declared
one, its own version where it does, and every release after keeps it, which the release check holds to the changelog
([Releasing](docs/RELEASING.md#declaring-a-security-fix-or-a-needed-decision)). **This release declares neither, and
carries nothing:** it hardens against registry tampering nobody is known to be exploiting, declaring it a security fix
would have given every machine on 0.20.0 to 0.25.0 the urgent notice and the 24-hour hold for a precaution, and no
release before it declared a decision.
`SECURITY.md` now says what is checked, what is not, and that there is no way past verification.

Also:
- **A person's update no longer loses its record when the machine is busy.** After it installs, the update's record
  of what is on the machine waits up to 2 seconds for each process ahead of it on `update-check.json`, 15 seconds in
  all, and is tried twice. Still busy, the result says `the update was installed; its record will be corrected by the
  next check` (`recordNote`), and the next check does so. A notice, and the claim of the day's check, still wait 2
  seconds at most for that file, so neither holds a tool call or a command longer than that: busy past it, a later
  call gives the notice, and a later process claims the check.
- **The release's check of the event-service tests** reads imports with TypeScript's own scanner, so an apostrophe
  inside a regular expression no longer hides an import that comes after it, nor does a quote or a backtick in one
  that follows the head of an `if`, `while`, `for` or `with`, or a block's closing brace.

Why: CUE-495, the follow-ups the 0.20.0 provenance work proposed and left. Provenance proves where a release's
tarball came from; it says nothing of the registry's copy of its manifest, the time the registry gives it, or what
npm fetches after the check, and a registry or a mirror in front of it could change any of those for a genuine
release.

## 0.25.0

**Laya, a judge that runs on your own Mac, is built, and switched off everywhere in this release.** A rule can already
ask TypeSafe's hosted Jev, or a model server you run, one yes/no question about an event. Laya is the third kind: a
small English model that runs on your Mac's CPU, in a worker the operating system keeps off the network, unable to
start other programs, reach system services or write outside its own folder, so what a rule asks it never leaves your
Mac through Laya. A release offers it only once its exact runtime, model and prompt have passed a labelled quality test
on real Gmail and Slack messages, and its boundary has been proved on a real Mac. Neither has run yet, so this release
ships no reviewed runtime lock: `agent-events judge kinds list` and `judge model status` show Laya as unavailable with
`E2_EXTERNAL_REFERENCE_BLOCKED`, and `judge kind enable laya` refuses before anything is prepared or downloaded.

**What changes when you update:**
- **You can add a Laya judge, and a rule that names it.** Both are configuration. `rule enable` refuses that rule with
  Laya's reason, and `judge test` names the same reason, until a release offers Laya and you enable it. A Laya judge
  must name this release's reviewed model (`LAYA_MANIFEST_NOT_REVIEWED`) and its one template, `laya-noul-v1`
  (`LAYA_TEMPLATE_BLOCKED` for any other).
- **`rule enable` says why it refuses.** For every judge kind, a rule the daemon will not activate (its judge's kind
  off, or Laya not offered) is refused as `BAD_DATA`, with the reason in `details.reason` and in the message. Before,
  it answered "the local event operation failed".
- **Some answers change shape.** `judge kinds list` gives Laya the reason `E2_EXTERNAL_REFERENCE_BLOCKED` instead of
  `E2_REQUIRED`. `judge model status` and `judge model remove` return the model's state, manifest, lock digest, bytes
  verified and expected, and any failure or reason. The doctor reports Laya's model state.
- **The desktop app's Events screen** shows Laya's state and its reason. Enable opens your terminal; Disable applies at
  once.
- **The event database moves to schema 23** on this release's first start, to keep Laya's model state. After that, do
  not start 0.24.x against it: 0.24.x does not know schema 23, and refuses a database a newer release has migrated.

When a release does offer Laya:
- **macOS only.** A `sandbox-exec` profile lets the worker open no network connection, Unix-domain sockets included,
  start no other process, send no Apple event, look up no system service and write nowhere but its own temporary
  folder. Before it loads anything, each worker proves that a connection and a process start are refused. Linux and
  Windows show Laya as not available, and so does a daemon Rosetta translates.
- **Its limits:** English only, a 512-token context, CPU only, one call at a time, one prompt template, about 2 GB on
  disk (the runtime and the model) and about 2 GB of memory while it runs.
- **You turn it on, at your terminal.** Nothing downloads before you approve it. Then the daemon fetches the runtime
  and the model, ordinary downloads that are Laya's only network traffic, and checks every file against the release's
  lock and manifest before each start. Once an update's replacement has verified, the old files are deleted, and
  `judge model remove` deletes every verified copy.

Every release now checks Laya before it publishes. One that ships the placeholder lock proves Laya is unavailable. One
that ships the real lock must rebuild it from the registry, carry the owner's passing quality and real-Mac boundary
evidence, and show through GitHub that the owner's protected gate run wrote that evidence
([Releasing](docs/RELEASING.md#laya-the-local-model-judge)). `SECURITY.md` says what counts as a Laya vulnerability,
and what its boundary does not protect against.

Also:
- **The desktop release** waits out GitHub's list of releases lagging behind a draft it has just made, which failed the
  first attempt of `desktop-v0.24.0`.
- **On Linux,** the tests now end every process a mutation test starts.
- **Config changes made at the same moment no longer refuse each other on a slow machine.** A config write now waits
  up to five seconds for each holder of the config lock, thirty in all, instead of five seconds for the whole queue
  ahead of it. An agent working on several channels at once could otherwise be told "another agent-communications
  process is holding" a lock that was only busy.

## 0.24.0

**There is a desktop app: Agent Comms, a tray app that shows what your agents are doing and waiting for, and lets you
take things away, but never sends or approves anything itself.** The owner asked for a desktop app on the CUE++
design system, built the way Supbuddy and QuotaMate are. It shows:
- your accounts and what agents may do on each;
- the approvals waiting for you;
- the agent label, the behaviour rules and the standing approvals;
- updates, the events service, and the doctor.

What only tightens, it applies at once: revoking an approval, ending standing approvals, narrowing a rule, pausing
update notices. Anything else it opens in your terminal, with the exact command, for you to confirm there. It drives
the agentcomms you already have installed, through its stable launchers, and bundles nothing.

Nothing changes for the CLIs and MCP servers when you update. Two core changes come with the app:
- `agentcomms update --status` (and `comms_update` with `status: true`) says where updates stand without asking npm;
- `doctor --json` prints one result when a check fails, as the channels' doctors already do.

**The app's installers are on the `desktop-v0.24.0` GitHub release:**
- **Windows and Linux** builds come from CI, unsigned.
- **macOS** builds are signed and notarised by the owner's release from their Mac, and appear when the owner publishes
  that release.
- **The app's own updater** stays off until a release ships its signing key; Settings says so.

**Agent Comms, a desktop app, shows what agent-communications is doing on this machine — and never sends, posts or
approves anything.** It is a tray app for macOS, Windows and Linux, in `apps/desktop`, and it drives what you already
installed: nothing about the packages on npm changes. It shows:

- **Overview:** the version, where updates stand, each doctor's result, how many approvals wait, the standing
  approvals that are active, and the events service;
- **Accounts:** each mailbox, workspace, Resend account and WhatsApp, with its policies, label style, what agents may
  do there, and its writing profile, which opens in your editor;
- **Approvals:** each one waiting, with Revoke and Approve in Terminal;
- **Agent:** the label, the behaviour rules — a rule that narrows applies at once, one that widens goes to Terminal —
  and the standing approvals, each of which you can end;
- **Updates, Events and Doctor:** the level, a pause and the background job; the events service's status, rules and
  deliveries; and every check, with its fix to copy. Gmail's doctor runs only when you ask, because it calls Google.

What only takes something away it applies itself, as the CLI would at once. Everything that needs your approval goes
to Terminal: the app shows the full preview, revokes the approval it prepared to get it, and opens your terminal with
the change itself, built from a fixed list of commands, never from the CLI's output; you approve it there with its
code. An approval an agent prepared opens as that channel's `approve`. Sign-ins run in Terminal too, so the app never
handles a token. What a sender wrote shows as plain text in a block marked *From outside*.

It runs this installation's own launchers, with no shell, every argument checked against the product's grammar, and
all the folder pins on every call, so it and the CLI always agree on the folders; Settings takes the folders
`AGENT_COMMS_*` would set, for an app started from the Dock or the Start menu. A launcher runs only from this machine's
own disks — Settings refuse a network share for any folder — and, on macOS and Linux, only when it and its folder are
yours and nobody else may change them, as the install leaves them; Settings show which launcher every call starts, and
why the app would not run it. What it starts gets only the environment it needs: never an agent's markers, `CI`,
`NODE_OPTIONS`, a loader variable or another `AGENT_COMMS_*` folder. A preview left without Approve or Cancel — the
screen changed, or the next change replaced it — has its approval revoked as it goes, so the tray never counts it;
Cancel says it cancelled only once the revoke worked. Open link takes only the three pages doctor fixes name
(`api.slack.com`, `myaccount.google.com`, `console.cloud.google.com`), and never Google's `/url` redirect. With nothing installed it shows the
install command, and installs nothing. A section that needs a newer release than yours says so: behaviour rules and
profiles need 0.22.0, standing approvals 0.23.0, and the update status this release.

It is released on its own tag, `desktop-vX.Y.Z`, on the commit of the release it ships with, and never as Latest.
macOS gets a DMG signed with a Developer ID and notarised, built on the owner's Mac, that installs a later signed
release when you choose to, after checking its signature — once a release carries the updater: one published before
the updater key is set up says, in its release and in Settings, that its updater is off, and that copy is replaced by
hand. Windows and Linux get an unsigned `.exe`, `.AppImage` and `.deb` from CI, whose updater is off. [The desktop app](README.md#the-desktop-app) says how to install it, and
[Releasing](docs/RELEASING.md#the-desktop-app) how the owner releases it.

**`agentcomms update --status` says where updates stand on this machine, and asks npm nothing.** Until now the level,
a pause, the last check and the background job were each in a different place: `doctor` gave one line, `update --check`
asked the registry, and the job had no read of its own. `update --status`, and `comms_update` with `status: true`, read
this machine's own files and say all of it at once:

- the level in force, the level set, and what decided it — the setting with any organisation's cap, or `CI`,
  `AGENT_COMMS_UPDATE_CHECK=off` or `AGENT_COMMS_UPDATES=never` in the command's own environment;
- a pause and when it ends, when npm was last asked, the latest release it named, and why it got no answer when it got
  none;
- the release running, and a security fix waiting;
- the background job: where it is, when it was set up, when it last ran and whether it works.

It runs no check, however due, and prints no notice — and over MCP, `status: true` does not start the server's own
background check either, so the app's poll every 15 seconds never reaches npm. On Windows the scheduler is asked about
the job only when this installation recorded one, as `doctor` asks it. A job whose files or record cannot be read is
`unreadable`, with a `reason`, and the rest is read all the same. `--status` takes no `--approval` and no
`--no-verify`: it only reads. With `--json` the fields are `level`, `set`, `by`, `cap`, `pausedUntil`, `lastChecked`,
`latest`, `running`, `security`, `lastError` and `job`, each `null` when nothing is known of it;
[Upgrading](docs/upgrading.md#the-daily-check-and-its-notice) has them all.

**`agentcomms doctor --json` prints one envelope when a check fails, as Gmail's and Slack's doctors do.** It printed
the report and then an error envelope after it — two documents on stdout, where `--json` promises one — so a script
that read the last line lost the report. Now the report is the one envelope, `ok`, with `data.ok` false and each
failing check in `data.checks`, and the exit status is still `78`. A script that read the error envelope's `CONFIG`
should read `data.ok` instead. At a terminal nothing changes: the report, then `doctor found problems`. `comms_doctor`
already returned the report alone.

**A command printed for a POSIX shell quotes a word that starts with `=`.** zsh, the macOS default, reads a bare
`=ls` as the path of `ls`, so such a word reached the program as something else. It is now in single quotes, as a word
that starts with `~` already was; an `=` further in, as in `--name=x`, is left as it is.

## 0.23.0

**An agent can acknowledge a Slack message without asking you, in your words, where and as often as you allowed —
and nothing else changes without your yes.** This is spec 3, which the owner asked for alongside the agent label:
agents that read Slack "send acknowledgments back", and asking for each "Got it" stopped them. A standing approval is
your yes given in advance, at your terminal with a code, to a few fixed acknowledgements in places you name. Each use
waits a random 5–30 seconds, is counted against your limits, goes out labelled as your agent, and shows a
notification on your screen.

Nothing changes when you update: until you create one with `agent-slack standing add`, no message goes out without
your yes, exactly as in 0.22.0. Read "Using one" below before you
create one. An agent tricked by a message it reads can choose which messages to acknowledge and when. At the defaults
that is enough to leak tens of bits an hour, so don't give standing approvals to an agent that also reads sensitive
mail or secrets in the same session.

**You can let an agent acknowledge a Slack message without asking you — with words or an emoji you wrote, where and
as often as you said.** Until now nothing posted without your yes to that exact message, so an agent that read a
question in Slack had to stop and ask before it could even say "Got it". Now you can say yes in advance, at your own
terminal with a code, to a few acknowledgements — a standard emoji such as `eyes`, or a short reply such as "Got it,
I'll look at this and come back to you" — on a message that has just arrived from another person, in the places,
counts and days you set. That is a **standing approval**. The agent chooses only whether to acknowledge, and with which
of your contents; it never writes the words, and it cannot pick an old message, one among many, or a new place.

**Making one: `agent-slack standing add`, approved only with its code.**

- `agent-slack standing add --workspace cue/slack --reactions eyes --replies-file ~/acks.txt --places C0123ABC
  --expires 7d` prepares one. `--places` takes exact channel and DM ids, or `threads-i-am-in`: threads you posted in
  yourself in the last 14 days, where a message this product sent for you does not count. With no content, it holds
  `eyes` alone. The limits are once a thread, 10 an hour, 30 a day and 3 a day on any one person's messages by default
  (3, 30, 100 and 10 at most, with `--per-sender` for the last), and it ends 7 days after you approve it, 30 at most.
- **Its preview shows everything you are agreeing to:** each content in full with its digest, and a warning for an
  emoji that can read as approval, such as ✅, or a reply that says "OK", "Done" or the like; each place with its
  member count and whether another organisation shares it — a guest counts as someone from another organisation; the
  limits; and the expiry. One an agent prepared over MCP, with `slack_standing_add`, opens "An agent
  proposed these contents and places. Check each one."
- **Only the code typed at a terminal approves it,** with `approve` as the result gives it, from either CLI — never a
  typed `yes`, a client's form or a yes in chat, whatever your change policy. `--replaces <id>` widens one, and asks
  again; a replacement that only narrows applies at once.
- Only standard emoji, from a list shipped with the release, and replies of at most 200 characters on one line, with no
  links, mentions, formatting or emoji: a ✅ or a 👍 in the words reads as a yes as surely as the reaction does.

**Using one: `agent-slack ack`, and `slack_ack`.** One call names the standing approval, the message and the content by
its digest, and nothing else. It is refused, with `STANDING_REFUSED` and its reason, unless the message:

- arrived after the standing approval, within the last 15 minutes, and is the newest from someone else in its thread
  or channel, not yet acknowledged under any standing approval;
- and its thread's first message are from people, by an allow-list that refuses bots, apps, workflows, Slackbot,
  this account's own posts and any message that begins with an agent's label, yours or anyone's — though a thread you
  started yourself counts — and carry nothing to press, by an allow-list of blocks that only show something;
- is in a place it covers, which has not grown to 50 members or more, or changed who shares it, since you approved it.

A limit reached is `STANDING_LIMIT`, saying which and when it frees. A count is spent when the act is decided and
never refunded, even when the act then fails; the act itself goes 5 to 30 seconds later, by a pause drawn from the
operating system's random source, and both times are recorded. Either refusal says nothing was sent, and tells the
agent to stop and ask you.

**It always goes as your agent, and you see every act.** A reply goes in the thread, as the app or labelled
"Jo Example (agent):", even under a rule that would send your posts as you; a reaction goes only as the app, and only
where the app is a member — never in a DM, a group DM or a `labelled` workspace. Each act raises a notification on your
screen — on macOS and Windows, and on Linux where `notify-send` is installed — saying what was sent, where and under
which standing approval, and is in the audit with the acknowledged message's digest and whether it had been edited.
Mail, top-level posts, edits, deletions, files and removing a reaction are never sent this way.

**Seeing and ending them: `agentcomms standing`, and `comms_standing`.** `agentcomms standing list` shows each one, its
contents by digest, its uses today and its last 10 acts with links; `agentcomms standing narrow <id>` keeps less of
one, `agentcomms standing revoke <id>` ends one, and `agentcomms standing off` ends every one — each at once, asking
nobody, and an acknowledgement already reading Slack when you narrow one is refused before anything is counted. If
`standing off` cannot write something down, it says what, and it fails — naming each one — if any is still in force. Tightening your change policy ends every one too — even when an older release's CLI or server tightened it,
since each standing approval keeps the change policy it was approved under; a send policy of `never`, or removing the
account, ends that account's; loosening again revives none. `agentcomms doctor` lists the active ones and when each ends.

Why: agents that listen in Slack were stopping to ask before sending even "Got it", or sending it as you. A
standing approval keeps your yes on the exact words while letting the moment go, inside limits you set, and it is
built for what an agent might be told by something it read: no free text, a target fixed by what just happened, low
counts, and nothing that looks like you. It holds against an agent acting through the tools; an agent with a shell
running as you is out of its reach, as SECURITY.md says. **What it can still leak:** an agent misled by something it
read still chooses which arriving messages to acknowledge, with what and when, and anyone watching can read those
choices — tens of bits an hour at the defaults. The pause and the per-person limit narrow that; they do not close it.
Do not make a standing approval for an agent that also reads sensitive mail, files or secrets in the same session.

**Upgrading.**
- Nothing changes until you create a standing approval, at your terminal. Until then every reaction and reply still
  needs your yes to it, as before.
- Two new error codes, `STANDING_REFUSED` and `STANDING_LIMIT` (exit 10, the refusal class of `POLICY_NEVER`), and a
  `standing approvals` line in `agentcomms doctor`.
- **Restart your MCP clients after updating** to get `slack_ack`, `slack_standing_add` and `comms_standing`.

## 0.22.0

**What an agent may do is now yours to set, per account and per conversation, and every channel holds it.** This is
the first of the behaviour rules the owner asked for with the agent label: "react and reply, but never start a
conversation, edit or delete". Until now the send policy and your yes to each message were the only boundary. Now a
rule can forbid an act outright, the tools refuse it before any preview and again at send, and a rule fails closed
wherever it could otherwise go quiet. How the agent writes comes from a writing profile you keep, which it reads
before it writes.

Nothing changes when you update: with no rule, every act is allowed exactly as in 0.21.0. Results gain a few fields
and one new code, `ACT_NOT_ALLOWED` (exit 10). Two refusals are new for everyone, rules or not:
- **A Slack post or reaction must name its conversation by id** (`C…`, `G…`, `D…`). A channel's name is refused, because
  Slack posts into a room by its name and so no rule could have matched it.
- **A Slack `thread_ts` must look like a message's ts.**

**Servers started before 0.22.0 enforce no rule** until their client restarts them. The first rule you add says so,
and `doctor` names any such server.

**You can decide what an agent may do at all, on each account and in each conversation, and how it writes there.**
Until now the only boundary was the send policy and your yes to each message: in a workspace that could post, every act
was open to the agent, and nothing said "this account may reply but never start a conversation". Now a rule can say
exactly that, and the tools hold it, before anything reaches a preview and again at send. How the agent writes —
tone, language, length, sign-off, threads — comes from a writing profile you keep for every channel and conversation,
which the agent reads before it writes, so the first preview is already in your way of writing.

**What an agent may do: `agentcomms behaviour`, and `comms_behaviour`.** A rule names an account, optionally one
conversation — a Slack channel, DM or person (`C…`, `G…`, `D…`, `U…`), or a mail address or `@domain` — and the acts an
agent may start there, and only those: `post`, `reply`, `reaction`, `edit`, `delete` and `file` on Slack, `send` and
`reply` on Gmail, `send` on Resend.

- `agentcomms behaviour allow cue/slack reply,reaction` lets an agent only reply and react in that workspace;
  `agentcomms behaviour allow acme/gmail none --conversation @client.test` lets it send nothing to anyone there;
  `agentcomms behaviour` shows every rule and what each account allows, across it and in each conversation a rule
  names; `agentcomms behaviour clear <account> [--conversation <id>]` takes one away. Over MCP, `comms_behaviour` with
  `setRule` or `removeRule`, and with no change it only reports.
- **The most specific rule wins:** a conversation over its account, and for mail an address over the longest
  `@domain` that covers it. An `@domain` rule holds its subdomains too, and a rule for a subdomain wins over its
  parent's: `@eu.client.test` over `@client.test`. An address rule holds the address with any `+tag` —
  `ceo+x@client.test` is `ceo@client.test` — and at Gmail with or without dots, at `gmail.com` or `googlemail.com`
  alike, so no spelling of an address reaches its mailbox past the rule for it. A Slack DM is matched by its `D…` rule
  and by the person's `U…` rule together, and only what both allow holds; a person's rule holds every group DM with
  them as well, so "with Sam, only react" holds in a group DM Sam is in, and a group DM whose members cannot be read is
  held to every person's rule.
- **A rule that only narrows applies at once.** One that lets an agent do more — an act added, a rule removed whose
  fallback is wider, a conversation allowed more than its account — is a change you approve first, its preview showing
  each level before → after. An agent may start one, but the skills tell it to only when you asked.
- **A rule fails closed.** It binds to the account's id, so a rename keeps it, and a rule left behind by a removed
  account still holds an account connected again under that name. An act this release does not know narrows its rule;
  a rule it cannot read at all makes its account allow nothing, and `doctor` says so. A rule naming an account no
  account here could ever have — `*`, a name in capitals, a former name whose account is gone — makes every account
  allow nothing; one naming a former name holds the account it names now; and `agentcomms names migrate` takes every
  rule with the account it renames. Addresses and domains match whatever their case, whether a domain is written in
  Unicode or in its `xn--` form, and with or without a trailing dot: a rule for `@bücher.example` holds mail to
  `kunde@xn--bcher-kva.example`. A rule naming a domain that is not one is refused when added, and one written by hand
  makes its account allow nothing.

**An act a rule does not allow is refused, and the agent stops.** "this agent may only reply and react in #general
(cue/slack)": `ACT_NOT_ALLOWED`, before any preview or approval exists, so nothing waits for you. The same refusal
stops an act you said yes to when you narrowed the rule afterwards, before Slack, Gmail or Resend is called — and before
the approval is used, so loosening the rule again lets the same approval go, once. The approval screen at your terminal
refuses the same way, and asks you for no code. The hint
reads the same on every channel: nothing was done, the `behaviour` command (as this machine runs it) and
`comms_behaviour` show the rules, and the agent tells you which rule stopped it and does not try again. It never names
a command that changes the rules.

**Every channel checks every act, at prepare and at send.**

- **Slack:** a post with no thread is `post`, one in a thread `reply`; a file needs `file` and, for where it lands,
  `post` or `reply`; a reaction is `reaction`; an edit is `edit`, and `file` as well when it adds files; a deletion is
  `delete`. Each is checked in `slack_post_prepare`, `slack_react`, `slack_edit_prepare` and `slack_delete_prepare`, and
  again in the one place every send passes before Slack is called. Where an act lands is a conversation id — a
  channel's `C…` or `G…`, a DM's `D…` — never a channel's name, `#name` or an id in lower case: anything else is
  refused (`USAGE`) before Slack is asked anything, since Slack posts into a room by its name and a name matched no
  rule. A reply is a reply only under a message Slack has there: a post's thread must be a message's ts, and where the
  rules allow a reply but not a post (or a post but not a reply), the thread is read from Slack — one it does not have
  in that conversation is the new top-level message Slack would make of it, checked as a `post`, and the refusal says
  so. A read that fails for a moment is `TRANSIENT`, with nothing sent.
- **Gmail:** every recipient — To, Cc and Bcc — is checked on their own, as the act the message is to them, and one
  forbidden recipient refuses the whole message, naming them. `gmail_send_prepare` and `gmail_draft_send` refuse
  alike; drafts stay possible under every rule, since a draft reaches nobody.
- **Resend:** the same for every recipient of `resend_send_prepare`, and again at `resend_send_execute` — before every
  attempt, so a rule narrowed while a throttle is waited out stops the retry. A Resend email with `In-Reply-To` is
  still a `send`: Resend has no threads here.

**A Gmail reply is proven from the mailbox, and is a reply only to the people on what it answers.** A message counts as
a `reply` to a recipient only when its `In-Reply-To` names a message in this mailbox — outside Spam and Trash — which
prepare asks Gmail with one search, and that recipient was on it: its From, Reply-To, To or Cc. To anyone else it goes
to, it is a `send`, so replying to an unrelated message cannot reach someone new as a reply. Each recipient's act is
bound into the approval. A forward, a message whose `In-Reply-To` names nothing here, or a thread id alone (Gmail gives
every draft one) is a `send` to everyone. The preview, and the approval screen at your terminal, say who the reply
answers — `Checked as: reply to Sam Lee <sam@partner.test>`, the sender's words made safe and on one line — and how
many recipients get it as a new message. When a rule allows replies but not sends, and the message was meant as a reply
it could not prove, or a recipient was not on the message it answers, the refusal says which. If Gmail cannot be asked,
the prepare or send fails `TRANSIENT` — nothing sent, nothing used, try again — rather than reading as "not a reply". An
approval prepared before this release is checked as both a reply and a send when its `In-Reply-To` could make it
either: the stricter reading.

**Writing profiles for every channel and conversation: `agentcomms profile`, and `comms_profile`.** A profile is
Markdown you keep in `compose/` in the configuration directory, now in five layers, each refining the one before:
`default.md`, `user.md`, the platform's (`gmail.md`, `slack.md` or `resend.md`), the account's
(`inbox-<account>.md`, as before, now for Slack and Resend accounts too, such as `inbox-cue__slack.md`) and each
conversation's (`conversation-<account>__<conversation>.md`). For mail every recipient's file is read, the address's
before its domain's; for a Slack DM, both the DM's and the person's.

- `agentcomms profile cue/slack --conversation C0123ABC` (and `comms_profile` with `account` and `conversations`)
  shows the joined profile for that place, each part marked with its file, and every file it would read, written or
  not. It only reads, and needs no approval.
- `agentcomms profile init [<account>] [--conversation <id>]` starts the missing file for that place from a starter —
  Tone, Language, Length, Sign-off and Threads, one example line each — prints its path, and never overwrites a file.
  It is the command line's only: no tool lets an agent write a profile, because something it read could otherwise
  change how every later message is written.
- The skills tell agents to read it before writing any message, and to follow it; where it and what you ask in the
  conversation disagree, what you ask wins. Nothing checks a message against it: it is guidance, and you still see every
  message before it goes. Gmail's draft tools keep `includeProfile` as it was.

Why: people asked for control over what an agent may do at all — "react and reply, but never start a conversation,
edit or delete" — and over how it writes, at every level: per message, per account, per conversation and by kind. A boundary has to hold even when an agent is confused, or told otherwise by something it read, so the
tools enforce it; a style is yours to describe, and your yes to each preview is what checks it.

**Upgrading.**
- Nothing to change: with no rule, everything is allowed, exactly as in 0.21.0, and the profile files you wrote keep
  working — `inbox-<mailbox>.md` is the account layer now.
- **Restart your MCP clients after updating.** A server started before 0.22.0 holds no rule until its client starts it
  again. The first rule you add says so, and `agentcomms doctor` names every registered server older than 0.22.0 while
  any rule exists.
- One new error code, `ACT_NOT_ALLOWED` (exit 10, the refusal class of `POLICY_NEVER`), and one new line in every
  send, post, reaction, edit and deletion preview, `Allowed here: …` — and in a Gmail reply's, `Checked as: …`.
- `agentcomms doctor` counts a registered server that names no release, or one it cannot read, as one that may enforce
  no rule, and says so. `agentcomms behaviour` shows every rule made safe: a hand-edited address cannot send an escape
  sequence to your terminal.
- A Slack post, reaction, edit or deletion in a DM that was prepared before you updated, and not yet sent, has to be
  prepared again. One in a channel, a Gmail send and a Resend send do not.

## 0.21.0

**Organisation profiles can gain new fields without breaking members on an older release, and the rough edges found
while setting up 0.20.0 on a real machine are fixed.** Every release since 0.13.0 refused a whole organisation
profile over one key it did not know, so an admin could not add anything without stopping `org update` for every
member who had not updated (CUE-494). From this release a profile has one place for new fields, `extensions`, and a
release that does not know an entry skips it or asks you to update first — never applying it behind your back. The
other changes come from the owner's own 0.20.0 setup on 2026-10-18: previews that showed internal ids, a label report
that ignored the Slack style, a terminal approval that said "in the chat", a printed command that an update would
later delete, and a prune that covered one server at a time.

Nothing to do when you update: it is additive. Three results gain fields — `extensions` on the `comms_org_*` tools,
`appRoute` per Slack workspace in `comms_label`, and `servers` and `refusedServers` from a prune — and a new error code,
`NEEDS_NEWER_RELEASE` (exit 1), refuses a profile this release is too old for, where a profile of `version` 2 got
`BAD_DATA` before. `agentcomms mcp prune` with no `--server` now covers every server, still shown to you and approved
first; `--server core` does what it did. Members of an organisation should be on 0.21.0 before its admin adds the
first extension.

**An organisation can add new fields to its profile without breaking `org update` for members on 0.21.0 or later.**
Until now every release refused a whole profile carrying any key it did not know, so one new field stopped
`agentcomms org update` for every member who had not updated yet. From 0.21.0 a profile may carry an `extensions`
section, the one place later releases add fields; everything else in the profile stays as strict as before. Each
entry says whether it is `required` and the release that first understands it (`since`). On your release:

- An optional entry it does not know is skipped, and the rest of the profile applies. `org add`, `org update` and
  `org show` (and `comms_org_*`, under `extensions`) say `not applied here: <name> (needs <since> or later)`, and
  `doctor` lists it as information. When you update to a release that understands it, `org update` applies it then:
  at once if it only tightens something, and otherwise only after your yes, though the profile's file did not change.
- A required entry it does not know stops `org add` or `org update` with a new code, `NEEDS_NEWER_RELEASE` (exit 1):
  "acme's profile needs agent-communications 0.23.0 or later for "<name>": nothing was changed". Your last approved
  settings stay exactly as they were, and nothing else stops. The hint names the update command and the
  `org update` to run after it. A profile of a later `version` than 1 is refused the same way, no longer with "expected 1",
  and so is one given to `agent-gmail setup --profile` (and `gmail_setup` with `profile`), whose hint names the update
  command too.
  When the same command also turned `--for-other-addresses off`, which applies before the profile is read, or applied a
  tighter cap at once, the refusal says so: "…: for other addresses was turned off; nothing else was changed".

For admins nothing changes today: profiles stay valid as they are, and a release that adds the first extension says
so in its notes. Members on 0.20.0 or older refuse any profile with `extensions` (they keep their last approved
settings), so add one only once your members run 0.21.0 or later. The two files beside a profile,
`<profile>.agent-app.json` and `<profile>.updates.json`, stay exactly as they are, and new fields go in `extensions`
rather than in a new file. [Upgrading](docs/upgrading.md#0210-organisation-profiles-gain-extensions) has the rules.

**A tighter update cap from your organisation applies at once.** `agentcomms org update` (and `comms_org_update`)
asked for approval before applying any change to `<profile>.updates.json`, even one that only made updates less
frequent. A cap that only tightens — `never` where it said `every-14-days`, `background: false` added, or caps added
where there were none — now applies at once with no approval, even beside a change to the profile that waits. The
preview lists it under "Done already, at once", and the result lists it first. A looser cap in any part, a caps file
removed, or a mix of tighter and looser still asks first, as does a cap read from a new `--source`; a caps file that
capped nothing, removed, is no change and asks nobody. `org add` still
asks before anything, as it adds the whole profile.

**A label change's preview names your Slack workspace as you know it.** `agentcomms label style <workspace> labelled`
(or `comms_label` with `style`) showed the workspace's internal id where its name belongs: "how the agent’s Slack
messages look: acc_… app → acc_… labelled". It now reads "how the agent’s Slack messages look in cue/slack: app →
labelled", and a Slack icon change reads the same way: "the icon of the agent’s Slack posts in cue/slack: your Slack
photo → :jo-agent:". The word, name and rule previews already named accounts by name, and still do. The approval still
binds the workspace's id, so it cannot be spent on another workspace connected later under the same name: if the
workspace's name comes to mean another account between your yes and the write, the change is refused and nothing is
written.

**`agentcomms label` says what a Slack workspace's style does to each kind of message.** For a workspace whose style
is `labelled`, the report (and `comms_label` with no change) still said every kind went out "as your agent", even a
reaction. It now says what the Slack route does there: a post, reply or file goes out as you, beginning
"<your name in Slack> (agent):" in its words and its notification, with no APP tag; and a reaction is made as you, with
no label, since a reaction carries no words. Under `app`, the default, a reaction is now said to be the app's where it
can post, and yours, with no label, elsewhere; posts, replies and files read as before. Under either style, an edit is
said as Slack makes it: an edit of your own message goes out as you, its new words beginning with the label, and an
edit of a message the app posted stays the app's. And for a workspace whose agent app cannot post from this machine —
connected through an organisation with no agent app, signed in before the app, connected to read, or with its app token
revoked — the report no longer promises the app: it says every agent message there goes out as you, labelled, and every
reaction as you, unlabelled, with the reason beside it, and `label` prints "style app — but its app cannot post from
this machine". `comms_label` gives each Slack workspace `appRoute: true` or `false`.

**Slack doctor no longer says organisations cannot post as an app.** For a workspace connected through an
organisation's profile that names no agent app, `agent-slack doctor` said posting as the app "is not available through
an organisation’s shared app yet", which stopped being true in 0.20.0. It now says posts go out as you, labelled, and
that posting as an app becomes possible once your organisation's admin adds an agent app to its profile; the check
then says what to do. It is still a note, with nothing for you to run.

**A change you approve at your terminal says so.** Under the `chat` change policy, a command run at a terminal, such as
`agentcomms update --background-job on` or `agentcomms label style <workspace> labelled`, printed a preview headed
"approved by a yes in the chat", then asked you to type yes right there. The header now reads "approved by a yes typed
here, at this terminal". Every CLI that asks this way says so: core's, Gmail's, Slack's, Resend's and WhatsApp's (the
events service's server is installed and pruned through core's). And `approve <id>`, run for a change an agent
prepared under `chat`, said "approved by a yes in the chat" above its request for a code; it now reads "approved by a
code typed here, at this terminal". A preview an agent shows you in a chat still says "a yes in the chat", and under
`confirm` it still says "a code typed at a terminal".

**Commands printed for you keep working after an update.** Setting up the background job printed "To remove it:"
followed by a command that started a versioned runtime, such as `…/runtime/0.20.0-core/…/cli.mjs`. The background job
prunes old runtimes, so two releases later that command no longer existed. Every command a managed install prints now
names your installation's stable launcher (`<data>/launch/core`, or the channel's own) when it starts that same
release. That covers "To remove it", an approval, a change to run again, an update's next step and a doctor fix. Where
there is no launcher yet, it names your managed CLI shim if that starts the very same file, and otherwise the runtime,
as before. A command printed from a checkout, an npx cache or a global install is unchanged.

**`agentcomms mcp prune` clears out every server's old runtimes at once.** With no `--server`, it used to prune only
core's own runtimes; Gmail's, Slack's and the events service's needed `--server <name>` each, though an update tells
you to prune them all. It now goes through every managed server and lists each runtime it would remove, grouped by
server, in one preview you approve. `--server <name>` still keeps it to one server, and `comms_server_prune` works the
same way: with no `channel` it covers every server. It keeps what it kept: this release's runtime, any runtime a
client config or a printed entry names or a running process uses, and the runtime each stable launcher starts plus
the one it keeps to roll back to. It now also keeps any runtime newer than this release or than what its launcher
starts, which an update may be installing or checking. And a prune never runs beside an update: while
`agentcomms update`, a rollback or the background run is under way, a prune that would remove something is refused at
once and deletes nothing, and one approved before is refused when it is claimed; run it again in a few minutes. A dry
run still answers. This holds for `--server` and for each channel's own `mcp prune` too. A server whose runtimes it
cannot check, such as one whose stable launcher's pointer cannot be read, keeps them all while the others go ahead,
and is named in the preview, at the end of what the command prints, and under `refusedServers` in the result. After an
update, the result now names this one prune, not one command per channel.

## 0.20.0

**Updates never interrupt a conversation any more, and by default they install themselves in the background, checked
first.** Until now, as soon as a newer version was out, every tool refused to run ("Hang on a minute, there's an
update") until you updated, or approved "later". That approval also lapsed at midnight. Now tools always run, and a
newer version is mentioned once. The default level installs verified releases in the background after one yes from
you. Organisations' Slack workspaces can post as the app too, through one extra agent app, without anyone's
connection changing.

**Updates.**
- **Nothing stops for an update.** A session's first result mentions a newer version once, and a command prints it on
  stderr at most once a day. `UPDATE_REQUIRED` and exit code 11 are gone.
- **Three levels,** chosen with `agentcomms update --level` or `comms_update` `level`:
  - `auto`, the default, installs in the background;
  - `every-14-days` mentions a new version at most every 14 days, and installs with your yes;
  - `never` checks nothing.

  Moving to a level that updates less shows a preview and needs your yes; moving back applies at once.
- **Pause for 1, 7 or 14 days** with `--pause`, and resume with `--resume`. It needs no approval. A pause never holds
  back a security fix.
- **Background updates, set up with one yes** (`update --background-job on`, or `comms_update`
  `backgroundJob: "on"`): a daily per-user job. It is a LaunchAgent on macOS, a systemd user timer on Linux, and a
  scheduled task on Windows, with no admin rights needed. Each run:
  - waits 3 days after a release, or 24 hours for one marked as a security fix;
  - checks with Sigstore that every package was built by this repository's release workflow, from that version's
    tag, on GitHub's runners, and refuses anything else;
  - installs and self-checks, then switches all packages at once.

  A major version, or a release that needs a decision from you, is mentioned, never installed by itself. Every run
  is in the audit log. The new version takes effect the next time your client starts, or after `/mcp` → Reconnect
  in Claude Code.
- **Registrations start a stable launcher,** so after one approved update that moves them, an update never edits
  your client's configuration again. `update --rollback` goes back to the version before, with your approval, and
  that version is held until a newer one comes out.
- **A security fix** is mentioned at once, whatever the level. If it isn't installed yet, the next send or post
  preview begins with it, once.
- **Every way in is checked the same way.** A by-hand `agentcomms update` or `comms_update`, and a first
  `mcp install`, verify every package's provenance before installing anything, with the same pins as the background
  run. Any failure refuses the whole change, with nothing installed. There is no bypass.
- **Nothing a release says about itself is trusted before it is verified.** That covers whether it is a security fix,
  whether it needs a decision, and whether it is a major. Notices use fixed wording and plain version numbers only,
  never text taken from the registry.
- **A release that needs your decision can't be stepped over.** A later patch that doesn't say so itself still waits
  for you.
- **Install scripts don't run.** Runtimes and global packages are installed with `--ignore-scripts`. No package in the
  closure needs one, and a test keeps it that way.
- **Background updates count as on only while they actually run.** If the job hasn't run in 48 hours, for example
  after being switched off in Login Items, the full notices come back, security fixes included. Doctor says so too.
- **A channel's own install command still works.** `agent-gmail mcp install` and `npx -y @agentcomms/<channel> mcp
  install` install only the exact version you are already running (the code npx just fetched), say that it was not
  verified, and name `agentcomms mcp install --server <channel>`, which checks it. Any other version is refused.
  `--launcher npx` fetches unverified each time a client starts it; the managed launcher's runtime is verified.
- **An organisation can only make updates stricter.** A file beside its profile can cap members at `every-14-days`
  or `never`, or forbid background updates.

**Slack, choose how an agent's post looks, per workspace.** Slack puts its own **APP** tag on every app post, and
no app can hide or rename it. `agentcomms label style <workspace> app|labelled` (or `comms_label` with `style`) picks
`app`, the default, with that tag, which nobody can fake; or `labelled`, where an agent's posts go out as you, starting
"Your Name (agent): …". Moving to `labelled` shows a preview and needs your yes; moving back is at once.

**Slack, posting as the app for organisations** (CUE-493).
- An admin creates one extra bot-only app with `agent-slack manifest --mode agent`, installs it once, and shares its
  token privately.
- Each member who wants the app identity pastes the token once with `agent-slack workspace bot <org>/slack`. Nobody's
  existing connection changes, and anyone who does nothing keeps the labelled posts from 0.19.0.
- If the organisation names its agent app in a file beside its profile, a pasted token is checked to be that app's.
- When the admin regenerates the token, a member's next app post is refused (nothing is sent), the old token is
  forgotten, and the post after that goes out labelled until they paste the new one.

Why: a person complained that the agent "blocks the conversation while updating". Updating should cost a person
nothing, and should never be a way to slip unchecked code onto their machine. And the app identity from 0.19.0
couldn't reach organisation workspaces without disrupting everyone's connection.

**Upgrading.**
- After updating, nothing stops for updates. The default level is `auto`. Your first session mentions setting up
  background updates: say yes to its preview, or choose `every-14-days` or `never`.
- One approved update moves your registrations to the stable launcher. It is the last update that edits client
  configs. Restart your client afterwards.
- An approval prepared by 0.19 for an install or update has to be prepared again.
- On a company machine, the background job may be flagged by security software. Your organisation can forbid it with
  `background: false` in the side file beside its profile.
- An organisation profile itself is unchanged. The new organisation settings live in files beside it, which members
  on older releases never open.

## 0.19.0

**What an agent sends is now labelled as your agent's: "Cristian Moldovan (agent)", not just your name.** People who
get a Slack message, a Gmail message or a Resend email that an agent sent through these tools can tell it came from
your agent, not from you. You decide when it speaks as you, and every preview's first line says plainly which of the
two a message will be.

**The label.** The label is your name and a word in parentheses. The word comes from a fixed list: `agent` (the
default), `assistant`, `twin`, `minion`, `bot`, `fake` or `AI`. `agentcomms label` and the MCP tool `comms_label` show
the word, the name and the rules, and how each connected account's messages will look. Choose who a message appears to
come from at four levels:
- per message: tell the agent "send this one as me", and its prepare gets `as: "me"`;
- per account;
- per conversation: a Slack channel, a person you message, or a mail address or `@domain`;
- by kind: posts, replies, reactions, edits, files or sends.

A message's own choice beats a rule. Among rules the most specific one wins, and between equally specific rules
`agent` wins. Anything that could leave a message unlabelled applies only after you confirm its preview: a "send as
me" rule, removing an "agent" rule, a new word, a new name, a new Slack icon. A change that only adds labelling applies
at once. Rules record the account they were made for, so an account connected later under a removed account's name
never inherits them.

**Slack.**
- Where the app can post, an agent's message is posted by your Slack app, named "Your Name (agent)", with Slack's APP
  badge beside it. That means a public channel, or a private one the app is in. The icon is your own agent emoji, or
  your photo until you add one.
- Where the app cannot post (a direct message between two people, a private channel it isn't in, a file, or a
  workspace whose app has no bot token on this machine), the message goes out as you, with the label at its start, so
  the notification carries it too.
- Reactions come from the app where it can post. An agent's edit of a message is labelled.
- An app's bot token reaches this machine one of two local ways, with no server:
  - a sign-in with the app's client secret, entered once at your terminal: `workspace add … --with-client-secret`.
    Slack allows it only for an app that has never turned PKCE on, so it needs a new app made from
    `agent-slack manifest --with-client-secret`, which also picks a free loopback port for you;
  - pasting the app's bot token once at your terminal, with `workspace bot`, for an app whose tokens do not rotate.
- A workspace connected through an organisation's shared app still posts as you, labelled. Posting as the app through
  an organisation's app is not available yet.
- An agent reading Slack sees each message's reactions, as before, with no new permission.
- `agent-slack icon make` (MCP `slack_icon_make`) turns your Slack photo into a square PNG with a small robot badge,
  to upload as your agent emoji. Record its name with `agentcomms label icon`.

**Gmail and Resend.**
- A labelled message's From name is "Your Name (agent)". Gmail keeps that name on the sent message, as the live check
  on 2026-10-16 confirmed.
- Gmail drafts are labelled when written. A draft written in Gmail itself has only its From line rewritten when you
  prepare to send it, leaving every other byte unchanged.
- The send approval now covers the whole From line, name included, so it cannot change between the preview and the
  send.

**Also fixed.**
- **Your commands and shims no longer break if the Node they start moves** (CUE-492). When `node` on your PATH is a link,
  for example one another app installed, a printed command and a managed CLI shim now name the link, as client
  registrations already did, not the file it pointed to at the time. `doctor` reports an older shim as stale, and
  `update` repoints it.
- **A Gmail send preview no longer calls a new message a reply.** It said "reply in conversation …" for every draft,
  because Gmail gives each one a conversation; now it says so only for a real reply.
- **An events rule tick no longer judges Gmail mail by the wall clock** instead of the scheduler's own. This only showed
  in tests, but a test would have failed on any machine from 2026-10-15 on.

Why: agents that read Slack and mail send acknowledgements and replies, and until now people saw those as yours. The
label makes clear which messages your agent sent, without impersonating you and without a new service, and every
unlabelled message rests on your yes to a preview that says so.

**Upgrading.**
- After updating, every message an agent sends is labelled unless you choose otherwise. `agentcomms update` (or
  `comms_update`) moves each client to this release; restart the client afterwards. Older runtimes still running in
  other clients send unlabelled until the update reaches them.
- If Gmail has no display name for your address, or a Resend send has no From name, set one once with
  `agentcomms label name "Your Name"`. Until then, a labelled draft or send is refused with that hint.
- In Slack, nothing changes until you choose: your workspace's messages go out as you, labelled. To post as the app:
  1. Create a new app from `agent-slack manifest --mode send --with-client-secret`.
  2. Only one connection per person per workspace is kept, so an existing connection to that workspace has to be
     removed first, with `workspace remove`.
  3. Connect the new app with `workspace add … --with-client-secret`.
  - On Slack's free plan, a workspace holds at most 10 apps, and this one counts toward them.
- A Gmail send prepared before the upgrade, for a draft whose From has a display name, has to be prepared again.

## 0.18.2

**A rule activation whose approval ran out or was withdrawn before anyone approved it is now cancelled, and the rule's
next update can be enabled** (CUE-491). When `rule enable` prepared a rule or an update and its approval expired unused
(after 30 minutes) or was revoked, the activation stayed `pending` for good: `agent-events status` kept counting it, and
for an update it kept the rule's one replacement slot, so enabling the rule's next version was refused as "this rule
already has a replacement completing". The event service now settles such an activation as `cancelled`, with the
failure code `APPROVAL_ABSENT`, on its next tick and when it starts, and `rule enable` settles its rule's lapsed update
before it asks for a new approval. An activation that was approved and claimed is left to finish as before. Activations
an earlier release left pending are settled the first time the upgraded service starts. Nothing to migrate.

Why: on a real machine, two rule approvals that expired while the rule was being checked were still reported as
`{"status":"pending","count":2,"failureCode":null}` after a third was approved, and nothing would ever have cleared
them. A lapsed approval can never be used, so the activation it was asked for has nothing left to wait for.

**Upgrading.** Nothing to change. `agentcomms update` (or `comms_update`) moves each client's managed runtime to
0.18.2; restart the client afterwards, and restart a running `agent-events run`. The first time the upgraded service
starts, it cancels any activations an earlier release left pending behind a lapsed approval.

## 0.18.1

**A first events rule now works in the order the README gives, and `agentcomms doctor` stops warning about commands
that are fine.** These are the four problems found while trying 0.18.0 on a real machine. Nothing breaks and there is
nothing to migrate.

**Approving a rule no longer ends when its optional target test cannot run** (CUE-475). `agent-events approve` offers
to test each pending target before you approve. Before collection was switched on, that test was refused as "the exact
target version is not live", and the approval stopped without asking for its challenge, leaving the rule pending. The
refusal now says what is off: `collection is switched off: switch it on with enable-all first, or approve without the
test`. Any refused test is printed as `{"test":"not run","reason":…}`, and the approval goes on to its challenge. The
README now switches collection on before the rule's approval.

Why: in the README's order, `rule enable`, `approve`, then `enable-all`, a first rule's target test could never pass.
A person who accepted the offered test lost the approval, even though declining the test was always allowed.

**`agent-events sources list` names every connected account a rule can use** (CUE-474). Before any rule was active it
returned an empty list, so the README step that sends you there to find an account id found nothing. Each connected
Gmail inbox and Slack, Resend or WhatsApp account is now listed with its source, its stable `accountId` and the name it
was connected under (`account`), whether or not a rule uses it yet. Accounts a rule is collecting from still carry
their `cursorScope`; the others show `null`. The MCP tool `events_sources_list` returns the same rows. The README's
last step now also says `dryrun show <record-id>` prints a record that `dryrun list` names.

Why: a first rule needs the inbox's stable id (`ibx_…`), and nothing else in the events CLI showed it.

**`agentcomms doctor` no longer warns that a working command is missing** (CUE-473). A managed runtime carries other
channels' packages as dependencies, and doctor counted those copies as runtimes of their own: on a machine with Gmail,
Slack and events installed, `agent-resend` and `agent-whatsapp` were reported as having no command on PATH, though
neither was installed. Doctor, `update` and `prune` now count a runtime as a package's own only when its name says so
or its manifest pins that package.

Why: a warning about something you never installed sends you looking for a fault that is not there.

**Tests.** A core approval-wait test that could fail on a slow Windows runner waits for every open wait's first look
before breaking the one under test (CUE-472). The events owner tests now start with an empty configuration directory
instead of reading the developer's own `~/.config`. The events CLI's control client now follows the environment the
CLI is given, not `process.env`, so a test with its own state directory is never answered by an event service running
on the machine.

**Upgrading.** Nothing to change. `agentcomms update` (or `comms_update`) moves each client's managed runtime to
0.18.1; restart the client afterwards. An event service started with `agent-events run` keeps running the version it
started with until you stop it and start it again.

## 0.18.0

**`agentcomms` now installs, updates and repairs the events server like the channel servers, and a managed install
puts its command on your PATH on macOS and Linux.** Until now, the events server was added to each client by hand,
outside the managed install and update, and the CLI a managed install had already downloaded was not on PATH. This
release also finishes what 0.17.0 left open:
- `agent-events --version`;
- judge fixes for turning a kind off and for budgets;
- a PowerShell line you can paste on Windows;
- sends that no longer echo a message's text outside the untrusted-content envelope.

Nothing existing breaks. Read **Upgrading** at the end before you start it.

**The core installer now manages the events MCP server.** `agentcomms mcp install --server events --client <client>`
and `comms_server_install` with `channel: "events"` register `@agentcomms/events-daemon` through the same preview and
approval flow as the channel servers. Listing, updating, doctor repairs and pruning now include it too. The service is
derived from its `agentcommsPackage` declaration, so adding a service no longer requires another server list in core;
channel account pins, read-only narrowing and warnings about rival servers remain channel-only.

Why: the 0.16.0 and 0.17.0 instructions made people add `npx -y @agentcomms/events-daemon mcp` to each client by
hand, outside the managed install and update path.

**Managed installs now provide owned CLI shims.** After a managed install or registration update, `agentcomms`,
`agent-gmail`, `agent-slack`, `agent-resend`, `agent-whatsapp` or `agent-events` is written to `~/.local/bin` on
macOS/Linux. The shim starts that managed runtime with the locator's Node and entry; updates repoint it, prune removes
it with the runtime, and `doctor` reports a missing, stale or foreign shim. Existing or changed files are never
overwritten or deleted. A symlinked bin directory works, while a parent redirected during an operation is refused
before the mutation. When the directory is not on `PATH`, the install result shows how to prepend it for the current
shell and edits no profile. Windows shims are not offered yet: `.cmd` forwarding makes `cmd.exe` re-parse arguments,
so the result keeps giving the full-path command or labelled PowerShell `&` line instead.

Why: managed registrations already install a complete CLI runtime, but people still had to find or globally install
the command separately for ordinary terminal use. Windows needs a forwarding format that preserves argument
boundaries before it can offer the same convenience safely.

**Windows handoffs with the default Node installation are pasteable in PowerShell.** When Node lives under
`C:\Program Files`, a safe handoff is now printed as a line beginning with PowerShell's `&`, with every word
single-quoted and the result labelled “PowerShell”. Inner single quotes are doubled. A command whose words cannot be
proved safe in that form still uses the inert JSON fallback.

Why: the absolute Node path needs quoting; earlier releases therefore reduced the most common Windows handoff to a
list of words to retype even though PowerShell has a safe, explicit call-operator form.

**`agent-events --version` and `agent-events -V` now print the installed daemon version.** A subcommand's
`--version <number>` still selects that immutable object version.

**Fixed — agents now send Gmail and Resend mail with the approval id, without copying recipients or subjects back
into the send call.** The approval already binds the exact message, and copying those fields made text taken from
mail appear again outside the untrusted-content envelope. Prepare, successful-send and audit results now return each
channel's safe field shape: a validated address may stay plain, while subjects and any other sender-controlled text
are sanitised and enveloped. Gmail's `send cancel --json` now uses the same field rules as `send list`, too.

This is additive for existing integrations: Gmail may still be given its bound draft id, and Gmail or Resend may
still be given `expect`, either as kept or as the display-safe form prepare returned, unchanged; when present, those
legacy checks must match exactly and refuse the send if they do not. New
calls need only the approval id (and the mailbox or account on an unpinned surface). The send gate, single-use claim
and final content checks are unchanged.

Rejected recipient values are no longer copied into prepare errors, and Gmail's detailed prepare refusals now
envelope any sender-controlled evidence. Resend send status does the same for the subject kept in its local send
record, over MCP and `send status --json`.

**Fixed.** Turning off a judge kind now cancels a pending `enable-all` that captured a rule of that kind, and removing
a judge now cancels pending rule activations and prevents its already-revoked version from becoming active.

**Fixed.** A judge call that stopped before anything was sent no longer counts against the judge's budget. That covers
a call refused, out of time or cut short by a crash before its first connection. 0.17.0 marked a call in flight before
it reached the network, so such a call could be charged as if it had been made. Each try is now an attempt of its own:
it is in flight only from its first network lookup, a retry is a new attempt, and the rolling and concurrent budgets
count each attempt once.

**Fixed.** A Slack sign-in listener now closes its loopback server if the sign-in expires before the listener can
record that it started, so the port is released immediately instead of remaining occupied until the listener timeout.

**Dependencies.** The MCP SDK moves to 2.3.1, the Google client libraries to their latest patch versions, Nodemailer
to 10.0.16, Playwright (tests only) to 1.64.0 and Biome to 2.5.15. `postal-mime`, which core uses to read address
headers, moves from 3 to 4. Its address parser is stricter: a quoted encoded word, or a display name that holds one, is
no longer read as an address. `@types/node` stays on Node 22's line, the oldest Node the packages support.

**Upgrading.** Run `agentcomms update`, or `comms_update` from a chat.
- It moves every registration to 0.18.0.
- On macOS and Linux it writes or repoints each managed registration's CLI shim in `~/.local/bin`. A file there that
  this installation did not write is left alone.
- Restart each client afterwards.

To add the events server, run `agentcomms mcp install --server events --client <client>`.

On its first start, this release moves the event database to schema 22. After that, do not start 0.17.0 against it:
0.17.0 does not know schema 22. From this release on, `agent-events` refuses a database that a newer release has
migrated. It names both versions and writes nothing to it.

`postal-mime` 4 reads fewer unusual address headers as addresses; see **Dependencies**.

## 0.17.0

**Judges: a rule can now ask a model one yes/no question about an event — TypeSafe's hosted Jev, or a model you run
on this machine — and match only when the answer clears the rule's threshold.** Conditions on an event's fields can
say that a message is from a customer or mentions an invoice; they cannot say whether it asks you to do something
today. A judge answers that, inside the same boundary as the rest of `agent-events`:
- **Two kinds, each off until you enable it at your terminal.** `typesafe` sends the fields a rule names to TypeSafe's
  System One API (`jev-1.13.0`), with your TypeSafe API key, which you enter at your terminal. `local-endpoint` calls a
  server you run at `127.0.0.1` or `::1`, so nothing leaves the machine. Installing, updating, a rule or a budget never
  enables a kind, and `judge kind disable` turns one off at once, purging the work bound to it.
- **A judge sees only what the rule names.** It is asked only after the rule's own conditions match, about the exact
  fields in its `inputs`, sanitised and marked as untrusted. It has no tools, secrets or authority: its answer is one
  number from 0 to 1, and a message written to talk it into a match can move only that number. A timeout, a malformed
  answer or a spent budget is no match.
- **An uncertain answer can wait for you.** An answer just below the threshold is no match or, if the rule says
  `"onUncertain": "hold"`, a held decision you settle at your terminal with `agent-events held decide`.
- **Budgets you approve.** Every call counts against the rule's own ceilings and a daemon-wide budget (calls per hour,
  input tokens per 30 days, concurrent calls) that only you can activate, and that a rule's new version cannot reset.
- **`judge test`** tries an active judge on the daemon's own synthetic event, never one of yours, at most ten times an
  hour per version. `doctor` reports each kind, the active budget and its reservations, how many decisions are held
  and when the next expires, and a hosted judge whose key is missing.
- **Agents** can propose judges and budgets, prepare a kind's enablement, test a judge and turn a kind off. They can
  never approve, see or set a judge's key, or decide a held event; the `agentcomms-events` skill says so.

The `agentcomms-events` skill also no longer says the daemon is unpublished: when its tools are missing, it tells you
to register `npx -y @agentcomms/events-daemon mcp` with your client.

**Fixed.** Since 0.16.0, a Slack or WhatsApp handle copied out of an event into a delivery was recorded under Gmail,
so a later Slack or WhatsApp send to that handle was not recognised as coming from an event's untrusted content. Each
handle is now recorded under its own channel, for deliveries and judge inputs alike.

**What is not in it yet.** Laya, the model that would run inside the daemon, is listed but refused as not available
yet. The desktop app comes in a later release.

**Upgrading.** Nothing changes for rules without a judge, or for Gmail, Slack, Resend or WhatsApp. On its first start,
0.17.0 upgrades the event database in place, and your rules, targets and records carry over; going back to 0.16.0
after that is not supported. To use a judge, follow the
[README's Judges section](packages/events-daemon/README.md#judges).

## 0.16.0

**Local events: `agent-events` watches the Gmail, Slack, Resend and WhatsApp accounts you connected and, when an event
matches a rule you approved at your terminal, delivers it — to a signed webhook, a local live stream or a dry-run
log.** Until now an agent could read your mail and messages only when asked; nothing could react when something
arrived. Two new packages, and a skill:
- **`@agentcomms/events-daemon`** (`agent-events`) — the local service, with its CLI and MCP server. A rule says which
  source and accounts, which event, a condition on its fields, exactly which fields go out, and to which targets. When
  you enable it you see the exact preview, and nothing is collected until you approve it by typing its challenge at
  your terminal. Sources: Gmail (received, sent and labelled mail), Slack (messages and thread replies), Resend
  (received mail and sent-mail status) and WhatsApp (messages from the chats WhatsApp for Mac lists; a hidden chat never
  reaches a target). Targets: HTTPS webhooks — or plain HTTP to the literal loopback address — with pinned addresses,
  every attempt signed (Standard Webhooks), and retry or drop per delivery; a loopback live stream (server-sent events)
  with a token per subscriber; and an encrypted dry-run log only a person at a terminal can read. `pause`, `resume`,
  `disable-all` (stops collection and purges pending work at once) and a content-free `doctor`.
- **`@agentcomms/events`** — the event catalogue, conditions and mapping that `agent-events` uses, as a library with
  no I/O for Node and browsers.
- **The `agentcomms-events` skill** — how an agent proposes and tests rules over MCP. An agent can propose and test;
  it can never approve, read what the dry-run log kept, see or set a secret, resume a target or decide a held event.

**What is not in it yet.** Judges — a rule asking a model a yes/no question about an event — the desktop app and the
local Laya model come in later releases; rules on an event's fields need none of them, and the judge commands say so.
`agent-events` runs in the foreground, in a terminal you keep open, on macOS and Linux with Node 22.16 or newer;
Windows is refused for now.

**Upgrading.** Nothing changes for Gmail, Slack, Resend or WhatsApp. To try events: `npm i -g
@agentcomms/events-daemon`, `agent-events run` in one terminal, then add a dry-run target and a rule as [its
README](packages/events-daemon/README.md) shows. `agentcomms mcp install` does not register its MCP server yet: add
`npx -y @agentcomms/events-daemon mcp` to your client yourself.

## 0.15.2

**A Slack post, reaction, edit or deletion that Slack rate-limits waits and tries again, as Gmail and Resend sends do
since 0.15.1.** A burst of posts or reactions could meet Slack's per-method rate limits, and the refusal — which proves
nothing was posted — spent the approval. Now, when Slack answers `429` with `Retry-After` or `ratelimited`, the act
waits the time Slack gives (or backs off from one second) and tries again: at most three more times, within 45 seconds.
Before each attempt it repeats its checks — the claim still held, and for an edit or a deletion the message still the
one that was approved — so nothing is posted twice and a message changed in Slack meanwhile is never overwritten. A file
post's files, and an edit's new files, are not uploaded again. When the retries run out, the refusal says "Slack is
rate-limiting this workspace (tried 4 times)", that nothing was posted, edited, deleted or changed, and when to try
again (`details.limit`, `details.retryAt`). An answer that leaves the outcome uncertain is still never retried.

**Upgrading.** Nothing to change. A Slack act that would have failed with a rate limit may now take up to 45 seconds
longer and succeed.

## 0.15.1

**A send that Gmail or Resend rate-limits waits and tries again, instead of costing you a new approval.** A burst of
sends could hit Gmail's per-user rate limit, and the refusal — which proves nothing was sent — spent the approval: the
person saw the preview again and approved it again, for a few seconds of throttling. The advice was always "Wait a
minute and retry", even for Gmail's daily sending limit, which no minute fixes. Now:
- **A throttled send tries again by itself.** When Gmail answers `429`, or `403` with `rateLimitExceeded` or
  `userRateLimitExceeded`, and when Resend answers `429 rate_limit_exceeded`, the send waits the time the provider gives
  (or backs off from one second), and tries again: at most three more times, within 45 seconds. Before each attempt it
  reads the Gmail draft again and checks it still holds its claim, so only the approved email goes, and only once. An
  answer that leaves the outcome uncertain is still never retried (`SEND_OUTCOME_UNKNOWN`).
- **A limit that lasts hours stops at once and says which.** "Gmail's sending limit for this account is reached", with
  when Google accepts mail again; "this Resend team's daily sending quota is used up", with its midnight-UTC reset; the
  monthly quota, which needs a larger plan. Each says nothing was sent and carries `details.limit` and, when known,
  `details.retryAt`.
- **A Google Cloud project's daily Gmail API quota is no longer "sign in again".** `403 dailyLimitExceeded` was
  reported as `AUTH_REQUIRED` (exit 77), sending people to re-authorise; it is now `CONFIG` (exit 78), "this Google
  Cloud project's daily Gmail API quota is used up", pointing at the quota in the Cloud console. This applies to every
  Gmail call, not only sends.

**Upgrading.** Nothing to change. A send that would have failed with a rate limit may now take up to 45 seconds longer
and succeed. Anything that branched on `AUTH_REQUIRED` for a project quota sees `CONFIG`. Slack's posts, reactions,
edits and deletions take the same retry in a following release.

## 0.15.0

**Slack: edit or delete a message this account posted — its words, its files, or the whole message — through the
gate a post goes through.** An agent that posted a typo, the wrong figure, the wrong chart or to the wrong thread could
only ask you to fix it in Slack. Now:
- **`slack_edit_prepare` and `slack_edit_send`** — `agent-slack edit prepare --draft <id> --ts <ts>` and `edit send` —
  change a message's words, add files, take files off (`removeFiles`, `--remove-file`), or replace one by doing both.
  The preview shows the words now and after, the files it keeps, removes and attaches — each new one by name, size,
  type and SHA-256 — and counts who sees it as a post's does. Leave the words out to keep them exactly, mentions and
  all. New files are checked and bound by hash, go up shared nowhere, and are attached by the edit itself; a file taken
  off stays in Slack, shared nowhere. The edit is sent as text, so Slack marks the message edited, and it works on a
  message typed in Slack too.
- **`slack_delete_prepare` and `slack_delete_send`** — `agent-slack delete prepare --channel <id> --ts <ts>` and
  `delete send` — delete one. The preview shows the message, and the replies and files that are not deleted with it.
  A deletion is at the workspace's own policy, like a post.
- **Only your own messages.** Both read the message from Slack first and refuse one the connected account did not
  write, before any preview — a deletion too, even where Slack would let an admin's account delete anybody's.
- **What you approved is what happens.** The approval binds the message as it was read: one edited in Slack after the
  preview, or a deletion's thread that gained a reply, voids it. `approve` shows an edit's and a deletion's preview
  and reads the message again first. Outcomes are recorded as a post's are; a deletion Slack answers
  `message_not_found` is done, with a note saying there was nothing left to delete. Slack is read once more just
  before the act, after any uploads: a message changed in the meantime is never overwritten, and a deletion never
  reports a success it cannot see — a channel archived or out of reach at that moment refuses instead. An `@channel`
  or `@here` edit whose room cannot be counted is never approved at a terminal, as a post's is not.
- What `chat.update` does with files is not in Slack's reference, so it was observed against a real workspace first:
  the list it is given replaces the message's files. Both acts use `chat:write`, which `send` mode already has;
  changing files also needs `files:write`, which it has too.

Contributed by Omar Abu Hijleh (#52).

**Upgrading.** Nothing to change: every existing tool, command and approval works as before, and no configuration
moves. Restart your MCP client to see the four new tools, and update the skills
(`npx skills add crissmoldovan/agent-communications --skill '*'`) for `slack-posting`'s guidance on editing and
deleting. Editing and deleting need a workspace in `send` mode, as posting does. One answer changes: reading a Slack
conversation that is frozen, archived or deleted (Slack's `is_inactive`) is now `NOT_FOUND`, exit 66 and not retried,
where it was `PROVIDER_UNAVAILABLE`, exit 69 and retryable.

**For contributors.** Every pull request now proposes a version — `X.Y.Z-<branch-slug>`, one semver step on from
`main`, with the reason for that step — and carries tests, documentation, a changelog entry and its provenance; a check
on each pull request comments with what is missing. [CONTRIBUTING.md](CONTRIBUTING.md#what-every-pull-request-carries)
has the rules.

## 0.14.1

**Connecting Slack through your organisation's app works when your browser is in another workspace.** An
organisation's Slack app is made in its own workspace and is not distributed, so Slack will sign you in to it only
there. The sign-in link did not say which workspace that was, so Slack used whichever one your browser was last in:
someone also signed in to a second workspace got "Something went wrong when authorizing this app" with
`invalid_team_for_non_distributed_app` on Slack's page, and the sign-in never came back. Now:
- **The link names the workspace.** A sign-in through an organisation profile, and every `workspace reauth`, carries
  the workspace's id (`team=T…`), so a browser already signed in to it goes straight there. Connecting your own app for
  the first time is unchanged: which workspace it belongs to is only known once Slack answers.
- **A sign-in that never comes back says why it may not have.** When a profile sign-in times out, the message now
  says that if Slack's page showed `invalid_team_for_non_distributed_app`, the browser was in another workspace: sign
  in to the one the profile names, in that browser, and start again. Before, it said only to ask an administrator.
- If you are not signed in to that workspace in the browser at all, Slack asks you to choose one and ignores the
  link's: choose your organisation's. `docs/troubleshooting.md` has the steps.

## 0.14.0

**Approving a send no longer races the clock.** One email to a colleague, from Claude Code, took four attempts and
twenty minutes and never went: approved at the terminal, it expired unused four minutes later because nothing told the
agent, and the send then asked for the approval just given (CUE-404). Now:
- **An approval lasts as long as its route needs.** A send or change that a yes in the chat approves still waits ten
  minutes. One that needs you outside the chat — the `confirm` policy, or a send raised to it — waits thirty minutes
  for you, and once you approve it at your terminal or in a form the agent has 24 hours to use it, once. A download's
  question keeps its thirty minutes.
- **The agent learns that you approved by waiting.** `gmail_send_wait`, `slack_approval_wait`, `resend_send_wait` and
  `comms_approval_wait` — `agent-gmail send wait`, `agent-slack approval wait`, `agent-resend send wait` and
  `agentcomms approval wait` at a terminal — say where an approval stands: 30 seconds by default, 300 at most,
  `--wait-seconds 0` for the status now. They never approve, claim or send. Every refusal that sends you to a terminal
  names the wait beside the command, and the skills wait rather than ask you to say you have approved.
- **Every send, status and list says where its approval stands.** Results and refusals carry `approval`: its
  `state`, whether it can be used now (`claimable`), its route and its times. An expired one says "this approval
  expired; nothing was sent with it", with when it was prepared or approved and when it expired — on the send too,
  where it used to come back as `APPROVAL_VOID`, or as `APPROVAL_REQUIRED` asking for the approval again.
- **A send says only what it knows.** When the provider's answer is lost, the send is `SEND_OUTCOME_UNKNOWN` at once:
  it may have gone, so check Sent or the channel before anything else. A send another call is making is "being sent
  by another call since …; wait for it". One the provider accepted without an id is "sent; the provider returned no
  id" — for a scheduled Resend email, "accepted (scheduled); the provider returned no id" — never an empty id. A send
  holds a two-minute lease, renewed every thirty seconds and checked before each provider step, so a long Slack upload
  stays `sending` and a sender that lost its lease sends nothing.
- **"Did it go?" has an answer.** `agent-gmail send list` (`gmail_send_list`) adds `unsent`: drafts whose approval
  expired in the last seven days, said only as far as the records read prove — "not sent with any approval in the
  last 90 days", "not sent with any of the 500 most recently changed approval records", or "indeterminate (…)" — with
  whether Gmail has the draft "still in Drafts". `draft show`, `draft list` and `doctor` say the same, and Slack's
  `draft list` says it of each draft's current revision. None of them sends anything or touches a draft.
- **One decision on the confirmation route.** A client you have not trusted with forms gets "This needs your approval
  outside the chat: run … in a terminal, and I will wait with gmail_send_wait." Declining a form revokes the approval;
  cancelling one decides nothing and leaves it waiting. The trusted-client tools speak of clients "the person chose to
  trust", and nothing says a client is known to reach a person.
- **A colleague on your own domain is not escalated by the domain alone.** An address seen in mail read this week
  still raises a send to `confirm` unless this mailbox has written to it; a domain seen there now does so only for a
  recipient outside the mailbox's own domains. "Written to" reads up to 50 matches in Sent (it read five) within 200
  requests a prepare, kept ten minutes so the terminal approval does not ask Gmail again, and the preview says why an
  address escalated using only what was recorded.

**Turning sending off is final for what was waiting.** Setting a send policy to `never` revokes every send waiting on
that mailbox, account or workspace, and setting it back later revives none of them ("sending was turned off since this
was prepared (policy: never)"); the change lists what it revoked, what was already being sent, and what it could not
revoke. A terminal or form approval under `never` revokes instead of approving. A removed mailbox's or account's
approvals read revoked ("its mailbox or account was removed").

**The configuration moves to version 3, which 0.13 cannot read.** That is what holds the rule above against a 0.13
process still running. The first 0.14 server or command that prepares, approves or sends anything, or changes a send
policy, converts it; from then on a server still on 0.13 fails every call it starts with "this release reads versions
1 and 2". **Restart every client after updating.** Sends 0.13 prepared and nobody used are retired ("prepared by an
earlier release; prepare it again"), and until they are — no sooner than ten minutes after the conversion — no send
policy can be loosened; `doctor` shows them under "earlier-release approvals", with any send 0.13 was already making,
which is left to finish. This breaks the usual rule that a release reads a configuration version before any release
writes it, on purpose: a 0.13 process that kept going could still send with an approval prepared before sending was
turned off.

**Approval records are kept 90 days.** A finished approval is deleted 90 days after it finished, in one bounded batch
a day, with an `approval.retained` line in the audit log first. A record that cannot be read, or fails its integrity
check, is shown as `corrupt` — never skipped, never used — and `doctor` counts them.

What it means for you: a minor release, with changes you will see and some a script will notice.
- **Restart every client after updating.** Configuration version 3 locks out 0.13: a server still running it fails
  every call until its client restarts it on 0.14. Approvals prepared before the update are retired — prepare them
  again — and 0.13 cannot use what 0.14 prepares.
- `agent-gmail send list --json` and `gmail_send_list` now return `{ approvals, unsent }` instead of an array, and
  `gmail_send_list` reads Drafts.
- The entries of `agentcomms approvals list --json`, `comms_approvals_list` and Gmail's list are now each approval's
  public object — `approvalId`, `state`, `claimable`, `route`, its times and reason, what a sender wrote inside the
  untrusted-content envelope. The stored fields, `policy`, `requiredPolicy`, `riskFlags` and the rest, are gone.
  `--state corrupt` lists the records that cannot be used.
- What `agentcomms approvals revoke --json`, `comms_approval_revoke` and `agent-gmail send cancel --json` return, and
  the `approval` in `agent-resend send status --json` and `resend_send_status`, is that same public object instead of
  the stored record: the recipients, the subject and a question's file names come only inside the envelope.
- An approval id of the wrong kind or channel — a send's given to a change, or a Slack post's to `agent-gmail approve`,
  say — now gets the same `NOT_FOUND` as an id nobody prepared, with no hint pointing at another command. Every
  approval `NOT_FOUND` now reads alike, "nothing was sent: no approval <id>" (or changed, or saved), pinned servers
  included: "no approval "x" for the "work" mailbox" is gone.
- An uncertain provider outcome is `SEND_OUTCOME_UNKNOWN` (exit `10`, never retryable) instead of `TRANSIENT` (exit
  `75`), for Gmail, Slack and Resend alike. An expired approval is `APPROVAL_EXPIRED` everywhere; `APPROVAL_REQUIRED`
  now means only that a person's approval is missing; a used approval is `APPROVAL_VOID`, and one being sent is a
  retryable `APPROVAL_PENDING`. Branch on the code.
- New commands and tools: the four waits above.
- `sentMessageId` (Gmail), `ts` (Slack) and `resendId` (Resend) are absent when the provider returned no id, and each
  send result says what happened in `said`.
- Resend's `send status` says what Resend's own last event reports, attributed to it and about the whole email —
  "sent (Resend reports delivered)", "Resend reports a bounce", "scheduled for <time>, not yet sent", "Resend reports
  it cancelled" — in a new `outcome` and its `verdict`. With a sending-only key it says "current outcome unavailable"
  rather than "sent". A scheduled email is "accepted by Resend, scheduled for <time>", never "sent" because its time
  has passed. A cancellation Resend confirmed stays a success even when this machine could not record it. An approval
  used already is refused as "accepted by Resend at <time>", never as sent.
- Setting a send policy — `agent-gmail inbox policy`, `agent-slack workspace policy`, `agent-resend account policy` and
  their tools — returns `fenced`: `{ revoked, alreadySending, couldNotRevoke }`, which the CLI prints.
- A Slack file post that fails says "nothing was posted", naming any file that went up first.
- Finished approval records are deleted 90 days after they finished. The pruning runs at most once a day, at most 200
  records, when something next uses approvals: a call may take up to 5 seconds once a day.
- To get 0.14.0: your servers will say an update is out. Say "update my comms" in a chat, or run the update command
  the stop gives, then restart every client.

## 0.13.1

**A command you are told to run now runs where you paste it.** When an approval waits for you at your terminal, a
change has to be run again with its approval, or `doctor` names a repair, the command shown was a bare name —
`agentcomms approve <id>`, `agent-gmail approve <id>` — which runs only where that package is installed globally.
Installed the default way, through your MCP client, or with npx or from a checkout, you had nothing by that name on
your PATH, so the one step only you can take failed with "command not found". Every such command now names the
installation that printed it: its own Node and the file of its CLI, by full path, with the folders it keeps its
configuration, state, data and secrets in — and, for a command that saves files, its downloads folder — given as
options (`--config-dir` and the rest). It runs as pasted, from any folder, and reaches the same approval the agent is
waiting on (CUE-403).
- Where one of its words cannot be written the same way for cmd.exe and both PowerShells, the command is shown as
  its words in JSON, with what to do: type them, quoted for your shell. On Windows this is the usual case when Node
  is installed under `C:\Program Files`, the default, because that path needs quotes; Node from nvm-windows, Volta
  or a tool cache gives a line to paste.
- A command that belongs to another product — Gmail's, when core is the one printing — is found among the servers
  registered with your MCP clients, at exactly this release, and is never run through npx. When there is none,
  there is no command: the message names the product and the release it needs, says it is not locatable here, and
  asks you to install or update it the way you usually do. It never guesses one.
- Every CLI takes `--config-dir`, `--state-dir`, `--data-dir`, `--secrets-dir` and `--downloads-dir`, and every
  server the first four. Each pins that one folder for that run and nothing else; `AGENT_COMMS_CONFIG_DIR` moves the
  state and secrets folders with it, and these do not.

**A server registered by `mcp install` now carries its folders.** The entry written for a client — managed, npx or
local — names the configuration, state, data and secrets folders it was installed with, so the server, and the
approvals it hands you, use the same ones whatever environment the client starts it in. On Windows this also stops
a server registered with roaming and local AppData apart from looking for its file secrets in the wrong one. An entry
from an earlier release keeps working as it did: `doctor` reports it as a warning with the command that registers it
again with its folders, and the next `update` or `mcp install --force` you approve rewrites it.

**The daily update check works in the folders it was started with.** A check started by a command run with path
options reads and writes only those folders, wherever its environment points.

**Skills hand you the command a result gives.** They no longer tell an agent to write out `… approve <id>` itself:
they pass on the command the result gives, as it is, or say why there is none.

What it means for you: a patch release. Nothing changes in how sends, posts or changes are approved, and no command,
flag or tool was removed.
- Commands printed for you are longer, because they name the Node, the file and the folders. Paste them as they are.
- Each channel package now depends on `@agentcomms/core` of exactly the same version, which npm installs with it.
- On Windows with Node under `C:\Program Files`, approvals and repairs come as words to type rather than a line to
  paste. Putting `agentcomms` and the `agent-*` commands on your PATH is a separate follow-up: 0.13.1 adds, changes
  and checks nothing on your PATH.
- A command 0.13.0 or earlier printed by its bare name still needs that name on your PATH. Troubleshooting, "A
  command a result gave you is not found", gives two best-effort ways round it: the managed registration's own Node
  and runtime file, or `npx -y @agentcomms/<product>@0.13.0 …` — that exact release, never `latest` — with any
  `AGENT_COMMS_*` folders you used set again. Neither works for every installation, which is why updating is the fix.
- To get 0.13.1: your servers will say an update is out. Say "update my comms" in a chat, or run the update command
  the stop gives, then restart your client.

## 0.13.0

**An organisation can now set up its Google and Slack apps once, for every member.** Until now each person connecting
Gmail made their own Google Cloud project and OAuth client, and each person connecting Slack made their own Slack app.
An organisation can now describe its shared apps — one Google client, and a Slack app for reading and one for posting —
in a small file, an *organisation profile*, and every member adds it with one command:
`agentcomms org add ./<organisation>.agentcomms.json` (or `comms_org_add` from a chat). After that, connecting a
mailbox or the organisation's Slack needs no Cloud console and no app of your own. Members' other accounts — a
personal gmail.com, another company's address — keep working on their own clients and apps; the organisation's are
added beside them, never in place of them (CUE-387, CUE-389).
- A profile is data, never code, checked by a strict schema; adding, updating and removing one is a change you approve,
  bound to the file's exact contents, and the client secret is never shown.
- `agentcomms org list | show | update | remove` (and `comms_orgs_list`, `comms_org_show`, `comms_org_update`,
  `comms_org_remove`). `org update` re-reads the file and repairs the configuration if an older release or a manual
  edit drifted from it; `doctor` reports drift with the command that repairs it.

**Gmail uses the organisation's client without asking.** `inbox add`, `setup` and `gmail_inbox_add` choose the Google
client before the consent link is made: an organisation's mailbox name (`rgc/gmail`) gets that organisation's client;
`--for-other-addresses` lets it serve your other addresses too, if you asked for that. `setup` skips the Google Cloud
steps when the organisation provides the client, and `setup --profile <file>` adds the profile first. Every check is
made again when Google answers, and a sign-in that no longer fits is stopped and its grant revoked. A machine with no
organisation profile behaves exactly as before (CUE-390).

**Slack through the organisation's apps.** `agent-slack workspace add <organisation>/slack` signs in through the
profile's read app (or its send app with `--mode send`), checks the sign-in is for the right workspace and app before
storing anything, and `workspace mode` moves an account between the two apps instead of asking you to edit one. The
token it replaces is revoked — only when Slack confirms it, or says the token is dead — and anything Slack has not
confirmed is kept and retried by `doctor`, even across a restart, until the token's own expiry. `workspace remove`
finishes what revocations it can first and leaves the rest for `doctor`. A sign-in that does not finish, for example
because the workspace requires an administrator to approve the app, says so without guessing why, and never says you
declined. One stopped with Ctrl-C just as it saves keeps the account it saved and says so, rather than reporting that
nothing happened (CUE-391).

What it means for you: a minor release; nothing changes unless you add an organisation profile.
- Profiles need the version-2 account names (`organisation/platform`); `agentcomms names migrate` moves an older
  configuration, and `org add` says so if it is needed.
- The configuration gains two keys, `organisations` and `pendingRevocations`. Releases before 0.13.0 keep them but do
  not know their rules: update every machine that shares a configuration.
- `client add --replace` and `client remove` now refuse a client an organisation's profile owns, and point at
  `org update` and `org remove`.
- With an organisation's Gmail client installed, `setup` asks which mailbox it is setting up before it decides which
  client to use (headless, pass `--inbox`); without one, `setup` asks and answers exactly as before.
- To get 0.13.0: your servers will say an update is out. Run `agentcomms update` (or say "update my comms"), then
  restart your client.

## 0.12.3

**A command printed for you to paste can no longer run something an email's sender chose.** After `agent-gmail send
prepare`, the CLI printed the command to send the draft with its subject in JSON's double quotes. Those are not shell
quotes: inside them, macOS's and Linux's shells and PowerShell run `$(…)` and backticks, and Windows' cmd.exe expands
`%NAME%`. A reply's subject comes from the email being answered, so whoever wrote that email chose it, and pasting the
printed line could have run their command. Every command the Gmail, Slack, Resend and WhatsApp CLIs and servers print
for you to run is now built as separate words and quoted for the shell it will be pasted into, by the rule
`agentcomms` commands have used since 0.12.2. Where a word cannot be written safely for every Windows shell, no line
is printed: the command is shown as its words in JSON for you to type. The printed send command also carries
`--expect-cc` and `--expect-bcc`, which it had left out, so a draft with Cc or Bcc failed its own check when you ran
it (CUE-398).

**Blind-copied recipients now receive drafts sent through agent-gmail.** A draft made with `agent-gmail draft create`
or `gmail_draft_create` (or a reply or update) with `--bcc` lost its Bcc recipients before Gmail ever saw it: the
library that writes the message strips the Bcc header by default, because a mail server normally takes the blind
recipients from elsewhere, and Gmail takes them from that header. So those recipients were never sent the email, and
nothing said so. The header is now kept. Gmail sends to everyone in To, Cc and Bcc and, as it always does, does not
show the Bcc addresses to anyone else. Drafts written in Gmail itself were never affected. If you have relied on
`--bcc`, the people you blind-copied may not have received those emails (CUE-402).

**An email or reaction that may have gone out is no longer recorded as failed.** 0.12.2 did this for Slack posts; now
Gmail, Resend and Slack reactions work the same way. A send is recorded as *failed* only when the provider's answer is
one it documents as given before it acts: a malformed request, a refused key or permission, something not found, or a
rate limit. If the connection drops after the request left, a server error comes back, or the answer can't be read,
the approval now reads *unknown*, and the message says where to look before trying again: Gmail's Sent folder, the
Resend dashboard, or the message in Slack. Before, these read *failed*, which said nothing had gone out when it might
have, and invited sending the same email again (CUE-395, CUE-396).
- On Resend, an idempotency conflict (409) is *unknown*, not *failed*, because the conflicting request may be the very
  email being sent.
- A send or reaction the provider accepted is never recorded as failed, even if writing it down afterwards goes
  wrong. That failure is added to the result as a `note` instead.

**A send that stops before reaching Gmail or Resend always frees its slot and says why.** Between claiming the
approval and asking the provider to send, several things can fail: reading the draft one last time, the draft having
changed, writing the attempt down. Each step that tidies up after such a failure — freeing the send-limit slot,
marking the approval failed, writing the record and the audit entry — is now tried on its own, so one failing no
longer skips the rest, and the error you see is still the one that stopped the send, with anything that could not be
tidied up added to its hint. Before, one failed step could leave a slot taken until the hour passed, or an approval
reading *unknown* when nothing had been sent (CUE-395).

**Reactions that are already how you asked count as done.** Adding a reaction you had already added
(`already_reacted`), or removing one of yours that isn't there (`no_reaction`), now succeeds with a note saying so,
instead of failing. Removing a reaction only ever removes *yours*; other people's stay, and the note says that too
(CUE-396).

**Cancelling a Gmail attachment download stops it.** If you cancel `gmail_attachment_download` in your client, the
transfer now stops; files already saved in full are kept, and no part-written file is left. Cancelled while it is
still settling where to save, it leaves your answer unused (CUE-397).

**Also**
- `doctor`'s repair for a problem that needs more than one command now lists each command on its own line, ready to
  paste one at a time, instead of joining them with `&&`, which Windows PowerShell 5.1 does not accept.
- Where `doctor` used to print a repair with a `<client>` placeholder to fill in, it now prints `mcp install --help`,
  which runs as shown and lists the clients to choose from.
- `--expect-subject none` on `agent-gmail send execute` now also matches a draft whose subject is literally "none"
  (or only spaces), not just an empty one. It meant "an empty subject" before, so such a draft could not be sent from
  the CLI at all.
- A send stopped by the hourly or daily limit now leaves an audit entry, and its approval records the limit's own
  message.

What it means for you: a patch release, and the first item is a security fix.
- Update if you use the Gmail CLI to send, if you send from Gmail or Resend, or if you react in Slack.
- Nothing changes in how sends are approved, and no command, flag or tool was removed. Results gained an optional
  `note`. On macOS and Linux most printed commands read as before; WhatsApp's handoff hints now include the source,
  chat and account arguments they had been missing. On Windows, a word such as a port number is now in double quotes.
- For code that uses the packages directly: the operation contexts take an optional `platform`, and core's
  `DownloadAtTerminalOptions.command` also accepts a `ShellCommand`. Existing callers are unchanged.
- To get 0.12.3: your servers will say an update is out. Run `agentcomms update` (or say "update my comms"), then
  restart your client.

## 0.12.2

**Using several Resend accounts on a busy machine no longer gets requests refused.** Every Resend request on a machine
waits its turn on one rate-limit lock. The wait was capped at five seconds in total. So when several accounts asked at
once on a heavily loaded computer, the last one in line gave up with "another agent-communications process is holding
…", although the lock was being passed on normally. Now the five seconds count from the last time the lock changed
hands. A request waits its turn, and gives up only if one holder keeps the lock for five seconds, or the whole wait
reaches 30 seconds (CUE-307).

**Gmail attachment downloads can no longer hang.** A download now stops if Gmail sends nothing for 30 seconds, or if
the file takes longer than its size allows: at least two minutes, and about two and a half minutes for 15 MiB. The
error says which limit stopped it, and names the message and part. Before, a stalled connection kept the call open
for ever, and the agent waiting on it. A reply that turns out not to be the attachment is now refused, instead of
being saved as an empty file (CUE-304).

**Cancelling a Slack download or post stops it.** If you cancel `slack_file_download` or `slack_post_send` in your
client, the transfer now stops; files already saved in full are kept. A post cancelled before Slack has it posts
nothing, and its approval is still yours to use. Once the post is on its way it is not abandoned, and the result
says the cancellation came too late (CUE-305).

**A Slack post is no longer recorded as failed when it may have gone out.** If the connection drops after the post
was sent, or Slack answers with an error that doesn't certainly mean nothing was posted, the approval now reads
*unknown* rather than *failed*, and the message says to look in the channel before posting again. A post Slack
accepted is never recorded as failed, even if recording it afterwards goes wrong.

**Also**
- **On Windows, commands printed for you to copy now run the same in cmd.exe, Windows PowerShell and PowerShell 7**,
  so a folder with a space in its name works as shown. When a value can't be written safely for all three, no
  runnable line is printed: the command is shown as its words in JSON, for you to type with that value quoted for
  your shell (CUE-306).
- **An approval handed to `comms_update` that is no longer needed is reported as such.** When nothing is behind any
  more, it says there is nothing to apply, that the approval was not used, and what had become of it. Before, it told
  you to call again and the change would apply at once (CUE-303).
- **Two kinds of test that could fail a release on a busy machine are fixed.** Slack's sign-in tests no longer race
  the two `localhost` addresses. Slack's test files get ten minutes each, as Resend's and WhatsApp's do (CUE-302,
  CUE-383).

What it means for you: a patch release.
- If you use several Resend accounts, or download large Gmail attachments, update.
- Nothing changes in how sends or changes are approved. A Slack post whose outcome is uncertain now reads *unknown*:
  look in the channel before posting it again.
- To get 0.12.2: your servers will say an update is out. Run `agentcomms update` (or say "update my comms"), then
  restart your client.

## 0.12.1

**`agent-gmail setup` finds the client file you just downloaded.** The last Google Cloud step is downloading the client
JSON, but setup looked for it in your downloads before that step, as the command started. So the first time through it
never found the file, asked you to type the path, and had no way to look again. Running setup a second time found the
file at once. Now setup looks when it reaches the client file step, and both prompts can look again: **Look again**
in the list of files, or Enter on an empty path. The prompt also says where it looked (`~/Downloads`, or
`XDG_DOWNLOAD_DIR`).

**Stopped partway, setup no longer starts the Google Cloud steps from 1/5.** Those five steps happen in your browser and
left nothing on the machine, so until a client was registered every run walked all five again. Setup now remembers the
last step you confirmed, and the next run offers to carry on from the step after it, or to start over. If a Desktop
client file is already in your downloads, it offers to use that file and skip the walk. `--client-json` skips the walk
too, since the file is already in hand. The record is removed once a client is registered, and nothing on the machine
changes whichever you choose.

What it means for you: a patch release, and only `agent-gmail setup` at a terminal behaves differently. `--json`,
`--no-input` and the MCP `gmail_setup` tool are unchanged; `gmail_setup` already looked again on every call.
- If you are setting up Gmail for the first time, or helping someone who is, use 0.12.1.
- To get 0.12.1: your servers will say an update is out. Run `agentcomms update` (or say "update my comms"), then
  restart your client. A new install with `npx -y @agentcomms/gmail setup` gets it already.

## 0.12.0

**You can see, and change, which folders a file may be attached from.** `agentcomms attach` (and `comms_attach` from
chat) lists the folders Gmail attachments, Resend attachments and Slack files may come from, your own entries they may
never come from, and the built-in list. `agentcomms attach roots add <folder>` and `attach deny remove <path>` widen
what can be sent, so they show a preview and wait for your approval — the preview says where a folder leads when a link
takes it somewhere else. `attach roots remove` and `attach deny add` narrow it, and apply at once. Until now the only
way to allow another folder was to edit the configuration by hand, with no approval and no audit line (#45).
- A folder is written in full or from `~`; on Windows with its drive or share (`C:\outgoing`, `\\server\share`), since
  `\outgoing` is on whichever drive happens to be current.
- A folder in your configuration that does not say where it is — a relative one, or one without a drive on Windows,
  written by hand before this release — now allows nothing. `agentcomms attach` lists it apart, in quotes, and
  `attach roots remove` takes it out exactly as written.
- The refusal for a file outside the allowed folders names the command, and that it needs your approval.

**Slack refuses a post to a channel you have not joined — before anything is spent** (#43). The preview is refused,
the approval screen refuses it, and so does the send, before the approval is claimed and before any file is uploaded;
join the channel in Slack yourself, then prepare the post again. Direct messages and group DMs are unaffected. When
the channel cannot be read, the preview says membership could not be checked. Before, the approval was used up — and
every file uploaded — before Slack refused the post.
- **A user id is no longer a place a post goes.** `U…` or `W…` as a draft's channel is refused when the draft is
  written, when it is prepared and when it is sent — a draft stored by an earlier release too. For a direct message use
  the DM's `D…` id, which `agent-slack channels` and `slack_channels` list. Mentions still take user ids.
- **A file post warns about its links** (#44). Slack may fetch a link in a file post's words and show its preview to
  the whole channel, and offers no way to turn that off for files. The preview now lists every link in the words,
  plain `https://…` ones included, and says so; to keep a link from unfurling, post it as a message of its own. Posts
  of text alone are unchanged.

**Large Slack files no longer fail on a slow connection** (#49). A download stopped at two minutes whatever its size,
so a 100 MiB file needed about 7 Mbit/s, and "try again" failed the same way every time. Now a download stops if Slack
sends nothing for 30 seconds, or if the whole file takes longer than its size allows — at least two minutes, 800
seconds for 100 MiB — and the error says which. An upload gets time in proportion to its size too, at least five
minutes.

**The day's first command no longer outlives its output** (#48). On the first command of the day the update check kept
the process running after the command had finished — up to about 70 seconds, not the ten 0.9.0 said — so `$(…)`, a
pipe or an agent's shell waited for it. The check now finishes in a background process of its own, detached from the
command's input and output; a fast answer still stops the command, and if the background process cannot start the
command asks npm itself, as before. A debugger the command was started with (`--inspect…`, in its flags or in
`NODE_OPTIONS`) is not passed on to it. MCP servers and WhatsApp are unchanged.

**Also**
- **A server-install approval says where the entry goes and what it starts** (#46): "the entry goes in
  ~/.claude.json, and claude-code will start it with …". A claim from an environment that resolves another config file
  or another command is refused with nothing written, and an npx entry starts npx by its full path, never the bare word.
  `agentcomms update` says the same for each registration it renews.
- **`setup --replace-server` serves the mailbox you just connected** (#47). Replacing an entry pinned to another
  mailbox kept that pin, so the new mailbox was reachable by no server while the finish reported success. The
  replacement is now pinned to the new mailbox, and the preview says which mailbox the old entry served. Without
  `--replace-server`, the refusal suggests a second entry (`--name gmail-<org> --inbox <new>`).

What it means for you: a minor release.
- A Slack post to a channel you are not in, or to a person's user id, that went through before is now refused with what
  to do instead.
- A hand-written attachment folder with no drive (Windows) or a relative path now allows nothing; `agentcomms attach`
  shows it, and `attach roots add` adds it properly with your approval.
- An install's preview names the config file and the command, so a preview approved in one place and claimed from a
  differently set-up terminal is refused rather than written somewhere else.
- To get 0.12.0: your servers will say an update is out; run `agentcomms update` (or say "update my comms"), then
  restart your client.

## 0.11.0

**Slack posts can carry files, behind the same preview and approval as a message.** Name up to ten local files, each
up to 100 MiB, on a draft — `files` on `slack_draft_create` and `slack_post_prepare`, `--file` on
`agent-slack draft create` — with or without words; the words become the files' message, so they arrive as one post,
in a thread when the draft replies in one.
- **Which files:** the rule Gmail's attachments follow. A regular file under your home folder, and none from its
  hidden folders, a `.git` folder or a `.env` file. A file in `/tmp`, or anywhere else, is refused: copy it under your
  home folder first. A link at the name you give is refused too.
- **What the draft keeps:** each file's real path, the name Slack will show, its size, its type and its SHA-256 —
  never its bytes. An empty file, an eleventh file or one over 100 MiB is refused, naming the limit.
- **What you are shown:** the preview lists every file with those five things, after the channel and before the
  words, and warns about a file over 10 MiB or one Slack shows in the channel itself — an image, a PDF, any text.
- **What you approve:** those bytes. The approval is bound to each file's hash. Each file is read again when the post
  is prepared, and again when it is sent — every one of them, before anything is uploaded — and a file that changed,
  was replaced by a link or moved voids the approval, and nothing is sent. Then each file goes to the upload URL Slack
  gives for it, and one call shares them all. Nothing else reaches Slack's files host but a download.
- **What comes back:** each file's id in Slack, and the message's `ts` — or `null`, with a note saying so, when Slack
  had not attached the files to a message yet. Slack's answer carries no `ts`, and none is guessed.
- **What it needs:** a workspace in `send` mode granted `files:write`. Otherwise the prepare is refused with
  `SCOPE_MISSING` and the command that fixes it, and the same check is made again at send.

**A draft can be changed.** `agent-slack draft update <draftId>` and `slack_draft_update` change any of a draft's
words, channel, thread, mentions and files, and keep the rest: `--file` / `files` replaces its files, `--add-file` /
`addFiles` adds to them, and `--no-files` / `files: []` takes them all off. Every change is a new revision, so any
approval the draft had no longer holds.

**Also**
- **The doctor says whether each workspace can send files:** yes in `send` mode with `files:write`; not in `read`
  mode, by choice; and a `send` workspace without `files:write` fails, with the sign-in that brings the scope back.
- **An attachment from outside the allowed folders is refused with advice you can follow.** The refusal, for a Gmail
  attachment and a Slack file alike, named a command for widening the folders that does not exist. It now says to
  copy the file under your home folder, not into one of its hidden folders.
- **A post of text alone is previewed and approved exactly as before**, so an approval outstanding across the upgrade
  still holds.

What it means for you: a minor release; nothing that worked changes.
- A workspace already in `send` mode was granted `files:write` when it signed in, so it can send files at once — no
  new sign-in.
- An agent that wrote its file under `/tmp` or another scratch folder copies it under your home folder first.
- A link in the words of a file post can show its preview in Slack: Slack's upload has no switch to turn that off,
  as a text post does.
- To get 0.11.0: your servers will say an update is out; run `agentcomms update` (or say "update my comms"), then
  restart your client.

## 0.10.0

**A download asks you where to save, and saves under the files' own names.** A Gmail attachment
(`gmail_attachment_download`, `agent-gmail attachments download`) or a Slack file (`slack_file_download`,
`agent-slack files download`) is no longer saved into a folder the tool chose. The first call saves nothing: it lists
the files, each with its name and size, and asks where to put them:
1. your Downloads folder: `~/Downloads`, or the one your system names (Linux's user folders, a redirected Windows
   Downloads), or the folder you set as your downloads folder. This is the default.
2. the current folder: the one your client was started in, which for Claude Code is your project.
3. another folder you name, absolute or starting with `~`. It is created if it does not exist.

The question shows the exact path of each. Files are saved there under the names their senders gave them, made safe:
- no folders, `..`, or invisible characters;
- no leading dot or hyphen;
- no names Windows reserves.

Nothing is overwritten: a name that is taken gets `-2`. Nothing else is written into your folder. The record of the
download stays with agentcomms, and the result says where each file went.

**A file that could run is saved so that nothing runs it.** A file keeps its extension only when it is a type that is
opened, never run:
- documents (PDF, Word, Excel, PowerPoint, OpenDocument, Pages, Numbers, Keynote, text, CSV);
- images, audio and video;
- archives, calendar files, contacts and mail.

Anything else gets `.download` added — `setup.exe` is saved as `setup.exe.download`, `evil.pth` as `evil.pth.download`
— and so does a file named like one that tools read on their own (`CLAUDE.md`, `Makefile`, `package.json`,
`requirements.txt` and the like). The question tells you before you answer, and so do these flags:
- **Macros:** it warns that a Word, Excel or PowerPoint file in the older formats, or an OpenDocument file, can hold
  macros.
- **Rename to use it:** if you trust a `.download` file, rename it yourself.

Every saved file is also marked as downloaded from the internet — the quarantine mark on macOS, `Zone.Identifier` on
Windows — before a byte of it is written, so Gatekeeper, SmartScreen and Office's own protections still apply.

**Some places are never saved into, whoever answers:**
- hidden folders, anywhere (a Claude Code worktree is still allowed);
- `node_modules`, Python's `site-packages` and virtual environments, and Python installations (conda and the like);
- `~/Library`;
- agentcomms' own folders;
- system folders;
- on Windows: AppData, Program Files (x86 and Arm too), ProgramData, the drive root, the PowerShell profile folders,
  and network paths. A folder written by its short name (`PROGRA~1`) is judged by the long name Windows gives it, so
  `C:\PROGRA~1` is refused as Program Files and your own folder reached by a short name is still yours;
- from WSL, on a Windows drive wherever and however it is mounted, a bind of one of its folders included: the same
  folders, refused by name wherever they sit on the drive, and any folder written by a short name, which Linux cannot
  turn back into the long one. A folder of your own there named `Windows` or `AppData` is refused with them, and the
  reason says why. A Windows drive whose mount does not say plainly which folder it shows is refused whole. A disk
  that is not a Windows drive — `/mnt/c` on an ordinary Linux, or a Linux disk mounted inside `/mnt/c` — is left
  alone.

A folder that cannot be written in is refused before your answer is used, and a choice that is not available is shown
as unavailable. A folder that loads every file whatever its name — a shell's completions folder, say — is still yours
to choose: `.download` stops what loads by extension or by a known name, not that.

**Who answers:**
- **With your change policy at `chat` (the default)**, your reply in chat is the answer, as for every other approval
  here. The agent must show you the question and wait: saving needs that question's `choiceId`, which works once, for
  those files, for thirty minutes. A mistake in the agent's second call is refused and leaves the question open.
- **With `confirm`**, the answer has to come from you where the agent cannot answer: at your terminal
  (`agent-gmail approve <id>` / `agent-slack approve <id>`), or in the form a trusted client shows you.
- **At a terminal**, the command asks you: Enter or 1, 2 or 3.
- **A script you run** at your terminal can pass `--to downloads|current|<folder>`. Without a terminal, the command
  prints the question, exits 10, and takes `--to <answer> --choice <id>` on the next run.

Why: you could not tell what was downloaded or where it went — files landed in
`~/Downloads/agent-communications/<account>/<date>_<id>/` under neutral names — and the tool, not you, chose the
place.

**Also**
- **A Gmail download that stops part-way** now records what it saved and removes a partly written file, as Slack's
  does.
- **Two files with the same contents but different names** are each saved under their own name.
- **Windows: a Google sign-in or WhatsApp draft link is opened whole.** It went through `cmd`, which cut it at its
  first `&` and tried the rest as commands. Every program agentcomms starts on Windows is now started by its full
  path.

What it means for you: a minor release that changes how downloads behave.
- `out` / `--out` are gone. A call that passes them is refused with a hint naming `saveTo` / `--to`.
- Every download now takes two steps: the question, then your answer.
- `--to` without the question's `--choice` works only when you are at the terminal.
- A file's name on disk is now the sender's, made safe, and may end in `.download`. A result shows a name as plain
  text only when it is plainly a file name; otherwise it comes back marked as untrusted, like everything else a sender
  wrote.
- To get 0.10.0: your servers will say an update is out (from 0.9.0 on); run `agentcomms update` (or say "update my
  comms"), then restart your client.

## 0.9.0

**Every server and command stops for an update, once a day.** When a newer release is out, a request is not carried
out. It gets "Hang on a minute, there's an update. Let's update first.", the version running and the one that is out,
and the two ways on: update, or not now.
- The machine asks npm at most once a day, for every server and command on it, and only about the packages it uses.
  A server asks in the background and never slows a call. A command waits about three seconds at most and then goes
  on. Offline, or when npm does not answer, nothing is stopped, and a prerelease never counts as an update.
- Update from chat with `comms_update` (say "update my comms"), or at a terminal with `agentcomms update`
  (`npx -y @agentcomms/core@latest update` where `agentcomms` is not installed).
- Not now is your decision, not the agent's: `comms_update` with `later: true`, or `agentcomms update --later`, is a
  change you approve like any other. It lasts until midnight, for the whole machine, and the next day it asks again.
- At a terminal with you at it, a command asks: update now, later today, or cancel. Without a terminal (a script, an
  agent's shell, `--json`) it does nothing and exits 11 (`UPDATE_REQUIRED`), naming both commands.
- Never stopped: updating itself, doctor, `paths`, `approve` and `approvals`, the listener a sign-in starts, and a
  call that uses an approval you already gave that is still waiting — something you approved is finished first.
- When the update is installed but the client still runs the old server, the reply says to restart the client
  instead. The Claude Code plugin's Gmail server and the Gemini extension's servers are always told to update where
  they were installed, because restarting them starts the release they pin.
- WhatsApp still makes no network request: its server and command stop once any other server or command on the
  machine has found an update.

**On by default; one switch per machine.** `agentcomms update --auto off` (or `comms_update` with `auto: "off"`)
turns the check off for this machine and needs your yes; `--auto on` turns it back on at once. `agentcomms doctor`
shows the check on one line: on or off, when it last asked, the latest release and the one running. It is skipped
whenever `CI` is set, and `AGENT_COMMS_UPDATE_CHECK=off` switches it off for a process.

Why: a second Mac sat a release behind with a bug that made installs from chat register nothing while saying they
had, and nobody knew it was behind.

**Also in this release**
- **An approval id is refused where it would not be used.** A command or tool that takes `--approval` (or
  `approvalId`) only to claim a change now refuses one on a path that claims nothing — a report, a dry run, a
  `--finish`, and any command that takes no approval at all — instead of ignoring it.
- **Slack file downloads say more when they stop.** A `--channel` download stops looking up where files were shared
  at Slack's first rate limit or permission error, and says why a file was saved as undated. A run that stops
  part-way says `complete: false` and names every file it did not save, including a part-written file it could not
  remove. An HTML file is never downloaded: it is reported as indistinguishable from Slack's sign-in page.

What it means for you: a minor release, and a behaviour change — a request can now be answered with "update first"
instead of being done.
- A script that runs these commands without a terminal exits 11 on its first run after a release until the machine
  is updated or the update is put off for the day. Set `AGENT_COMMS_UPDATE_CHECK=off` for it, or turn the check off
  with `--auto off`.
- On the day's first run, a command's output can appear after about three seconds while its process lives up to ten
  seconds more, until npm answers. Anything that waits for the command to exit — `$(…)`, a pipe, an agent's shell
  tool — waits that long too, once a day.
- A command given `--approval` where it takes none, or on a path that uses none (a report, a dry run, a `--finish`),
  now fails with a usage error instead of ignoring it. `agent-gmail setup --mcp-approval` now also needs
  `--mcp-client`.
- To get 0.9.0, run `agentcomms update` (or say "update my comms" in chat), then restart your client. From 0.9.0 on,
  the next release will tell you itself.

## 0.8.0

**Slack files can be downloaded.** `agent-slack files download`, and `slack_file_download` from chat, save a file an
agent can see to disk, without a person fetching it by hand:
- `--file <id>…` for files by id; `--message <channel> <ts>` for every file on one message; `--channel <id>
  [--since <ts>]` for the files in a conversation, uploaded at or after a time. Public and private channels, DMs and
  group DMs, as far as your Slack account can see them.
- Saved under your downloads folder at `<workspace>/<out>/<date>_<channel>-<ts>/<file id>[.ext]`, one folder per
  message (`undated_<file id>` when no message is known). `--out` is a folder inside it, never an absolute path, and
  nothing is overwritten.
- What the sender chose (the file's name, title and uploader) comes back marked as untrusted, with risk flags such as
  an archive or an executable; the file on disk has a neutral name.
- A file that cannot be fetched is listed with the reason, and the rest are saved. Every run writes a manifest and an
  audit record, and says what it saved even when one of those cannot be written. This is the first Slack read that is
  audited.
- Up to 50 files a run by default (`--max-files`, at most 200), 100 MiB a file and 500 MiB a run, two minutes a file.
- It is a read: it works in read mode and asks for no approval, as Gmail's download does.

Why: an agent could list a Slack file and see its link, but fetching it needs your Slack token, which an agent must
never hold. It had to stop and ask a person to download two zips by hand.

How the token is kept safe: it now goes to one more place, `https://files.slack.com`, Slack's own file host, which
Slack requires for a file's bytes, and only for one `GET` of the path of one file just looked up. A link Slack returns
is checked against that path and rebuilt, never followed as given. A file stored outside Slack (Google Drive, Dropbox
and the like) is refused, redirects are refused, and a Slack sign-in page returned instead of the file is reported as
a file the token cannot read. For a file that is itself HTML, the two cannot be told apart, and the reason says so.

What it means for you: a minor release; nothing that worked changes. A workspace connected in read mode already has
the `files:read` scope this needs. To get 0.8.0, run `agentcomms update` (or say "update my comms" in chat), then
restart your client.

## 0.7.2

**Installing a server from chat works where Homebrew put Claude Code, and says so when it does not.** An MCP server
runs with a short, fixed PATH. On an Apple Silicon Mac where Claude Code came from Homebrew, `claude` is in
`/opt/homebrew/bin`, which is not on it. So `comms_server_install`, and a channel's install run from chat, found no
client, registered nothing, and still answered `applied: true`: the person restarted Claude Code for tools that never
came.
- The client's own command is now also looked for in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`.
- An install from chat that registers nothing, or whose server does not start, is an error (`PROVIDER_UNAVAILABLE`).
  It says why and carries the entry to add by hand, as the command line has always done with its exit status.
  `print: true` is still a success.

**The doctors look at what is registered.**
- `agentcomms doctor` (and `comms_doctor`) checks each channel's registrations. A registered server whose files are
  gone fails. A channel with accounts on this machine that no client starts is flagged to look at. A client
  configuration it cannot read is reported, not taken as empty.
- `agent-gmail doctor` and `agent-slack doctor` said "Registered server version: this release" when no client had
  the server at all. They now say "none registered", to look at.

**`agent-gmail setup --mcp-client` finishes what it was asked.** With `--inbox` and no browser at hand, setup starts
the sign-in and hands you a `--finish` command, and the registration asked for with `--mcp-client` was forgotten.
The sign-in now carries it:
- The hand-off says that finishing will also register the Gmail server.
- `agent-gmail inbox add --finish` registers it once you approve: at a terminal there and then; otherwise it
  returns the preview and the `agent-gmail mcp install … --approval <id>` command that claims it. It skips only
  when the client already has a Gmail server of ours that serves this mailbox and still starts, and
  `--replace-server` is carried through. The mailbox is connected either way.
- From chat, `gmail_inbox_finish` connects the mailbox and names the `comms_server_install` call that registers it.
- Every printed finish command waits 60 seconds; setup's said 120.
- A detached sign-in's listener, Gmail's and Slack's, has thirty seconds to start, not ten. On a busy or slow
  machine it took longer, and the sign-in was thrown away as failed.

Why: a report from a second Mac. A WhatsApp install from chat said it had succeeded, registered nothing, and every
check stayed green.

What it means for you: a patch; nothing that worked changes.
- From chat, an install that could not register is now an error rather than a success, so an agent that read only
  `applied` sees the failure.
- `doctor` may show new "to look at" lines, each with what to run.
- To get 0.7.2, run `agentcomms update` (or say "update my comms" in chat), then restart your client. On a Mac with
  Claude Code in `/opt/homebrew/bin` that is still on 0.7.1, run it from a terminal: 0.7.1's chat tools cannot find
  `claude` there.

## 0.7.1

**0.7.0, released in full.** 0.7.0 reached npm only as `@agentcomms/resend` and `@agentcomms/whatsapp`. The release
then stopped on Windows, where four of WhatsApp's test files ran past their 60-second limit: every test that
finished passed, and the rest of those four files was cut off. Core, both Gmail packages and Slack stayed at 0.6.0.
0.7.1 gives each WhatsApp and Resend test file ten minutes, still a limit so a hang ends, and is otherwise 0.7.0:
nothing any package runs has changed. Everything below is what 0.7.1 brings over 0.6.0.

What it means for you: a patch over 0.7.0, so if you installed Resend or WhatsApp at 0.7.0, `agentcomms update`
moves them to 0.7.1 with the rest and nothing else differs. From 0.6.0, read on.

**Two new channels: Resend and WhatsApp.** Channels are now separate packages that declare themselves to core, so a
new one needs no edits to core.

**Resend (`@agentcomms/resend`).** Covers the email your companies send from their own domains through Resend.
- **Reading:** an agent can read which domains are verified, whether an email was delivered, bounced or complained
  about, the replies Resend received, metrics and suppressions.
- **Sending:** it prepares an email and shows you the whole preview, with every recipient including BCC. It sends
  only after your approval, exactly once. The approval id goes to Resend as its idempotency key, and a send whose
  outcome is unknown is never retried.
- **When a code is required:** a send to more than 10 people, or to an address first seen in received mail, needs
  the code typed at your terminal, like `@channel` in Slack.
- **Your API key** is typed only at a terminal (`agent-resend account add <org/resend>`, from a hidden prompt or
  `RESEND_API_KEY`), is kept in the keychain, and has no chat tool.
- **Not in this release:** broadcasts, contacts and automations.

Why: Resend's own MCP server sends the moment a model calls it. This one puts your approval between the model and
the send, as the Gmail and Slack channels do.

What it means for you:
- **Read mode is enforced by our code, not by the key.** Resend has no read-only key, so this is weaker than
  Slack's, and `agent-resend doctor` says so.
- **Sending-only keys:** a key limited to sending can be locked to one domain, and that lock is enforced on the From
  address.
- **Setup:** `npx -y @agentcomms/resend mcp install --client claude-code`, then `account add` at a terminal.

**WhatsApp (`@agentcomms/whatsapp`), read-only.** Reads, lists and searches the chats WhatsApp for Mac keeps on this
Mac, and drafts a reply as a link that opens WhatsApp with the text filled in, for you to send.
- It has no network client at all and never talks to WhatsApp's servers.
- It never sends a message, marks one read or shows you online.

Why: WhatsApp has no official way to act as a personal account, and it bans numbers that use unofficial clients.
Reading the Mac app's own store is the one way to reach your history with no risk to the number.

What it means for you:
- **Plaintext copy:** the index is a second copy of your messages on this Mac, readable only by your user.
  `agent-whatsapp remove` deletes it.
- **What the agent sees:** it sees every chat unless you use `agent-whatsapp allow` / `deny`, which only you can set,
  at a terminal.
- **Permissions:** macOS may ask to allow access to another app's data, or need Full Disk Access for your terminal.
- **Lists:** a number on the allow or deny list is written with its country code (`+` or `00`); each entry shows the
  chat it matches, or warns that it matches none. A group is shown or hidden as a whole. A draft to a hidden chat is
  answered exactly as a draft to one that does not exist.
- **Node:** it needs Node 22.16 or newer.
- **If you ran the spike:** your `personal/whatsapp` from it is moved into the configuration the first time
  `agent-whatsapp` runs.

**For contributors: channels are now packages.** A channel declares itself with an `"agentcomms"` field in its
`package.json`. Core, `mcp install`, `update`, the release list, the licences and every parity and docs check find
it there, so a new channel needs no edits elsewhere. New channels keep their accounts in core's `accounts` map in
one general format.

The design, and what a channel must provide, is in
`docs/superpowers/specs/2026-09-26-channel-plugins-design.md` and CONTRIBUTING's "Adding a channel". For now,
channels are first-party only: every channel runs with access to every other channel's credentials on the machine.

**Fixes**
- **Gmail could not send a reply it had composed.** The quoted attribution line (`On … <sam@example.com> wrote:`) vanished
  from the HTML side of the check that compares what a recipient sees with the preview, so `send prepare` refused
  every such reply. It is fixed at the cause: markup written as entities now stays text when HTML is read.
- **HTML that shows the recipient something other than the preview is refused**, in Gmail drafts and Resend sends:
  style blocks and styles that add or reorder text, right-to-left overrides, SVG and embedded content, and images of
  any kind (Gmail keeps the verified signature). A remote load is anything but `data:`, `cid:` and the like —
  `file://` and `\\host` shares included.
- **What a sender wrote stays inside the untrusted-content envelope.** Downloaded attachments are saved under neutral
  names; their original names, types and the sender's address come back marked as untrusted — in Gmail too.
- **An account mode outside `read` and `send` now needs your approval.** Before, a mode word the classifier didn't
  know, or a mode on a platform it didn't know, widened an account without asking. Nothing shipped wrote one, but
  any new channel could have.
- **`agentcomms update` asks npm only about what this machine uses.** Before, it asked about every channel core
  knows, so one not yet on npm would have stopped the update everywhere.

What it means for you: a minor release, which in 0.x is where breaking changes go. Slack behaves as before. Gmail
changes in three ways a script may notice:
- Downloaded attachments are saved as `<date>_<message id>/part-<part id>[.ext]`, and the sender's file name comes
  back as a separate, wrapped `filename`.
- Exports are named by date and id, not by subject.
- An HTML body is refused if it contains an image (other than the verified signature) or a style that adds or
  reorders text.

Gmail's and Slack's approval previews are word for word as in 0.6.0; the only new sentences are refusal reasons. To
get 0.7.1, run `agentcomms update` (or say "update my comms" in chat), then restart your client.

## 0.7.0

Published only as the first versions of `@agentcomms/resend` and `@agentcomms/whatsapp`. The release stopped
before the other packages; everything 0.7.0 was to bring is under 0.7.1.

## 0.6.0

**`agentcomms update` and `comms_update` bring a computer up to the latest release, from a terminal or from a chat.**
It asks npm for the latest release, then lists what on this computer is behind: each registered server, the
runtime it runs from, and any command installed globally. It moves all of them in one step you approve. Each server
is registered again at the new version under the same name, for the same client, with the same pins; one whose pins
could not be kept exactly is left for you, not widened. Then restart your client and prune the old runtimes.
`--check` (`check: true` in chat) only reports. The new `comms-update` skill runs the whole thing when you say
"update my comms".

Why: until now, a chat could register servers only at the core server's own version, so an upgrade always meant a
terminal and a list of commands on every computer.

What it means for you: a minor release. It adds a command, a tool and a skill, and nothing that worked before
behaves differently. The update needs core 0.6.0, so on each computer the first time is one command in a terminal,
then a restart. After that, "update my comms" in chat does it.

```sh
npx -y @agentcomms/core@latest update
```

Some registrations are listed with the command to run instead: one registered for a single project, one written by
hand, one pinned to an account that has since been renamed, and one whose client command is not installed.
`comms_channels_available` also marks each registration older than the running core (`behindCore`), without
asking the network.

**For contributors: no CI runs on pushes or pull requests.** `pnpm install` sets up a pre-push hook that runs
`pnpm verify`. The release workflow still runs it on Linux, macOS and Windows before it publishes anything.

## 0.5.1

**Tools refuse what they used to ignore.** Every MCP tool, in core, Gmail and Slack, now refuses an argument it
does not take, and an argument of the wrong kind, as `USAGE`, before it does anything. The message names the
argument and what the tool takes. An unknown argument used to be dropped without a word, so a call could quietly do
something other than what was asked. And a wrong type, a fraction or an unknown word came back as the MCP library's
plain-text error, with no code an agent could act on. A problem inside an object argument is named by its path —
`expect.to is required`, `undo[0].messageId` — rather than blamed on the whole argument. `tools/list` now publishes
`additionalProperties: false` for every tool, so a client can see the rule before it calls.

Why: the design has always said an unknown argument is refused. The MCP library dropped it instead. That is how
`gmail_inbox_add`, before 0.5.0 declared `client`, signed a mailbox in with the default OAuth client when an agent
had asked for another.

What it means for you: a patch, because only input that was already wrong behaves differently. A call that was
correct gets the same answer as before, and there is nothing to migrate. An agent or script passing a field a tool
does not declare now gets `USAGE` and the list of fields it takes, where it used to get a result that ignored the
field. To pick this up, register each server again with `--force` and restart your client.

**Slack `search` and `files` refuse a limit they cannot read.** Above 100 for `search` and 200 for `files`, the
limit is refused, as the Gmail tools have refused one since 0.5.0. Before, they read fewer and did not say so. The
limit is checked before the workspace is opened, so a bad one reads no credential and renews no token.

**A Slack draft is shown as what it would post.** `agent-slack draft show`, `draft list`, `slack_draft_get` and
`slack_draft_list` show the text the post gate would send, as the channel would read it, not the words kept in the
draft file. A draft the gate would refuse is refused by `show` too, in the gate's own words, so showing a draft and
posting it can no longer disagree about what it says. At the terminal, `draft show` and `draft list` show a hidden
character escaped (`<U+200B>`), as the post preview does; they used to drop it silently.

**An expired Gmail sign-in says how to start that one again.** It names `inbox reauth` for a re-sign-in and
`inbox add` for a new mailbox, and the mailbox it was for. Over MCP it names the tool, not a terminal command. Before,
every expiry said `agent-gmail inbox add <alias> --start`.

**`agent-gmail contacts --sources` and `gmail_contacts_search` refuse a source they do not know.** An unknown word
used to be dropped, and the search reported itself complete with fewer results or none. An empty list is refused the
same way. So is an empty `inboxes` for `gmail_search`, `gmail_attachments_find`, `gmail_contacts_search` and
`gmail_followups`, and an empty `messageIds` for `gmail_attachment_download`. Each used to search nothing, or save
nothing, and report the work done.

**`slack_draft_create` writes a draft without preparing it**, as `agent-slack draft create` does, with the same
mention and broadcast checks and no approval until `slack_post_prepare` is called with its id. Until now the command
had no tool of its own; the nearest was `slack_post_prepare`, which writes and prepares in one call. Slack's server
now has 27 tools.

**For contributors: the parity check proves each row is one operation.** Each row in `capabilities.json` names the
operation its command and its tool both run, and `pnpm verify` drives both sides against stand-ins to prove that each
reaches that operation first. Rows that share an operation — the Slack mode rows, a reaction and its approval —
also say which arguments tell them apart (`expect`), and both sides must pass them. Before, it checked only that the two named sides existed, so swapping two rows passed —
and so did the channel CLIs' `mcp install` in 0.5.0 without the approval its tool asked for, until a review found it.

## 0.5.0

**Changes are now approved in chat by default.** A change that loosens a setting, or cannot be undone — a looser
send policy, connecting Slack in `send` mode, moving credentials out of the keychain, removing an account,
registering an MCP server — is shown to you as a preview, and applied once you say yes in the conversation. In 0.4.x
the same changes needed a code typed at a terminal. A configuration from an earlier release reads as `chat`.

Why: in 0.4 an agent could read and draft from a conversation, but connecting an account, widening it or changing
how it is approved needed a terminal, and so did every Slack post. A person being set up from a conversation could
not finish there, and for someone watching their own agent the code protected little. So every command now has a
tool and every tool a command, both approved the same way — and terminal approval is one command away for anyone who
wants it.

What it means for you: this is the 0.x minor release, where this project puts breaking changes. All four packages
move to 0.5.0 together, on `latest`. Gmail and Slack each carry their own copy of core, so neither needs another
package installed; `@agentcomms/gmail-mcp` 0.5.0 requires `@agentcomms/gmail` 0.5.0. A registered server keeps running the release it was registered with until you register it again. Reading, searching
and drafting are unchanged from both surfaces. What breaks is listed under **Scripts** below, and the one change that
happens with no action on your side is the default above.

Under `chat` this software cannot tell your yes from an agent's. If an agent runs without you watching, go back to
terminal approval before you let it loose:

```sh
npx -y @agentcomms/core@0.5.0 policy confirm                 # every account
agent-gmail inbox policy <alias> --change confirm             # one mailbox
agent-slack workspace policy <name> --change confirm          # one workspace
```

From chat, `comms_change_policy`, `gmail_inbox_policy` and `slack_workspace_policy` do the same. Tightening applies at
once; going back to `chat` needs the terminal code. Under `confirm`, a change is approved with `agentcomms approve
<id>` — or `agent-gmail approve` / `agent-slack approve`, which now approve changes as well as sends.

**Everything the CLI does, an agent can do from chat, and the other way round.** Each change goes through the same
approval from both. Gmail's MCP server goes from 32 tools to 44 — show, rename and re-authorise a mailbox, import and
remove one, set its policies, and manage the OAuth clients and trusted confirm clients. Slack's goes from 14 to 26 —
connect, widen, re-authorise and remove a workspace, set its policies, run `doctor` and print the app manifest.
`capabilities.json` lists every command and the tool that mirrors it, and `pnpm verify` fails on a command without a
tool unless the file says why it has none.

**Agents can post and react in Slack.** `slack_post_send` posts a draft that `slack_post_prepare` made, and
`slack_react` / `slack_react_send` add a reaction, after your yes under a workspace's `chat` policy, or after
`agent-slack approve` under `confirm`. `@here` now always needs terminal approval, like `@channel` and a room of 50 or
more: it reaches whoever is online, which nothing here can count. So does a mention the preview cannot count, such as
a user group. `--broadcast` accepts only `here`, `channel` and `everyone`, and a `--mention` must be a user id: either
could be made to carry a user-group mention that the preview counted as nobody, so a post that interrupted a whole
group was approved as one that interrupted no one.

**What is approved is what is posted.** A Slack draft was previewed from its text and posted as its blocks, so a draft
file rewritten on disk — by anything that can write to it — could be approved as one message and post another. A draft
whose blocks are not exactly what its text composes to is now refused, at every step that reads it, and what is posted
is the payload the approval was taken over.

**A core MCP server sets up the others.** `npx -y @agentcomms/core mcp install --client <client>` registers it once;
from then on an agent can list which channels are available, register or prune the Gmail and Slack servers, set the
change policy, migrate names and secrets, read the audit log and list or revoke approvals — 11 tools. It registers
servers at its own version, so to upgrade, re-register the core server first. At a terminal the same commands are
`agentcomms approve`, `policy`, `channels`, `mcp install` and `mcp prune`. The new `comms-onboarding` skill walks a
person through the whole setup from a conversation; there are now sixteen skills.

**A server pinned to one mailbox or workspace keeps to it.** Given another account's approval id, a pinned server
voided it — so an agent talking to the `work` server could cancel an approval waiting for `home`. It is now refused
before it is touched. A pinned `gmail_doctor` answers for its own mailbox only, and a pinned `gmail_send_list`
refuses another mailbox instead of answering for its own, as do the tools that take `inboxes` — `gmail_search`,
`gmail_attachments_find`, `gmail_contacts_search` and `gmail_followups` used to search the pinned mailbox whatever
they were asked. A Slack workspace keeps its id when it signs in again, so a
server pinned to it no longer stops working after `workspace reauth`; drafts and approvals waiting on it survive the
reauth too.

**A mismatched credential store is refused.** On a computer with Slack credentials in the keychain but no store
recorded, `agent-gmail client add --store file` was approved as "credentials will move", moved nothing, and left every
Slack workspace signed out. A `--store` other than where credentials already are is now refused, with the command
that moves them (`agentcomms secrets migrate`).

**What a change approval binds.** An approval now binds every setting the change writes, tightenings included, so a
claim cannot drop part of what the person was shown. Tightening the default change policy to `confirm` lists every
mailbox or workspace still set to `chat`, with the command that tightens it.

**Slack apps can be updated from the terminal.** `agent-slack app update` writes a workspace's manifest into its
Slack app, and `app create` makes the app, with a Slack app configuration token read from a hidden prompt or
`SLACK_APP_CONFIG_TOKEN`. The token is never stored and has no MCP tool, so it never passes through a conversation.

**Scripts: a command that changes something may now stop for approval.** Without a person at a terminal, these exit
10 (`APPROVAL_PENDING`) with the preview and an approval id, and run again with `--approval <id>` after the yes:

- `agent-gmail client add|remove`, `inbox import|remove`, `confirm-clients add`, `inbox reauth` asking for more access,
  `setup --client-json`, and `setup --mcp-client`
- `agent-slack workspace remove`, `workspace add|reauth --mode send`
- `agent-gmail mcp install|prune`, `agent-slack mcp install|prune`, `agentcomms mcp install|prune`
- `agentcomms secrets migrate`, in both directions
- any looser send, post or change policy

A server name must be 1–64 letters, digits, `.`, `_` or `-`: the name is quoted in the preview you approve, and a
name with quotes in it could make an unpinned server read as a pinned one. Headless `agent-gmail setup --mcp-client`
stops at the registration and carries its approval with `--mcp-approval <id>`, since `--approval` is already the
OAuth client's.

`agent-gmail draft update` keeps a draft's body unless you give a new one with `--text` or `--file` (`--file -` reads
standard input). It used to read standard input whenever it was not a terminal, so from an agent's shell it either
exited "the message body was empty" or waited for ever.

A word a tool does not know — a policy, a store, a kind, a direction, a format, a mode — is refused as `USAGE` with
the words it takes, as the command refuses it, rather than with the MCP library's uncoded error. `agent-gmail export`
and `gmail_export` refuse a format other than `md`, `json` or `eml`; another word used to write Markdown under that
extension. `--wait` takes whole seconds from 0 to 600 (`--wait abc` waited for ever), and a wait that outlives the
sign-in stops when the sign-in expires, as `gmail_inbox_finish` does, instead of saying the link was still good.

Every number option on the three CLIs takes a whole number written in digits, in its range, and anything else is
refused as `USAGE` naming the option and the range: `--limit 1e2` used to be read as 1, `--port abc` started a
sign-in on a random port, and `followups --older-than 3d` was read as 3. The Gmail tools refuse an out-of-range number
the same way, where they used to clamp it — `gmail_search` with `limit: 500` searched 50 without saying so.

`agentcomms names migrate --yes` is refused (exit 64): the rename is shown and approved like any other change.
`agent-slack workspace mode <name> send` now stops at the Slack app step until you pass `--app-updated`, so a
sign-in never asks for scopes the app does not have.

Under `confirm`, a change started from the Gmail or Slack CLI or server names `agent-gmail approve` or `agent-slack
approve` — the command installed with it — rather than `agentcomms approve`. The tools return what the matching
command's `--json` prints, and the sign-in tools take everything their commands do: `gmail_inbox_add` its client, port
and domain, and both finish tools a pasted `url`, for a browser on another machine. The Slack MCP greeting fits in the
2 KB a client keeps; the lines saying an agent cannot approve a post itself had been cut off.

Approval records carry `kind: "change"` or `"send"`, and the audit log records each change prepared, claimed, approved
and revoked, with the surface it came from.

To upgrade, re-register each server with `--force` and restart your client, as [Upgrading](docs/upgrading.md)
describes — and decide on `policy confirm` first.

## 0.4.2

**A home directory passed in the environment is used.** `openCore` and `resolvePaths` took the
home directory from the running process, whatever environment they were given, so a program
embedding `@agentcomms/core` with its own `HOME` still had data and downloads placed in the real
user's. They now read `HOME` from the environment given (`USERPROFILE` on Windows), which is where
Node itself looks for the running process, so the CLIs and MCP servers resolve exactly the
directories they did before. The same mistake had let this repository's own tests write backups
of fixture MCP entries into the maintainer's data directory; they now stay in their temporary
home.

Nothing else changed for anyone using the packages. A sign-in listener started by the Slack tests
no longer outlives the test that started it.

## 0.4.1

**`agent-slack mcp install` connects Slack to your agent**, the way `agent-gmail mcp install` connects Gmail — it is
the same installer now, shared through `@agentcomms/core`. `--workspace` pins the server to one workspace. Pins were
being dropped on the way: `agent-gmail mcp install --inbox` and `--read-only` registered an unpinned, full server,
because the option was read from the wrong command. Both now reach the entry. If you installed a pinned Gmail server
with 0.4.0, re-register it with the same flags and `--force`.

**`mcp install` never overwrites a server it did not write, and `--force` never widens one.** The default Slack name
is `slack`, which is also where other Slack MCP servers keep their bot token, and installing replaced that entry,
token and all. For codex it happened even without `--force`, when codex kept its config somewhere this did not look.
An entry this package did not write is now refused whatever `--force` says, with a `--name` to use instead. Codex is
asked what it has registered before anything is written there. And `--force` on our own entry keeps a pin to one
mailbox or workspace, or `--read-only`, that you leave out of the command: a server is widened only by removing it
yourself and installing again.

**A failed Slack token refresh no longer forces a new sign-in for a network blip.** Slack access tokens last twelve
hours, and each refresh token can be used once. Any failed refresh used to lock the workspace until somebody signed
in again, including a laptop that was offline for the first read of the day. Failures are now sorted before anything
is written. A request that never reached Slack — including a connection that timed out on one address and was
refused on another — leaves the workspace as it was. Only a token Slack says is dead, or an exchange whose outcome
cannot be known, asks for a new sign-in, and it says which. A renewed token the keychain refused to store is kept,
written again before the command or the MCP server exits, and named on stderr if it still cannot be. Ctrl-C during a
refresh waits for Slack's reply to be written, and then stops the command by the signal, so a script running it stops
too.

**Reactions can be approved.** In a workspace that asks before posting, a reaction's approval could never be given,
and every retry made a new one. `agent-slack react` now prepares it and prints the approval id; after `agent-slack
approve`, `react --approval <id>` adds it once, bound to that channel, message and emoji.

**The approval screen shows what is being approved.** It names the channel and how many people the post interrupts,
and an `@channel` or `@here` whose room Slack cannot count is never approved — the approval waits, to be tried
again. A post held for approval names `agent-slack`'s commands, not Gmail's.

**Agents can list, read and delete Slack drafts** (`slack_draft_list`, `slack_draft_get`, `slack_draft_delete`).
None of them reaches Slack. A damaged draft file no longer hides the rest, and can be deleted. Every
`slack_post_prepare` an agent makes is in the audit trail too; only the terminal's were before.

**A Slack workspace remembers the port its app redirects to.** Slack matches the redirect URL exactly. `workspace
reauth` and `workspace mode` asked for the port on every run, and the MCP mode tools guessed 51234, which sent anybody
on another port to a sign-in that failed on the way back. The port is recorded at sign-in and used by default; a
workspace connected before 0.4.1 records it at its next sign-in.

**`mcp prune` removes old runtimes, and only those it can show are unused.** Each release installs its own runtime and
the old ones stayed on disk. `agent-gmail mcp prune` and `agent-slack mcp prune` keep any runtime a client config
names — including a config with comments, a project's `.mcp.json`, and the configs an install recorded writing to
under another `CLAUDE_CONFIG_DIR` or `CODEX_HOME` — and any a running process uses. If a config or the process list
cannot be read, nothing is removed. A runtime whose entry was only printed is kept until `--include-printed` says
that entry is gone. `--dry-run` lists them first.

**Another server's address is shown by its host only.** Install warnings and `doctor` printed other MCP servers' URLs
whole, and some remote servers carry the user's key in the query or the path.

**One rename mapping works on every computer, and a backup is made first.** `agentcomms names migrate` refused the
whole plan if a `--rename` named an account that computer does not have, so a single mapping for several machines
failed everywhere but one. Such a rename is now listed as not applicable here and changes nothing, and the config is
copied to `config.json.before-names-migrate-<time>` before anything is renamed. [Upgrading](docs/upgrading.md)
walks a computer through the whole upgrade.

**A release publishes all four packages, from the tagged commit.** 0.4.0's workflow left `@agentcomms/slack` out.
Before anything is sent, the release now proves that npm will accept a publish of every package from this workflow.
A package already out at the version from another commit, or a tag moved or deleted while its run is going, stops
the run before anything more is published. Re-running a failed job finishes a partial release at the same version.
The GitHub release is made from this changelog, and a prerelease goes out under `next`, from the local fallback
script as well as from CI.

## 0.4.0

**Slack arrives.** `@agentcomms/slack` reads channels, threads, search, people and files across one or more
workspaces, drafts messages, and takes them through an approval gate — and nothing posts without a person.

**Read-only means read-only, and Slack enforces it.** Slack's read and write scopes are disjoint: a token holding
only history and read scopes cannot call `chat.postMessage` at all. A workspace connected in the default `read`
mode cannot post even if this software has a bug. That promise is exactly "this package cannot post" — a second
Slack server holding a write token posts without going near this one, and `doctor` reports the ones it can see.

**You bring your own Slack app.** `agent-slack manifest` prints one to create in your own workspace, so the scopes
are visible before anything is granted and your admins keep control. No client secret is stored anywhere: the
sign-in is PKCE and the verifier never leaves your machine.

**Nothing posts without a person.** An agent prepares; a person approves at a terminal. The preview shows what the
recipient will read and **how many people it interrupts** — `@channel` is eight characters whether the room holds
three people or four hundred, and that number is inside the approval. If the room grows between the preview and
the post, the words did not change but who reads them did, and the approval is void.

**Everything a sender controls arrives inside an envelope**, and the tag no longer says "email": it is
`untrusted-content`, because Slack messages were being announced to a model as mail. Mail already in a mailbox
predates the rename, so the old form is still defused.

Two flags are worth acting on when reading. `mismatch` means the message says one thing in the channel and
another in its notification text — the gap through which an instruction reaches a model that nobody in the room
can see. `unrenderable` means part of the message could not be shown.

**Attribution comes from what an app cannot choose.** `chat:write.customize` lets an app post under any name it
likes; the payload still carries `bot_id` and `user`. A name an app picked for a message is reported as the name
it wore, never as identity.

**Three new skills** — `slack-setup`, `slack-reading`, `slack-posting` — and a Slack MCP server whose tools cannot
post. An agent may report a workspace's mode and may ask to widen it, and gets back the steps a person must take,
with nothing changed.

## 0.3.2

**A Slack workspace cannot be connected in `send` mode without a person saying so.** The config store now counts a
new account arriving in `send` as loosening `accounts.<name>.mode`, measured from `read`, and will not record one
unless a person consented at a terminal — whatever wrote it. Re-authorising a workspace into `send` was already
gated; connecting one was not, so removing a read-only workspace and adding it back with `--mode send` reached a
token that can post with only Slack's own consent screen in the way. That route is closed at every step: before a
sign-in starts, before Slack's code is exchanged for a token, and in the store.

**`agent-slack workspace mode <name>` says what a workspace can do.** It reports the mode and whether the grant
Slack recorded can post, upload or react. `mode <name> send --port <port>` prints the two steps a widening takes —
edit the existing Slack app's manifest first, then a re-authorisation a person confirms — and runs the second.
`mode <name> read --port <port>` changes nothing and says why: Slack adds scopes to a token and never removes one,
so going back to read-only means removing the app's installation in Slack yourself and re-authorising in `read`,
and the command prints exactly that path. (The port is the loopback port in the app's manifest; both paths name
it.) The manifest's help names both modes and says to edit the existing app rather than create another.

## 0.3.1

**Four elements a browser never shows no longer reach the model.** `<noembed>`, `<noframes>`, `<datalist>` and
`<rp>` are hidden by every mail client's default stylesheet, and their text was handed to the model anyway — the
channel the sanitiser exists to close: an instruction aimed at an assistant that the person reading the mail never
sees. They are now removed and counted as hidden content, in received mail and in drafts.

**The HTML parser under the sanitiser follows the HTML spec.** htmlparser2 12, domhandler 6 and dom-serializer 3.
One behaviour changed, and it is a correction: a comment closed by `--!>` now ends there, as it does in every
browser, so text after it that a person can see is no longer missing from what the model reads.

**`agentcomms secrets migrate --to file` works.** On any install using the system keychain it used to copy every
credential and then refuse — always — while `doctor` recommended exactly this command when the keychain is
unavailable. It now asks the person at the terminal to confirm (an agent cannot), checks again under its lock
before touching a store, and records the move in the audit log.

**`--finish` finishes only what the command names.** `agent-gmail inbox reauth <name> --finish <id>` used to
finish whatever the flow was, ignoring the name; it now refuses a flow for another mailbox and follows a mailbox
renamed since the sign-in began. `inbox add --finish` cannot complete a reauth, or the other way round.

**Smaller fixes.** A sign-in could be reported as failed while its listener was running normally, on a busy
machine. A pinned MCP server refuses to start rather than silently skipping its mailbox check if a future SDK
changes how tools are registered. `doctor` counts a token recorded twice as one. Gmail's sign-in ids are drawn
evenly.

## 0.3.0

**Accounts are named `organisation/platform` now, and `agentcomms names migrate` renames yours.** A mailbox is
`cue/gmail`, a second one for the same organisation is `cue/gmail-tech`, a Slack workspace is `cue/slack`. The
command shows the whole mapping before it touches anything — `--dry-run` shows it and stops — proposes
`<old name>/<platform>` for each account, takes `--rename old=new` for the ones you want to name yourself, and
lists every problem at once rather than one per run. It needs `--yes`, or a person at a terminal to answer.

Afterwards the old names stop working, and anything that uses one is told what it is called now rather than that
it does not exist. That refusal is permanent: a name that was replaced can never be given to another account,
because the two would be impossible to tell apart later.

**`doctor` says so once.** A version-1 config is not a problem and is never reported as one, but `agentcomms
doctor` names the command that would rename it, and the release everything sharing that config has to be on
first. It stops saying it once the names have been migrated, and says nothing about the names of a config it
could not read.

**A new config is created in the new format.** Connecting a first mailbox now asks for a name like `acme/gmail`;
`work` is refused, with an example. An existing config stays exactly as it is until you migrate it — no command
changes a config's version except the migration.

**Before you migrate, every program that shares the config must be on 0.2.0 or later** — the release that could
read this format without writing it. An older one refuses the file outright, and one config is shared by
everything on a machine.

## 0.2.0

**This release can read the next config format, and never writes it.** Accounts are about to be named
`organisation/platform` — `cue/gmail`, `cue/slack`, `wf/gmail-tech` — in version 2 of the config file, which
also remembers the names it replaced, so an old name is refused with the new one rather than reported as unknown.
Nothing creates or migrates to version 2 yet. It arrives in two steps on purpose: first a release that can read
it, installed everywhere, and only then one that writes it. An older release refuses a version-2 file outright,
and one config file is shared by everything on a machine — an MCP server started last week reads the file a CLI
updated today.

**Every Gmail command understands organisation/platform names**, ready for the release that introduces them: a
mailbox called `acme/gmail` reads, searches, drafts, downloads into `downloads/acme/gmail/`, and is named in
`doctor`. A name that was replaced is refused with the one it is called now, wherever a mailbox name is typed —
including `mcp install --inbox`, which now checks the name even with `--no-verify`.

**Removing, re-authorising and adding a mailbox no longer strand or lose a token.** A config write can fail
*after* it has been written, when the lock around it cannot be released, and three paths assumed otherwise:
removal skipped deleting a token nothing referenced any more; adding deleted the token of a mailbox that had in
fact been connected, and swallowed a failed deletion without saying so; and a re-authorisation racing a removal
could write the removed mailbox's token back. Each now reads the config again and acts on what it finds, keeps a
token when nobody can tell, and names any reference it could not clean up. Removal and re-authorisation now hold
the same lock as `secrets migrate`. `doctor` checks every recorded leftover token against the config before
suggesting it be deleted, so it can no longer advise deleting a mailbox's live credential.

**`inbox import --rename <legacy-name>=<name>`** imports a mailbox under a name of your choosing, and every bad name
is reported together before anything is written. An import under a client name another Google project already
uses is refused rather than overwriting that project's secret.

**Registering an OAuth client is now as careful as connecting a mailbox.** `client add` and `client remove` hold
the same lock as everything else that touches stored credentials, so an import and a `client add` racing for one
name can no longer overwrite each other's secret; a replacement is refused once mailboxes depend on the client;
and a write that did not land puts the secret store back exactly as it was. Where an outcome cannot be confirmed —
a keychain that timed out and then refuses to answer — nothing is undone and what is unknown is said, with the
reference and the command to run.

**Writing rules follow a mailbox that is renamed.** A per-mailbox writing profile lives in a file named after the
mailbox, so a rename would have left the rules you wrote behind. They keep applying until you write new ones, and
`doctor` mentions downloads still sitting under a former name without moving anything.

**The generated CLI reference is right again.** It is built from the real `--help` output, and long descriptions
wrap — which the generator read as new rows, inventing commands such as `agent-gmail draft would` and cutting
option defaults in half. It now joins them back together.

**The page at the end of a sign-in now says what it was for.** It read "Signed in — you can close this tab" and
nothing else, so connecting six mailboxes in a row showed the same six words six times, with no way to tell which
one you had just approved. It now carries the package's name, the mailbox being connected, the address the flow
requires it to be, and the access that was asked for.

What it deliberately does *not* say is "signed in as \<address\>". That page is served the moment Google
redirects, before the authorization code has been exchanged for anything, so the account that was actually granted
is not known at that point — and a person can pick a different one on the consent screen, which is the whole
reason `--email` exists. So it says what was asked for, says plainly that nothing is stored yet, and says that a
different account will be refused. The terminal or the agent names the account once it knows.

A request that arrives without the expected `state` — a stray tab, another process finding an open port — is told
none of it.

## 0.1.4

**Setting this up was a diagnostic, and now it is a command.** The first thing a new install told you to do was
run `doctor` — which answers "what is broken" for a setup that used to work, and so handed somebody with an empty
machine a repair instruction naming a downloaded file they did not have and could not get without leaving the
terminal. Repair notes, given to somebody who had not built the thing yet.

`agent-gmail setup` inverts it. It reports what is **next**, not what is wrong, and an empty machine is the
expected starting state rather than a fault. It walks the five Google Cloud screens with a direct link to each
and says what to type in every field — including the two where the wrong answer looks more correct than the right
one: a "Web application" client reads as the modern choice and is refused, and leaving the app in Testing reads as
the cautious one and stops every sign-in working seven days later.

It runs the same way whoever is driving. At a terminal it draws a list you move through with the cursor keys;
behind `--no-tui` it asks the same questions one line at a time; and where nobody can answer one — `--json`,
`--no-input`, CI, or either end of the pipe redirected — it asks nothing and acts on the flags it was given.
Every prompt goes to stderr, so the document `--json` puts on stdout stays parseable.

**An agent can now drive all of it except the grant itself.** `setup --client-json <path> --inbox work
--mcp-client claude-code --json` runs each step that has what it needs and stops at the first that does not,
naming the flag that would have let it continue. The one step it does not finish is the grant: it produces the
sign-in link and the command that completes it, and hands both back, because it does not drive browsers.

**And the same onboarding is available over MCP**, so an agent asked to "set up Gmail" is no longer reduced to
telling you to go and run a CLI. `gmail_setup` says what is missing and changes nothing. `gmail_inbox_add`
produces the sign-in link and stops. `gmail_inbox_finish` completes the sign-in once Google has returned a grant for it.

This is a deliberate exception to a rule this project had: no MCP tool adds an inbox. The rule was written before
there was any way to do this from a conversation, and the cost was paid by everyone. What the exception buys is
bounded, and the code enforces the bounds: a `--read-only` server does not offer the two writers at all; a server
pinned with `--inbox <alias>` does not either, and its `gmail_setup` reports only that mailbox, only the client
behind it, and no file paths; neither tool changes a policy or a tier; and there is still no MCP tool that
registers an OAuth client.

**The guarantee, stated at its real width.** This code cannot mint a credential for itself — the token comes from
Google, to whoever is signed in at that browser, after Google's own consent screen. It is *not* a human-presence
check, and nothing here enforces one: an agent already driving an authenticated browser can click through the
consent screen itself. That is outside the threat model on purpose, because such an agent is holding a logged-in
Gmail session and can already read and send through it directly. If your threat model includes that, run the
server `--read-only` or pinned and add mailboxes from the CLI.

### Fixes

- **Connecting one mailbox closed the door on the rest.** `setup` treated "a mailbox" as a step in a sequence, so
  the first one marked it done for good and a second run skipped past it — wrong for a tool whose whole shape is
  many mailboxes at once. It now asks whether to connect another, and a setup that is already complete offers
  what somebody running it again actually wants.
- **`setup` offered the wrong file.** It sorted `client_secret*.json` by date without ever opening one, so it
  suggested a *Web application* client — refused a moment later, correctly, with a complaint about a type the
  person never chose. Files are read rather than guessed at from their names, Desktop sorts first whatever the
  dates say, and every candidate is listed with its kind and when it was downloaded, because three files named
  `client_secret_<digits>.apps.googleusercontent.com.json` cannot be told apart any other way.
- **A client file is now read once, through one handle, with a ceiling.** `stat(path)` then `readFile(path)`
  describes whatever that name pointed at each time, and what this reads is a client secret. Both readers — the
  download scan and `client add` — go through one bounded open that refuses a symlink, refuses anything that is
  not a regular file, does not block on a FIFO, and stops at 64KB. `agent-gmail client add /dev/zero` used to
  read until the process died, and `setup --client-json` reaches the same code.
- **The symlink refusal did nothing on Windows.** `O_NOFOLLOW` has no Windows equivalent, so the guard was
  silently absent on one of the three platforms this ships to. It is now enforced everywhere.
- **`setup` could not finish on a machine without a keychain.** `client add` defaults to the system keychain,
  probes it, and on a headless Linux box or a container tells you to run the command again with `--store file` —
  a flag `setup` did not accept. Correct advice, impossible to follow, in the one command that exists to be where
  a new install starts. `setup` now takes `--store`, `--move` and `--launcher`, the same three `client add` and
  `mcp install` have, and reports which store the secret actually went to rather than always claiming the
  keychain.
- **A prerelease would have become `latest`.** npm moves `latest` on every publish that does not name another tag,
  so a `v0.1.4-rc.1` tag would have made a release candidate the version `npm i @agentcomms/gmail` installs, for
  everybody, immediately. The release workflow reads the tag and passes `--tag next` for any version with a hyphen
  in it.

## 0.1.3

**The setup guide broke every new install after seven days.** It told you to add yourself as a *test user* and
said a test user could use the app indefinitely. Google's own documentation says the opposite: authorizations by
a test user expire seven days from consent, and the refresh token with them. Anyone who followed the guide had
every mailbox stop working after a week with `invalid_grant`, and the troubleshooting page listed four causes of
a dead refresh token without mentioning the one that would actually hit them.

The guide now says to publish the app — *Audience → Publish app*, status **In production** — and says why, and
what it costs: one unverified-app warning screen, and a ceiling of 100 accounts that will not matter for personal
use. Troubleshooting names the seven-day expiry as the first thing to check.

Every console screen the guide named had also moved. Google reorganised in 2025: *APIs & Services → OAuth consent
screen* and *Credentials* are now **Google Auth Platform**, with Branding, Audience and Clients. Every step is a
direct link to the page it means.

### Two bugs that predate this release

**Codex registrations have never carried their environment.** `codex mcp add` takes a repeatable `--env`; this
package never passed it. Every codex entry it has written is missing `AGENT_COMMS_CONFIG_DIR` and `PATH` — latent
while the configuration sits in the default place, and a server that starts and finds no mailboxes as soon as it
does not. Fixed, along with reading `env` back from codex's TOML in both spellings.

**`mcp install` does not work on Windows, and is not fixed here.** Claude Code and Codex install there as `.cmd`
files, and this package launches them without a shell, which current Node refuses to do for a `.cmd`. It appears
never to have worked. Doing it correctly means going through `cmd.exe` and hand-escaping an argument that is a
JSON document full of quotes — not work to do from a machine that cannot run Windows, and a subtle mistake writes
a malformed entry into a client's configuration. Documented instead: `agent-gmail mcp install --print` writes
nothing and prints the exact entry to paste, `env` block included.

### Upgrading

`mcp install` pins an exact version into the entry it registers, so that upgrading the package elsewhere cannot
change what your agents run underneath you. The cost is that a new release reaches an already-registered client
only when you re-register, and nothing said so — which is how an install can sit two versions behind while the bug
it is hitting is one you fixed.

```bash
npx -y @agentcomms/gmail@latest mcp install --client claude-code --force
```

`--force` is new and required, because the client CLIs refuse to overwrite an existing entry. It captures what is
registered before removing it and puts it back if the replacement fails; if the restore fails too it says so
rather than claiming otherwise. `agent-gmail doctor` now warns when what is registered is older than what you have
— for npx-pinned and managed installs alike — and its repair command preserves the name, mailbox, read-only
status and launcher of the entry it is repairing rather than replacing them with defaults.

### Also

- **The README no longer implies one send guarantee.** `read` is enforced by Google — that token cannot send.
  `draft` and `organize` are enforced only by this software, because `gmail.compose` and `gmail.modify` both
  permit `drafts.send`. Both are real; they are not the same thing, and you can now tell which you have.
- **Install is organised by which of three routes you are on.** Two involve no Google Cloud work at all: a
  Workspace admin registers one *Internal* client for everyone, and a migration reuses the client it already has.
  One client authorises many mailboxes and many people; nothing said so.
- `inbox add --start` no longer hangs when piped. The detached listener inherited stderr and held it open for as
  long as it waited for a browser, so `... --start | tee setup.log` hung on a command that had already printed
  everything and exited.
- `inbox import` cannot bring a permission the other server never asked for, which is why imported mailboxes
  report `openid` and `userinfo.email` missing. `reauth` takes them, keeping the existing tier.
- Why this is not IMAP with an app password: an app password cannot be scoped, so the `read` tier could not
  exist, and it cannot be revoked per application.

## 0.1.2

**`agent-gmail doctor` now exits non-zero when something is broken.** It printed "1 broken" and exited `0`, so
anything gating on it — a setup script, CI, a shell `&&` — read a broken install as a healthy one. It now exits
`78`, the documented code for a configuration problem, and `agentcomms doctor` has always behaved that way, so the
two halves of the product no longer disagree about the same word.

Warnings are not failures: a setup with six things to look at and nothing broken still exits `0`.

If you script around `doctor` and relied on it always succeeding, this will change behaviour — which is the point.

### Documentation

Seven pages, at [`docs/`](https://github.com/crissmoldovan/agent-communications/tree/main/docs):

- **[Getting started](https://github.com/crissmoldovan/agent-communications/blob/main/docs/getting-started.md)** —
  nothing to reading mail, including the Google Cloud part, and the import path if you already run another Gmail
  MCP server.
- **[What is where](https://github.com/crissmoldovan/agent-communications/blob/main/docs/architecture.md)** — the
  CLI needs no MCP server, no agent and no skills. That was not written down anywhere before.
- **[Sending and approvals](https://github.com/crissmoldovan/agent-communications/blob/main/docs/sending.md)**,
  **[CLI reference](https://github.com/crissmoldovan/agent-communications/blob/main/docs/reference/cli.md)** (23
  commands), **[MCP tools](https://github.com/crissmoldovan/agent-communications/blob/main/docs/reference/mcp-tools.md)**
  (29 tools), **[the skills](https://github.com/crissmoldovan/agent-communications/blob/main/docs/skills.md)**, and
  **[troubleshooting](https://github.com/crissmoldovan/agent-communications/blob/main/docs/troubleshooting.md)** by
  symptom.

The three reference pages are generated from the code and checked by `pnpm verify`, so they cannot describe a
command or a tool that does not exist.

## 0.1.1

**If you followed the migration instructions in 0.1.0, they could not work.** `agent-gmail inbox import` — the
documented route off another Gmail MCP server — skipped every mailbox with "this grant cannot read the mailbox",
on grants that could read perfectly well.

The other server records which permissions it was granted using Google's shorthand, `gmail.readonly`, while
Google's own token responses use the full URL, `https://www.googleapis.com/auth/gmail.readonly`. This package
compared one against the other, matched nothing, and concluded the mailbox had no permissions at all. A real
six-mailbox migration imported none of them. Shorthand is now expanded before anything is compared, and a test
uses the exact shape the other server writes.

Nothing else about your mailboxes changes, and nothing needs re-authorising.

### Under the hood

- **Releases are published by CI now, and carry provenance.** A tag starts the workflow and a named reviewer
  approves the publish, so nothing reaches the registry without a person. npm attests only what a supported CI
  runner published, so **0.1.0 has no provenance and every version from here does**. No credential is stored
  anywhere: the workflow authenticates with a short-lived token minted from its own identity.
- The release script now asks the registry what actually arrived, retrying rather than concluding from one empty
  answer — the first release's check declared a publish that had in fact succeeded a total failure.

## 0.1.0

> **Published under `@agentcomms/*`.** For a few minutes on 19 September 2026 these same packages were
> live as `@cloudpixel/comms-core`, `@cloudpixel/gmail` and `@cloudpixel/gmail-mcp`. Those names were withdrawn
> inside npm's unpublish window, before anything depended on them, because they did not say what they belonged
> to: `@cloudpixel/gmail` reads as a general-purpose Gmail library, not as one provider inside a larger tool — and
> Slack, the next provider, would have arrived as an unrelated-looking `@cloudpixel/slack`. Under one product scope
> the providers are plainly siblings, and the scope matches the `agentcomms` command the core package already
> installs — so what you type to install it is what you type to run it. Install from `@agentcomms/*`; the
> `@cloudpixel` names will not return.

The first release. Email for coding agents, across as many mailboxes as you connect — and an agent cannot send
anything without your approval.

### The send gate

Sending is the one thing here that cannot be undone, and every Gmail permission that lets an agent write a draft
also lets it send one. So "may draft, may not send" is enforced in code rather than by the grant:

- **one path.** `send prepare` reads the draft, refuses it outright if an agent could not have written it, and
  records an approval bound to a digest of everything a recipient would see and to the draft's Gmail message id,
  which changes on every save. `send execute` re-reads the draft, checks it against that record, and calls Gmail
  once — never retried at any layer, because a retried send may deliver twice and nothing here could tell;
- **two guards on that path.** A test fails the build if `transport.sendDraft` is called from anywhere but
  `operations/send.ts`, and the auth client refuses any request to a path ending in `/send` that is not inside that
  one call — so a `messages.send` added anywhere in the package fails at the request rather than at review;
- **three policies per mailbox.** `chat` (the default) needs your yes in the conversation, and the guarantee is
  stated narrowly because the server cannot see that conversation. `confirm` needs a code typed at a terminal, or
  into a form from a client that has proved its forms reach a person. `never` means the draft waits in Gmail;
- **risk escalation** raises a `chat` send to `confirm` by itself when a recipient's address arrived in mail read
  this week and has never been written to, when an attachment is going to a first-time external recipient, or when
  a domain is within two characters of one this mailbox writes to.

### Reading mail safely

Everything a mailbox returns is treated as data. Message bodies arrive inside an untrusted-content envelope with a
per-call random boundary; the sanitiser removes what a human reader would not see — hidden text, off-screen
elements, zero-size fonts, CSS that hides through a stylesheet, an at-rule, a pseudo-class, a percentage opacity
or a `calc()` — and **reports what it removed and what it could not read**, so a message that was trying something
says so rather than arriving clean. Text whose colour merely matches its background is counted and *kept*, because
it may be perfectly visible against a different backdrop; the count says it is worth mentioning, not that the text
was withheld.

### What you get

- `@agentcomms/gmail` — the `agent-gmail` CLI and the library: search across mailboxes, read messages and threads,
  thread timelines, attachments, contacts, follow-ups, export, drafts, labels and the bin;
- `@agentcomms/gmail-mcp` — the MCP server, 29 tools, for Claude Code, Codex, Cursor, Claude Desktop and Gemini CLI;
- `@agentcomms/core` — config, secrets, the approval engine, the sanitiser. Provider-neutral;
- **twelve skills** teaching an agent how to use all of it and where to stop, each with the depth behind it in
  `references/`, sharing one contract;
- a plugin manifest, a Gemini extension, and a launcher that finds Node where Node actually lives.


### How 0.1.0 was built

The two entries below were written during development, one per phase, and are kept as a record of the order
things were built in and why. They describe the repository at the time: their test counts predate the fixes that
landed before release, `comms-core` is what the core package was called then, and "nothing to install yet" was
true when it was written and is not now.

### Phase 2 — signing in, the inbox lifecycle, and both surfaces

**What.** `@agentcomms/gmail` — the `agent-gmail` command and the MCP server — and
`@agentcomms/gmail-mcp`, the server as its own package:

- signing a mailbox in: loopback redirect on 127.0.0.1 with PKCE, and a **two-step flow** (`inbox add --start`
  prints the link and leaves a detached listener; `inbox add --finish` collects the result) because consent takes
  minutes and an agent's shell does not last that long;
- checks that run after consent and before anything is stored: what was actually granted (people can untick boxes),
  and which account it turned out to be — a sign-in as the wrong account, or one that cannot read, writes nothing;
- `client add|list|remove` (Desktop clients only, credentials checked with Google before they are stored),
  `inbox add|list|show|reauth|rename|policy|remove|import`, `whoami`, `doctor`, `mcp`, `mcp install`;
- `inbox import` copies mailboxes out of another Gmail MCP server, and says plainly that while that server is still
  connected an agent can send mail with none of the approval steps here;
- `doctor` checks Node, directory permissions, the secret store, every mailbox's sign-in and permissions — and
  **other Gmail MCP servers registered on this machine**, each with the command that fixes it;
- the MCP server: `gmail_inboxes_list`, `gmail_whoami`, `gmail_doctor`, a tool list that never varies between
  connections, permission checks that re-run on every call, and results carried in both `structuredContent` and one
  text block so every client sees them;
- `mcp install` writes the entry with an absolute interpreter path and an explicit environment (clients start
  servers with a minimal PATH), then starts the server through that exact entry to prove it works;
- settings written by a newer version are preserved rather than dropped when an older one writes the file, so two
  versions sharing a machine cannot silently undo each other;
- on Windows, tokens, approvals and the audit log move out of the roaming profile (`%APPDATA%`) into
  `%LOCALAPPDATA%`, which a domain does not copy between machines.

**Why.** Everything else in this project needs a mailbox connected and a way for an agent to reach it. The parts
that took the most care are the ones that fail quietly: the account you did not mean to authorise, the permission
you did not notice was missing, and the second Gmail server that can send mail without asking.

**Impact.** **Nothing to install yet.** No package is published. Developing in this repository needs Node 22.18 or
newer; the packages themselves will run on 22.12 or newer.
- **Tests:** `pnpm verify` — root 16 (including a guard that mail can leave from exactly one place, in from the
  phase before sending exists), comms-core 138, gmail 54, gmail-mcp 3, and a packed-tarball consumer check per
  package (the MCP one completes a real `initialize` and `tools/list` over stdio).

### Phase 1 — the foundation and the core

**What.** The foundation for 0.1.0: the design (`docs/superpowers/specs/2026-09-18-agent-communications-design.md`)
and the implementation plan, the repository scaffolding (pnpm workspace, TypeScript 7, tsdown, Biome, CI on Linux,
macOS and Windows, security policy, contribution guide, issue forms, Blocks review config), a skill verifier, and
`@agentcomms/core` — the provider-neutral core every other package builds on:

- config with immutable inbox ids, locked writes and user intent kept apart from runtime state;
- one secret backend per config directory: the OS keychain (Linux pinned to Secret Service; a call that an OS
  prompt holds up fails after 12 seconds instead of hanging a background server) or owner-only files;
- the approval engine that will gate every send: records bound to the inbox, the account, the draft's message id
  and a content digest; a compare-and-swap state machine plus an exclusive claim file, so an approval is used at most
  once across processes; any edit to the draft voids it; challenges a human types are stored only as hashes;
- a config store that refuses any change loosening a safety setting unless a person consented at a terminal;
- a shared send ledger for rate caps, single-use plan tokens for bulk changes, and a taint store for recipients
  that appeared only in email content;
- the untrusted-content envelope and an HTML sanitiser that removes what a mail client would not show (and reports
  it), plus a preview renderer that stops a draft from forging the recipient lines a human approves;
- path jails for downloads and attachments; the audit log; the `agentcomms` command.

**Why.** Every Gmail scope that allows drafting also allows sending, so "never send without approval" has to be
enforced in code, in one place, before any Gmail code exists.

**Impact.** **Nothing to install yet.** No package is published. Developing in this repository needs Node 22.18 or
newer; the packages themselves will run on 22.12 or newer.
- **Tests:** `pnpm verify` — root 14 passing, comms-core 164 passing, and a packed-tarball consumer check.
