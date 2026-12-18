# Describe it as a conversation, test cases, real examples, a simpler version, and one layout (0.37, test round 3)

The owner tried 0.37's second test build on 2026-10-29. This document answers their third round of feedback and the
three things they added after seeing the prototype (the Design canvas "Agent Comms 0.37 — Describe it as a
conversation, and one app layout", boards 1–7). It folds into 0.37.0, which is not released. The hard rule holds: the
owner tries a working test build before any release step starts.

The 0.36.0 workflows design (`2026-10-27-workflows-design.md`) stays normative for everything this does not change,
in particular W16 (nothing in a workflow sends a message), W21 (Describe it drafts; it never writes, prepares or
approves) and §10.4 (untrusted content). Every call below is the lead's unless marked as the owner's.

## 0. The owner's words

**Round 3, on Describe it (2026-10-29):**
- "When I'm describing what I want to achieve … it shows a spinner, and that's it. After a while, I'm hit with a wall
  of questions, but the layout of those questions is very weird … it's unclear what … the zip check, zip wait, zip ask,
  password check … are."
- "This would work better if this would be almost like an agent chat window where we could see all the things that
  the agent is doing in the session. When the questions show up, we should have a proper question-answering session."
- "There was an error at the end of the process where the agent didn't reply within 120 seconds, which is wrong …
  I know we have means to observe those sessions locally."
- "A split panel in the canvas. On the left side, current state. On the right side, the thing that is being built …
  As the user progresses and answers questions, they get filled up."
- "He should be able to click on elements and be able to direct the agent about them … the agent should be able to
  highlight those for the user, so it can be asked the question: 'Okay, in this scenario, with this step, what would
  the thing do?'"

**Round 2, on the app (2026-10-29):** "Your agents page is centred and has a max width. Activity is full width … the
events page and workflow seem to be tabs on a page, which don't make sense … most of the pages report that the local
service is not running."

**After the prototype (2026-10-29):** "Right now, nothing specific. I think you can crack on and build." Then:
- "A test mode where we're synthesising a message coming in, and then we see this thing being applied … a workload
  test bench where we can create multiple inputs that are covering specific scenarios."
- "Background research … tell the agent to look through similar things that may have come through in messages in
  Slack, email … ask the user, 'Is this a good example for one of those requests?' If yes, then we can use that as
  synthetic test data that is grounded in reality."
- "An optimizer or an improver … in case the user does something which doesn't make sense or could be simplified,
  this could offer a simplified version that still maintains the functionality."

**How the parts fit:** Describe it builds a draft and, as it asks, the test cases that pin what the person meant. Real
examples add cases grounded in the person's own messages. The test cases prove a draft does what was meant, and a
simpler version is offered only when every case still gives the same result.

**A correction to the prototype:** boards 1, 3 and 5 drew steps that ask David for a zip. No workflow step sends a
message (W16), and a later message starts a new run rather than waking a wait. The real steps are the eleven kinds of
`packages/events/src/flow/types.ts`; the examples below use them.

## 1. Describe it as a conversation

### 1.1 What the person sees

- **The right panel is a conversation**, top to bottom:
  - the person's own messages, right-aligned;
  - **what the agent is doing**, as lines that appear while it works: "Read your description", "Looked at your
    accounts and projects (names only)", "Writing the draft · 1,240 characters", "Checking the draft", "Fixed 2
    problems it made", "Asking you 3 things". The line under way has a moving mark and its elapsed time;
  - the agent's own short replies (`say`, §1.5), as plain text;
  - **one question at a time** (§1.6);
  - a composer at the foot: "Tell it what to change…", with a "Talking about: <step>" chip when a step is picked
    (§1.7), and **Stop** in the panel's header while a turn runs.
- **No spinner with a time limit.** Nothing says "up to two minutes".
- **The canvas splits in two** while Describe it is on:
  - **Now**, on the left: the saved version, read-only, at its own zoom. For a new workflow: "Nothing saved yet."
  - **Draft**, on the right: the draft as it is built, editable as in the designer.
  - The palette folds away to make room, and comes back when Describe it closes. A "Hide Now" control gives the draft
    the whole canvas.
- **Marks on the draft**, each said in words in its corner as well as by its outline (never colour alone):
  - **new** and **changed** against Now, by step id and the step's canonical JSON;
  - **still being decided**: a step an open question is about, dashed;
  - **asked about**: the step the current question names, highlighted;
  - **the agent is showing this**: the steps the agent's last reply names in `highlight` (§1.5).
- **Steps carry plain words.** Every step box shows a sentence for what it does, and its id small beneath. The
  sentence comes from one renderer, `describeStep` (§1.9), so the canvas, the questions and the test results use the
  same words for a step.

### 1.2 A conversation is a Claude session

With the person's Claude subscription (`claude-cli`, the default when `claude` is found):
- **The first turn starts a session** with `--session-id <uuid>`, a new v4 UUID the CLI makes. **Each later turn
  resumes it** with `--resume <uuid>`: an answer, a message, a repair (§1.4). The model keeps the conversation, so a turn
  sends only what is new: the answer or message, and the current draft only when the person changed it since the
  agent's last draft (redacted as §16 of the 0.36 design says).
- **The session is kept, so it can be looked at.** `--no-session-persistence` goes. The CLI runs `claude` in one
  owner-only folder, `<agentcomms state>/describe/` (`0700`, empty, made on first use), so Claude files the sessions
  under one project and `claude --resume <uuid>` in that folder opens one. The panel's menu has **Open in Claude**,
  which copies `cd '<folder>' && claude --resume '<uuid>' --safe-mode --tools '' --strict-mcp-config --mcp-config
  '{"mcpServers":{}}'` for the person's terminal — the session opened as its turns ran, with no tools, no MCP server
  and none of their settings, since it holds other people's words (security review M2) — says under it that it opens
  the conversation to read, with no tools, and shows the session id. The id is taken only as a UUID; for any other,
  no command is offered (L7).
- **Every other flag stays:** `-p`, `--safe-mode`, `--tools ""`, `--strict-mcp-config --mcp-config
  {"mcpServers":{}}`, `--permission-prompts none`, `--system-prompt`, `execFile` with no shell, the allowed environment.
  New: `--output-format stream-json --verbose --include-partial-messages`. The flags stay pinned in
  `domain/claude-cli.ts` and checked against `claude --help` by its test.
- **The 256 KiB cap** applies to the final answer's text, not to the stream.

With a key (OpenRouter or Anthropic), turns stay stateless, as today: each turn sends the words, the answers so far
and the draft. The progress lines are the CLI's own stages; no token stream (lead's call: the provider transports are
pinned and bounded, and a stream would mean a second transport for little gain).

