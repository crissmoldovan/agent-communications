# Describe it, with Linear (design, 2026-11-22)

**Status:** the owner approved the board on 2026-11-22 and answered its two questions; building.
**Board:** `docs/prototypes/2026-11-16-screens/workflows-describe-linear.html`.
**Plan:** `docs/superpowers/plans/2026-11-22-describe-linear.md`.

This builds on four designs: Describe it's conversation (`2026-10-29-describe-test-bench-design.md`), Linear connections
(`2026-11-06-workspaces-design.md` WS5, WS25, WS26), the flow (`workflows design` §4, W5, W36) and the screen-text rules
(`2026-11-13-screen-text-design.md`). Where this design says nothing, those hold.

## 1. Why

Owner ask 68, 2026-11-22, while Describe was drafting a workflow: "it asked me about the Linear thing, but it was saying
that Linear is not connected … It should offer me the option to connect Linear now and then allow me to pick what to
do." The owner also wants:

- several Linear connections and teams;
- Linear's teams, projects and statuses read ("I can tell it how to do it");
- a step that maps the message into the issue and sets its status. "It should be quite rich in reading all this data
  from Linear."

On the board the owner decided two more things:

- **Several teams:** ticking several teams makes **one issue, in the team that fits the message**. Describe adds a step
  that chooses the team.
- **A later message:** it **moves an earlier run's issue on**. For example, the client says "fixed" in the same thread.
  The issue an earlier run made must be findable, as `find the session that took this conversation` (W36) finds a
  session.

The owner added: "I also want to have the ability to add more than one Linear account … 'Add one more Linear Account',
and so on."

**Goals:**
- Connecting Linear never leaves the conversation.
- Describe drafts with the team's real projects, statuses, labels and people.
- One issue per message, in the right team.
- A later message in the thread can change that issue.
- The person sees the issue a real example would make before anything is switched on.

**Non-goals:**
- Making or changing anything in Linear from Describe: no labels, projects or statuses are created.
- An issue title written by an AI (`title written by …` stays refused, as GRAMMAR.md says today).
- Finding an issue across workspaces, or across Linear connections.
- Issues made by a workflow with no flow (§7.1).

**Anti-goals:**
- Any Linear name (a team, project, status, label or person) reaching any model but this conversation's Describe,
  inside its envelope. A team step's judge is asked about the person's approved words only (§6.1, builder check 2).
- Linear's view reaching Describe for a team the person didn't tick.
- A connection's key, or anyone's email address, in a prompt.
- An approved workflow that can write to a team, project or status its approval didn't name.

## 2. Today, checked in the code (2026-11-22)

| # | Question | Where | Answer |
|---|---|---|---|
| T1 | Why "Linear is not connected"? | `runtime/workflow-describe.ts` (names) | Describe's names list takes Linear team keys, label and state names **only from saved Linear targets**. With no Linear workflow it reads "Linear teams: none", even when a connection exists. |
| T2 | Can Describe read Linear? | `packages/core/src/gateway/describe.ts` `DESCRIBE_TOOL_ALLOW_LIST` | No Linear tool is on the list. A key provider has no tools at all (round 4 §3.5). |
| T3 | Who may read Linear's view? | `capabilities.json` `events-daemon.integration.show*` | The person only. "No tool reaches it": `integration show linear [--connection] [--team]` refuses inside the MCP server and an agent's shell. |
| T4 | What does Linear show today? | `runtime/linear-integration.ts` | Viewer, organisation and teams (`id key name`); a team's states (`id name type`, used at activation); a team's labels plus workspace labels; users (Discover people). **No projects.** |
| T5 | Several connections? | `runtime/linear-connections.ts` | Yes: a workspace holds several, each one Linear workspace with its own key and its allowed teams. The same Linear workspace twice is refused (`LINEAR_WORKSPACE_CONNECTED`). |
| T6 | What does an issue carry? | `domain/linear-target.ts`, `runtime/linear-dispatcher.ts` | `teamId`, `title`, `description`, `labelIds`, `assigneeId`. No project, state, priority or due date. |
| T7 | What does a change carry? | `domain/linear-change-target.ts` | Comment, state (`id name type`), labels to add and remove, assignee. It acts on the issue an earlier step of the **same run** made (`deliver.to.issue`). |
| T8 | Can a step choose among N? | `runtime/workflow/steps/route.ts` | `route` chooses a project: one yes/no judge call per candidate, the highest yes wins, two within 0.05 are `unsure`, at most 8. Its outcomes are fixed: `chosen | none | unsure`. |
| T9 | Does a run keep its thread? | `runtime/workflow/run-message.ts` | Only for a flow with a `{ thread: true }` find (`findsByThread`): the channel's ids, never the text. |
| T10 | Does a test run show the issue? | `runtime/workflow/flow-test.ts` `FlowTestStepV1.issue` | Yes: a case run returns `{ title, description }` for a Linear step on its path, rendered as Linear would get it. |

