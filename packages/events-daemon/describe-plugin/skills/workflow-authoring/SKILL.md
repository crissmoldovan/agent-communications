---
name: workflow-authoring
description: "Write an Agent Comms workflow as text the person reads and approves: the grammar, the thirteen step kinds and their outcomes, naming a trigger's account and conversation by the ids you looked up, and Describe it's answer. Symptoms: 'draft a workflow that…', 'when a client writes in Slack, find their project', 'change the draft so it also tells me', a repair asking you to fix the parser's problems. Not for finding the ids — workflow-discovery does that."
license: MIT
metadata:
  group: describe
  lifecycle: release
---

# Writing the workflow

You write one workflow, as text, in the grammar below. The person reads it on a canvas and in an approval before it
ever runs, and it runs only once they approve it: your draft decides nothing on its own. What it must do is say
exactly what they asked, in words this release's parser reads, naming only things that exist.

**No step sends a message (W16).** A workflow watches messages and hands them on — to a session, a queue, a Linear
issue, a notification to the person — but nothing in it writes to Slack, sends mail, replies or reacts. If the person
asks for a step that answers someone, say in `say` that a workflow cannot, and offer what it can: tell them, or hand
the message to a session that drafts a reply for them to send.

## The answer

Every turn ends with one JSON object and nothing else after it — your words before it are shown to the person:

- `v`: 2. `text`: the whole workflow text, every time, not a change to it.
- `notes`: for each step, the person's own words it comes from, copied character for character; none for a step that
  comes from none of their words.
- `say`: one to three short sentences of plain text, no markdown or links: what you changed, and what you could not do.
- `questions`: at most 5, only for what you could not look up — see workflow-discovery. Each has an `id`, the `step`
  it is about or null, the `question`, `why` you cannot know it, and up to 4 `choices`, each a `label` and a `detail`.
  A question about what should happen to one message carries that message as its `case`. Each has a `pick`:
  `"linear-teams"` on the one question asking which Linear teams to use (choices empty: the app lists them), else null.
- `highlight`: the ids of the steps your `say` is about, at most 6.
- `cases`: up to 8 test cases for the draft — see workflow-test-cases.

When you are told the draft has problems, they are the parser's and the checker's own words, each with its line or
step. Fix exactly those and keep everything else, ids included; answer with the whole object again.

## Steps, and the outcomes their arrows name

A step's arrows may name only its own kind's outcomes. `matched → …` on a condition is a parse error: a condition says
`yes` or `no`.

| Step | Written as | Outcomes |
|---|---|---|
| condition | `if <condition>` | `yes`, `no` |
| judge | `ask <judge id>, version <n>` | `yes`, `no`, `unsure` |
| route | `choose a project among <name> and <name>` | `chosen`, `none`, `unsure` |
| team | `choose a Linear team among <key> and <key>` | each team's own outcome (`acme`, `cli`), `none`, `unsure` |
| find-session | `find a session <place>` | `idle`, `busy`, `none`, `watched` |
| find-issue | `find the issue made for this conversation in team <key>` | `found`, `none` |
| start-session | `start a session <place>` | `started`, `refused` |
| worktree | `make a worktree of <route step>'s project` | `made`, `refused` |
| deliver | a target, or `deliver <target id>, version <n>` | `done`, `left-in-queue`, `failed` |
| wait | `wait for <step>'s turn to end` · `… session to be free` · `wait for <duration>` | `completed`, `failed`, `stopped`, `done`, `needs-the-person`, `not-mine`, `blocked`, `free`, `elapsed`, `timed-out` |
| notify | `tell me "<text>"` | `sent` |
| split | `split into <step> and <step>` | none: each branch runs |
| raise | `raise <name>` | `raised` |

`otherwise → <step>` catches every outcome an arrow does not name; a step that writes no `otherwise` goes on to the
next step written. A later message starts a new run: a wait never wakes on someone's reply.

## Naming what it watches, by id

