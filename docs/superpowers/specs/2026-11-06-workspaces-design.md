# Workspaces — design

Date: 2026-11-06. Status: the owner has answered all eight questions (§16), and this says what they decided. Ready for a
builder to plan from. Branch: `feat/0.37-workspaces`, from `cb0ad30f`.

This adds to the organisation profile designs (`2026-10-02`, `2026-10-19`), the single-server design (`2026-10-26`), the
workflows design (`2026-10-27`) and the routing design (`2026-10-25`), and sits beside the System One judges design
(`2026-11-06`). Where they differ, this is the later word for what it names. This adds no way to send, and
`send.execute` and `executeSend` stay the only paths.

It follows the owner's approved prototype, row 9 of the Design canvas (boards read 2026-11-06, canvas version
1793936951-cb13). §15 lists where this differs from it.

Amended the same day: first after a fresh reader tried to break the wall on paper, then for the owner's answers. Each
change was checked against the code.

Markers: **O** the owner's decision. **L** the lead's call, which the owner accepted. **S** this design's own call.
**Q** and a number is that answer in §16. `acme` and `northwind` are made-up organisations.

## 1. Why

Agent Comms already names accounts by organisation, but only the name knows it. A workflow can name a mailbox of one
organisation, a Linear key of another, a judge paid for by a third and a folder of a fourth, and nothing refuses. The
owner wants the organisation to be real: a workspace, with a hard wall around it. In their words about AI accounts, it
"should not be possible to use accounts that are not added to a workspace".

## 2. What is true today (read 2026-11-06 at `cb0ad30f`)

`ed/` is `packages/events-daemon/src/`, `core/` is `packages/core/src/`, `app/` is `apps/desktop/src/`, `tauri/` is
`apps/desktop/src-tauri/src/`.

- **An organisation is a word in a name.** `acme/gmail` says who it belongs to (`core/name-grammar.ts:1-8`). Only an
  installed profile has a record (`core/config.ts:472`). The event service knows no organisation:
  `workspace_id|org_id|tenant` has 0 hits in `ed/`, against 631 for `account_id`. It reads the configuration (18
  `config.load(`) and never writes it (0 `config.update(`).
- **A workflow's trigger is a list of account ids,** of any organisation (`ed/domain/activation-documents.ts:129-148`,
  non-empty at `:260-266`). Its seven target kinds (`:81-88`) are held by value, and belong to nobody.
- **One key per provider.** `ed/domain/providers.ts:8-13` lists typesafe, openrouter, anthropic and linear, each one
  slot (`ed/store/event-secrets.ts:88`). The judges branch, finished at `89e8bdd4`, adds vercel and openai and the
  `decision-model` kind, with migrations 37 and 38, and reaches the owner's install before this work. A judge version
  also keeps its own copy of the key (`ed/runtime/b3-secret-control.ts:486`).
- **Judges and budgets are Mac-wide.** One budget document (`ed/domain/judges.ts:35`) with a row per provider
  (`ed/runtime/judge-budget.ts:401-403`); judge kinds are switched on for the whole event service.
- **A local judge has no key.** All three places that ask a judge read a key only for a hosted kind
  (`ed/runtime/judge-coordinator.ts:193-197`, `ed/runtime/workflow/judge-call.ts:199-201`,
  `ed/runtime/judge-test.ts:233-235`; `isHostedJudgeKind` on the judges branch).
- **Linear is one key** (`ed/runtime/linear-integration.ts:89-96`, `ed/runtime/linear-dispatcher.ts:408,426`). A target
  names a team by Linear's id and names no key (`ed/domain/linear-target.ts:50-60`).
- **A session the person opens has what its app gives it:** a connection's part reaches one account or every account
  (`core/connections.ts:225-235`). A session the relay starts for Claude has none of the person's MCP servers (the
  relay's `docs/agent-relay/runtime-usage.md:627`, at 82f080ea).
- **Describe it already narrows accounts per call,** for its 31 look-up tools, in the gateway
  (`core/gateway/describe.ts:17-19`). Its event-service and core tools are not narrowed (`:76-79`), so it lists every
  workflow and account.
- **A send already knows its take.** Each channel's prepare asks `gateTake` (`core/take-flow.ts:180`), a preview carries
  a `taken` line (`packages/gmail/src/operations/send.ts:713`, `packages/slack/src/operations/send.ts:810`,
  `packages/resend/src/operations/send.ts:715`), and a risk flag raises a send to `confirm`
  (`packages/gmail/src/operations/send.ts:1012`). Takes are kept per account, and taking is off by default
  (`core/taking.ts:51-55`). Standing approvals are Slack's alone (`packages/slack/src/operations/ack.ts`).
- **A profile is read from a path.** `source` is `{ kind, path }` (`core/operations/organisations.ts:152`), and an
  approval binds the path and the bytes (`:360-361`). D3 keeps no bytes, so `org update` needs the file (`:1914-1919`).
- **The app has no profile surface:** `org add|update|remove` and `orgList` have 0 hits in `tauri/` and `app/` (control:
  `"connection"`, 28 hits in `tauri/`).
- **The app cannot take a file today.** It has no file dialog (`apps/desktop/src-tauri/Cargo.toml`), and the main window
  turns Tauri's drop handler off so that the designer's palette works (`tauri/window.rs:138`,
  `app/test/window-drop.test.ts`). A drop on the page gives the page a file's contents, and no path.
- **A project is a GitHub repository.** `repo` is required (`ed/store/migrations.ts:1403`), each folder must be a
  checkout or worktree of it by its origin (`ed/runtime/projects.ts:321-327`), and a folder belongs to one project
  (`ed/store/migrations.ts:1409-1410`). Only the person adds one: its rows are exceptions in `capabilities.json`.
- **Third-party tools do not exist.** "Later: GitHub issues, Notion pages, calendars."
  (`app/components/Integrations.tsx:86`). The sidebar's Tools for agents is the MCP connections page, renamed in
  `30e06ead` (`app/screens/connections/copy.ts:10-11`).

## 3. Goals, non-goals, anti-goals

**Goals**

- G1. Every account, key and connection a workflow uses is in its workspace, checked at approval and at use, by one
  check per kind, so that a later change cannot slip past.
- G2. The app is workspace-first, as the boards draw it: a switcher, a workspace page, Accounts, AI accounts, Linear.
- G3. A workspace has none, one or several Linear connections.
- G4. An AI account can be used only where it is enabled, on every path, test runs included.
- G5. Every organisation word becomes a workspace, and the owner's live install moves over with nothing changed
  silently.
- G6. Profiles can be added, checked, repaired and removed in the app, from a file anywhere on this Mac.
- G7. A person can tell which workspace a session's work is about, and a send across workspaces is said first (§7).

**Non-goals**

- **Limiting sessions.** A session keeps access to everything (WS34).
- **Third-party tools for agents,** such as GitHub and Notion: deferred by the owner, to decide later. Today nothing
  could mark what they return as written by someone else. The sidebar's Tools for agents stays, for the whole Mac.
- Whether a subscription may run unattended: another design, after the companies' terms are read. *(Settled for judging,
  2026-11-18, the owner's decision after the terms reading of 2026-11-09, kept in the owner's notes
  (`backups/research/2026-11-09-subscription-terms.md`): "Allow subscriptions for judging, no caps". Claude and Codex are
  in judging's Which account? like any account, with one line when chosen; each judgement counts against the person's
  plan, and no cap is added beyond the judge budget. How it runs is pinned in `events-daemon/src/domain/subscription-judge.ts`.
  Session steps stay as they were.)*
- How sessions start (Claude Code, Codex or Claude Stream, board E). Its folder list is covered here.
- Sharing a workspace between people or Macs.

**Anti-goals** (a failure even if it works)

- A workflow reaches anything outside its workspace, by any path in §5.
- "All workspaces" acts on anything. It only looks.
- A stored document's bytes or digest change, or an active approval needs renewing because this shipped.
- An agent enables an AI account or makes a project through anything this offers it (WS11 says what holds that, and its
  limit), or a profile carries a secret into a suggestion.
- A refusal tells an agent what is on the other side of a wall.
- A wall check passes because it matches nothing.

## 4. Decisions

### 4.1 The owner's

- **WS1 (O).** A workspace is a hard wall, not a view filter. "All workspaces" is only a way to look; it never lets a
  workflow reach across.
- **WS2 (O).** A workspace is one organisation made visible. Installing an organisation profile creates a workspace. A
  workspace can also exist with no profile.