## 3. Approaches

**A. Give Describe Linear read tools on its gateway** (`events_linear_teams`, `events_linear_team_show`).
- On-demand reads, with visible tool lines.
- A key provider has no tools, so half of Describe would still say "not connected".
- The gateway fences by `config.json` accounts, and Linear connections live in the event service.
- It breaks T3's "no tool reaches it": the tool exists on an MCP server, whatever fences it.

**B. The app reads Linear; Describe is handed what was read** (chosen).
- The app is the person's origin, so it reads with the existing person-only `integration show`.
- What the person ticked goes to Describe in the answers turn (§5.2), enveloped as any outside text.
- Works for the person's own Claude and for key providers alike.
- No new MCP tool, and no gateway change.
- Describe still asks, by marking a question as a team pick.

**C. Put every connection's lists in the brief's names.**
- Simple, but it reads every team of every connection before every turn.
- Too large for a key turn's 64 KiB frame.
- It hands over teams nobody picked.

**Why B:** it is the only one that works with key providers, keeps T3, and hands over only what the person picked.
The board's "Read ACME" lines are the app's reads, said as Describe's look-ups are.

**The team that fits:** a new step kind, `team` ("Which team?"), using `route`'s judging (one yes/no per team, the
highest yes). Its outcomes are its teams. Each team has its own Create issue step, because statuses, labels and
projects are per team: one target cannot hold two teams' status ids. `route` can't be stretched:
- its outcomes are fixed;
- its candidates are projects, with folders and hints.

A chain of `if` steps on `steps.pick.team` works, but draws one diamond per team for what the person sees as one
choice.

**An earlier run's issue:** a new step kind, `find-issue` ("Find the thread's issue"). It reads a small record the
issue maker writes, keyed by the conversation, as W36 reads core's take store.

## 4. Linear, read by the app

### 4.1 `integration show linear --connection <id> --team <key|id>` grows (person-only, unchanged surface)

With `--team`, the result gains, besides today's `labels`:

```ts
readonly states?: readonly { id: string; name: string; type: LinearStateType; position: number }[];   // ≤ 100
readonly projects?: readonly { id: string; name: string; state: string }[];                             // ≤ 100, not archived
readonly members?: readonly { id: string; name: string; active: boolean }[];                            // ≤ 250, never an email
```

- `LinearStateType` is Linear's own six: `triage | backlog | unstarted | started | completed | canceled`, exported from
  `domain/linear-target.ts` as `LINEAR_STATE_TYPES`. The change target keeps its narrower set,
  `LINEAR_CHANGE_STATE_TYPES` (`started | completed | canceled`).
- Every name goes through `shown()`: one line, at most 200 characters, neutralised.
- **Queries**, each checked against Linear's published schema (`linear/linear`,
  `packages/sdk/src/schema.graphql`) on the day it is built, with that date in the code comment, as
  `LINEAR_USERS_QUERY`'s is:
  - `team(id){ states(first:100){ nodes{ id name type position } } }`;
  - `team(id){ projects(first:100, filter:{ archivedAt:{ null:true } }){ nodes{ id name state } } }`;
  - `team(id){ members(first:250){ nodes{ id name displayName active app } } }`, leaving out app users.
- Failures read as today's (`failed()`: key refused, refused, unreachable).
- It stays person-only (T3). Its capability rows keep `mcp: null`. A new row covers the `--team` form (§10).

### 4.2 The question card (app)

A question Describe asks carries a mark (§5.3): `pick: "linear-teams"` or `null`.