- **The account** is written by its id, from "Names you may use" — never its display name, never one you invented.
- **A Slack trigger** names its conversations: `in conversation <id>`, the channel's id as `slack_channels` gives it
  (`C…` for a channel, `D…` for a direct message, `G…` for a group). Never `#name`, and never ask the person for it.
- **A Gmail trigger** names its labels: `in the inbox`, `in any label`, or `in label <id>`, the id as
  `gmail_labels_list` gives it, not the name Gmail shows.
- **A person** is matched by what does not change: a Slack user id (`U…`) from `slack_people`, an address from
  `gmail_contacts_search` that the person confirmed. A display name is anyone's to change.
- **Judges, targets, lanes and projects** come from the names you were given, by id and version. A missing one is a
  question, never a guess.

## Before you answer

- Every step is said in words: a `raw` line is refused.
- Every id you wrote is one you were given or looked up in this conversation.
- Each arrow names an outcome of its own step's kind.
- `events_rule_check` reads your draft as the event service will, when you want to be sure; `events_rule_test` walks
  it with a catalogue example. Both change nothing.

<!-- The workflow text: GRAMMAR.md's words, as Describe it's brief gives them. Do not edit by hand. -->
## Lines and words

- **Lines.** A section starts at the left margin. Its lines are indented under it by **two spaces** per level; tabs,
  odd indents and a jump of two levels are refused. Blank lines and trailing spaces are ignored, and any line ending
  works.
- **Words** are made of letters, digits and `_ . / @ : + ~ -`. Keywords are case-sensitive.
- **Names** — accounts, ids, lanes, labels, hosts, URLs — are bare words, or quoted text when they have other
  characters. A name is also quoted when it is `and`, `version`, `port`, `URL` or `secret`, the words a name can end at.
- **Quoted text** is a JSON string, with JSON's escapes, so any text round-trips: `"say \"hi\"\nthanks"`.
- **Values** in conditions are JSON scalars: quoted text, a number, `true`, `false` or `null`.
- **Fields** are dotted names, `from.address` for `/from/address`, when every token is letters, digits and `_`.
  Otherwise, or when the name is `not`, `raw`, `any`, `all`, `nothing` or `for`, a field is its JSON Pointer, bare
  (`/a-b/c`) or quoted (`"/with space"`, `""` for the whole event).
- **Durations** are a whole number and a unit: `7 days`, `1 hour`, `30 minutes`, `5 seconds`, `500 milliseconds`.
  The printer uses the largest unit that divides exactly.
- **Lists** of names are joined by `and`: `cue/gmail and rgc/gmail`. Clauses on a line are joined by commas.

## Sections

Each section is given once, in any order; `subscriber` and `raw` may repeat. A workflow has a `then` section or a
`flow` section, never both. The printer writes them in the order below.

### `workflow` — `ruleId`, `version`

```
workflow <id>, version <n>
```

`rule <id>, version <n>`, the word before 0.36, still parses to the same document; the printer writes `workflow`.

### `when` — `source`, `event`

```
when <event> in <account> [and <account>…][, <option>…]
```

The event, by its catalogue phrase at version 1, or by its type and version:

| Phrase | Event type |
|---|---|
| `a new message arrives` | `gmail.message.received` |
| `a message is sent` | `gmail.message.sent` |
| `a message is labelled` | `gmail.message.labelled` |
| `a Slack message is posted` | `slack.message.posted` |
| `a Resend email arrives` | `resend.email.received` |
| `a Resend email changes status` | `resend.email.status_changed` |
| `a WhatsApp message arrives` | `whatsapp.message.received` |
| `event "<type>" version <n>` | any other, or another version |