- **WS3 (O).** Mail, Slack and Linear connections belong to exactly one workspace and are never shared. Until 28 Nov
  there was no "move to another workspace": disconnect and connect again. *(2026-11-16: an account in no workspace of its
  own — a plain name no stamp places, read as `personal`'s by default — can be placed in one, once, by the person's
  approval: `workspace move`, screens rework design §4a.)*
  *(2026-11-28, the owner, on the move-account board: an account already in a workspace may be moved to another, with
  Move to… and `workspace move`, a change the person approves first.)*
  - **Its sign-in and settings go with it.** The rule's reason was sign-ins and keys (WS24), and they are kept by the
    account's id or its app's, never by its workspace: `gmail:refresh:<inbox id>`, `slack/token/<account id>`,
    `slack/bot-token/<account id>`, `slack/client-secret/<app id>`. So nothing is signed in again. What agents may do,
    Taking, Look and the replies approved in advance are the account's own, and go with it.
  - **Its name for agents takes the new workspace's word,** in the same write as its stamp: `acme/slack-2 →
    globex/slack`, with the next free number when that is taken, as Add an account names one. Its former names keep
    pointing at its id (`formerNameRefusal` tells whoever uses one the new name). A plain version-1 name has no word, and
    keeps its name.
  - **Every active workflow that watches it stops,** and is approved again in its new workspace (WS23). The move lists
    them before the approval, and stops each with `workflow disable` before the stamp is written.
  - **An account signed in through an organisation's app stays where it is:** a Slack team on an organisation profile's
    Slack app (its row's `organisation`), a mailbox on an organisation's Google client (a client row an organisation
    holds). Moved, it would still sign in as the old organisation's. The refusal is `ORGANISATION_APP`: connect it again
    where it should be.
  - **Linear connections** keep their own workspace in the event service's store, and are not moved this way.
- **WS4 (O).** AI accounts (subscriptions, keys, a local Ollama) live on this Mac and can be used only in a workspace
  they are enabled for. Each is enabled in all workspaces or in chosen ones. This rule is for AI accounts only.
- **WS5 (O).** A workspace has no Linear connection, one or several; two Linear accounts in one workspace is a real
  case. One key sees one Linear workspace. A workflow's Linear step uses the only one, or the person chooses among
  several.
- **WS6 (O).** The hourly session limit stays per workflow.
- **WS7 (O).** The sidebar says "Tools for agents", for the whole Mac. A workspace page has no Tools list (Q4).

### 4.2 The lead's, accepted

- **WS8 (L).** A new AI account starts enabled nowhere, and the person chooses when adding it.
- **WS9 (L).** An AI account with no key or sign-in cannot be enabled.
- **WS10 (L).** "All workspaces" also covers workspaces added later, and says so.
- **WS11 (L).** Only the person can enable one. What holds that: no MCP tool does it, and the CLI refuses an MCP server's
  process and an agent's marker, then asks for an interactive terminal or the app by its running code (§12). That stops an
  agent following the rules. It is a speed bump and no boundary against code running as the person, as a review measured: a
  shell can clear a marker and open a pty, the event service's socket takes a client's origin on its word, and `config.json`
  is the person's own file. So its audit lines say `originCheck: claimed`. The lead's call: no check of a process's ancestors,
  which would be one more speed bump.
- **WS12 (L).** Removing an AI account from a workspace applies at once, after a confirmation listing the workflows that
  stop.
- **WS13 (L).** What each job uses is chosen per workspace, among what is enabled there.
- **WS14 (L).** A workflow breaking the wall is refused when it is approved, not partway through a run.
- **WS15 (L).** Existing items move by the organisation word in their name; a workflow that crosses the wall today is
  listed for the owner, not moved silently.

### 4.3 The model (this design's)

**WS16. The word (S).** A person reads *workspace*: in the app, the CLI, previews and errors. Code says **tenant**:
`tenants` in the configuration, `tenantId`, `tenant` columns, `screens/tenant/`.

- **Why not workspace in code.** It already means something else in 1,440 places in `packages/slack/src`, 319 in
  `core/` and 216 in `app/`: Slack's `workspace` argument and `slack_workspace_*` tools, the relay's `/v1/workspace`
  (`ed/runtime/relay-client.ts:480-482`), Linear's workspace (`ed/runtime/linear-integration.ts:33`) and the app's
  full-width `Workspace` (`app/components/Workspace.tsx`). `tenant` has 0 hits in `packages/*/src` and `app/`.
- **Why not organisation.** `config.organisations` is the profile record, with required fields
  (`core/config.ts:744-750`). A row with no profile in it would make an older release refuse the file.
- **On the wire.** CLI: `agentcomms workspace …`, the person's word, as `workflow` replaced `rule` (W22). MCP:
  `comms_tenant*`, identifiers, titled "workspace", as `events_rule_*` stayed (W22), so that an agent cannot mistake one
  for `slack_workspaces_list`.
- **In the app's copy.** "Workspace" alone is always ours. Slack's is "the acme Slack"; Linear's is "Linear workspace
  acme", as the boards say.

**WS17. A workspace is its organisation word (S).** Its id is the word: `acme`, held to `ORGANISATION_PATTERN`. So a
profile joins a workspace by its `organisation`, and a new account's name says where it goes. `personal` always exists
and cannot be removed.

```jsonc
// config.json: unknown-typed keys, read only through a reader that reads what it does not understand as allowing less
"tenants": { "acme": { "label": "Acme", "createdAt": "…",
                       "jobs": { "judging": "<route id>", "describe": "claude", "analyse": "openrouter" } } },
"aiAccounts": { "openrouter": { "in": "all" }, "claude": { "in": ["acme"] } },   // unreadable: enabled nowhere
"inboxes": { "acme/gmail": { "tenant": "acme" /* … */ } }                        // the same on `accounts`
```

- **Membership is the `tenant` stamp** on the account record, by a reader that falls back to the name's word when there
  is none. `inboxSchema` and `accountSchema` are loose (`core/config.ts:591,610`), so older releases keep it.
- **Why a stamp and not the name alone.** A rename could then move an account, which WS3 forbids. `renameEntry`
  (`core/names.ts:234`) refuses a change of organisation word; `names migrate` stamps again, shown in its preview. An
  older release's rename leaves the stamp, and `doctor` reports the mismatch. *(2026-11-28: `workspace move` is the one
  way an account changes workspace (WS3). It stamps first and then renames, in one write, so `renameEntry` reads the new
  word as the account's own.)*
- **Reading is pure.** A word in use with no record has an implied one, labelled with the word, so CLI habits keep
  working: `agent-gmail inbox add northwind/gmail` makes `northwind` a workspace.

**WS18. A workflow's workspace is worked out, never stored (S).** It is the one workspace all of `source.accountIds`
belong to. Trigger accounts never change workspace (WS3), and approved documents never change bytes, so this needs no
field, no digest change and no approval renewed. A version whose accounts span two workspaces has no workspace, and
fails the wall. *(2026-11-28: a trigger account can now be moved (WS3). Every active workflow that watches it is stopped
as it moves, with `workflow disable`, so no approved version runs in a workspace it was not approved in, and still nothing
is stored.)*

**WS19. What belongs where (S).**

| In one workspace | Worked out from |
|---|---|
| Mail, Slack, Resend and WhatsApp accounts | the stamp (WS17) |
| Workflows, their runs, deliveries, queue items, raised events, cases | the trigger account |
| Lanes | their queue or session target |
| Projects, with their folders and worktrees | `projects.tenant`, new |
| Targets and subscribers | a new `tenant_items` row: a webhook is someone's address, and its secret is the target's. It goes with the last live version, and only a live version counts towards `workspace remove` |
| Linear connections | their own record |

| On this Mac, in no workspace | Why |
|---|---|
| AI accounts | WS4. Judges too: a judge is a question and a route, and its AI account is what the wall checks |
| Budgets and the ceilings across all workflows | They protect the person's money and machine. One workspace can use up a shared provider's ceiling; accepted |
| The relay, its allowed roots | One relay, one control token (`ed/runtime/relay-client.ts:221`). The wall holds at the folder a step names |
| Search and People | The person's view, refused to agents (`core/operations/search.ts:86`). "All workspaces" is that view |
| Google sign-ins (`clients`), Slack apps | An app, not an account. One client serves several organisations by design (`core/config.ts:792`) |
| MCP connections, the sidebar's Tools for agents | The whole Mac's. A session keeps access to everything (WS34) |
| Audit, activity, behaviour, labels, taking, update settings | Per account already, or per machine |

**WS20. One check per kind (S).** Four places, and nothing else decides.

1. **`wallRefs(rule)`**, pure, in `@agentcomms/events`: every outside reference a document makes, by kind and step. It
   is total: its switches over target kinds, step kinds, context parts and **every `Place`** end in `never`, and a test
   holds it against `RULE_DOCUMENT_KEYS` (`ed/domain/activation-documents.ts`), so a new field fails to compile or fails
   the test.
2. **`assertWall(rule, ctx)`**, in `ed/runtime/wall.ts`: is each reference in the workflow's workspace, enabled and
   live? Called at approval, in `prepareRule` beside the session and Linear checks
   (`ed/runtime/activations.ts:308-319`), and again when the claim is completed. Called at use, inside
   `assertDisclosable` (`ed/runtime/disclosure-fence.ts:537`), in both its branches, so the 16 live callers (§5.3) get
   it with no edit of their own, and `enable-all` too. Folders are compared by realpath (§17).
3. **`assertAiAccount({ tenant, account })`**, in core: is this AI account enabled here? It is called where a model is
   about to be asked, not where a key is read, and not through the fence, for two reasons: a local judge has no key, and
   a test run has no fence (`ed/runtime/workflow/engine.ts:431-432`). So it sits at the three places that ask a judge
   (§2), and in Analyse, Describe it and `generate`. For a judge, `tenant` is the run's account's workspace and
   `account` is `aiAccountOf(judge)`. A test proves all three with a hosted, a local and a Laya judge.
4. **`AiKeys` and `linearKey({ tenant, connection })`**: the only readers of a key. `AiKeys.provider({ tenant, account
   })` reads a provider's slot and `AiKeys.judge({ tenant, judge })` a judge version's own copy, each after check 3. The
   guard is on the slot, not a helper's name: only they may pass `provider-key` or `judge-key` to `readLiveGenerations`,
   as §5.3's sweep lists.

A refusal is `WALL_CROSSED`, with a closed `kind` and the step. It names nothing from the other workspace (0.36.0's M3,
`ed/runtime/workflow/route-activation.ts:14-16`). The person asks `workflow check` and gets the words the board draws,
with its fixes: "Enable OpenRouter in acme", "Use TypeSafe instead", "Connect one here".

**WS21. The wall is on from the start (O, Q2).** The owner has no workflow in use and none that crosses, so there is no
report period and no setting that turns it off. Each check holds from the phase that adds it. Adoption's preview still
lists anything that crosses, once, as a check (§10). On an install that has such a workflow, it stops as WS22 says.

**WS22. What "stops" means (S).** The board's Stopped workflow comes back the moment its gap is fixed ("Back on. It
picks up the next message."). So a stop is a state worked out at the fence, and nothing is revoked.

- A message arriving while stopped decides `wall-stopped`, content-free, and is dropped for that workflow.
- A run in flight fails at its next step's fence, with code `WALL`. Its undelivered events are cancelled, as W10 says.
- A delivery claimed but not sent ends cancelled and content-free, as a removed account's does.
- Nothing is retried. The app says what stopped it and offers the fix.

**Before the first adoption, what only adoption settles waits (S).** Stopping is the plan until adoption has run, but losing
work that crosses nothing is not. On a store moved up from before workspaces, a workflow stopped only because something is
`not-placed`, `not-enabled` or has `no-connection`, the three things adoption itself settles, has crossed nothing yet:

- At use the wall refuses with `TRANSIENT` and the reason `WALL_AWAITS_ADOPTION`, not `WALL_CROSSED`, so each caller does
  what it does while the service is paused. A message stays undecided, a run's step is given back, a raised event's delivery
  is `retryable`, and a delivery stays queued with its content, stepping out of the batch for a minute at a time.
- Nothing goes out while it waits. Once adoption has run the wall asks again from the start: what is now placed goes out,
  and what is now a crossing stops as above. A real crossing beside the wait stops at once, since adoption can't help it.
- Until then a project from before the move counts as placed nowhere, with `placed_by` null, so its `personal` passes nobody.
- At approval nothing waits: it is refused, and the person is told to run `workspace adopt`.
- A store made from nothing has nothing from before, so `workspaces_settled` is written with it and none of this applies.
- **What this costs, accepted.** A message that waits is the oldest thing in its account's scan, so that account's later
  messages wait behind it. That is the existing `pending`, chosen as the smallest thing that loses nothing. The stall is left as
  it is: it is bounded by adoption, and adoption comes straight after the service restarts. Retention still applies: a delivery past its `deliveryMs`, a wait past its deadline or a run past its
  `runMs` ends as it would have. Past Gmail's history window, as with the service off that long, mail in the gap is not seen.

**WS23. A workflow never moves; it can be copied as a draft (O, Q6; where a copy lives is S).** The boards still offer
"Move to another workspace…" on a workflow, with words about accounts "enabled" in the other workspace, which fit only
AI accounts.

- **Why not.** A workflow's workspace is its trigger account's (WS18), and that account cannot move (WS3). Its approved
  version binds accounts, conversations, Linear teams, folders and targets by value. Changing them all is a new workflow
  under an old name, with a new approval. A move that kept the approval would be the wall's one door.
- **2026-11-28: when its account moves.** WS3 now lets an account move, and the owner chose that no approval goes with
  it: every active workflow that watches the account stops as it moves, and is approved again in the new workspace. The
  stop is `workflow disable`, which revokes its versions (`events-daemon/runtime/revocations.ts`), so `workflow enable`
  prepares a new approval, read by the wall in the new workspace. It is the stop a restored database uses for every
  workflow, not the wall's: the wall stops only what crosses, and lets a workflow go on once the gap is fixed (WS22),
  which would let one that names nothing else of the old workspace go on under its old approval. The move lists them
  first, binds the list to its approval, and stops them before it writes the stamp: if they can't be read or stopped,
  nothing moves.
- **Instead: Copy to another workspace…,** beside today's "a copy". It opens the editor on a new id, with the steps and
  the words. It leaves out the trigger account and conversations, the Linear connection, team and labels, project
  candidates, lanes and targets, by one pure function in `@agentcomms/events`. Cases from real messages stay behind
  (`ed/store/workflow-cases.ts:59`): they are sealed content of the first workspace. The original runs on until the
  person removes it.
- **What counts as "the words" (S).** A whole value in a condition or a mapping that is an account id, a Slack conversation
  or person id, or a WhatsApp chat id names the first workspace, wherever it sits, so `copyForTenant` blanks it and its
  `leftOut` says where, by pointer and kind and never the id, for the draft to show. A mail domain, a base branch, an address in
  a notify's text and an id inside a sentence are the person's words, and stay. They may be wrong for the other workspace, but
  they reach nothing, and the person is reading them as they save.
- **Where a copy lives: in the editor, unsaved (S).** A stored version needs a trigger account
  (`ed/domain/activation-documents.ts:260-266,338`), and WS18 finds a workspace from nothing else. The editor already
  holds a document with none (`app/rule-editor/model.ts:453`), and today's copy and Describe it's draft are written
  nowhere too. So the event service stores nothing and gains no field. The app remembers the target workspace while the
  draft is open, and offers only its accounts. Save needs one, and from then on WS18 holds. There is no `workflow copy`
  command.

**WS24. A project can be moved, by the person (O, Q6).** WS3's reason is sign-ins and keys. A project has neither: it is
a repository, folders and the person's words, with no approval of its own. *(2026-11-28: an account can be moved too
(WS3), as its sign-ins and keys are kept by id. What differs is what stops: a project's move stops what then crosses the
wall; an account's stops every workflow that watches it, to be approved again (WS23).)*

- **It is needed anyway.** A project's name often has no organisation word, so adoption cannot place every one (§10).
- **The wall holds.** A workflow binds a project's folders by value (W12). Moving a project leaves those workflows
  crossing, so the fence stops them, as it stops a changed project (`ed/runtime/workflow/steps/route.ts:153`). The sheet
  lists them first, as WS12's does, and it applies at once. Nothing is carried: a workflow in the new workspace names
  the project in a new, approved version.
- **Worktrees and hints go with it.** A hint naming a conversation of the old workspace can match nothing there.
- **Person-only,** as every project act is.
- **The board's words change** to "Moving site stops the workflows in acme that use it", with no talk of accounts.
- **Nothing else moves.** Targets and subscribers are made again.

**WS32. A workflow's session folder must be in a project (O, Q8).** A workflow naming a loose folder is refused at
approval, because nothing else says which organisation a folder belongs to. That covers a session target's
`find.folder`, a `Place { folder }` and a `file` context part. A subfolder of a project's folder is in that project.
Sessions the person opens themselves are not affected.

**WS33. The person can make the project on the spot (O, Q8; the states are S).** The owner: "in that case, it may be the
need for creating a project." So the refusal offers **Create a project from this folder**, without leaving the workflow.
The offer appears when the step is set up (`StepSettings`) as well as at approval (`Approve`), from one new person-only
read, `project folder <path> --workspace <word>`:

| The folder is | The person sees |
|---|---|
| In a project of this workspace | Nothing: it passes |
| In a project of another workspace, or inside one's folder | "This folder is in the project site, in northwind. A folder can't belong to two projects." No create: `project_folders.folder` is a primary key (`ed/store/migrations.ts:1409-1410`) |
| A GitHub checkout or worktree, in no project | **Create a project from this folder** |
| Inside such a checkout | **Create a project from this checkout**, the checkout filled in, and the step's folder then lies inside it. **Just this folder** beside it makes a folder project (WS38) |
| Any other folder: no git, an origin that is not GitHub, or a repository whose config names a program | **Create a project from this folder**, as a folder project, with one line on what it cannot do (WS38) |
| Outside the folders a session may work in | Why, and how to allow it (WS38) |
| The home folder, `/`, a system folder, one of Agent Comms' own, or one holding a project of another workspace | Why, in plain words, and no create (WS38) |

- **The sheet.** The folder is filled in. The name defaults to the folder's name, and the person may change it, since
  names are unique (`ed/store/migrations.ts:1402`). The repository comes from the folder's origin, when it has a GitHub one. The workspace is the
  workflow's, shown and not changeable here, because of the wall. Profile and hints start empty. The workflow's draft
  stays open behind it.
- **Who may.** The person, never an agent, as the existing rules say. The sheet runs `project add` through the app's
  existing call (`Call::EventsProjectAdd`, `tauri/allowlist.rs:2367`), whose CLI side refuses an MCP server's process,
  an agent's shell and, on macOS, a process the app did not start (`personSetupOrigin`). The new read has the same rule
  and an exception row: an agent never reads the project list (taking design T7). Over MCP a refusal names the kind and
  the step, with no offer, so Describe it's agent cannot learn a project's name. If its draft names a loose folder, the
  person meets the offer when they open the step or approve.
- **What `project add` gains:** the workspace, written to `projects.tenant`, and nothing else.

**WS38. A project is a GitHub repository or any folder (O; the rules are S).** The owner: "we need projects to be both
GitHub repositories and have the ability to have any folder."

- **The document.** `repo` is a GitHub repository or null. With null it is a folder project: every folder has kind
  `folder`, with no default branch and no worktree root. `canonicalProject` refuses a mix. A project with a repository
  is unchanged. A route candidate binds a project's id, name and folders, not its repository
  (`ed/domain/projects.ts:348`), so no approved document moves.
- **What is checked.** A `folder` keeps `#checkFolders`' placing rules (`ed/runtime/projects.ts:296`): its own real path,
  not one of Agent Comms' folders, inside the folders a session may work in. It skips the `.git`, origin and repository
  config checks, because those exist for the git a run does there, and a run does none in a folder project.