### 1.3 No 120-second wall

- **A turn ends** when the answer is complete, when the person presses **Stop**, or after **120 seconds with nothing
  from Claude** (no stream event of any kind). The idle limit is the old deadline's number, measured from the last
  thing Claude said rather than from the start.
- **A turn has an outer bound of 15 minutes**, so a stream that trickles forever still ends.
- **Stop** ends the CLI, which ends `claude` (its process group on macOS and Linux, the job on Windows). The draft and
  conversation so far stay; the next message resumes the session.
- **The words when it ends early:** "Claude stopped answering for 2 minutes. Your conversation is kept: send a
  message to carry on." / "Stopped. Send a message to carry on." Never "did not answer within 120 seconds".
- **Key providers** keep Analyse's 60-second bound per call (`analyse-model.ts` 58–64), shown as a stage line that
  says it is waiting on OpenRouter or Anthropic.

### 1.4 It fixes its own mistakes

- After each answer the CLI asks the event service to read and check it (`workflow-describe`, as today): the parse
  (`parseRuleText`) and `checkRuleDocument`.
- **When the draft has parse errors or check problems,** the CLI sends a repair turn on the same session: the problems
  as the parser and checker word them, each with its line, and "Fix only these; keep everything else." At most **two
  repair turns** per person's turn. A key provider gets the same, statelessly.
- **The panel says so:** "Fixed 2 problems it made". If problems remain after two repairs, they are listed under the
  draft as today, and the agent's reply says which it could not fix.
- The outcome example from the owner's run — `matched` on a condition, which has only `yes` and `no` — is the parser's
  "is not an outcome of" error (`events/src/rule-text/flow-parse.ts` 364–372), so the first repair turn fixes it.

### 1.5 What the model answers (describe answer v2)

The answer schema (`DESCRIBE_ANSWER_SCHEMA`, `describe-brief.ts`) becomes version 2:

```ts
interface DescribeAnswerV2 {
  readonly v: 2;
  readonly text: string;                          // the draft, as today
  readonly notes: readonly { step: string; words: string }[];   // as today
  readonly say: string;                           // ≤ 600 chars: a short reply to the person, plain text
  readonly questions: readonly DescribeQuestionV2[];             // ≤ 5, asked one at a time
  readonly highlight: readonly string[];          // ≤ 6 step ids the reply is about
}
interface DescribeQuestionV2 {
  readonly id: string;                            // ^[a-z][a-z0-9-]{0,31}$, unique in the answer
  readonly step: string | null;                   // the step it is about, or null for the whole workflow
  readonly question: string;                      // ≤ 300 chars
  readonly why: string;                           // ≤ 200 chars: why it can't know this
  readonly choices: readonly { label: string; detail: string }[];  // 0–4; label ≤ 80, detail ≤ 120
  readonly case: DescribeCaseV1 | null;           // a scenario to decide (§1.8), or null
}
```

- Every string the model writes is **outside text** (§10.4 of the 0.36 design): shown as plain text, never as
  markdown, links or HTML, and never passed on as anything else. A step id that isn't in the draft is dropped from
  `highlight` and `step`.