The channel is the event type's first part, and the source's `channel` and `options.channel` are it. The options, by
channel (one is required, except Gmail's spam and trash, which is `false` when not said):

| Channel | Options | Document |
|---|---|---|
| Gmail | `in the inbox` · `in any label` · `in label <id>` · `in labels <id> and <id>` | `labels`: `inbox`, `any`, or the ids |
| Gmail | `including spam and trash` | `includeSpamTrash: true` |
| Slack | `in conversation <id>` · `in conversations <id> and <id>` | `conversations` |
| Resend | `kind <kind>` · `kinds received and status` | `kinds` |
| WhatsApp | `in all allowed chats` · `in chat <id>` · `in chats <id> and <id>` | `chats`: `all-allowed`, or the ids |

### `match` — `condition`

```
match <condition>
match any|all
  <condition>
  …
```

A condition is one line; `any` and `all` take their members from the lines indented under them, and `not` goes before
any condition, `not any` included.

| Text | Condition |
|---|---|
| `<field> exists` | `exists` |
| `<field> is <value>` | `equals` |
| `<field> is not <value>` | `notEquals` |
| `<field> contains <value>` (also `mentions`) | `contains` |
| `<field> starts with "<text>"` · `<field> ends with "<text>"` | `startsWith` · `endsWith` |
| `<field> is one of <value>, <value>…` | `in` |
| `<field> is more than` · `is at least` · `is less than` · `is at most <number or text>` | `gt` · `gte` · `lt` · `lte` |
| `<field> has domain "<domain>"` [`or a subdomain`] | `domainIs`, `includeSubdomains` |
| `not <condition>` | `not` |
| `any` · `all`, members indented | `any` · `all` |
| `raw <JSON>` | the condition as given |

`, matching case` after `is`, `is not`, `contains`, `starts with` and `ends with` sets `caseSensitive: true`; without it
the parser writes `caseSensitive: false`.

### `ask` — `agentic`

```
ask <judge id>, version <n>[, via <provider>]
  question "<text>"
  looking at <field>, <field>…        (or: looking at nothing)
  yes at <number>[, if unsure drop|hold]
  at most <n> calls an hour, <n> input tokens in 30 days, <n> at a time
  each call up to <n> tokens in and <n> tokens out
  judge [<kind>][, model <name>]
    endpoint <URL>
    approved addresses <address> and <address>
    prompt template <name>
    protocol <name>
    score at <field>
```

`if unsure drop` is `onUncertain: "no-match"`, and `if unsure hold` is `"hold"`; `if unsure …` may also stand alone.
The judge's document is embedded in the workflow, so every field of it is written. Each line is optional and sets only its
own fields: the prototype's short `ask` parses, and the event service refuses what it leaves out.

The app fills a short `ask`'s judge document and limits from the judge's stored version, by its id; the parser does not.

### `then` — `targets`

```
then
  <target>
    <its options>
  …
```

At least one target, in order. Blank lines between them are ignored.

| Text | Target |
|---|---|
| `dry run <id>, version <n>[, keep <duration>]` | `dry-run`, `retentionMs` |
| `queue <id>, version <n>[, in lane <name>][, keep <duration>][, show <what>]` | `queue`, `lane`, `retentionMs`, `show` (`summary` when not said) |
| `webhook <id>, version <n>[, plain\|enveloped][, retrying up to <n> times]` | `webhook`, `representation`, `retryLimit` |
| `stream <id>, version <n>[, to subscriber <id> version <n>][, plain\|enveloped]` | `sse`, `subscriberId`, `subscriberVersion` |
| `session <id>, version <n>, working in <folder>\|in lane <name>[, with <provider>]` | `session`, `find`, `provider` (see [The session target](#the-session-target)) |
| `linear issue <id>, version <n>[, in team <key>][, label <name>\|labels <name> and <name>…][, assigned to me\|nobody\|user <id>\|"<name>", id <id>]` | `linear`, `team.key`, `labels[].name`, `assignee` |
| `raw <JSON>` | the target as given |

A webhook's indented lines: `to <URL>` (a plain URL), `to secret <scheme> URL on <host> port <n>, fingerprint <sha-256>`
(a secret URL's public part), `approved addresses <address> and <address>`, and `signed <name>` and `ordering <name>`,
written only when they are not `standard-webhooks` and `strict`, which the parser fills.

A Linear issue (design §3.4) names its team by key, its labels by name and who it is assigned to on its line, and gives
below it the connection it goes through, the ids Linear knows them by, the project, the state it starts in, its
priority and due date, and its title and description:

```
  linear issue billing-issues, version 2, in team CUE, labels Billing and Urgent, assigned to "Sam", id 4d3c2b1a-0f9e-4d8c-8b7a-6a5f4e3d2c1b
    connection lnc_acmeACMEacmeACME, in Linear workspace 8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21
    team id 0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11
    label ids 3e1f8a52-7c1d-4a8e-9f00-2b6c1d4e5f60 and 1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d
    project Billing, id 5d2c7e1a-3b4f-4c5d-9e6f-7a8b9c0d1e2f
    state Triage, a triage state
    state id 7e3a9b4c-5d6e-4f7a-9b8c-9c0d1e2f3a4b
    priority urgent if fields.subject contains "overdue", otherwise medium
    due 2 days after it's made
    title "Invoice from {{from.address}}"
    description "Check it against Stripe.\n\n{{subject}}"
```

- `connection <id>, in Linear workspace <id>` is `connection: { "id": …, "organization": … }`: which of its workspace's
  Linear connections the target goes through, and the Linear workspace that connection sees. It says both or nothing. A
  new target can leave it out: the app and `target add` name the only connection there is, and a target with none uses
  the connection that holds its team. Keep the line of a target you change as you find it.
- `team id <id>` is `team.id`; `label id <id>` (or `label ids <id> and <id>…`) pairs each id, in order, with a name on
  the target's line, so there are as many of each.
- `title "<text>"` and `description "<text>"` are the templates `{ "text": … }`: quoted text, whose `{{field}}` slots
  name the workflow's mapped fields (the event service checks them when the workflow is activated). A model-written part
  (`title written by …`) is refused for now: it arrives with the session target's context.
- `assigned to me` is `"me"`, `assigned to user <id>` is `{ "id": … }`, `assigned to "<name>", id <id>` is `{ "id": …,
  "name": … }` (the name the person approved, shown, never sent), and `assigned to nobody`, or nothing, is `null`. No
  labels is `[]`. The parser fills both, and the printer leaves out each only when the document holds exactly that.
- `project <name>, id <id>` is `project: { "name": …, "id": … }`. `state <name>, a <kind> state` and `state id <id>`
  are `state: { "name": …, "type": …, "id": … }`, the state the issue starts in; its kind is one of Linear's six,
  `triage`, `backlog`, `unstarted`, `started`, `completed` and `canceled`, with `an` before `unstarted`.
- `priority <word>` is `priority: { "rules": [], "otherwise": … }`; `priority <word> if <condition>[, <word> if
  <condition>…], otherwise <word>` gives rules, checked in order: the first that holds sets it. The words are Linear's:
  `none` (0), `urgent` (1), `high` (2), `medium` (3) and `low` (4). A rule's condition is one `match` line on a field
  the workflow keeps, `fields.<name>` (`if fields.subject contains "overdue"`), never the message's own (`text`).
- `due <n> days after it's made` (`1 day`) is `due: { "afterDays": … }`: due that many days after the day it is made.
- The prototype's short line, `linear issue in team CUE, label Billing, assigned to me`, with no id or version and no
  ids below it, parses too: it gives `team: { "key": "CUE" }` and `labels: [{ "name": "Billing" }]`, and the app fills
  the rest from Linear; the event service refuses what it leaves out. Such a target prints as `raw`.

### The session target

An agent session claude-stream runs (0.33.0 design §3.5–§3.6): found by its folder, or by the window bound to a lane.

```
  session <id>, version <n>, working in <folder>|in lane <name>[, with claude-code|codex]
    if none start with claude-code|codex      (or: if none leave it in the queue)
    if busy wait                              (or: if busy leave it in the queue)
    mode <mode>
    give
      fields <field>, <field>…
      text "<text>"
      written by <model> via <provider>, asking "<instruction>", from <field>, <field>…
      file <path>
      raw <JSON>
    instruction "<text>"
```

| Text | Target |
|---|---|
| `working in <folder>` · `in lane <name>` | `find: { folder }` · `find: { lane }` |
| `with claude-code` · `with codex` | `provider`: `claude` · `codex` |
| `if none start with <provider>` · `if none leave it in the queue` | `ifNone`: `start` (and `provider`) · `queue-only` |
| `if busy wait` · `if busy leave it in the queue` | `ifBusy`: `queue` · `queue-only` |
| `mode <mode>` | `mode`, the relay's `requestedMode` |
| `give`, its parts indented | `context`, in order: `{ fields }`, `{ text }`, `{ generate: { model, provider, instruction, from } }`, `{ file }`, or a part as given |
| `instruction "<text>"` | `instruction`, the prompt's last words |

The provider is said once: in `if none start with`, or with `, with` on the first line. A lane's session is its bound
window's, so the printer writes `if none` for a lane only when it is not `leave it in the queue`. The parser fills
`ifNone: "queue-only"`, `ifBusy: "queue"`, `mode: "manual"` and `context: []` when the text says nothing of them, and
the printer leaves out exactly those (`if busy` is always written, as the prototype draws it). A part the readable
form has no words for is `raw <JSON>` in its place; a target it cannot say at all is `raw` whole. A session target
that leaves an item in the Queue — found by a lane, or with either `leave it in the queue` — gives its workflow a queue
retention, as a queue target does (`targetQueues`, exported by this package).

### `flow` — `flow`, and `targets` (workflows design §4.4)

A workflow whose steps branch, wait, find or start a session, or raise events has a `flow` section in place of `then`
(spec §4.1). Its steps say what happens, and the targets they deliver to are written on them.

```
flow, at most 6 runs an hour
  events in acme as client-asks, run emits failed and finished
  step route: choose a project among acme-site and billing, by hints then by jev version 2 via typesafe
    looking at text
    project acme-site, in /example/home/work/acme-site
    project billing, in /example/home/work/billing
    emits matched and none
    none → tell
  step found: raise project-found
  step find: find a session in route's project, with claude-code
    idle → give
    none → tell
  step give: session client-prompt, version 2, with claude-code, to find
    give
      fields text
      from step route project
    report done and needs-the-person
    then → end
  step tell: tell me "A message for {{steps.route.project}} needs you"
```

`test/fixtures/flows/owner-example.txt` is the whole of the spec's example, and its JSON beside it.

**The flow line** says the limits that differ from the defaults (`FLOW_LIMIT_DEFAULTS`, which the parser fills):

| Text | Limit |
|---|---|
| `at most <n> runs an hour` | `runsPerHour` (10) |
| `<n> at a time` | `concurrentRuns` (2) |
| `<n> sessions an hour` | `sessionsPerHour` (2) |
| `<n> worktrees a day` | `worktreesPerDay` (5) |
| `<n> Linear writes an hour` | `linearWritesPerHour` (30) |
| `<n> events an hour` | `eventsPerHour` (120) |
| `each run up to <duration>` | `runMs` (3 days) |
| `in shadow` | `shadow: true` (§7.7) |

The limits after `at most` are joined by commas (`at most 6 runs an hour, 3 at a time`), each said once, and `1 run`,
`1 session`, `1 worktree`, `1 Linear write` and `1 event` take the singular.

**Its lines**, indented under it:

| Text | Flow |
|---|---|
| `events in <namespace> as <workflow>[, run emits <event> and <event>]` | `events` (W24): where its events are named, and the run's own it raises |
| `on raised <pattern> and <pattern>[, within <duration>]` | `on` (W34): a chained workflow; `withinMs` is 1 day when not said |
| `step <id>: <what it does>`, its lines indented under it | one step; the first written is `start` |

A pattern is bare when it is made of letters, digits, `_`, `-`, `.` and `*` (`acme.client-asks.*.failed`), and quoted
otherwise.

**Steps.** One phrase per kind of step (spec §4.4):

| Text | Step |
|---|---|
| `if <condition>` (members of `any`/`all` indented under it) | `condition`, `when` |
| `ask <judge id>, version <n>[, via <provider>]`, the `ask` section's lines under it | `judge`, `ask` |
| `choose a project among <name> and <name>[, by hints][ then by <judge> version <n>[ via <provider>]]` | `route`, `candidates`, `by`, `judge` |
| `choose a Linear team among <key> and <key>, by <judge> version <n>[ via <provider>]` | `team`, `candidates`, `judge` (see below) |
| `find a session <place>` · `find an idle session <place>` | `find-session`, `in`, `only: "idle"` |
| `find the session that took this conversation` · `find the idle session that took this conversation` | `find-session`, `in: { thread: true }` (W36) |
| `find the issue made for this conversation in team <key>[, in the last <n> days]` | `find-issue`, `in`, `withinDays` (see below) |
| `start a session <place>[, with <provider>][, mode <mode>]` | `start-session` |
| `make a worktree of <route step>'s project[, branch "<template>"][, from <branch>][, removed if clean]` | `worktree`; `base` is `default` and `cleanup` `keep` when not said |
| a target, as under `then`, `[, to <step>, <step> or <step>]` after a session, `[, on <step>]` after a Linear change | `deliver`, `target`, `to` |
| `deliver <target id>, version <n>[, to …][, on …]` | `deliver`, naming its target by id (see below) |
| `wait for <step>'s turn to end` · `wait for <step>'s session to be free` · `wait for <duration>`, `[, up to <duration>]` | `wait`, `for`, `timeoutMs` |
| `tell me "<text>"` | `notify`, `text` |
| `split into <step> and <step>` | `split`, `branches` |
| `raise <name>`, with `fields <field>, <field>` under it | `raise`, `name`, `fields` |
| `raw <JSON>` | the step as given |

A `<place>` is `in <route step>'s project`, `in <worktree step>`, `working in <folder>` or `in lane <name>`; a find's or a
start's provider is `, with claude-code` or `, with codex`. A route's lines: `looking at <field>, <field>` (its
`inputs`; `looking at nothing` for none), `project <name>[, id <project id>][, in <folder> and <folder>][, worktrees in
<folder>]` for each project named on its line whose id is not its name, or which has folders or a worktree folder,
and `asking`, with the judge's `ask` lines under it. A delivery's `report <word> and <word>` asks its session to
report (§6.4), and a session's `give` may name a closed output of an earlier step: `from step <step> <output>`, which
is `{ "step": …, "field": … }`.

An `if` step reads what the run holds, never the message itself: a field the `keep` line keeps, as `fields.<name>`
(`if fields.subject contains "invoice"`); an earlier step's closed output, as `steps.<step>.<output>`; or, in a chained
workflow, the raised event's `trigger.<name>`. A message's own fields (`text`, `from.address`) are `match`'s, read
before a run starts: to branch on one in a flow, keep it, and name it `fields.<name>`.

A session target on a step that says no folder or lane is the session the flow chose (`find: { "flow": true }`, W5),
and there `if busy wait` is filled and not written. A Linear change target (§4.2) is written as a Linear issue is:

```
  step note: linear change client-done, version 1, in team ACME, on issue
    connection lnc_acmeACMEacmeACME, in Linear workspace 8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21
    team id 0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11
    comment "{{steps.wait.summary}}"
    state Done, a completed state
    state id 5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f
    add label Shipped
    add label id 1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d
```

with `remove label …` and `remove label id …` for the labels it removes, `priority <word>` for the priority it sets, and
`, assigned to me|nobody|user <id>|"<name>", id <id>` on its line. Its `connection` line is the one the create step it
names has. Its `on <step>` names a Linear issue step of the same run, or a find of the issue (below).

**Which team?** chooses one of 2 to 8 Linear teams for the message, by its judge, asked about each team's words; each
team is an outcome of its own, with its own arrow, most often to the Linear issue step for that team:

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

Its lines are `looking at` (as a route's), one `team` line for each key on its line, in that order, its connection
under it, and `asking` with its judge's lines. `team <key> as <outcome>, id <team id>, "<what the team is for>"` is a
candidate `{ outcome, team: { id, key }, about, connection }`; the quoted words are the person's own, the only thing the
judge is asked about. The outcome is the key lowercased, `_` as `-`, `t-` before a leading digit, and `-2`, `-3` when
the step has it already (`ACME` from two connections: `acme`, `acme-2`); never `none`, `unsure`, `otherwise` or `end`.
Its arrows are its teams' outcomes, then `none` (no team fits) and `unsure`.

**Find the thread's issue** finds the issue an earlier run made for this message's conversation, in one team of one
connection, within the days it says (90 when not said, at most 90): `in: { connection, team }` and `withinDays`. Its
arrows are `found` and `none`, and a Linear change `on` it changes the issue it found:

```
  step find: find the issue made for this conversation in team ACME, in the last 30 days
    connection lnc_acmeACMEacmeACME, in Linear workspace 8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21
    team id 0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11
    found → close
  step close: linear change client-done, version 1, in team ACME, on find
```

**Each step's own lines**, after its kind's:

| Text | Step |
|---|---|
| `label "<text>"` | `label` |
| `emits <event> and <event>` | `emit` (W23) |
| `<outcome> → <step or end>` | an arrow in `next`; `->` may be typed for `→` |
| `otherwise → <step or end>` · `then → <step or end>` | `next.otherwise` |
| `otherwise stop` · `then stop` | no `otherwise` |

**Arrows by default.** A step that writes no `otherwise` of its own goes on to the next step written:
`{ "otherwise": "<that step>" }`, whether or not it writes other arrows. The last step written, and a step that writes
`then stop`, have no `otherwise`. So a straight line needs no arrows, and the printer leaves out exactly the `otherwise`
the parser fills. It writes `then` when the step has no other arrow and `otherwise` when it has, and the arrows in each
kind's outcome order (`STEP_OUTCOMES`). Steps are written in `stepOrder`: from `start`, depth first, a step that several
arrows reach once every step before it is. Nothing is read from a canvas position.

**Targets.** The targets a flow's steps write in full are the workflow's `targets`, in the order written, each once by
id and version; a target written on two steps is written the same way on both. When the steps cannot write the
targets — a target they do not deliver to, or one the words cannot say on a step — every deliver step names its target
by id (`deliver <id>, version <n>`) and `raw /targets = …` gives them; one step written in full and another by id is
refused. A step the words cannot say is `step <id>: raw <JSON>`, which keeps its arrows as they are; a flow they cannot
say at all is `raw /flow = …`, with its targets under `then`.

### `keep` — `mapping`

```
keep <item>, <item>…
keep nothing
```

| Item | Mapping |
|---|---|
| `from.address` | `{ "from": { "address": { "$path": "/from/address" } } }`: kept where it is |
| `from.address as sender` | `{ "sender": { "$path": "/from/address" } }`: kept under another name |
| `… if missing null` | `"missing": "null"` (or `omit`, `reject`) |
| `kind = "invoice"` | `{ "kind": "invoice" }`: a fixed value, as JSON |

A name after `as` or before `=` is keys joined by dots, each letters, digits, `_` and `-`, or quoted.
A mapping that is not an object of fields — a bare reference, a constant — is written with `raw`.

### `at most` — `deliveryRateCap`

```
at most <n> an hour
```

<!-- End of the workflow text. -->