- **The wall needs one new rule.** A broad folder could swallow another workspace, so a project's folder may not be the
  home folder, `/` or a system folder, and may not hold, or sit inside, a folder of a project in another workspace. It
  applies to both kinds of project, at add, update and move (WS24), on real paths. Nesting inside one workspace is
  allowed.
- **If a nest across workspaces stands anyway, neither side passes.** Add, update and move refuse one, and adoption leaves
  what it can't place in `personal`, so no command makes one today. It is still the wall's to hold, since adoption moves nothing
  a person placed: a folder in a project here that also holds, or sits inside, a folder of a project placed in another
  workspace stops at the wall for both, with the usual refusal naming only the kind and the step. The person learns of it from
  adoption's Unplaced and crossing lists, `workflows list`'s `stopped`, `workflow check`, and `two-workspaces` in `project list`,
  none of which names the other side. `project folder`, a read of the one folder the person asks about, says whose it is.
- **A worktree root counts.** A checkout's worktree root, the one it names or the default `<checkout>-wt`, is where a
  session runs, and it need not be inside the project. So the same rule holds it, on where it would be if it isn't there
  yet, and another workspace's project may not be put at or around it. `wallRefs` lists it on every reference that makes
  or works in a worktree, so the fence says the same. Two workspaces sharing a root, with no project at it, is left
  allowed: nothing there belongs to either until a worktree is made, and each worktree is its own run's.
- **A stored folder has to still be the folder.** Each was its own real path when it was added. One that no longer is has
  been moved with a link left behind, or swapped for a link by something with file access. It holds nothing: the wall gives
  its project nothing there, the person sees `moved` or `gone` in `project list` and `project show` and in `workflow check`,
  and `project update` says the path to give. Refusing the same real folder to another workspace is the one thing it still
  does, until the person says where the project is now. A folder that isn't there at all is taken at its words, since an
  unplugged drive is not a folder given up. `/System/Volumes/…` is the data volume's second name for a folder, so it is
  refused as a system folder and never compared.
- **What a folder project cannot do.** A worktree step needs a checkout, so one whose route can choose a folder project
  is refused at approval, in plain words. `NO_CHECKOUT` stays behind it at run time (`ed/runtime/workflow/steps/worktree.ts:210`).
  `acceptEdits` needs a run-made worktree (`ed/domain/flow.ts:315`), so a session there runs `manual` or `plan`: it asks
  before acting. Starting one needs no checkout (`ed/runtime/workflow/steps/start-session.ts:50`; read, not run).