- **App actions.** They are drawn apart from the model's choices: dashed, with Linear's mark, never a radio choice.
  - **Connect Linear…** (with "<workspace> has none") shows on any `pick` question, and on any question about a Linear
    step, when the conversation's workspace has no Linear connection.
  - **Connect another Linear account…** (with "<n> connected") shows under the team list of a `pick` question once
    one is connected. It is repeatable, and after each connection the list grows by that connection's teams.
  - Both open Workspace settings' own three steps (`LinearPage`'s connect flow, unchanged) as a sheet over the
    conversation.
  - **Cancel** leaves the question as it was, with "Not connected" beside the action.
- **The team list.** It is built by the app from `linear list --teams` (`eventsLinearList`), for this workspace's
  connections and each one's **allowed** teams only, grouped by connection. It shows each team's key and name; it reads
  nothing from Linear until a team is ticked.
- **When a team is ticked, it is read** (builder check 2) with §4.1, at most 3 reads at a time.
  - While reading, its row spins. Then it shows the one-line read ("4 projects · 8 statuses · 22 labels · 9 people"),
    which opens on tap to the lists.
  - An unticked team shows no counts.
  - At most **8** teams can be ticked; the ninth box is disabled.
  - A team whose read fails shows "not read". One line in the conversation says "Couldn't read <connection>: <plain
    reason>", with **Try again**, said once. A not-read team can still be ticked, and goes as `read: false`.
- **Next** sends the answers turn with its `linear` part (§5.2). **Skip, let it choose** and **Something else…** work
  as today.

### 4.3 Already connected

A key whose Linear workspace is already connected on this Mac is refused, as today. **Decided by the owner,
2026-11-22:** it stays refused for now, pointing to **Replace its key…**.

- In the same workspace: "This key sees the Linear workspace <name>, which is already connected in <workspace>."
- In another workspace: the existing `taken` words, with "Go to <workspace> ›".
- In both cases the sheet's button is **Use another key**.

Nothing is built for it. Allowing a second connection later stays a small change:
- drop the `alreadyConnected` check in `linear-connections.ts` for the same workspace (another workspace keeps it);
- the sheet names the new connection apart from the first;
- nothing else changes, because every target, team candidate and find already names its connection by id.

## 5. Describe

### 5.1 The names (brief): connections only

`DescribeNamesV1.linear` gains `connections`: this workspace's Linear connections, and **no teams** (builder check 2).
A team reaches Describe only through the answers turn's `linear` part, and only the teams the person ticked.

```ts
readonly connections: readonly {
  id: string;                                                 // lnc_…
  label: string;                                              // the person's name for it
  organization: { readonly id: string; readonly name: string };   // the Linear workspace: its id, and its name via shown()
}[];                                                          // ≤ 8
```

- The event service gathers it from `LinearConnections` for the request's tenant, with no Linear call. The Linear
  workspace's id is the connection's `organization.id`; the app has it as `organizationId` (`tenants.ts`).
- It is written in the names section inside the untrusted envelope.
- Today's `teams`, `labels` and `states` from saved targets stay.
- Describe asks `pick: "linear-teams"` before it knows any team (§5.4).

### 5.2 The answers turn's `linear` part (request v2)

No separate turn kind (builder check 2). A resumed session's prompt carries only the last turn, and that is the answers
turn, so the read must ride in it. The `answers` turn gains an optional part:

```ts
| {
    readonly kind: 'answers';
    readonly answers: …;                                   // as today
    readonly linear?: {
      readonly questionId: string;                         // the pick question it answers
      readonly teams: readonly {
        readonly connection: { id: string; label: string; organization: { id: string; name: string } };
        readonly team: { id: string; key: string; name: string };
        readonly read: boolean;                            // false: not read, or trimmed (below); lists empty
        readonly states: readonly { id: string; name: string; type: LinearStateType }[];   // ≤ 20
        readonly projects: readonly { id: string; name: string }[];                       // ≤ 20
        readonly labels: readonly { id: string; name: string }[];                         // ≤ 30
        readonly people: readonly { id: string; name: string }[];                         // ≤ 30, active only
        readonly more: { states: number; projects: number; labels: number; people: number };   // left out
      }[];                                                 // 1 to 8
    };
  }
```