- The person's typed answers count as their own words, as today; a picked choice does not.

### 1.6 A question, one at a time

As board 2 draws it, modelled on Claude Code's question card:
- **chips across the top**, one per question, marked answered, current or still to come; pressing one goes to it;
- **the card:** "Question 2 of 4 · about <the step's sentence>", the question, its `why`, then the choices as
  radio buttons, each its label and its detail and a number key, then **Something else** (a text field), then **Back**,
  **Skip — let it choose**, and **Next**;
- keys 1–4 pick, Enter goes on, and focus stays on the card;
- **after the last, a review:** each question with its answer and **Change**, then **Send answers**. One turn carries
  all the answers.
- **Answers fill the draft** when the agent's next draft arrives; the steps they touched lose their dashed mark.
- The old textarea for "something else" under every question goes.

### 1.7 Talking about one step

- **Pressing a step on the Draft** (or pressing Enter on it with the keyboard) makes it the topic: the composer shows
  "Talking about: <the step's sentence> ×", and the next message carries `about: <step id>`. The model is told which
  step the person means, by id and sentence.
- **Pressing the agent's `highlight` steps' names** in its reply selects them on the canvas.
- Selecting a step for its properties (the designer's own selection) and making it the topic are one action while
  Describe it is open: the properties panel is replaced by the conversation, and the topic chip is the selection.

### 1.8 Playing a case out

- A question's `case` is a scenario the agent wants decided:

```ts
interface DescribeCaseV1 {
  readonly name: string;                          // ≤ 80 chars, e.g. "Client writes while the agent is busy"
  readonly message: CaseMessageV1;                // §2.1
  readonly answers: Readonly<Record<string, string>>;   // step id → outcome word, for steps that look outside (§2.3)
}
```

- **The app runs the case on the draft** (§2.3) as soon as the question shows, and lights its path on the canvas with
  numbered marks ①②③ and a strip above the draft: "Playing out a case: <name>". The question asks what should happen;
  its choices are outcomes for the step it is about, in words.
- **The person's answer becomes a test case** (§2), with the expected end the answer implies, after a one-line offer
  under the answer: "Keep this as a test case" (ticked by default). A case kept this way is marked "from the
  conversation".

### 1.9 Plain words for a step: `describeStep`

- **`describeStep(rule, stepId, labels?) → RulePart[]`** in `packages/events/src/rules/describe-flow.ts`, beside
  `describeFlow`, reusing its clause helpers. One sentence per step, by kind:
  - condition: the condition in words, as a question ("Does the message have an attachment?");
  - judge: the judge's question, or "Ask <judge name>";
  - route: "Pick the project"; find-session: "Find my session in <place>"; start-session: "Start a session in
    <place>"; worktree: "Make a worktree of <project>"; deliver: "Hand it to <target name>"; wait: "Wait for the turn to
    end" / "… for the session to be idle" / "Wait <duration>"; notify: "Tell me: "<text>""; split: "Do these at
    once"; raise: "Raise <name>".
- The canvas, the questions, the test results and the simpler version (§4) all name steps with it.

### 1.10 What is sent, and what isn't

As §11.4 of the 0.36 design, plus:
- the step the person is talking about, by id;
- a case's message, written by the model or the person, sent back inside the untrusted envelope, marked as an example;
- **real examples, only the ones the person said yes to, only after the person's yes to "Let your Claude read the N
  examples you picked"** (§3.4), inside the untrusted envelope, marked as examples. Never a candidate they didn't pick.

### 1.11 How progress reaches the panel

- **The CLI:** `workflow describe --progress ndjson` writes one JSON object per line on stdout while it works, then the
  final result document as today, on one line, last:

```ts
type DescribeFrameV1 =
  | { frame: 'stage'; stage: 'reading' | 'names' | 'writing' | 'checking' | 'repairing' | 'asking' | 'waiting-provider';
      detail?: string }                           // detail: e.g. "2 problems", "OpenRouter"
  | { frame: 'writing'; chars: number }           // the answer's length so far, at most every 250 ms
  | { frame: 'thinking'; text: string }           // a thinking excerpt, ≤ 2,000 chars a frame, when Claude streams one
  | { frame: 'session'; id: string; folder: string }   // once, at the start of a claude-cli turn
  | { frame: 'result'; result: WorkflowDescribeResultV2 };   // the last line
```

  Without `--progress`, the command prints one document, as today, so every other caller is unchanged.
- **The app:** a new Tauri command, **`cli_stream`**, runs an allow-listed streaming call and forwards each line to the
  window through a `tauri::ipc::Channel`. Only `EventsWorkflowDescribe` is a streaming call in this release.
  - A line over 64 KiB, or more than 8 MiB in all, ends the call with an error.
  - **`cli_stream_cancel(id)`** ends the call: Stop.
  - Closing the window or leaving the builder cancels it.
  - The CLI's own exit code and last line decide the result, as `cli` does.
- **Thinking** shows as a collapsed "What it's thinking" line under the stage it belongs to, opened by pressing it,
  as plain text.

### 1.12 Saved nowhere else

The conversation is the Claude session (or, with a key, the panel's memory). The app saves nothing of it, except test
cases the person keeps (§1.8). Closing Describe it and opening it again on the same workflow offers "Carry on the last
conversation" while the session id is in the app's memory.

## 2. Test cases

### 2.1 A case

```ts
interface WorkflowCaseV1 {
  readonly id: string;                            // c_<16 hex>
  readonly ruleId: string;
  readonly name: string;                          // ≤ 80
  readonly message: CaseMessageV1;
  readonly answers: Readonly<Record<string, string>>;   // step id → outcome word (§2.3)
  readonly realJudges: boolean;                   // ask the judges for real when run (§2.3)
  readonly expect: CaseExpectV1;
  readonly source: { kind: 'written' } | { kind: 'conversation' }
                 | { kind: 'real'; channel: 'gmail' | 'slack'; account: string; sourceId: string; at: string };
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly last: CaseResultV1 | null;             // the last run's result, with the version it ran on
}
interface CaseMessageV1 {                         // the fields a case can set; the rest come from the catalogue example
  readonly type: string;                          // a catalogue event type of the trigger's channel, e.g. "slack.message.posted" or "gmail.message.received"
  readonly from: string;                          // a sender address, or a Slack user name
  readonly where: string | null;                  // a Slack channel name or a Gmail label; null for a DM or the inbox
  readonly subject: string | null;                // Gmail only
  readonly text: string;                          // ≤ 8,000 chars
  readonly attachments: readonly string[];        // file names only, ≤ 10
  readonly account: string | null;                // the trigger's account alias; null for its first
}
type CaseExpectV1 =
  | { kind: 'not-started' }                       // the trigger must not match
  | { kind: 'ends-at'; step: string; through: readonly string[] };   // through: steps the path must pass, in order
```

- A case's message is **the person's or the model's words, or a real message**; every field is sanitised as sender
  fields are (`sanitiseSenderFields`) when it is built into an event, and shown with the outside-text treatment.

### 2.2 Where cases live

- **Migration 35, `workflow-test-cases-v1`:** a table `workflow_test_cases` (id primary key, `rule_id` referencing the
  workflow, `name`, `message` JSON, `answers` JSON, `real_judges` integer, `expect` JSON, `source` JSON, `created_at`,
  `updated_at`, `last` JSON or null), with an index on `rule_id`. Removing a workflow removes its cases.
- **At most 200 cases per workflow**, and a message at most 8,000 characters.
- **A case from a real message keeps a copy of it** for as long as the case exists. The Test panel marks such cases
  "real message", and has **Forget real messages**, which removes every real case of the workflow.

### 2.3 Running a case

- **The run is `tryFlow` with an answer hook** (`runtime/workflow/flow-test.ts`), plus the trigger:
  1. **Build the event:** the trigger's catalogue example 0 for `message.type`, with the case's fields set, the
     account set to the trigger's account (or the alias given), and fresh ids. A type the trigger doesn't take is the
     case's error, not a failure.
  2. **The trigger:** the source (channel, account) and `matchesRuleCondition` over `evaluateRuleProjection`'s fields,
     for real. If it doesn't match, the case ends here: `started: false`. The `agentic` gate, if the workflow has one,
     answers as `answers.agentic` says (`yes` or `no`), or for real when `realJudges` is set.
  3. **The steps:**
     - **condition** steps run for real (`evaluateFlowCondition`) on the mapped fields;
     - **judge** steps answer as `answers[step]` says, or for real (`flowJudge`, charged to the workflow's budget) when
       `realJudges` is set, or `yes` when neither;
     - **route, find-session, wait, start-session, worktree, deliver** answer as `answers[step]` says, or with their
       first outcome, as Try it does today. They never run: a test has no outside effects. Route's `chosen` means its
       first candidate, as today;
     - **notify, raise** answer with their one outcome, and their line says "would".
  4. **The result:** the path, each step's outcome and "would" lines, the prompt or issue as written, and whether the
     path meets `expect`.
- **Pass and fail:** a `not-started` case passes when the trigger doesn't match. An `ends-at` case passes when the run
  ends at `step` and passes `through` in order. A failed case says the first step where the path left what was expected:
  "Expected to end at <sentence>; it ended at <sentence>. It went another way at <sentence>."
- **Nothing is sent, started or written**, beyond the case's `last` result and, with `realJudges`, the judge's own
  usage record. No outside call is made except a real judge's.
- **Run all** runs every case of the workflow on the given document (the draft, or a version), one after another.
  Real judge calls are at most 20 in one Run all; the panel asks before a Run all that would make any ("This asks the
  judges for real: up to 7 calls, charged to this workflow's budget.").

```ts
interface CaseResultV1 {
  readonly caseId: string;
  readonly ranOn: { readonly version: number | null; readonly digest: string };   // null: an unsaved draft
  readonly started: boolean;
  readonly path: readonly string[];
  readonly steps: FlowTestResultV1['steps'];
  readonly passed: boolean;
  readonly wentWrongAt: string | null;            // the step where the path left what was expected
  readonly error: string | null;                  // a case that couldn't run, in words
  readonly realJudgeCalls: number;
}
```

### 2.4 Commands

Each is the person's (a case can hold a real message), on the CLI and in the app, with no MCP tool: `status:
exception` rows in `capabilities.json`, like `workflow test-retained`.

| CLI | operation | does |
|---|---|---|
| `workflow cases list <workflow>` | `workflowCasesList` | the cases, with each one's last result |
| `workflow cases show <case>` | `workflowCaseShow` | one case |
| `workflow cases add <workflow> -` | `workflowCaseAdd` | adds a case from stdin JSON (`WorkflowCaseInputV1`: the case without ids, times, `last`) |
| `workflow cases update <case> -` | `workflowCaseUpdate` | replaces a case's fields |
| `workflow cases remove <case>` | `workflowCaseRemove` | removes one |
| `workflow cases forget-real <workflow>` | `workflowCasesForgetReal` | removes every real case |
| `workflow cases run <workflow> [--case <id>]… [--document -] [--real-judges]` | `workflowCasesRun` | runs the cases on the stdin document, or the latest version; writes each case's `last` |

Each has a control wire in `control-operation-registry.ts`, a branch in `owner.ts`, a `Call` variant in the app's
`ipc.ts` and `allowlist.rs`, and a capability row. `pnpm verify:parity` covers them as exception rows.

### 2.5 The Test panel

As board 5 draws it:
- **Test** replaces **Try it** in the toolbar. It opens the right panel on **Test cases**: the count, **Run all**, **New
  case**, **Find real examples** (§3), then the list. Each row: a pass or fail mark (✓ / ✗ and the words "passes" /
  "fails" for screen readers), the name, the message's first line, "Should end at: <sentence>" or "Should not start",
  and where it came from ("you wrote", "from the chat", "real message").
- **Pressing a case** runs it on the draft and lights its path on the canvas, as Try it does today, with numbered marks
  and each step's outcome beside it. A failed case shows the strip "Case 4 failed: Expected …; it ended at …".
- **The case's detail** under the list: its message, its answers, what it should do, **Edit case**, and **Ask Describe
  it to fix the draft**, which opens Describe it with the failed case as the topic.
- **New case** opens a form: the message's fields (from, where, subject for Gmail, text, attachment names), the
  answers for the steps that look outside (each a choice of the step's outcomes, in words, defaulting to the first),
  **Ask the judges for real**, and **What should happen**: "It shouldn't start" or "It should end at [step ▾]",
  optionally "passing [step ▾]…". It starts from the trigger's catalogue example, so a quick try is one press.
- **The toolbar shows the score** after a run: "8 of 9 cases pass", in warn when any fails, in ok when all pass.
- **The review before approval** says "9 of 9 test cases pass on this version", or "No test cases", as a line in the
  app's review panel. It is not part of the approved document.

## 3. Real examples

### 3.1 What it looks through

The person presses **Find real examples** in the Test panel. The app looks through, for the trigger's accounts only:
- **the event service's record:** the messages it saw for those accounts and still holds (`eventsMessagesList`,
  filtered by account), with each one's decisions;
- **the live mailbox or workspace, read-only:** a search through the channel's own read command — Gmail's `search` and
  Slack's `search` — over the last 90 days, with a query the app builds from the trigger: the sender, the conversation,
  attachments, and the words the person adds in the panel's search field. The model may suggest words in its `say`;
  the person types them. No model writes a query.

Each read is the person's, with their own sign-in, through the channel's existing operation and its untrusted
envelope; nothing new reaches Gmail or Slack beyond searches and reads. Nothing is sent.

### 3.2 Candidates

- Each hit is built into an event (§2.3 step 1) and run through the trigger's condition for real:
  - **"might start it":** the condition matches;
  - **"close, but wouldn't start it":** from the same accounts and ranked high by the person's words, but the condition
    doesn't match. These make good "should not start" cases.
- At most **20 candidates** a search, newest first, the ones that might start it first.

### 3.3 One at a time

As board 6 draws it: a line of what was looked through ("Looked through David's messages in your DM and #reports, last
90 days"), then one card at a time:
- the message, as outside text (sender, where, when, the text, attachment names), never rendered as HTML;
- the question: "Is this one of the messages this workflow is for?";
- **Yes, it's one of those** (a case that should start; the app runs it and asks "It ends at <sentence>. Is that
  right?" with **Yes** and **No, it should end at [step ▾]**), **No, it shouldn't start it** (a `not-started` case),
  **Skip**.
- "Added so far: 3" under the card. Leaving keeps what was added.
- The line under the panel's title, always: "These messages stay on this Mac. Your Claude reads only the ones you say
  yes to, when you let it."

### 3.4 What reaches the model

- **Nothing, unless the person lets it.** When Describe it is open, after the person adds real cases, the conversation
  offers: "Let your Claude on this Mac read the 3 examples you picked? They go marked as someone else's words. A copy
  stays in this conversation's Claude session, so Forget real messages doesn't remove it there." With a key it names
  the provider and says they go again with every later turn: "Let OpenRouter read the 3 examples you picked? They go
  marked as someone else's words, and go again with every later turn of this conversation. A copy is in each request
  sent to OpenRouter, so Forget real messages doesn't remove it there." (security review L1, L2). **Yes** sends them
  in the next turn, inside the untrusted envelope, as examples. **No** keeps them as test cases only. Another provider
  chosen after the yes (a first turn that never answered) is asked about again before anything is sent; its No takes
  them out of the conversation.
- Candidates the person skipped or never saw are never sent.

### 3.5 The commands it needs

- **`workflow examples <workflow> [--words <text>] [--since 90d] [--limit 20]`** (`workflowExamples`), the person's, CLI
  and app only (`status: exception`). The event service builds the candidates from its own record. For the live
  search, the **app** calls the channel CLIs' existing `search` commands through new allow-listed calls
  (`GmailSearch {inbox, query, limit}`, `SlackSearch {workspace, query, limit}`), and passes each hit to
  `workflow examples --classify -` on stdin, which runs the trigger and answers "might start it" or "close". Lead's
  call: the event service never talks to Gmail or Slack itself.

## 4. A simpler version

### 4.1 What it finds

**Simplify…** in the toolbar opens the right panel on "A simpler version". The proposals come from two places:
- **Rules that can't change what the workflow does** (`simplifyFlow` in `packages/events/src/flow/simplify.ts`, pure):
  - a step no path reaches;
  - a condition or judge step whose every outcome goes to the same next step (it decides nothing): it goes, and the
    arrows into it go to that step. A judge removed saves a model call each run;
  - two steps in a row with the same kind and the same fields, of a kind with no outside effect (condition, judge,
    route, find-session): the second goes;
  - a split with one branch: it becomes that branch.
- **The agent**, when the person asks in Describe it ("Can this be simpler?"): the model proposes a draft in its
  answer's `text`, with `say` saying what it changed.

### 4.2 Only when the cases still pass

- **Each proposal is run against every test case** (§2.3, with the same answers, never real judges) and on the current
  document, and is offered only when every case gives the same result on both: started or not, the same end step (by
  id, or by the step it replaced), and the same "would" lines.
- **A rule's proposal with no cases** is offered with "No test cases to check it against; this rule can't change what
  the workflow does." An **agent's proposal with no cases** isn't offered: "Add test cases first, so a simpler version
  can be checked."
- The panel, as board 7 draws it: the split canvas (Yours | Simpler) with each change numbered on both sides, a line
  per change saying why, "12 of 12 cases still pass on the simpler version", and **Keep mine**, **Use ① only** (per
  change, for rule proposals), **Use the simpler version**. Using one puts it in the draft; nothing is saved until Save.

### 4.3 The command

**`workflow simplify -`** (`workflowSimplify`): the document on stdin; it answers the rule proposals, each with its
document, steps and reason. It holds no real content, so it is on the CLI and MCP (`events_rule_simplify`). Checking
against the cases is the app's call to `workflow cases run --document -` for each proposal.

### 4.4 Analyse, a tool of its own (the owner's word, 2026-11-09)

The workflow designer replaced the rule editor, the only screen with Analyse (0.33.0), so the Workspace page's Analyse
job had nothing that used it. Asked whether Analyse should go into Simplify…, the owner answered: "Analyze should be
separate, not simplify." So **Analyse…** is a button of its own in the toolbar, right after Simplify… and in its group,
and opens the side pane on Analyse, as Simplify… opens A simpler version; beside the conversation it is a fourth choice
in the side pane's row.

- **Nothing runs on its own.** A model call sends the workflow's text to an AI account, so the pane opens on a start:
  one line saying what is sent, in the event service's words (`ANALYSE_SENT`: the workflow's own text and content-free
  counts of its last 30 days, never a message), and where it would run (this workspace's choice for Analyse, WS28, when
  it has one), then **Analyse**. An edit to the workflow runs nothing; **Analyse again** and Run on are presses too.
- **Each press is one `workflow analyse`**, as the rule editor's: the document goes as a draft whenever it is not
  exactly the version the event service would read (a workflow never saved always is), under the workflow's own name,
  and a draft with no accounts names its workspace (WS13).
- **The rule editor's Analyse, in the pane's width:** how it was made, Run on when two providers have a key, the links
  to AI accounts for no key or none enabled, and each suggestion's before, after and why with Apply or Skip. The card
  and how it was made are one module the two screens share. What a model or a sender wrote is outside text.
- **Apply N suggestions** puts the ones kept into the draft through the editor's one undo stack, so Undo takes them out
  again, and says how many could not be applied. Nothing is saved or approved: the person saves and approves the
  version as always. The pane then says so, and offers Analyse again.
- **Inside a branched workflow** (the same day's second part). The event service reads the judge, route and condition
  steps of a workflow's `flow` too, after every part at the top, which stay exactly as they were, in the order the text
  prints the steps (`stepOrder`; by id when a draft's graph can't be read):
  - **Counts.** Each step's closed outcomes in the runs started in the 30 days, from `workflow_steps` joined to
    `workflow_runs`, counted only where the step was of the same kind in the version that ran; a route's choice only as
    a count. A step's `output` is never read whole: other kinds' hold words (a route's project name, a session's id),
    and a judge step's is `{ score }` (`steps/judge.ts`). Its number is the one value read, in SQL, as a JSON number
    and nothing else. The result gains `counts.steps` for a workflow with a flow, and nothing for one without.
  - **From the counts.** A judge step's bar, between the numbers of the queue items its runs made that the person kept
    and dismissed, as the top's judge's bar is; and a note when a judge, route or condition step gave the same answer
    on all of five runs or more.
  - **For a model.** Each judge step's question, given that step's judge and its own counts by kind. A route's written
    question is not one: when it runs it asks a question of its own about each project. No step's id or label is sent;
    the workflow's id and its own text are, as before. The six model calls are one cap across the top and the steps:
    the last are cut, and `model.partsLeftOut` says how many.
  - **The contract.** A suggestion about a part inside the flow carries `step`, the step's id, and a model part's `at`
    carries it too; a part at the top has none, so a reader of 0.33's result reads it unchanged. The B3 v1 schema, its
    runtime guard and its seeded vectors gain `steps`, `step` and `partsLeftOut` as optional fields, and what is sent is
    said again: the workflow's text, its judges' questions among it, and how its steps answered among the counts.
  - **In the pane.** A card about a step names it by the title and id its box shows, and pressing that selects it on
    the canvas, with the pane still Analyse's. A judge step's question and bar are applied into that step's `ask`;
    anything else about a step is only to read, as is one whose step is gone or no longer says what Analyse read, and
    the pane counts it as not applied. A session's text and a Linear title live in the workflow's targets, as before:
    a start-session step holds no text of its own.

## 5. One layout for every page

### 5.1 The sidebar, grouped

`SECTIONS` (`copy.ts`) becomes groups, drawn as `Sidebar.Section`s with their `label` (cue-ui 0.34.0 has it):

| Group | Screens |
|---|---|
| Today | Overview, Queue, Approvals |
| Conversations | Messages (Search stays under it), People |
| Automations | Workflows, Judges, Deliveries |
| Agents | Your agents, Projects, MCP connections, Activity |
| This Mac | Accounts, Updates, Doctor, Settings |

### 5.2 Events is no longer a page of tabs

- **Workflows**, **Judges** and **Deliveries** are screens of their own. Deliveries holds what was Deliveries and
  Subscribers, as two sections on one page: **Who gets events** (subscribers), then **What was delivered**.
- **The event service's controls** — what Events → Service held: watching on and off, pause and resume, the "Run the
  event service" switch, its state, restart, Full Disk Access, and the watch words — move to **Settings → Event
  service**, its second section after "This app".
- **Every deep link** that opened Events on a tab opens the screen instead (`askFor`, `Destination`); "Switch it on in
  Events → Service" becomes "Switch it on in Settings → Event service".

### 5.3 One banner when the service is stopped

- **`useEventService()`** (`hooks/use-event-service.ts`): from `useAppData()`'s supervisor state and status read, it
  answers `running`, `starting`, `stopped`, `failed` or `paused`.
- **`ServiceBanner`**, in `ScreenFrame` for every screen that needs the service (Overview, Queue, Messages, Workflows,
  Judges, Deliveries, Projects, Activity). When the service isn't running:
  "The event service is stopped, so <this page's consequence>." with **Start it** and **Details** (Settings → Event
  service). Each screen gives its consequence: Queue "new items won't appear", Workflows "workflows aren't running",
  Messages "new messages aren't being watched", and so on.
- **The raw `EVENTS_NOT_RUNNING` text no longer shows.** A list the service couldn't give shows its empty state under
  the banner.

### 5.4 One width rule

- **Every screen is left-aligned and fills the window.** No screen's content is centred.
- **Lists, tables, cards and canvases use the whole width.**
- **Text and forms keep a readable width,** about 72 characters, left-aligned: `ScreenFrame`'s `width` becomes
  `'full' | 'reading'`, where `reading` caps the content at the measure without centring it. Settings, Updates and a
  single item's detail are `reading`; every other screen is `full`.

## 6. Security

- **The Describe session is kept on disk** in Claude's own folder, filed under `<agentcomms state>/describe/`: the
  person's words, their answers, the names a draft may use, the drafts (with folders, URLs, addresses and templates as
  placeholders), and any example the person let it read. No secret, key, token or folder path.
- **The model still has no tools**, no MCP servers, and none of the person's settings or hooks (`--safe-mode`).
- **Real messages reach the model only by the person's two yeses** (§3.4), inside the untrusted envelope.
- **Cases are the person's:** no MCP tool lists, shows or runs them, since a case can hold a real message.
- **A test case's run makes no outside call** except a real judge's, which the person asked for and which is bounded.
- **The streaming command** runs only allow-listed calls, bounds every line and the total, and ends its process on
  Stop, on leaving and on closing.
- **A simpler version is only a draft**; nothing is saved, enabled or approved by it (W21).
- **Model-written text** — `say`, questions, choices, case names and messages, thinking — is outside text everywhere.
- **One security review** of the finished round, while the owner tries the build (lean checking).

## 7. Tests

- **Daemon and CLI (node:test):**
  - `claude-cli`: the stream-json flags; a session id on the first turn and `--resume` on later ones; the folder; the
    idle limit (a fake that goes quiet ends after the limit with the right words); the outer bound; Stop kills the
    process group; `--no-session-persistence` is gone; the 256 KiB cap on the answer.
  - `workflow describe --progress ndjson`: frames in order, the last line the result; without `--progress`, one
    document.
  - The repair loop: a fake answering `matched` on a condition gets one repair turn with the parser's words and its
    second answer is the result; two failed repairs return the problems.
  - Answer v2: `say`, `why`, choice details, `highlight` filtered to the draft's ids, `case` checked.
  - `describeStep`: one sentence per kind.
  - Cases: migration 35; add, update, remove, the 200 limit, forget-real; run: the trigger matching and not, conditions
    for real, answers, first outcomes, `ends-at` with `through`, `wentWrongAt`, a type the trigger doesn't take, real
    judges counted and capped (a fake model provider), nothing written but `last`.
  - `workflow examples`: candidates from the record; `--classify` on hits; the 20 limit.
  - `simplifyFlow`: each rule, and that it never proposes removing a step with an outside effect.
  - The capability rows and `verify:parity`.
- **Desktop (vitest, fake bridge):** the conversation panel's frames; Stop; the question card (keys, chips, review);
  the split canvas and its marks; talking about a step; a case played out and kept; the Test panel (list, run, path,
  form); real examples (one at a time, the consent line); the simpler version (offered only when cases pass); the
  grouped sidebar; Workflows, Judges and Deliveries as screens; Settings → Event service; the banner; the width rule.
- **Rust:** `cli_stream`'s line and total bounds, cancel, and that only allow-listed streaming calls run; the new
  `Call` variants' argv.
- **The owner's test build** is the check of how it looks and works. End-to-end specs are updated in the release
  process, after the owner says it works.

## 8. What is left out

- **A case that is several messages over time.** A later message is a new run in the engine (it finds the earlier
  session with `find-session {thread: true}`), so a case is one message; a sequence is several cases.
- **Running a case's outside steps for real** (route, find), as `test-retained` does. A case answers them.
- **A token stream for key providers** (§1.2).
- **A Describe it MCP tool.** It stays the person's (W21).

## 9. After the security review (2026-10-29)

An independent review of the built round found no HIGH, 2 MEDIUM and 7 LOW findings
(`scratchpad/security-review-0370-r3.md`, not kept in the repository). Each is fixed before the owner's test build, and
these decisions amend the sections above:

- **M1, a repair turn with a key is redacted again.** The CLI sends the person's request and the draft to repair; the
  event service redacts that draft with the same placeholders before any provider sees it, so no folder, URL, address
  or template leaves in a repair (§1.4, the 0.36 design's §16).
- **M2, Open in Claude opens the conversation to read:** `cd '<folder>' && claude --resume '<uuid>' --safe-mode
  --tools '' --strict-mcp-config --mcp-config '{"mcpServers":{}}'`, offered only for a canonical UUID (§1.2).
- **L1, L2, the offer names who reads the examples** — "your Claude on this Mac", "OpenRouter" or "Anthropic" — says a
  copy stays in that conversation, and asks again when the provider changes (§3.4).
- **L3, placeholders are a keyed hash of the value**, the same across a conversation's turns, and problems are redacted
  before they are cut.
- **L4, a test never asks a judge in this release.** `realJudges: true` is refused when the request is read ("A test
  answers for the judges in this release; it doesn't ask them."), and the app offers no such choice. §2.3's real judge
  calls, and §2.5's question before Run all, wait for a release that can charge a test's judge call to the workflow's
  budget safely.
- **L5, Describe it runs only through `cli_stream`;** the plain `cli` command refuses it.
- **L6, no process group is signalled after its leader is reaped**, in the CLI and in Rust.