- **"Any folder" means any folder a session may work in.** That list is the relay's allowed roots, else the person's own
  (`ed/runtime/agent-sessions.ts:217`). With no relay roots, the sheet offers to add the folder to the person's list.
  With relay roots, only Claude Stream can widen them, and the sheet says so. Being in a project does not replace this
  list here; the design for sessions without Claude Stream revisits it.
- **In the app.** Add project gains **A folder on this Mac**, beside repositories. WS37's Rust-only dialog gains a folder
  mode, and a path can be typed. `project scan` stays GitHub-only. The Projects page says "A folder" where it shows the
  repository (`app/screens/Projects.tsx:420`). A route step's candidates must take `folder` kinds:
  `app/screens/workflows/StepSettings.tsx:382` keeps only checkouts, which would leave a folder project with no folders.
- **Contracts.** `project add|update` take `repo: null`, with the schemas, the app's types and the Rust document check
  following. The person-only rule is unchanged.
- **Later, if asked.** Worktrees of a git repository that is not on GitHub.
- **Addendum (2026-11-14): its own folder is optional.** The owner: "Why would we need a folder other than to access
  specific project files? … I think it should be optional and should be something like a question: 'Does it have a
  custom folder?' If not, it will use a shared folder." Add a project asks first, **Does it have its own folder?** Yes
  is the folder-first way above. No asks only its name; Add then makes its folder at `~/Agent Comms/Projects/<project
  id>` and adds a folder project with it, checked like any folder (`project folder`, then `#checkFolders` at add). A
  project still has at least one folder, so the event service, its contracts and its schema don't change.
  - *Where.* The home folder's `Agent Comms/Projects`, where Finder shows it. Not `~/.agentcomms`: it holds the app's
    updater signing key, which a session working beside it could read. Not inside Agent Comms' config, state, data or
    secrets folders, which `#checkFolders` refuses (`AGENT_COMMS_FOLDER`).
  - *Who makes it.* Rust, `project_home_folder(projectId)`, the app's thirty-second command: the id checked against a
    project id's grammar; `Agent Comms`, `Projects` or the project's folder being a link, or a file, refused, so nothing
    is made where a link leads; the project's folder made `0700`; one already there given back as it is, with its
    contents; its real path returned, as the event service takes only a folder's own real path.
  - *Allowing.* Outside the folders a session may work in, Add stops with the usual words, and Allow offers
    `~/Agent Comms/Projects` itself (`integration set agent-sessions --allow-folder`), which covers every later one, then
    adds. With the relay's roots, only Claude Stream widens them, as for any folder.
  - *After.* Its page shows the folder as any plain folder, with the chip Kept by Agent Comms on Overview. Removing the
    project leaves the folder and what is in it; adding a project with the same id again gives the same folder back.

## 5. Every place the wall has to hold

Break times follow the blast-area rule: *runtime* throws where it runs, *silent* ships and is wrong. Every row without a
guard would be silent, which is why WS20 is built around one total visitor.

### 5.1 In a workflow's document: `wallRefs`, then `assertWall`

| Reference | Today | Rule | If missed |
|---|---|---|---|
| Trigger accounts | any, any organisation (`activation-documents.ts:129-148`) | one workspace | silent |
| Webhook and SSE targets | global objects (`:81-88`); secret per target version | target in workspace | silent: one client's message at another's address |
| Subscribers bound by SSE targets | global | in workspace | silent |
| Queue target's lane | lane names global (`ed/domain/versions.ts:321`) | target in workspace; names stay unique per Mac | silent |
| Session target `find.folder`, `Place { folder }` | any folder in the relay's roots, checked by words (`ed/runtime/agent-sessions.ts:101,230`), run at its realpath (`ed/runtime/workflow/steps/session-place.ts:62-64`) | inside a project of the workspace, by realpath; else refused, with the offer (WS32, WS33) | silent |
| Session target `find.lane`, `Place { lane }` | a flow's lane is not checked at all: `ed/domain/flow.ts:307-310` looks at project, worktree and thread, `ed/domain/versions.ts:298-301` reads targets only, and `ed/runtime/workflow/steps/find-session.ts:113-118` finds the bound session, which `deliver.ts:29-34` prompts. A session target reads `lane_bindings` directly (`ed/runtime/session-dispatcher.ts:246-254`) | the target that carries the lane is in the workspace; a lane no active target carries is refused | silent: another client's session |
| Session target `file` parts | any allowed folder (`ed/domain/session-target.ts:206`) | the same, by realpath | silent: another client's file in a prompt |
| Session and start or find `provider` | `claude`, `codex` (`session-target.ts:20`) | AI account enabled | silent |
| `generate` context part | a named provider's key (`ed/runtime/context-generate.ts:41`, `ed/runtime/session-dispatcher.ts:896`) | AI account enabled | silent |
| Gate, flow and route judges | a Mac-wide document with a provider | its AI account enabled (§9) | silent |
| Linear and Linear change targets | the one key | connection in workspace, team allowed (§8) | silent |
| Route candidates, `Place { project }`, `Place { worktree }`, worktree steps | bound by value (W12, `ed/runtime/workflow/steps/worktree.ts:206`) | project in workspace, by realpath; a step that makes or works in a worktree: its root reaches no other workspace (WS38) | silent |
| `flow.on.raised` chains | names any workflow (`ed/runtime/events/chains.ts:63-70`) | the named workflow in workspace | silent |
| Raised and step events | any subscriber whose namespace matches (`ed/runtime/events/event-fence.ts:96`) | W35 gains a third authority: subscriber in workspace | silent |
| `Place { thread: true }` | the take store, for the run's own account (`find-session.ts:64-70`) | nothing to check: it is the run's own account, listed so the visitor is total | none |
| Notify, condition, wait, split, dry-run target | touch nothing outside | nothing to check; listed so the visitor is total | none |

### 5.2 Outside a document: key readers and side paths

| Path | Today | Rule | If missed |
|---|---|---|---|
| Analyse's key | `ed/runtime/owner.ts:1337`, chosen at `ed/runtime/rule-analyse.ts:311` | `AiKeys.provider`, the workflow's workspace; the job's choice first | silent |
| Describe it's key | `owner.ts:1354`; `claude` at `ed/operations/workflow-describe.ts:153-155` | `AiKeys.provider`; the CLI asks `assertAiAccount` before starting `claude` | silent |
| Generate's key | `owner.ts:1478` | `AiKeys.provider` | silent |
| Judge keys | `owner.ts:1638,1823,1851,1927`, by judge id and version alone (`:1625-1643`) | `AiKeys.judge`, after `assertAiAccount` | silent |
| Local and Laya judges | no key is read at all (§2) | `assertAiAccount` at the three places that ask a judge | silent |
| Linear keys | `linear-dispatcher.ts:408,426`, `linear-integration.ts:91` | `linearKey` | silent |
| Describe it's reads | every account and workflow, in `events_*` and `comms_*` lists (`gateway/describe.ts:76-79`) | started with `--tenant`; chips, lists and account arguments all held to it | silent |
| Test runs: `workflow test-retained`, `workflow cases run` | real judges with a no-op fence (`engine.ts:431-432`), on any stored version (`ed/runtime/workflow/case-run.ts:341-349,408-427`), so `assertWall` never runs | `assertAiAccount` holds every judge; the message's account is in the workflow's workspace (`case-run.ts:129`); and a retained try runs `wallProblems` first, so Which project? answers with no real call for a workflow the wall stops: it would hand another workspace's project's words to the judge | silent: a message at a provider not enabled here |
| `target test` | by the target's live bindings (`ed/runtime/b3-target-test-control.ts:455-463`) | the target's workspace | runtime |
| Take store and offers | keyed by account | inside already | none |
| Queue, Deliveries, Messages, Activity | a row names its account | the person's view; the switcher filters by account ids | none: a view |
| Search | `search.accounts`, by id (`core/search/indexer.ts:91-95`) | the view passes the workspace's ids as `RowFilter.accounts` (`core/search/store.ts:130`) | none: a view |
| People | joins handles across accounts (`core/operations/search.ts:1075` on) | the person's act; the view filters by handle | none: a view |
| The app's Slack names | asks every Slack workspace (`app/people-names.tsx:17-18`) | only the current workspace's; All asks all | none: a view |

### 5.3 The twelve surfaces

| Surface | What this change hits | Breaks | Confidence |
|---|---|---|---|
| Callers | `assertDisclosable`: `git grep -F`, 45 hits: 16 callers (`activations.ts:1084`; `evaluate.ts:102`; `event-fence.ts:96`; `owner.ts:407,1942`; `engine.ts:833`; `scheduler.ts:556`; `dispatcher.ts:248`, and the same default in the Linear, queue, session, SSE and webhook dispatchers, `queue.ts:295`, `sse-server.ts:238`, `stream-replay.ts:94`) + 1 definition + 28 imports, comments and pass-throughs (`scheduler.ts:575,610`, `materialise.ts`, `source-worker.ts`) | compile, if the signature changes | measured |
| Data contracts | `readLiveGenerations`, 15 hits: 10 key readers (`owner.ts:1336,1353,1477` provider keys; `:1636,1821,1849,1925` judge keys; `b3-secret-control.ts:494`; Linear 2) + 4 discards (`owner.ts:1376` targets, `:1425` subscribers, `sse-server.ts:697` a bearer token, `object-secret-readiness.ts:61` presence only) + 1 definition. Stored documents do not change | silent | measured |
| Jobs | `scheduler.ts` sources stay per account. No new sweep | none | measured |
| UI | Every screen; `Shell`, `SECTION_GROUPS`, `useAccountNames`, Rust's `KeyProvider` and `AiProvider` (`tauri/allowlist.rs:573,595`) | runtime | sampled |
| Tests and guards | Fences injected as stand-ins (`options.fence`) never meet the wall. `scheduler.ts:575` is a staging no-op. `engine.ts:432` is **not** harmless: it is a live path, with a real judge behind a no-op fence, which is why WS20 does not lean on the fence for AI accounts. `git grep -E` has no `\b`: see §18 | silent | measured |
| Config, toolchains | Node strip-types, the bundled CLIs, Vite, Rust; `grammar.json` for `tenant` words shared with Rust | build | inferred |
| Ordering | §13: additive first, each check as its phase lands | runtime | inferred |
| Data-resident | Rule, target and project rows, `ignoredExtensions`, the owner's config: not read, on purpose (§19) | silent | not checked |
| External | Subscribers' patterns; organisations' profile repositories; older releases on members' Macs | runtime elsewhere | not checked |
| Second-order | Search keeps indexing (no change). Budgets stay shared. `lanes` triggers follow rule pointers, not workspaces. A send's preview gains a line, which pinned wording tests hold | silent | inferred |
| Reversibility | §13: a config key is left behind harmlessly; a database needs its backup | recovery | measured |
| Work in flight | `feat/0.37-judges`, finished at `89e8bdd4`: migrations 37 and 38, `providers.ts`, `AiProviders.tsx`, `Judges.tsx`, `allowlist.rs`. It adds no key reader: the same four judge reads, the same three places ask a judge, by `isHostedJudgeKind`. It reaches the owner's install first, so this work builds on it. The other `feat/0.37*` branches are merged into `cb0ad30f` (`rev-list` 0) | compile, and a ledger refusal (§13) | measured |