- **Bounds:**
  - every name is cut to **60** characters;
  - the part is at most **12 KiB** of canonical JSON;
  - over 12 KiB, the app trims labels, then people, then projects, then statuses, from the end, counting what it left
    out in `more`;
  - still over: the last teams go as `read: false` with empty lists, and Describe asks about them.
- **The frame.** The same trimming applies wherever the request is built:
  - the app builds the part;
  - the CLI's frame check (`MAX_CONTROL_FRAME_BYTES − 4096`, as repairs use) applies to a key turn's whole conversation
    and to a resumed turn alike;
  - the CLI trims an over-large part the same way before refusing anything.
- **The answer's words.** The pick question is still answered in `answers`, in plain words (`ACME (Acme Linear), CLI
  (Client Linear)`, `typed: false`), so the answer handling is unchanged.
- **The event service reads it strictly.** A wrong shape is `USAGE`.
- **In the prompt:** it is written inside the untrusted envelope, as "What the person picked in Linear", with ids
  beside names.

### 5.3 The answer (v2)

`DescribeQuestionV2` gains `pick: 'linear-teams' | null` (builder check 2).

- It is a **required, nullable** key in the answer's JSON schema, which has no extra keys and requires all of them;
  OpenRouter reads it with `strict: true`.
- The app reads an answer kept before this release, with no `pick`, as `null`.
- At most one question per answer may be a pick. A second is a repair problem.
- `choices` may be empty on a pick question.

### 5.4 The brief

Added rules (in `DESCRIBE_BRIEF_V2`, and in the v1 brief where it has the matching place):

- When the workflow needs Linear and no answers turn has carried its teams, ask **one** question with
  `pick: "linear-teams"`. The connections in the names say which Linear workspaces exist; they name no team.
- **Never end on "Linear isn't connected":** the app offers connecting.
- With several teams picked:
  - add one `team` step choosing among them;
  - add one Create issue step per team, each with that team's own ids;
  - the `about` of each team is the person's words; with none, ask.
- Use only ids from a `linear` part or the names. A missing project, state or label is a question, never made up.
- When the person wants a later message to change the issue, add `find the issue made for this conversation` and a
  Linear change `on` it.

**Versions** (builder check 2). The grammar change moves `DESCRIBE_BRIEF_VERSION` (v1),
`DESCRIBE_BRIEF_V2_VERSION`, and `DESCRIBE_SKILLS_VERSION` (`brief` and `digest`). The plan writes them as "next".
The lead assigns the numbers at merge, because the Discover hand-over moves them too.

## 6. The flow: two new step kinds

### 6.1 `team` — "Which team?"

```ts
| {
    readonly kind: 'team';
    readonly candidates: readonly TeamCandidate[];   // 2 to 8
    readonly judge: AgenticConditionV1;              // normalised and bound as route's
    readonly inputs: readonly string[];              // the fields the judge looks at, as route's
    readonly next: Arrows<string>;                   // each candidate's outcome, 'none', 'unsure', 'otherwise'
  }