**Searched negatives** (each with a control that fired):

| Search | Hits | Control |
|---|---|---|
| `workspace_id\|org_id\|tenant` in `ed/` | 0 | `account_id`: 631 |
| `config\.update\(` in `ed/` | 0 | `config\.load\(`: 18 |
| `searchQuery\|openSearchStore` in `ed/` and `packages/events/src` | 0: no workflow reads Search | the same in `core/`: 12 |
| `'github'\|notion` in `core/`, `ed/` | 1: a sanitiser's domain list (`core/sanitize.ts:1000`) | `Integrations.tsx:86` found in `app/` |

**Discards in the account sweep.** `Object.(values|entries)(….inboxes|accounts)`: 100 hits. In `ed/`, 15: 11 by-id
lookups plus 4 in the two list functions (`ed/runtime/account-fence.ts:63-65,81-87`), whose callers are in §5.
Elsewhere, 85 hits were not classified one by one: *sampled* 15 of 100. P1's builder classifies them, and the count has
to balance.

## 6. Sessions and the wall (Q1)

**WS34. A session keeps access to everything (O).** The owner: "We're talking about sessions, and yes, sessions may
always have access because those sessions are local on my computer, so it's fine." The wall covers what a workflow does
itself.

- **What holds.** A workflow cannot name a lane, a project, a folder or a thread of another workspace (§5.1), so it
  cannot choose to hand its message to another workspace's session.
- **What is not built.** Nothing limits what a connection reaches, nothing reports it, and nothing checks a session when
  a lane is bound or woken, or when a session is prompted. Standalone entries, kits and environments are left as they
  are.

**What this leaves possible, by the owner's choice.** A hidden instruction in a message can make a session read another
organisation's accounts, or draft from them.

**Two limits accepted on that ground (S, recorded 2026-11-07 from the wall's review).** Neither is a crossing, since a session
the person opened may already read everything.

- **`workflow check` and `events_rule_check` confirm a guess.** A refusal names nothing from the other side (§12), but an agent
  that fills in an account of one workspace, and a guessed folder, project id or lane, gets `ok: true` only if that thing is
  in that workspace. The refusal at `prepareRule` is the same yes or no. It stays, for two reasons: the owner decided that
  sessions they open keep access to everything, so learning whether a guessed folder is in a workspace crosses nothing, and
  Describe it needs that early feedback on a draft. What an agent still cannot do is list what is there: it can only confirm
  what it already guessed, one at a time. Not resolving these for an agent would be the change, if this is ever reopened.
- **A lane binding can follow a lane into another workspace, in one narrow path.** A binding does not outlive its carrier: it
  ends when no active target carries its lane (`lane_bindings_follow_rule_pointer_*`, routing B5). What can happen is a new
  version of the same workflow, approved by the person, moved to another workspace's accounts with a new target carrying the same
  lane name: the lane is carried throughout, so the binding stays, and its window gets the new workspace's items. That is a
  session the person opened and bound, which keeps access to everything, nothing here checks a session when a lane is bound or
  woken, the person approved the version, and each hand-off says its workspace (WS35).

The owner's one worry is to "accidentally send one request from one organisation to the other". §7 answers that.

## 7. Safeguards at the hand-off and at send

The owner asked for a preflight check, or for making it very clear where to work. This does both.

**WS35. Every hand-off says its workspace (O, the words are S).** Every message a workflow hands to a session says which
workspace it is about, in fixed text, with no sender words: the workspace's word, which the name grammar closes, never
its label.

- **A prompt** gains a line in `buildSessionPrompt`'s fixed frame (`packages/events/src/context/index.ts:467`): "This is
  about the workspace acme."
- **A lane's pointer** says it too (`lanePointerText`, `ed/domain/lanes.ts:196`), and `events_lane_item` returns
  `workspace` beside the account.
- It is a frame change, so no approved document's digest moves.

**WS36. A preflight at send (O; the rules below are S).** When a session is working on a message of one workspace and
prepares a send from an account of another, the preview says so first, in plain words, and it takes the person's
explicit yes. When they match, nothing changes.

| The session holds | The send | Result |
|---|---|---|
| Nothing | Anything | Nothing changes: there is nothing to compare |
| Takes in the send's workspace only | Anything | Nothing changes |
| Takes in another workspace only, one or several | Anything | Preflight, naming them |
| Takes in the send's workspace and another | Answers a message it took, from that message's account | Nothing changes: the send says which one it is working on |
| Takes in the send's workspace and another | Anything else | Preflight, naming both |

- **What counts.** A message in state `taken` by this session, offered to it, or handed to it, read across its
  accounts, as `mine` does for one (`core/takes.ts:1411`). "Takes" in the table means all three. A `done` or lapsed take
  does not count.
- **A hand-off lasts until the work is done (O; the mechanics are S).** An offer cannot simply last longer: it is
  exclusive and refuses every other session, so it stays at fifteen minutes (taking T4). A hand-off is a separate record
  beside it, written where the offer is (`ed/runtime/take-offers.ts`), by a service that still never writes `taken`. It
  refuses nobody, and only this check reads it. It ends when the lane item is done or dismissed, when the take is done
  or handed back, and in any case after 24 hours, because a session target's delivery has no item to mark.
- **The switch (O).** Requiring a take is already a per-account setting, `required` in `agentcomms taking`, and it stays
  off by default. The owner will try it: "treating it basically as the same thing... with a switch. We'll figure out if
  it's good or not." Nothing new is built for it, and the account's page says in plain words what it gives.
- **Who it does not apply to.** The person at a terminal or in the app is no session (`caller` is null). An agent's shell
  that matches no session has nothing to compare, unless a live hand-off is in another workspace: an agent caller that
  can't be identified may be the session it was handed to, so that counts as a crossing, and its line says it can't tell.
- **The words.** The first line of the preview: "This session is working on a message in acme. This would send from
  northwind/gmail, in northwind." With two: "…on messages in acme and northwind."
- **The explicit yes.** The check adds a risk flag, `other-workspace`, which raises the send to `confirm` by the
  existing path: an agent cannot claim it under `chat`, and the person approves at their terminal, or by a form where
  the app offers one. Under `never` nothing sends, as today. The flag and the line are in the approval record, and so is
  the start of what the send says (`bodyExcerpt`, at most 500 visible characters, invisible ones stripped before the cut,
  unbound), for the app's "What it says"; a list shows it only inside the untrusted-content envelope. No other send keeps
  it, and a record drops it once it is revoked, expired or used. Only the person's surface shows it: `approvals list` run
  by the Agent Comms app, attested by its running code as its own approvals are (`desktopAppOrigin`, through
  `attestedApp`), and nothing an agent reaches — no MCP tool, no wait, no list from a terminal or a shell (the security
  review of feat/0.37-left2, finding 1). No option asks for it. The board's "The session" row is built on that same
  path: the record keeps only the preparing session's key (`preparedSessionKey`, never shown), and `approvals list` run
  by the attested app gains `sessionFolder`, that session's folder as the activity log records it, with the home as
  `~` — the person's view (`activity sessions`), so it goes nowhere the excerpt does not: no MCP tool, no wait, no list
  from a terminal or a shell, and only while the approval can still be used. The app's check is asked once a list, and
  only when a listed send could show either. A record that names no session, or a session no line of the log names,
  gives `sessionFolder: null`, and the row says "Not known".
- **At the claim.** The gate is asked again (`packages/gmail/src/operations/send.ts:1375`), and only for an act prepared
  without the line. The session that prepared it, with a crossing that appeared since, has its approval voided: "prepare it
  again", so the preview is always what the person saw. Anything short of that refuses and leaves the approval as it was:
  another session, a caller that can't be told from one, or a workspace nobody can name; and a record that can't be read
  (`TRANSIENT`), which may be a brief read error and doesn't burn a yes the person gave.
- **A store that can't be read.** A new send goes up to the person, with a line that says why. A reply or a reaction stays
  refused with `TAKE_UNREADABLE`, as it is today: it needs a take, and nobody can say who has the message. The hint names
  the doctor, and the person's `takes release` writes the record anew.
- **A standing approval does not cover it.** `ack` refuses with a new `StandingRefusal`, `other-workspace`, before
  `mintStandingUse`, so no count is spent, and the agent is told to stop and ask the person (`ack.ts`, `askInstead`).
- **One check,** `otherWorkspaceCheck`, in `core/take-flow.ts` beside `gateTake`:

| Channel | Where it is asked | Flag and preview |
|---|---|---|
| Gmail | `send prepare` (`packages/gmail/src/operations/send.ts:1012`), and the claim | `flags`, `previewFor`'s lines (`:785`) |
| Slack | posts, reactions, edits and deletes (`packages/slack/src/operations/send.ts:770,2340`, `amend.ts:536,1361`), and `ack` | `requiredPolicy`, beside `taken` (`packages/slack/src/operations/send.ts:810,2362`) |
| Resend | `send prepare` (`packages/resend/src/operations/send.ts:639-646`), and the claim | `study.flags`, beside `taken` (`:715`) |

**The limit.** A session the person directs by hand, with no take and no hand-off, meets no preflight, whatever it read.
That is the owner's choice, and the switch covers it for replies. A new message that answers nothing has nothing to
compare, even with the switch on.

## 8. Linear

**WS25. A Linear connection is a record in the event service (O for the one-to-many, S for the record).** The owner:
"keep one-to-many (one workspace, many linear)". `linear_connections`: `id` (`lnc_…`), `tenant`, `name`, `organization`
(Linear's id, name and url key), `teams` (the teams workflows may use), times. Its key is a slot of its own: a new owner
kind in `event_secret_generations`, rebuilt as each provider added rebuilds it.

- **Adding one** is the board's: paste a key, see which Linear workspace it sees, tick teams, save. A key is set only by
  the person, in the app or at a terminal, by `provider key set`'s rule: the check WS11 describes, with its limit.
- **One key, one Linear workspace.** Replacing a key that sees another Linear organisation is refused: a connection is
  one Linear workspace, or an approval could start writing somewhere else.
- **One Linear workspace belongs to exactly one workspace (O, Q3).** Connecting it again, anywhere on this Mac, is
  refused by a unique `organization` id: "The Linear workspace example-north is already connected in acme. A Linear
  workspace belongs to one workspace."

**WS26. What a target names (S).**

- **New versions** of `linear` and `linear-change` targets carry `connection: { id, organization }`, in the digest. It
  is left out of the canonical form when absent, as optional fields are, so stored targets keep their bytes.
- **Choosing.** With one connection in the workspace, the app and `target add` write it in. With several, the person
  chooses. With none, the step offers "Connect one here". Activation checks the team and labels against that
  connection's key, as `assertActivation` does now (`ed/runtime/linear-integration.ts:168`), and the team against
  `teams`.
- **A stored target with no `connection`** resolves at approval and use to the workspace's connection whose `teams` hold
  its team id. Linear's team ids are unique, and WS25 gives each Linear workspace one connection. None: stopped, with
  the reason. Nothing is renewed.
- **A Linear change** must use the connection of the create step it names, checked at activation (W15's "the same key").
- **The identical refusal is not a wall.** Another workspace's connection and a missing one both refuse with
  `LINEAR_NO_CONNECTION`, which keeps a refusal from saying more than it must. An ordinary agent's
  `events_linear_connections_list` already gives each connection's id, name, workspace and Linear workspace, for every
  workspace (§12). It protects only Describe it's gateway, which leaves that tool out of its list. Nothing should rely on it
  as a wall: the wall is that the connection is refused.

## 9. AI accounts

**WS27. An AI account is what a job runs on (S).**

| Id | Kind | How it is known | Used by |
|---|---|---|---|
| `claude`, `codex` | subscription | the CLI asks each program, in the person's process | Describe it (`claude-cli`), session steps, judges on its own route (2026-11-18) |
| `typesafe`, `openrouter`, `vercel`, `openai` | key | its slot's presence | judges; `openrouter` also Analyse, Describe it, generate |
| `anthropic` | key | its slot's presence | Analyse, Describe it, generate |
| `ollama` | on this Mac | `ed/runtime/local-model-status.ts` | `local-endpoint` judges |

- **Linear leaves the AI list.** It stays in `EVENT_SECRET_PROVIDERS` only until P4 is tried (§13).
- **Mapping.** One function, `aiAccountOf`, from a judge document, a session provider, a generate part or a job. A
  hosted judge's account is its `provider`, for the `typesafe` and `decision-model` kinds alike, held by a lockstep test
  against J1's routes table. A `local-endpoint` judge's is `ollama`. Laya maps to `laya`, hidden while dormant.
- **Stored in `config.json`** (`aiAccounts`), since core and the event service must both read it. Enabling
  is a loosening in `classifyChange`.
- **The person's act.** The change runs only in the `agent-events` CLI, refused in an MCP server's process and an
  agent's shell (`personSetupOrigin`), and has no MCP tool. Under `chat` an agent could otherwise claim the approval. A
  tick in the app is the approval, attested as `judge setup`'s is (`ed/runtime/judge-setup.ts:244`). Elsewhere: "Do it
  in Terminal".
- **At use,** `assertAiAccount` holds every path (WS20).
- **The check** (WS9) reads the slot or asks the program at enable time. The event service runs no new program (W
  §10.3). A program that ran past its 15 seconds, was stopped, couldn't start or said nothing readable has given no answer:
  that is "couldn't check", not "not signed in". `ai enable` says so and enables nothing, `ai list --check` says null, and the
  app's row says Couldn't check. A program that isn't on this Mac is not signed in.
- **`ollama` is "on this Mac" only if the server says so.** A plain model name can be one the server runs elsewhere, so a
  workflow's approval asks `/api/tags` for each local judge, beside its other checks, and refuses `model-remote`.
  So do `judge setup` and a judge's add and update (`judge add`, `judge update`, their MCP tools and the app, all
  through the owner), whatever the server's version, with setup's own refusal. A name that says cloud, with any tag
  after it, is refused without asking. A server that can't be asked, inside the status read's own 2.5 seconds, stops
  nothing: both approval views say nothing checked it, and "Nothing leaves this Mac" stays beside that line. A server
  whose model list can't be read is one of these whatever version it gives: it reads as `unrecognised`, never `too-old`,
  since `too-old` is read as asked and here.
- **At use, the server is asked again.** Before a case's fields go to a local judge (a gate's judge, a flow's step, a
  judge test), the call asks the server (`runtime/local-judge-check.ts`). A model it runs elsewhere is sent nothing:
  the call is refused as the transport refuses a cloud model's name, before any reservation, so a gate closes as
  no-match, a step fails and a judge test says refused. Only `ready` is kept, per address and model, for ten minutes,
  in the owner process; a refusal and every other answer are asked again the next time. A server that can't be asked is
  sent what it was before. So a server that starts passing a plain name on after approval is sent cases for at most ten
  minutes after it last said the model was here.
- **Removing a key** clears its enablement, after WS12's confirmation: a key added later is a new account (WS8).
- **A tick is the person's.** `comms_tenant_remove` refuses a workspace an AI account is ticked in by its word, as it refuses
  one with a person's label or job. `all` names no workspace, so it doesn't count.
- **A tick outlives its workspace's accounts (L).** When an implied workspace loses its last account, its word stays in
  `aiAccounts`, so re-adding the account finds the tick where the person left it. That is accepted: it is their own tick, on
  their own account.
- **A session step counts as use** of `claude` or `codex`, as the board's Monday digest does. That says where one may be
  used, not whether it may run unattended.

**WS28. Jobs (S).** `tenants.records.<word>.jobs` holds Judging, Describe it and Analyse, chosen among what is enabled.

- **Judging is a default for new drafts.** An approved workflow's judge binds its route (J8). Changing the job never
  changes where an approved workflow's fields go. Its value must be a route the event service offers: core keeps the ids, and
  a test holds them to the routes table. The app's Rust side keeps the same ids (`tenants.rs`, `JUDGE_ROUTE_IDS`), and a
  test holds them to core's, so the app refuses an id that only ends with an account's word before it builds a command.
  This Mac's route (`this-mac-ollama`, the judges design's J2) is one of them, offered only where `ollama` is enabled, with
  its server's status as AI accounts shows it; it binds no judge, so a judge on it keeps every local-judge guard of §9 (the
  lead's call, 2026-11-08, settling WS28 against J2).