interface TeamCandidate {
  readonly outcome: string;        // ^[a-z][a-z0-9-]{0,31}$, unique in the step
  readonly connection: { readonly id: string; readonly organization: string };   // the Linear workspace's id
  readonly team: { readonly id: string; readonly key: string };
  readonly about: string;          // 1 to 200 characters: what the team is for, in the person's approved words
}
```

**The outcome** (builder check 2):
- It is written on the candidate's line.
- Its pattern is the arrows' own, `^[a-z][a-z0-9-]{0,31}$` (`rule-text/vocabulary.ts` `ARROW`).
- Describe and the app derive it from the key:
  - lowercase it;
  - `_` becomes `-`;
  - a leading digit gets `t-`;
  - on a clash in the step, add `-2`, `-3`, ….
- `none`, `unsure`, `otherwise` and `end` are refused.

**No Linear team name is stored** in the document.

**Outcomes:** the candidates' `outcome` words, plus `none` and `unsure`. `outcomesOf(step)` gives them;
`STEP_OUTCOMES.team` holds the fixed part (`none`, `unsure`).

**Running:** route's judging, shared rather than copied.
- One yes/no per candidate, about the person's approved words only (builder check 2): **"Is this message for this team:
  <about>?"**
  - No Linear name reaches the judge.
  - `about` is part of the approved document.
  - It is enveloped as route's profile is.
- The step's judge, its budget and its bar decide. The highest yes wins.
- Two yeses within `ROUTE_UNSURE_MARGIN` (0.05), or a judge that is unsure or fails, give `unsure`. No yes gives `none`.
- At most 8 calls per attempt.

**Outputs** (closed): `teamKey` (from the document's closed set), `reason` (`judge`), `score`. Never a name. Slots and
raised events may use `teamKey`.

**Run events:** `matched`, `none` and `unsure`, as route's. Any candidate's outcome maps to `matched`, with `teamKey` in
its data.

**Rule analysis:** `team` and `find-issue` are not in rule analysis this release (`ANALYSE_STEP_KINDS` unchanged).

**Activation:**
- Each candidate's connection belongs to the workflow's workspace (else `LINEAR_NO_CONNECTION`), and its team id is one
  of that connection's allowed teams (else `LINEAR_TEAM_NOT_ALLOWED`).
- Each candidate's outcome arrow must lead to a Linear deliver step whose target's team is that candidate's team (else
  `FLOW_INVALID`, step named).
- The step's judge is normalised and bound as route's judge is (`domain/flow.ts`, the judge binding).

**Grammar:**

```
  step pick: choose a Linear team among ACME and CLI, by jev version 2 via typesafe
    looking at text, author.name
    team ACME as acme, id 0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11, "Bugs in the website and the app"
      connection lnc_acmeACMEacmeACME, in Linear workspace 8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21
    team CLI as cli, id 1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22, "Requests from clients"
      connection lnc_clientCLIclientC, in Linear workspace 9a25f56a-dfeb-4b1f-8e3e-4c2d0eaf8b32
    acme → issue-acme
    cli → issue-cli
    none → tell
    unsure → tell
```

### 6.2 `find-issue` — "Find the thread's issue"

```ts
| {
    readonly kind: 'find-issue';
    readonly in: {
      readonly connection: { readonly id: string; readonly organization: string };
      readonly team: { readonly id: string; readonly key: string };
    };
    readonly withinDays: number;     // 1 to 90; 90 when not said
    readonly next: Arrows<'found' | 'none'>;
  }
```

- **Finds** the newest issue the record (§7) holds for this run's tenant, message account and conversation key, made
  through `in.connection` in `in.team` within `withinDays`.
- **Outputs** (closed, builder check 2): `issue` and `teamKey`. Never a title.
  - `issue` is the same `{ id, identifier, url }` object a create step's output is, because a change step reads
    `ctx.output(to.issue)?.issue` as that shape (`steps/deliver.ts` `namedIssue`).
- **A Linear change may name it.** `checkDeliver` (`domain/flow.ts`) accepts a `to.issue` naming a `find-issue` step as
  well as a Linear create step. Today it refuses with `FLOW_TO_KIND`; E5's test fails without the change.
  - The pairing rule: the change's connection and team must be the find's (`LINEAR_CONNECTION_MISMATCH`, then
    `FLOW_INVALID` for the team).
  - `linearChangeCreators` learns the pairing.
- **Grammar:**

```
  step find: find the issue made for this conversation in team ACME, in the last 30 days
    connection lnc_acmeACMEacmeACME, in Linear workspace 8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21
    team id 0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11
    found → close
  step close: linear change client-done, version 1, in team ACME, on find
```

### 6.3 Both kinds, everywhere a kind is listed

Each new kind needs an entry everywhere step kinds are listed:

- **Task 0, packages/events:**
  - `STEP_KINDS`, `STEP_OUTCOMES`, `outcomesOf`;
  - `checkFlow`, `graph`, `flow-of` and `simplify`;
  - the flow's wall references (`flow/wall-refs.ts`): a team candidate's and a find's connection are a Linear
    reference (builder check 2);
  - `copy-draft` (builder check 2): copying a flow to another workspace clears each team step's candidates and each
    find's connection and team, to be picked again there;
  - the workflow-event catalogue (`step.team`, `step.find-issue`).
- **Task 0, the app's per-kind tables:** `workflows/flow.ts`, `workflows/copy.ts` (`STEP_TITLES`), `StepSettings`
  (`PARTS`), `canvas.ts`, and any other `Record<StepKind, …>`. They get minimal entries so every track's tsc stays
  green; Track A replaces them.
- **Task 0, events-daemon:** the B3 pins the new kinds move, and minimal entries in any exhaustive per-kind table, so
  its tsc stays green; Track E fills them.
- **Track G:** the rule-text parser and printer; `describe-flow` (the review's words).
- **Track E:**
  - the event service's `flow.ts` tables (`SLOT_OUTPUTS`, `CONDITION_OUTPUTS`, `CLOSED_WORDS`), `checkDeliver` and the
    judge binding;
  - the domain wall references (`domain/wall-refs.ts`);
  - `uses()` in `linear-connections.ts` (builder check 2): it counts team and find steps, so removing a connection or a
    team warns about them;
  - the executors and `judge-budget` (a team step's judge is charged as route's);
  - `flow-test`: a test answers `team` with the outcome named, else its first candidate; and `find-issue` with `none`,
    unless the case names `found` (issue `{ id: "test-issue", identifier: "TEST-1", url: "https://linear.example/TEST-1" }`);
  - `run-show`.

## 7. The thread's issue: what is kept

### 7.1 Written: computed at prepare, written at dispatch (builder check 2)

A Linear delivery's sealed record is made when the rule matches (`deliveries.ts`, `LinearDeliveryRecord`, today
`{ kind, title, description }`), and the dispatcher reads only it. So everything that comes from the message is
computed **there**, at prepare.

`LinearDeliveryRecord` gains optional fields:

```ts
readonly priority?: { readonly value: LinearPriority; readonly rule: number | null };   // the rule that set it, or null
readonly dueDate?: string;          // YYYY-MM-DD, the Mac's local date at prepare plus afterDays
readonly conversation?: string;     // the conversation key's hash (below), when the run's message is known
```

- A record sealed before this release has none of them. It dispatches as before: no priority, no due date, no thread
  row.
- **Only a create writes a thread row; a change never does.** `settleLinearOutcome` settles both kinds as "created", so
  the row is written only when the delivery's target is a `linear` (create) target, the issue was made, and the record
  carries `conversation`.
- The row is written in the transaction that settles the delivery. A failure to write it never fails the delivery; a
  closed code is logged.

Migration **47**, `linear_conversation_issues`:

| Column | What |
|---|---|
| `tenant` | the workflow's workspace |
| `account_id` | the run's message account |
| `conversation` | HMAC-SHA-256 hex of `<account_id>\u0000<thread ?? id>` (§7.3). The key is this database's own: made on first use and sealed by the event service's cipher, exactly as `NativeSessions.senderHash` keeps its key, in a singleton table `linear_conversation_key` the same migration makes. |
| `connection_id`, `team_id` | as made |
| `issue_id`, `identifier`, `url` | Linear's |
| `rule_id`, `run_id` | who made it |
| `made_at`, `expires_at` | `expires_at` = made + 90 days |

- The primary key is (`tenant`, `account_id`, `conversation`, `connection_id`, `team_id`, `issue_id`).
- One index serves the find's lookup.
- The table's writer joins the B3 writer inventory.

### 7.2 Read and removed

- **Read:** only by a `find-issue` step, with its run's tenant, message account and conversation, and its own
  connection and team. Any workflow of the workspace may find an issue another made: that is the owner's case.
- **Removed:**
  - at `expires_at`, by the expiry sweep;
  - every row of a connection when that connection is removed;
  - with the database by Delete everything;
  - a backup restore brings the table back as it was, like any table.

### 7.3 The message a run keeps

`findsByThread` becomes `keepsMessage`. It is true for a flow that:
- finds a session by thread;
- delivers to a `linear` target;
- or has a `find-issue` step.

Projections then keep the thread pointers for such a flow, as they do today for W36: the channel's ids only.

The conversation key is `thread ?? id`:
- a Slack reply's thread is its parent's `<channel>/<ts>`, which is the parent's own id;
- a Gmail message's thread is its thread id.

So a reply finds the issue its thread's first message made.

## 8. The Linear targets' new slots

All slots are optional. A document without them keeps its bytes and its digest.

### 8.1 Create an issue (`linear`)

```ts
readonly project?: { readonly id: string; readonly name: string };
readonly state?: { readonly id: string; readonly name: string; readonly type: LinearStateType };
readonly priority?: {
  readonly rules: readonly { readonly when: CanonicalCondition; readonly value: LinearPriority }[];   // 0 to 4
  readonly otherwise: LinearPriority;
};
readonly due?: { readonly afterDays: number };     // 1 to 365
// assignee: 'me' | { id: string; name?: string } | null — `name` is new and optional (builder check 2)
```

- `LinearPriority` is `0 | 1 | 2 | 3 | 4`: none, urgent, high, medium, low (Linear's `priority`).
- **A rule's `when`:**
  - it is a condition (D5's canonical form) whose paths are `/fields/<mapped field>` only;
  - it is evaluated at prepare, on the mapped data, `{ fields: data }`;
  - at most 4 rules, checked in order, and the first that holds sets the value;
  - a rule naming a field the workflow doesn't keep is refused at activation, as a slot is.
- **The assignee's `name`** is the person-approved copy, for display and the approval only. Nothing is sent to Linear
  by it, and activation checks the id (§8.3).
- **The dispatcher** adds `projectId`, `stateId`, and (from the sealed record) `priority` and `dueDate` to
  `issueCreate`'s input when set.
- **Grammar** (lines under the target, as `team id` is):

```
    project Website, id 5d2c…                         (project.name, project.id)
    state Triage, a triage state                      (state.name, state.type)
    state id 7e3a…                                    (state.id)
    priority urgent if fields.text contains "urgent", otherwise medium
    priority high                                     (no rules: otherwise only)
    due 2 days after it's made                        (1 day … 365 days)