- **Describe it and Analyse** take the job's choice per call. Asking for another is refused unless it is enabled there.
- **Taking a job's account out** leaves it "Nothing available", as the board draws it.
- **Fit with the judges design.** `judge routes` gains, per workspace, whether a route's account is enabled, and J10's
  dialog says so as it says "no key". Judge setup stays Mac-wide. J6's one slot per provider is what §9 enables.

**WS29. One of each (O, Q5).** One key per provider, one Claude, one Codex. The relay can keep several Claude and Codex
accounts and move a conversation between them on its own (`api-contract.md:1367-1372,1457`), and Agent Comms names none
of them, so the wall says where Claude may be used, not whose Claude.

The door stays open: every wall check is on an account id, not a provider word, and `aiAccounts` is keyed by id. A
second key later means a slot per account, a judge that binds an account, and budgets per account. A second subscription
means `aiAccountOf` naming it, `createSession` passing `account`, and `find-session` comparing it.

## 10. Organisations with no profile: adoption

**WS30. `workspace adopt`, once, with a preview (S).** The person's: the app shows it on first open; `agentcomms
workspace adopt` at a terminal. It asks what §12 says "the person's" asks, its preview too. It runs again safely. Its preview is the one-time
check the owner asked to keep, and `--dry-run` writes nothing. The CLI writes the configuration, and the event service
writes only its own tables: it still never writes the configuration.

1. **Words.** Every organisation word in `inboxes`, `accounts` and `organisations` gets a record. Its label is the
   profile's, else the word.
2. **Accounts.** Each is stamped with its name's word (`parseName`, `core/name-grammar.ts:71`). A name with no word (a
   version-1 plain name) goes to `personal`.
3. **Projects, targets, subscribers.** A whole segment of the id, name or `repo` owner that is a word in use places it.
   With no word, the workspace of the workflows that name it, if they agree. Otherwise `personal`, listed "Unplaced".
   Where the word and the workflows disagree, it is placed by the word and listed.
4. **Workflows** need no placing (WS18). Those whose accounts span two workspaces, or whose references cross, are listed
   by name with each crossing, and stop (WS21). The owner expects none.
5. **AI accounts.** Each with a key or sign-in is enabled in exactly the workspaces whose active workflows use it, and
   those lines are in the preview. Describe it and Analyse leave no such record, so the preview offers their ticks, and
   jobs fill from what is enabled.
6. **Linear.** The one key becomes one connection (§13), in the workspace of the workflows that use it, or the one the
   person chooses. The owner has one organisation per Linear workspace today. Its teams are the ones active workflows name,
   listed in the preview, and none when none is named. It first allowed every team the key sees when no target named one,
   and any stored target added its team. A review measured why that was wrong: a target nobody approved chose a team, and
   nobody chose the rest, against "absent must not enable". Each workflow still needs its own approval, so this only ever
   adds a tick the person gives on the Linear page.

**The person's word stands.** `projects.placed_by` says who placed a project: `person`, `adoption`, or null for a row from
before the move. It is kept apart from `updated_at`, so editing a project places nothing, and saying the workspace it is
already in does. Step 3 asks only about a null, so it never moves what a person placed, and what it couldn't place is listed
as Unplaced once, then left: the person moves it when they like.

**Nothing gets ahead of it.** Step 3 places what no one has placed, by its words and its workflows, and a workflow from before
the move is what it is checking. So `target update` and `subscriber update` take no new id: only `add` starts one, and says
where it belongs. And `add` can't place an id with live versions and no row, since that is adoption's to place. A dry-run
target is never adoption's: it stays free until a version of it reaches somewhere, which only `target add` can say.

Each phase adds its steps, and adoption runs again: P1 has 1 and 2; P3 has 5; P4 has 6; P5 has 3 and 4. Its audit line says
how all of it went: `failed`, with the step that didn't finish, even though the rest stands.

**WS31. A profile joins its word (S).** `org add` creates the workspace, or attaches to one of that word. From a
hand-made workspace's "No profile: add one", a profile of another word is refused and offered as a new workspace.

## 11. Profiles in the app

The boards' three steps and one page, on the existing operations. The Rust allow-list gains closed rows, and
`takesAppApproval` (`core/cli.ts:694`) gains `org add|update|remove`.

| Act | Operation | Notes |
|---|---|---|
| Add | `org add`, approved in the app | Step 2 is its preview. "Fingerprint" is the SHA-256's first 12 digits. Step 3 is a checklist kept on the workspace |
| Check | `org check <word>`, new, read-only | Reads the file again, compares its SHA-256, reports `up-to-date`, `file-changed` with a before and after of effect lines, `file-gone`, or the drift `org show` reports. Secrets never appear |
| Use the new file | `org update`, approved | As D8 |
| Repair | `org update`, same bytes | D8 applies repairs at once. A Slack sign-in again is the next row on the page |
| Remove | `org remove`, approved | D8's refusal is the board's "First: disconnect them". The workspace stays, as a hand-made one |

- **"Keeps an eye on the file"** means `org check` when the page opens, on Check now, and at most hourly while it is
  open. D8's rule stands: nothing *applies* a profile on its own, and no background job reads it.

**WS37. A profile is a file, from anywhere on this Mac (O, Q7; how is S).** The owner: "I also want to allow the user to
upload that file as a profile." Nothing is fetched from a repository, so D3 stands and the board's repository choice
goes.

- **The app passes a path, and never holds the contents,** because the file holds a client secret. The page sees a path,
  Rust checks it as a closed word, and `org add` reads it at prepare and again at the claim, with the same preview and
  approval as ever.
- **Picking.** Choose a file… opens a native dialog from Rust, a new Rust-only dependency: the capability file keeps
  granting the page no plugin.
- **Dragging cannot happen in the main window.** Its drop handler is off on purpose, and a drop on the page hands the
  page the file's contents, with no path (§2). So Add workspace opens a small window of its own, with Tauri's handler
  on, whose drop event Rust takes, keeping only the path. `window-drop.test.ts` gains that one exception, and the
  designer's palette is untouched.
- **Agent Comms keeps its own private copy,** so that update and drift checks work if the original goes away. It amends
  D3's "the bytes are not kept". The copy is `<config>/profiles/<word>.json`, owner-only in an owner-only folder, with
  its companion files. It leaves the client secret out: that is in the secret store already, and the profile design
  keeps it only there.
- **`source` does not change.** It stays `{ kind: 'file', path }`, the path as chosen, and `sha256` stays the
  original's. The path binding (`core/operations/organisations.ts:360-361`) is as it was. The record gains `kept: {
  sha256 }`, the copy's own digest over its bytes and the record's `sha256`, on a loose record. So an older release still reads the record, and its `org update`
  reads the path as ever.

| Then | What happens |
|---|---|
| `org add <path>` | As today, plus one effect line: "keeps a private copy, without its secret, in …". The copy is written in the same locked step as the record |
| `org update`, the file there, same bytes | D8's repairs, at once. A profile added before this release gets its copy here |
| `org update`, the file changed | Approved, as D8. The copy is replaced |
| `org update`, the file gone | It reads the copy, after checking `kept.sha256`, which covers the record's `sha256`, so a copy of any other profile than the one approved here isn't trusted and the person picks the file again. It reads and reports, and changes nothing at once: whatever differs, a repair or a tightening included, waits for the person's approval. The secret comes from the store. If the store has lost it, it says to add the file again |
| `org update --source <path>` | D8: a new file, approved, and the copy is replaced. This is how a person gives a new version once the old path has gone |
| `org check`, `org show` | `file-gone` says "The file isn't there any more. Agent Comms keeps its own copy, so nothing stops." `OrganisationView` (`:152`) gains `kept` |
| `org remove` | Removes the copy too, as an effect line |

**Suggestions.** One extension, `suggests`, in the registry (X2): `{ required: false, since, linear: [{ urlKey, label,
teams }] }`.

- **Ignorable:** without it every other field means the same and this Mac is no looser. X2's review item.
- **Classifier:** an added or changed suggestion is a loosening, shown first; a removed one tightens.
- **No secret, by shape:** the schema is strict, `urlKey` is `^[a-z0-9-]{1,48}$`, and any string that looks like a key
  (`lin_api_`, `ghp_`, `github_pat_`, `ntn_`, `sk-`, `xox`) refuses the profile. Strings are neutralised and flattened
  (§D2).
- **It connects nothing.** It draws a row. A Linear key that sees another `urlKey` gets a warning, and the person
  decides.

## 12. CLI, MCP and approvals

Every row is in `capabilities.json` and run by `pnpm verify:parity --strict`. New event-service wires join B3 v1
additively, and the pin moves with a reason (W19).

| Command | MCP | Status | Who, and how |
|---|---|---|---|
| `workspaces list`, `workspace show` | `comms_tenants_list`, `comms_tenant_show` | both | read |
| `workspace add` | `comms_tenant_add` | both | neutral: an empty workspace reaches nothing. Over MCP its label is its word |
| `workspace remove` | `comms_tenant_remove` | both | refused while anything belongs to it |
| `workspace adopt`, `jobs`, `label` | — | exception | person-only (WS28, WS30). A label names a workspace in previews, so an agent changing one is 0.35.0's M1 again |
| `ai list` | `events_ai_accounts_list` | both | read, content-free: id, kind, has a key, where enabled. A subscription's sign-in only from the CLI |
| `ai enable`, `ai disable`, `ai uses` | — | exception | WS11. `ai disable` tightens, but stops workflows, so it is the person's too (0.35.0's M1) |
| `linear list` | `events_linear_connections_list` | both | id, name, workspace, Linear workspace's name |
| `linear add`, `key`, `teams`, `remove`; `integration show linear --connection` | — | exception | a key, or what Linear shows the person, as today |
| `org check` | `comms_org_check` | both | read, no secret |
| `project update --workspace`, `project folder` | — | exception | as every project act: an agent never reads the list (WS24, WS33) |
| `target add`, `subscriber add` | `events_target_add`, `events_subscriber_add` | both | gain the workspace; left out with several workspaces, refused |
| `workflow check` | `events_rule_check` | both | gains wall reasons; the MCP side says kind and step only (WS20). That it confirms a guess is an accepted limit (§6) |

- **What "the person's" asks, in core as in the event service:** the markers, then an interactive terminal or the app by its
  running code (`personSetupOrigin`; core's `assertPersonOrigin`). It covers `workspace adopt`, `jobs` and `label`, and
  `workspace add --label`, and `workspace remove` of one holding a person's name or job; and `integration show linear
  --connection`, whose wire is `personRead` as well. The plain `integration show linear` keeps its shape, for an older app.
- **Approved first:** adding or changing a profile.
- **The person's act, with no approval record:** enabling an AI account, choosing a job, adding a Linear connection,
  making or moving a project, adoption.
- **At once:** after a confirmation listing what stops, taking out an AI account, removing a Linear team or
  disconnecting a connection.

**In the app,** as the boards draw it:

- **The sidebar:** the switcher at its top, then Workspace and Accounts; This Mac gains AI accounts. Settings' AI
  providers and Linear move to their new pages. Tools for agents stays under Agents, for the whole Mac.
- **One filter.** The shell holds the current workspace or All. A screen filters its rows by that workspace's account
  ids. A row that names no account shows only in All, so the filter fails closed. It is a view: nothing depends on it
  (WS1).
- **All workspaces** rolls each workspace up and acts on nothing: Add an account and New workflow ask which workspace
  first.

## 13. Migration, rollback and old releases

**Order, and why.** Additive first: new keys and tables, which older code ignores. Each check then holds from the phase
that adds it, with no report period (WS21).

**The configuration.** `tenants` and `aiAccounts` are unknown-typed top-level keys, and the `tenant` stamp and `kept`
sit on loose records, so older releases keep them through their writes. Adoption is one `config.update`, audited.

**The database.** The owner's is live on 36 or later, and the judges branch reaches it first, with 37 and 38. This
branch rebases on that and takes the numbers after, before anything touches the live database: the ledger refuses a
version whose name differs (`ed/store/migrations.ts:1647-1648`). Its migrations:

- `projects` and `project_folders` are rebuilt: `tenant`, default `personal`; `repo` may be null; `kind` also takes
  `folder` (WS38). A closed check can only change by a rebuild, as earlier migrations do it.
- New: `tenant_items`, `linear_connections`.
- `event_secret_generations` is rebuilt with the Linear owner kind, as migration 37 rebuilds it.
- Nothing rewrites a document. A test holds `activation-documents-v1.json`'s digests and upgrades from 38.

**The Linear key.** Adoption re-seals the slot's key under the new connection, as `syncJudgeKeyFromProvider` copies one
(`ed/runtime/b3-secret-control.ts:486`). The old slot stays until the owner has tried P4, so an older release still
works until then. Until it goes, `provider key set linear` replaces the only connection's key too, and refuses with
several.

**Moved over is for good.** A review measured the reason: "no connection on this Mac" also read as "not moved over yet", so
disconnecting the last connection handed Linear back to the slot's key, and a stopped workflow in another workspace started
again on it.

- A `meta` row, `linear_moved_over`, is written when a connection's key is sealed, and again before one is removed. It is
  never taken back. A connection that could not be sealed writes none. `hasLinearConnections` reads the row, or any row in
  `linear_connections`, so a connection from before the row counts too.
- From then on the slot decides nothing in `wall.ts`, the dispatcher's choice of key, or activation. With no connection a
  workflow stops with `no-connection`, whatever the slot holds, and a try already on the slot's key stops before its next
  phase.
- `linear key` retires the slot's key, since a person replaces a key they no longer trust. The last `linear remove` retires
  it too, and so does a `linear remove` of the connection holding that same key, so "its key goes" is true.
- Adoption connects a key in the slot again only if the person names a workspace. Run with no word, it does nothing and asks
  Linear nothing.
- `provider key remove linear` retires the slot only, so its result counts the connections that keep a key of their own
  (`connectionsWithKey`), and the CLI says what that means. The app offers no way to remove this slot's key: Linear left its
  AI list, so it has no words to add.

**Before moving over, the slot has one key and no workspace.** It passes a target with no `connection` only while exactly one
workspace uses Linear: the active workflows' workspaces, and the one being approved. With two, nobody has said where the key
belongs, so those workflows stop with `no-connection`, and adoption lists them as crossing. Its preview reads as if the
connection it would make were made, so preview and run say the same.

**Rollback.** Before each phase on the live install: the full backup the real-install plan uses (configuration, event
database, launchers).

| What is rolled back | What happens |
|---|---|
| Code, before a database migration | The configuration's new keys are ignored and kept. Nothing to do |
| Code, after one | An older service refuses a newer database (`ed/store/migrations.ts:1620-1625`, W19). Restore that phase's backup; anything written since is lost |

**Old releases.**

- A release sharing `config.json` keeps the new keys, and doesn't honour them. It can rename across a word (doctor
  reports).
- A profile with `suggests`: releases from 0.21 skip it and say so; 0.20 and older refuse it, as X8 warns admins.
- A new app on an older CLI hides these screens behind a version gate, as `CONNECTIONS_VERSION` does. An older app on a
  newer CLI keeps working: `integration show linear` and `provider list` keep their shapes until the old slot goes.

## 14. Phases

Each lands with its tests, is tried on the owner's live install, and leaves it working. There is no release process: the
owner tests first. All of it builds on the judges branch.

1. **See it.** `tenants`, the stamp, adoption, `workspaces list|show`, rename's refusal, the switcher, All workspaces,
   the workspace page read-only, Accounts grouped. *Try:* adopt with `--dry-run`, then for real.
2. **Profiles.** `org check`, the private copy, the app's add, check, repair and remove, the file dialog and the drop
   window, `suggests`. *Try:* add a profile from Downloads, delete the original, and see the page say so and repair
   still work.
3. **AI accounts.** The page, Available in, jobs, `assertAiAccount` and `AiKeys`, Analyse and Describe it held to a
   workspace. *Try:* enable, take out, and see what stops; a test run on an account not enabled is refused.
4. **Linear.** Connections, keys, teams, the step's three states, targets naming a connection, a Linear workspace
   refused the second time. *Try:* add a second connection in one workspace, and the first in another. Then the old slot
   goes.
5. **The wall.** `wallRefs`, `assertWall`, projects, targets and subscribers in workspaces, WS23's copy, WS24's move,
   WS32's refusal, WS33's offer and WS38's folder projects. *Try:* a flow naming another workspace's lane is refused; a
   loose folder is offered a project at the step and at approval; a plain folder becomes a project and a session starts
   there; a folder holding another workspace's project is refused.
6. **Safeguards.** The workspace line, hand-offs that last, and the preflight in Gmail, Slack and Resend. *Try:* take a message in acme,
   prepare a send from northwind, and see the first line and the `confirm`; a Slack standing approval refuses the same
   act.

## 15. Where this differs from the boards

- **Move to another workspace…** on a workflow becomes Copy, which opens an unsaved draft (WS23). On a project it stays,
  with new words (WS24).
- **"A repository that holds it"** goes (Q7). The first step offers a file, picked or dragged into a small window of its
  own.
- **The profile page** gains a fourth state: the file has gone, and the copy carries on.
- **The workspace page's Tools list** goes, and so do GitHub and Notion on the profile's pages (Q4).
- **The folder list on board E** is "In acme" through a project. A relay root that holds several workspaces has no
  workspace of its own. The rest of board E, how sessions start, is out of scope here.
- **The boards draw the preflight, WS33's sheet and WS38,** at `docs/prototypes/2026-11-06-workspaces`, which also opens
  on this Mac with no canvas. Not drawn: a worktree step refused because its route can choose a folder project, and a
  Claude Stream folder that holds several workspaces.
- **On board E,** `console` says "Not allowed yet". Under WS38 that can only happen if the list shrinks later, so it
  should say "No longer allowed".

## 16. What the owner decided (2026-11-06)

1. **Sessions.** "We're talking about sessions, and yes, sessions may always have access because those sessions are
   local on my computer, so it's fine." Their one worry is to "accidentally send one request from one organisation to
   the other". So option A: a session keeps access to everything, and the wall covers what a workflow does itself, with
   the safeguards they asked for (WS34, WS35, WS36).
2. **Crossing workflows.** There are none, and no workflows in use. So no report period: the wall is on from the start,
   and adoption's preview lists anything that crosses, once (WS21).
3. **Linear.** "keep one-to-many (one workspace, many linear)". One Linear workspace belongs to exactly one workspace,
   and connecting it in a second is refused with a clear message (WS25).
4. **Tools.** "keep it as a deferred thing to decide later". No tool records, no Tools list on a workspace page, no
   tools in profile suggestions. The sidebar's Tools for agents stays, for the whole Mac (§3).
5. **Accounts.** One of each: one key per provider, one Claude, one Codex, with ids that let a second come later (WS29).
6. **Moving.** A project can be moved. Workflows never move (WS23, WS24). *(2026-11-28: an account can be moved too, and
   every workflow that watches it stops, to be approved again there: WS3, WS23.)*
7. **Profiles.** They stay files, with no fetching from a repository. "I also want to allow the user to upload that file
   as a profile." (WS37)
8. **Folders.** A workflow's session folder must be in a project, and sessions the person opens are not affected. "in
   that case, it may be the need for creating a project": the person can make one on the spot (WS32, WS33).
9. **How strong the preflight is.** Hand-offs last until the work is done, and requiring a take stays a switch to try
   later (WS36).
10. **What a project is.** "we need projects to be both GitHub repositories and have the ability to have any folder."
    (WS38)

## 17. Left to the builder

File layout, names below the ones above, migration numbers, test names, and copy within the app's plain-words rules. The
classification of the 85 enumeration hits (§5.3).

**One note.** `isInside` compares words (`ed/runtime/agent-sessions.ts:101`), while sessions run at the realpath
(`ed/runtime/workflow/steps/session-place.ts:62-64`). The wall must compare realpaths, at approval and at use, or a
symlink inside a checkout gets through.

## 18. Review focus

- **`wallRefs` is total:** add a target kind, a step kind, a context part and a `Place` in a mutation, and see each
  fail.
- **Every wall guard is watched failing first.** A guard whose pattern matches nothing passes in green. `git grep -E`
  has no `\b`: this design's own first sweep of `assertDisclosable` returned nothing for that reason, and was redone
  with `-F`.
- **No second reader of a key:** the guard on `provider-key` and `judge-key`, and each key reader in §5.3's sweep moved.
- **`assertAiAccount` with no key in play:** a local judge, a Laya judge and a test run each refused.
- **A lane no active target carries,** and a flow naming a lane of another workspace.
- **The preflight:** each row of WS36's table on each channel; a crossing that appears between prepare and claim; a
  standing use refused with no count spent; a matching send with not one byte of its preview changed.
- **The workspace line** naming no sender word, and no label.
- **A folder's realpath,** with a symlink inside a checkout.
- **WS33's offer:** a folder in another workspace's project offering no create; an agent's shell and an MCP process
  refused `project folder` and `project add`; a refusal over MCP naming no project.
- **The private copy:** no secret in it; `kept.sha256` refusing a copy edited by hand; `org remove` taking it; a
  profile's bytes never reaching the page, on either way in.
- **A stand-in fence** (`scheduler.ts:575`, `options.fence`) reaching a real send path; `engine.ts:432` is a live one
  (§5.3).
- **A refusal to an agent** naming anything from the other side.
- **The rename chokepoint,** and `names migrate`'s stamp.
- **A broad folder project:** the home folder, a parent of another workspace's project, the same reached by a symlink,
  and a move that creates the nesting. Each is refused.
- **An approved document's digest** moving, and a copy carrying sealed content or an id from the other workspace.
- **A profile suggestion** that a person could mistake for a connection.
- **The Rust lists** drifting from `aiAccountOf` and the routes table.

## 19. What this map cannot see

- **Data-resident references.** The owner's configuration and event database were not read, by instruction. The owner
  says no workflow crosses or is in use; adoption's preview is the one-time check.
- **Dynamic dispatch.** Registries found: `capabilities.json`, the control operation registry, `EVENT_MIGRATIONS`,
  `PART_FACTS`. Anything dispatched through a name built at runtime is outside this map.
- **Resolution basis.** Name-based: `git grep`, with no compiler-resolved index. That is this map's ceiling. The count
  of exported names defined twice was not measured.
- **Runtime-only edges.** A drop in a small window of its own, and what a page drop gives, are from Tauri's and WebKit's
  behaviour as this repository's own notes describe it, not a live test: P2 tries both. Which subscription the relay
  runs a turn on is unknown (WS29).
- **External consumers.** Subscribers' programs, organisations' profile repositories, teammates' Macs: not reachable
  from here.
- **Moving ground.** The judges branch is finished, read at `89e8bdd4`. The boards may change.
- **Not searched:** the 85 enumeration hits one by one; Windows paths; the `spikes/` folder; skills' wording, which P1
  to P6 must update (`comms-onboarding`, `gmail-setup`, `slack-setup`).

## 20. Sources (read 2026-11-06)

- This repository at `cb0ad30f`, unchanged at `90887906` but for this file: `AGENTS.md`; the specs named above, and
  `2026-09-18` §8, `2026-09-25`, `2026-10-28-0370-design.md`, `2026-10-30-describe-agent-design.md`.
- `2026-11-06-system-one-judges-design.md` and its code, read only, in the judges worktree at `89e8bdd4`.
- The relay's own docs, at 82f080ea: `docs/agent-relay/api-contract.md` (`POST /v1/sessions`, Kits, Environments,
  `/v1/accounts`), `runtime-usage.md`, `docs/guide/kits.md`. - The Design canvas, row 9: `Workspace*`, `Accounts`,
  `AiAccounts`, `LinearConnections`, `WorkflowIssue*`, `WorkflowRefused`, `AgentsReached`, version 1793936951-cb13.