```

On the target's own line, `assigned to "Sam", id <uuid>` (with a name), beside today's `assigned to user <id>`,
`assigned to me` and `assigned to nobody`, which still read.

### 8.2 Change the issue (`linear-change`)

- It gains `priority?: LinearPriority`, a fixed value, written `priority high`.
- Its states stay as today: only `started`, `completed` or `canceled` ones. The app's status menu lists the team's
  states of those kinds, grouped by kind, in Linear's order.
- Its assignee gains the same optional `name`.

### 8.3 Checked at activation

`LinearIntegration.assertActivation` adds, per target, against its own connection's key:

| Check | Refusal |
|---|---|
| the project is one of the team's projects (§4.1), not archived | `LINEAR_PROJECT_MISMATCH` (new code) |
| the state is one of the team's states, same name and type | `LINEAR_STATE_MISMATCH` (as the change target's) |
| a user assignee is one of the team's members | `LINEAR_ASSIGNEE_MISMATCH` (new code) |

- Labels are checked as today.
- The new codes join `EventDomainError`'s set (`domain/lifecycle.ts`). The B3 contract has no list of these codes, so
  nothing else moves (builder check 2).

### 8.4 The approval's and the review's words (builder check 2)

- **The approval's Linear lines** (the disclosures in `linear-target.ts`, what the person approves) name every new
  slot: project, starting state, the priority rules and their otherwise, the due date, and the assignee's name.
- **The review's words keep `describeStep`'s existing form**, the capitalised command (`describe-flow.ts`). Only the new
  fields are added to it, in the same style. No sentence pinned today (e.g. `workflow-try.test.ts`) changes.

## 9. The preview from a real example

No new command.

- **Where examples come from:** Discover's messages and Find real examples' picks, already kept as cases.
- **How it runs:** the step's settings run one example through the draft with the existing inline case run
  (`workflow cases run`, `cases: [input]`, `keep: false`, `realJudges: false`).
  - The case's `answers` lead to the chosen step: its team outcome, and `yes` for judges on the way.
  - **‹ ›** moves between the kept examples.
- **What it shows:** `FlowTestStepV1.issue` grows from `{ title, description }` to:

```ts
{ title, description, team: string, project: string | null, state: string | null,
  priority: { value: LinearPriority; rule: number | null } | null,   // which rule set it, or null for otherwise
  labels: readonly string[], assignee: string | null, due: string | null }   // due as YYYY-MM-DD
```

- **B3:** `b3-contract.ts`'s `assertFlowTestResult` today wants exactly `{ title, description }`; E6 grows it with
  these keys (builder check 2).
- The description is shown exactly as Linear would receive it, as plain text. It is never rendered as Markdown.
- An example the trigger wouldn't take says "This one wouldn't start it" instead.

## 10. CLI–MCP parity

| Row | Change |
|---|---|
| `events-daemon.integration.show-linear-connection` | Reason gains statuses, projects and members, still person-only, `mcp: null`. The SKILL.md line quoting it changes in the same commit. |
| `events-daemon.integration.show-linear-team` (new) | `integration show`, argv `linear --connection lnc_AAAAAAAAAAAAAAAA --team ACME`, `mcp: null`, `exception`, operation `integrationShow`, `expect: { "options.team": "ACME" }`. Its reason is quoted word for word under "Human-only boundaries" in `skills/agentcomms-events/SKILL.md`, and it gets a line in `test/capability-audit.test.ts`'s inventory. |

- No new MCP tool, so `DESCRIBE_TOOL_ALLOW_LIST` and the gateway are unchanged.
- `pnpm verify:parity --strict` stays green.
- `pnpm verify:skills` stays at its 15 known issues.

## 11. Untrusted text

Everything Linear's admins name (teams, projects, states, labels, people) passes through these:
- `shown()` at the read;
- the untrusted envelope in Describe's prompt, the only model it reaches;
- `UntrustedText` on screen.

Other Linear names:
- **Team step's judge:** reads only the person's `about`.
- **Run outputs and events:** carry `teamKey`, never a name.
- **Thread record (§7):** holds ids and Linear's identifier and URL, never a title or a sender's word.

The `about` words and a priority rule's operand are the person's own, bound into the approved document.

## 12. The screen (the board's states)

The board is normative for words and order: `?state=`
`ask`, `connect`, `reading`, `teams`, `another`, `team`, `issue`, `later`, `change`, `refused`, `twice`, `cancelled`,
`unread`, `stale`.

- **Stale values.** Opening a Linear step's settings reads that team's lists (§4.1). A state, label, project or
  assignee no longer there is marked on its field ("Gone from ACME") and on the step's box. The toolbar shows "⚠ n to
  fix". Activation stays the gate (§8.3).
- **Palette:** under Linear, "Which team?" and "Find the thread's issue" join the existing four.
- **Screen text:** follows the owner's rules.
  - Meanings go behind ⓘ.
  - A working button spins.
  - No coloured left edge.
  - "session", not "window".

## 13. Decided, and open

**My calls (marked so the owner can check them):**
- C1. Approach B: the app reads Linear and hands Describe what was ticked, in the answers turn, rather than tools (§3).
- C2. `team` is a new kind with per-team outcomes, rather than route stretched or a chain of `if` steps.
- C3. The thread's issue is kept 90 days, keyed by a keyed hash of the conversation, findable by any workflow of the
  same workspace through the same connection and team.
- C4. Issues are recorded only for workflows with a flow. Describe writes Linear workflows as flows.
- C5. The title stays a template from the message. An AI-written title is a later release.
- C6. Priority rules read kept fields only, at most 4. Due is relative days only.

**The coordinator's decisions on the second builder check** (2026-11-22, marked "builder check 2" above), in short:
1. The Linear workspace's id travels beside its name.
2. A team's outcome is written on its line, in the arrows' pattern.
3. No team in the names: teams reach Describe only as ticked.
4. Priority, due and the conversation hash are computed at prepare, into the sealed record; only a create writes the
   thread row.
5. `find-issue`'s `issue` output is the create's object, and `checkDeliver` accepts it.
6. No Linear name reaches a model but Describe: the judge reads `about`, outputs carry `teamKey`.
7. `pick` is required and nullable; the versions move as "next".
8. The read rides in the answers turn.
9. Teams are read when ticked, within smaller bounds.
10. The assignee carries an approved name, and the review keeps its form.
11. The approval lines, judge binding, `copy-draft`, wall references and `uses()` cover the new kinds.
12. Task 0 keeps every track's tsc green.

**The owner's answer** (2026-11-22, asked by the coordinator):
- Q1. A second key for a Linear workspace already connected on this Mac **stays refused** for now, pointing to
  **Replace its key…** (§4.3).

**Later:**
- an AI-written title;
- priority from a judge's answer;
- finding an issue across connections.
