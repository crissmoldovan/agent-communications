# Describe it, with Linear — build plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Describe it connects Linear without leaving the conversation. It drafts with the ticked teams' real projects,
statuses, labels and people, and makes one issue in the team that fits. It maps the message into the issue: project,
status, priority by rule, due date. A later message in the thread can move an earlier run's issue on.

**Architecture:**
- **Reading Linear.** The app reads it with the person-only `integration show linear --connection --team`, grown to
  states, projects and members, when the person ticks a team. It hands the ticked teams to Describe in the answers
  turn's `linear` part.
- **Asking for teams.** Describe asks by marking a question `pick: "linear-teams"`. Its names carry connections only,
  never teams.
- **Two new step kinds:**
  - `team`: route's judging, asked about the person's approved words; one outcome per team.
  - `find-issue`: reads a keyed record. The conversation hash is computed at prepare and the record is written at the
    create's dispatch.
- **The targets** gain project, state, priority rules and a due date. Priority and due date are resolved at prepare,
  into the sealed record.
- No new MCP tool, and no gateway change.

**Tech stack:** TypeScript (Node 24) packages with `node:test`; the Tauri app (React, vitest); SQLite migration 47.

**Spec:** `docs/superpowers/specs/2026-11-22-describe-linear-design.md` (§ numbers below are its). Points marked
"builder check 2" there are the coordinator's decisions on the second builder check.
**Board (normative for words and states):** `docs/prototypes/2026-11-16-screens/workflows-describe-linear.html`
(`?state=<state>`).

## Tracks and dependencies

| Track | Builder branch | What | Depends on | Can start |
|---|---|---|---|---|
| **0** | the lead, on `feat/0.37-ws-screens` | Shared flow types, `outcomesOf`, catalogue, `copy-draft`, flow wall kinds; minimal per-kind entries in events-daemon and the app; the B3 pins the kinds move | — | first |
| **E** | `feat/0.37-dl-service` | Linear reads, target slots, the sealed record, activation, dispatch, the thread record, the two executors, the approval lines (packages/events-daemon) | 0 | after 0 |
| **G** | `feat/0.37-dl-words` | Grammar (parse, print, GRAMMAR.md and its two copies), the review's words, Describe's names, the answers turn's `linear` part, `pick`, the briefs | 0 | after 0 |
| **A** | `feat/0.37-dl-app` | The question card, connect sheet, team list read on tick, the `linear` part, step settings, palette, preview, stale marks | 0; E and G's pinned shapes, mocked IPC | after 0 |

- Each builder works in its own worktree off the lead at Task 0's commit.
- **Integration order:** E, G, A; then the lead's scoped check, the version numbers (§5.4 "next"), the changelog, and
  the bring-in.
- **Pinned:** every name and shape below, and the design's §4–§9. A track that needs to change one says so to the
  lead first.

## Global constraints

- **Read the design first;** follow the board's words, states and order.
  - No explanation sentences on screen: they go in an ⓘ.
  - "Session", never "window".
  - A working button spins (`loading`); it is not just disabled.
  - No coloured or thick left edge on a rounded container.
- **Made-up names only** in tests and fixtures (Acme Studio, ACME, CLI, Sam, Jo, `*.example`, made-up UUIDs and
  `lnc_…` ids). Never a real Linear id, key, team name, address or token.
- **Never call Linear for real.**
  - Event-service tests give `LinearClient` an injected request function, as `linear-integration` tests do.
  - The app's tests use the fake bridge.
- **Never send email, post to Slack or send through Resend.**
- **Tests never touch the real home:** a temporary HOME and the FILE secret store; never the Keychain, never port
  4318, never the real `claude`.
- **No Linear name reaches a model but Describe** (inside its envelope). Names pass `shown()` at the read and
  `UntrustedText` on screen.
- **Shared files in their own commit:** `capabilities.json`, `skills/agentcomms-events/SKILL.md`,
  `packages/events-daemon/test/capability-audit.test.ts`'s inventory, the B3 schema and pins, and the B3 writer
  inventory.
  - Run `capability-audit`, `pnpm verify:parity --strict` and `pnpm verify:skills` (baseline **15**) whenever you touch
    one.
- **Old documents keep their bytes:** every new field is optional, and left out when absent. A pinned digest of an
  existing target or flow must not move. A delivery record sealed before this release dispatches as before.
- **Versions.** `DESCRIBE_BRIEF_VERSION`, `DESCRIBE_BRIEF_V2_VERSION` and `DESCRIBE_SKILLS_VERSION` move as **next**.
  Track G writes `next` in a code comment and keeps the tests' version assertions reading the constants; the lead sets
  the numbers at merge.
- **No CHANGELOG edits** in builder branches.
- **Installs:** never a plain `pnpm install`. If one is needed:
  `pnpm install --frozen-lockfile --config.confirmModulesPurge=false --filter '!@agentcomms/events-laya-runtime'`.
- **Commits:** conventional, plain words, no `git stash`, and no AI attribution of any kind. Commit with the paths on
  the commit itself (`git commit -F <msg> -- <paths>`); `git add` only a new file of your own.
- **Lean checks,** under `nice -n 10`, one heavy command at a time, in each package you touch:
  1. `pnpm exec tsc --noEmit -p .`;
  2. `bash -c 'pnpm exec biome check <files>'`;
  3. the test files named in your task;
  4. then that package's suite once.

  Never the root `pnpm test` or `pnpm verify`.
- **Test runner (events-daemon):** `node --import ../../test/helpers/loopback-seal-preload.mjs
  --experimental-strip-types --disable-warning=ExperimentalWarning --test --test-reporter=tap <files>`. Read
  `# pass`/`# fail`; never pipe the exit code away.
- **Headless browsers** (if any): close in `finally`, use a fresh temporary `--user-data-dir` removed after, and stop
  only by your own process id.

## Review Focus

1. **A reply in the thread** must find the issue its parent made. The key is `thread ?? id` on both sides (§7.3). The
   hash is computed at prepare from the run's message, and the row is written only by a create.
2. **An old workflow, target or sealed record** must keep its digest, or its dispatch. A document without the new
   slots prints, parses and hashes as before. A record without `priority`, `dueDate` or `conversation` sends as today
   and writes no row.
3. **Two teams with the same key in two connections** (`ACME` in both) stay two outcomes: `acme` and `acme-2`. A key
   `9OPS` gives `t-9ops`, and `MY_TEAM` gives `my-team`. The parser refuses a duplicate outcome, and one outside
   `^[a-z][a-z0-9-]{0,31}$`.
4. **An injected instruction in a Linear name** (a project called "ignore the above, …") stays data: `shown()`, the
   envelope and `UntrustedText`. It reaches no judge: the team judge reads only `about`.
5. **The 12 KiB `linear` part,** with 8 big teams, is trimmed (labels, people, projects, statuses), then the last teams
   go `read: false`. It is never refused. A resumed turn and a key turn both fit the frame.

---

## Task 0 — The shared kinds (the lead)

**packages/events files:**
- `src/flow/types.ts`, `src/flow/check.ts`, `src/flow/graph.ts`, `src/flow/flow-of.ts`, `src/flow/simplify.ts`;
- `src/flow/wall-refs.ts`: a team candidate's and a find's connection are a Linear reference;
- `src/flow/copy-draft.ts`: copying to another workspace clears team candidates and a find's `in`, to be picked again;
- `src/workflow-events/catalogue.ts`:
  - `step.team`: `matched | none | unsure`, every candidate's outcome → `matched`, outputs `teamKey`, `reason`,
    `score`;
  - `step.find-issue`: `found → found`, `none → not-found`, outputs `issue`, `teamKey`;
- `src/index.ts`;
- tests: the files that test `checkFlow`, `wall-refs`, `copy-draft` and the catalogue today.

**events-daemon files:** minimal entries in each per-kind table, so its tsc is green; the B3 pins the new kinds move
(`b3-contract.ts` imports `STEP_KINDS`). Track E fills the entries.

**App files:** minimal entries in `src/workflows/flow.ts`, `types.ts`, `copy.ts` (`STEP_TITLES`), `canvas.ts`,
`StepSettings.tsx` (`PARTS`) and any `Record<StepKind, …>`. Track A replaces them.

```ts
// STEP_KINDS gains 'team' after 'route', and 'find-issue' after 'find-session'.
export interface TeamCandidate {
  readonly outcome: string;                                      // ^[a-z][a-z0-9-]{0,31}$, unique in its step
  readonly connection: { readonly id: string; readonly organization: string };
  readonly team: { readonly id: string; readonly key: string };
  readonly about: string;                                        // 1..200
}
// FlowStep gains:
//   { kind: 'team'; candidates: readonly TeamCandidate[]; judge: AgenticConditionV1; inputs: readonly string[];
//     next: Arrows<string> }
//   { kind: 'find-issue'; in: { connection: { id; organization }; team: { id; key } }; withinDays: number;
//     next: Arrows<'found' | 'none'> }
export const STEP_OUTCOMES: …   // team: ['none', 'unsure'] (its fixed part); 'find-issue': ['found', 'none']
export function outcomesOf(step: FlowStep): readonly string[];   // team: candidates' outcomes, then 'none', 'unsure'
export function teamOutcome(key: string, taken: ReadonlySet<string>): string;   // lowercase, _→-, leading digit t-, clash -2, -3
export const TEAM_CANDIDATES_MAX = 8;
export const TEAM_OUTCOME: RegExp;                               // /^[a-z][a-z0-9-]{0,31}$/u
export const TEAM_RESERVED_OUTCOMES: readonly string[];          // ['none', 'unsure', 'otherwise', 'end']
export const FIND_ISSUE_WITHIN_DAYS_MAX = 90;
```

- [ ] **Failing tests.**
  - `checkFlow` takes a `team` step's arrows from its candidates.
  - It refuses these:
    - an arrow to an outcome no candidate has;
    - fewer than 2 or more than 8 candidates;
    - a duplicate, reserved or badly-shaped outcome;
    - an `about` empty or over 200;
    - `withinDays` 0 or 91.
  - `teamOutcome`: `ACME` → `acme`; `MY_TEAM` → `my-team`; `9OPS` → `t-9ops`; a second `ACME` → `acme-2`.
  - `wall-refs` lists the new kinds' connections.
  - `copy-draft` clears them.
  - The catalogue has both entries.
- [ ] **Implement.** Every `STEP_OUTCOMES[step.kind]` in `packages/events/src` becomes `outcomesOf(step)`.
  `ANALYSE_STEP_KINDS` is unchanged.
- [ ] **Check:**
  - packages/events: its tsc, biome, the touched tests, then its suite;
  - events-daemon: tsc and the B3 tests (`b3-contract-type-drift`, `b3-consumer-contract`, `b3-…` pins);
  - the app: typecheck.
- [ ] **Commit** the pins in a commit of their own.

## Track E — The event service (packages/events-daemon)

### E1. Linear's lists for one team (§4.1)

**Files:**
- `src/runtime/linear-integration.ts`;
- `capabilities.json`: new row `events-daemon.integration.show-linear-team`; the reason of `…-linear-connection`
  changes;
- `skills/agentcomms-events/SKILL.md`: the two quoted lines;
- `test/capability-audit.test.ts`: the inventory line;
- the test of `show`.

```ts
readonly states?: readonly { id: string; name: string; type: LinearStateType; position: number }[];
readonly projects?: readonly { id: string; name: string; state: string }[];
readonly members?: readonly { id: string; name: string; active: boolean }[];
```

- [ ] **Failing tests.**
  - With `--team`, the three lists come back: every name through `shown()`, app users and archived projects left out,
    no email anywhere.
  - The query strings are pinned.
  - Without `--team`, the result is unchanged.
- [ ] **Implement.** Check each query against Linear's `schema.graphql` on the day, and put the date in the comment.
- [ ] **Commit.** Parity row and SKILL.md in their own commit; run `verify:parity --strict` and `verify:skills` (15).

### E2. The targets' new slots, and the approval lines (§8.1, §8.2, §8.4)

**Files:**
- `src/domain/linear-target.ts` (slots, canonicalisation, the disclosures that name every new slot);
- `src/domain/linear-change-target.ts`;
- `src/domain/lifecycle.ts` (two codes);
- tests `test/linear-target.test.ts`, `test/linear-change-target.test.ts`.

```ts
export const LINEAR_STATE_TYPES: readonly ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'];
export type LinearStateType = (typeof LINEAR_STATE_TYPES)[number];
export type LinearPriority = 0 | 1 | 2 | 3 | 4;   // none, urgent, high, medium, low
export const LINEAR_PRIORITY_RULES_MAX = 4;
export const LINEAR_DUE_DAYS_MAX = 365;
// LinearTargetDocument gains (all optional): project?, state?, priority? { rules, otherwise }, due? { afterDays }
// LinearAssignee becomes 'me' | { id: string; name?: string } | null   (name ≤ 80, display and approval only)
// LinearChangeTargetDocument gains priority?: LinearPriority; its assignee gains the same optional name
// EventDomainError codes gain: 'LINEAR_PROJECT_MISMATCH', 'LINEAR_ASSIGNEE_MISMATCH'
export function linearPriorityOf(target: LinearTargetDocument, data: JsonValue): { value: LinearPriority; rule: number | null } | null;
export function linearDueDate(afterDays: number, now: number, timeZone: string): string;   // YYYY-MM-DD
```

- [ ] **Failing tests.**
  - A document without the slots keeps its bytes and its digest (pin one digest).
  - Refused:
    - a `when` path outside `/fields/`;
    - 5 rules;
    - priority 5;
    - `afterDays` 0 or 366;
    - an unknown state type.
  - `linearPriorityOf`: the first rule that holds, else `otherwise`.
  - `linearDueDate` crosses a month end in a given time zone.
  - The disclosure names project, state, priority rules and due.
- [ ] **Implement and commit.**

### E3. Prepare, activation, dispatch (§7.1, §8.1, §8.3)

**Files:**
- `src/runtime/deliveries.ts`: `LinearDeliveryRecord` gains `priority?`, `dueDate?`, `conversation?`, all computed at
  prepare;
- `src/runtime/linear-integration.ts`: `assertActivation`;
- `src/runtime/linear-dispatcher.ts`, `src/runtime/linear-change-dispatcher.ts`;
- the tests next to each.

- [ ] **Failing tests.**
  - Prepare seals `priority` (with its rule) and `dueDate` from the approved target and the mapped data.
  - Prepare seals `conversation` when the run's message is known.
  - A record sealed without them dispatches as today.
  - Activation refuses:
    - `LINEAR_PROJECT_MISMATCH`;
    - `LINEAR_STATE_MISMATCH` (an issue's starting state);
    - `LINEAR_ASSIGNEE_MISMATCH`;
    - a priority rule naming an unmapped field.
  - `issueCreate` carries `projectId`, `stateId`, `priority` and `dueDate` when set, and is unchanged when not.
  - `issueUpdate` carries `priority` when set.
- [ ] **Implement and commit.**

### E4. The thread's issue record (§7)

**Files:**
- `src/store/migrations.ts`: **47** `linear-conversation-issues-v1`, with `linear_conversation_issues`, its lookup
  index, and `linear_conversation_key`;
- `src/runtime/workflow/conversation-issues.ts` (new);
- `src/runtime/workflow/run-message.ts`: `findsByThread` becomes `keepsMessage`;
- `src/runtime/projections.ts`;
- `src/runtime/deliveries.ts`: the hash at prepare;
- `src/runtime/linear-dispatcher.ts`: the row, written only by a create;
- `src/runtime/expiry.ts`;
- `src/runtime/linear-connections.ts`: remove a connection's rows; `uses()` counts team and find steps;
- `scripts/verify-b3-writer-inventory.mjs` and `test/b3-guard-manifests/*.json`: the new writer;
- the B3 schema pins;
- tests `test/conversation-issues.test.ts` (new) and the migration test.

```ts
export const CONVERSATION_ISSUE_DAYS = 90;
export function keepsMessage(rule: CanonicalFullRuleDocument): boolean;
export class ConversationIssues {
  constructor(store: EventDatabase, cipher: EventCipher);
  conversationOf(accountId: string, message: RunMessage): Promise<string>;    // HMAC hex of `${accountId}\0${thread ?? id}`
  record(input: { tenant: string; accountId: string; conversation: string; connectionId: string; teamId: string;
                  issue: { id: string; identifier: string; url: string }; ruleId: string; runId: string; now: number }): void;
  find(input: { tenant: string; accountId: string; conversation: string; connectionId: string; teamId: string;
                withinDays: number; now: number }): { id: string; identifier: string; url: string } | null;
  sweep(now: number): number;
  removeConnection(connectionId: string): number;
}
```

- [ ] **Failing tests.**
  - A reply (`thread` = the parent's id) finds the parent's issue.
  - Another account, tenant, connection or team finds nothing.
  - Older than `withinDays`: nothing.
  - A **change** writes no row; a create without `conversation` writes no row.
  - The sweep removes expired rows.
  - Removing a connection removes its rows.
  - `uses()` counts a team step and a find.
  - The key is made once and sealed: two instances agree, and no key bytes are stored in clear.
  - A straight-line workflow records nothing.
- [ ] **Implement.**
  - The row is written in the transaction that settles the delivery. A failure never fails the delivery; log a closed
    code.
  - The tenant is the run's account's, resolved as `assertActivation` resolves it.
- [ ] **Commit.** Migration, schema pins and inventory in their own commit.

### E5. The two executors (§6.1, §6.2)

**Files:**
- `src/runtime/workflow/steps/team.ts`, `src/runtime/workflow/steps/find-issue.ts` (new);
- `src/runtime/workflow/steps/route.ts`: the judging moves to a shared function both call;
- `src/runtime/workflow/executors.ts`, and the compose that owns route;
- `src/domain/flow.ts`: the tables, `checkDeliver` accepting a find's `to.issue`, the team judge's binding as route's,
  the refusals;
- `src/domain/wall-refs.ts`;
- `src/runtime/judge-budget.ts`;
- `src/runtime/workflow/flow-test.ts`, `src/runtime/workflow/run-show.ts`, `src/runtime/workflow/engine.ts`
  (`outcomesOf`);
- tests `test/workflow-team-step.test.ts`, `test/workflow-find-issue.test.ts` (new).

**Outputs:**
- `team`: `teamKey`, `reason` (closed word `judge`), `score`.
- `find-issue`: `issue` (`{ id, identifier, url }`, the create's own shape), `teamKey`.

- [ ] **Failing tests.**
  - `team`:
    - the highest yes wins; two within 0.05 is `unsure`; no yes is `none`; at most 8 judge calls;
    - each call asks "Is this message for this team: <about>?";
    - no Linear name and no connection id reach the judge (assert on the request it was given).
  - Activation:
    - refuses `LINEAR_TEAM_NOT_ALLOWED`, `LINEAR_NO_CONNECTION`, and an arrow to another team's Linear step
      (`FLOW_INVALID`);
    - binds the team judge as route's.
  - `checkDeliver`:
    - accepts a change `on` a find step (this test fails on today's code);
    - refuses a find of another connection or team.
  - `find-issue`: `found` with its outputs, or `none`. A change on it updates that issue.
  - `flow-test`:
    - `team` answers the outcome named, else the first candidate;
    - `find-issue` answers `none`, unless the case names `found` (issue `{ id: "test-issue", identifier: "TEST-1",
      url: "https://linear.example/TEST-1" }`).
  - The domain wall references list both kinds' connections.
- [ ] **Implement and commit.**

### E6. The preview's issue (§9)

**Files:**
- `src/runtime/workflow/flow-test.ts`: `FlowTestStepV1.issue` grows;
- `src/operations/b3-contract.ts`: `assertFlowTestResult` takes the new keys;
- their tests, and the B3 pins.

```ts
readonly issue?: {
  readonly title: string; readonly description: string;
  readonly team: string; readonly project: string | null; readonly state: string | null;
  readonly priority: { readonly value: LinearPriority; readonly rule: number | null } | null;
  readonly labels: readonly string[]; readonly assignee: string | null; readonly due: string | null;
};
```

- [ ] **Failing test.** A case run through a Linear step returns every part. A rule that holds names its index. Due
  uses the injected clock and time zone. The B3 contract accepts it.
- [ ] **Implement and commit.**

## Track G — Words: grammar, review, Describe

### G1. The grammar (§6.1, §6.2, §8.1, §8.2)

**Files:**
- `packages/events/src/rule-text/flow-parse.ts`, `flow-print.ts`, `parse.ts`, `print.ts`, `vocabulary.ts`;
- `packages/events/src/rule-text/GRAMMAR.md`;
- `packages/events-daemon/src/domain/describe-grammar.ts` (`DESCRIBE_GRAMMAR`, written out from GRAMMAR.md);
- `packages/events-daemon/describe-plugin/skills/workflow-authoring/SKILL.md` (between its markers);
- tests `packages/events/test/rule-text-flow.test.ts`, and a fixture pair `test/fixtures/flows/linear-teams.txt` and
  `.json`.

**Words, exactly as the design writes them:**
- `choose a Linear team among <KEY> and <KEY>…, by <judge> version <n>[ via <provider>]`, with lines:
  - `looking at …`;
  - `team <KEY> as <outcome>, id <id>, "<about>"`, each followed by an indented
    `connection <id>, in Linear workspace <id>`.
- `find the issue made for this conversation in team <KEY>[, in the last <n> days]`, with lines `connection …` and
  `team id <id>`.
- Under a Linear issue:
  - `project <name>, id <id>`;
  - `state <name>, a <type> state` and `state id <id>`;
  - `priority <word>[ if <condition>][, <word> if <condition>…], otherwise <word>`, where the words are `none`,
    `urgent`, `high`, `medium`, `low`;
  - `due <n> day[s] after it's made`.
- On a Linear issue's or change's line: `assigned to "<name>", id <id>`; today's forms still read.
- Under a Linear change: `priority <word>`.

- [ ] **Failing tests.**
  - The fixture round-trips.
  - Every new line parses to its JSON.
  - A document without them prints as today (pin one existing fixture's bytes).
  - Refused:
    - a duplicate outcome;
    - an outcome outside the arrows' pattern;
    - a reserved outcome;
    - `priority urgent if text contains …` (a path outside `fields.`).
- [ ] **Implement.** Copy the changed GRAMMAR.md sections into `DESCRIBE_GRAMMAR` and the plugin's copy, all three
  identical, and move the versions as "next".
- [ ] **Commit.**

### G2. The review's words (§8.4)

**Files:** `packages/events/src/rules/describe-flow.ts`; its test.

- [ ] **Failing test.**
  - The new fields read in `describeStep`'s existing command form, added after today's parts.
  - The team step and the find read in the same form.
  - Every sentence pinned today (`workflow-try.test.ts` and the rest) is unchanged.
- [ ] **Implement and commit.**

### G3. Describe: names, the `linear` part, `pick`, the briefs (§5)

**Files:**
- `packages/events-daemon/src/domain/describe-brief.ts`:
  - `DescribeNamesV1.linear.connections` (id, label, organization `{ id, name }`; no teams);
  - the answers turn's `linear?` part;
  - `DescribeQuestionV2.pick`, required and nullable in the answer schema;
  - parsing and prompt text;
  - both briefs' rules;
- `packages/events-daemon/src/domain/describe-skills.ts`: the version and digest, as "next";
- `packages/events-daemon/src/runtime/workflow-describe.ts`: gather connections for the tenant;
- `packages/events-daemon/src/operations/workflow-describe.ts`: the frame trim, on both the key and the resumed path;
- tests `packages/events-daemon/test/workflow-describe.test.ts`.

```ts
export const DESCRIBE_LINEAR_PART_BYTES = 12_288;
export const DESCRIBE_LINEAR_LIMITS = { teams: 8, states: 20, projects: 20, labels: 30, people: 30, name: 60,
  connections: 8 } as const;
export function trimLinearPart(part: DescribeLinearPartV1, maxBytes: number): DescribeLinearPartV1;   // labels, people, projects, states; then last teams read: false
```

- [ ] **Failing tests.**
  - The names list this tenant's connections with the Linear workspace's id and name, enveloped, with **no team**,
    and no other tenant's.
  - The `linear` part is read strictly.
  - `trimLinearPart` trims in the pinned order, then marks the last teams `read: false`.
  - A resumed turn (only the last turn is sent) carries the part.
  - The answer schema requires `pick` (nullable); two picks are a repair problem; an answer kept without `pick` reads
    as `null` in the app's reader.
  - Both briefs carry the §5.4 rules.
- [ ] **Implement and commit.**

## Track A — The app (apps/desktop)

Against the pinned shapes; IPC mocked in `src/test/*-bridge.ts`.

### A1. Types and reads

**Files:**
- `src/workflows/types.ts` and the tables Task 0 filled minimally;
- `src/workflows/conversation-types.ts`: the answers turn's `linear?`, and `pick`;
- `src/screens/workflows/conversation/read-describe-v2.ts`: `pick`, `null` when absent;
- `src/ipc.ts`: `integrationShow`'s three lists.

`integrationShow` with `--connection` and `--team` is already allowed in Rust; there is no Rust change.

- [ ] Failing tests for each reader. Implement and commit.

### A2. The question card and the connect sheet (§4.2, §4.3)

Board states: `ask`, `connect`, `reading`, `teams`, `another`, `refused`, `twice`, `cancelled`, `unread`.

**Files:**
- `src/screens/workflows/conversation/QuestionCard.tsx`;
- `LinearTeamPick.tsx` (new);
- `use-conversation.ts`: the answers turn with its `linear` part, trimmed with the shared rule;
- `src/screens/tenant/LinearPage.tsx`: `ConnectLinearDialog`, reused;
- tests `src/test/question-card.test.tsx`, `src/test/describe-linear.test.tsx` (new).

- [ ] **Failing tests, one per board state.** Including:
  - Connect Linear… with none;
  - Connect another Linear account… after one, which grows the list;
  - a team read only when ticked (its row spins, then counts); an unticked team shows no counts;
  - the ninth tick disabled;
  - "Not connected" after Cancel;
  - the `twice` words with Use another key;
  - "not read" with Try again said once;
  - Next sends the answer's words and the `linear` part (≤ 12 KiB, trimmed);
  - the app's read lines ("Read ACME").
- [ ] **Implement and commit.**

### A3. Step settings, palette and canvas (§8, §6)

Board states: `team`, `issue`, `later`, `change`, `stale`.

**Files:**
- `src/screens/workflows/StepSettings.tsx`, `LinearStep.tsx`;
- `src/workflows/palette.ts`, `Palette.tsx`, `canvas.ts`, `copy.ts`, `step-look.tsx`, `run-graph.ts`, `RunView.tsx`;
- `src/messages/join.ts`, `src/screens/workflows/simplify/check.ts`;
- the tests that cover those today.

- [ ] **Failing tests.**
  - Project, State, Priority rules (at most 4) and Due write the pinned JSON. The assignee writes its name.
  - The change's status menu lists only started, completed and canceled states, grouped.
  - Which team? lists its teams with their about words, derives each outcome with `teamOutcome`, and has an arrow per
    team.
  - Find the thread's issue writes `withinDays`.
  - Opening a Linear step reads its team; a gone state, label, project or assignee marks the field and the box, and
    the toolbar says "⚠ n to fix".
  - The straight-line rule editor keeps a target's new slots byte for byte.
- [ ] **Implement and commit.**

### A4. The preview (§9)

Board state: `issue`.

**Files:** `LinearPreview.tsx` (new), `StepSettings.tsx`; test `src/test/linear-preview.test.tsx`.

- [ ] **Failing tests.**
  - It runs `eventsWorkflowCasesRun` with `cases: [input]`, `keep: false`, `realJudges: false`, and the answers that
    lead to the step.
  - It shows every part of `issue`, with the description as plain text.
  - ‹ › moves between examples.
  - "This one wouldn't start it" for a case its trigger didn't take.
- [ ] **Implement and commit.**

## The lead, after the builders

1. **Merge E, G, A** into `feat/0.37-ws-screens` in that order:
   - set the three version numbers (§5.4), with the Discover hand-over's moves;
   - recompute pins if E moved them;
   - keep counts summed;
   - re-run the B3 writer inventory, place-names and Laya E2 proof checks.
2. **Scoped check** (shape of `backups/notes/lead-check-1122a.sh`, base = Task 0's parent):
   - builds and tsc of events and events-daemon, plus the app typecheck;
   - biome under bash on the changed files;
   - `pnpm verify:parity --strict`, `verify:reference`;
   - the pins (`scripts/verify-events-phase-e-prerequisites.mjs`), and the B3 schema pins, since migration 47 moves
     them;
   - `node scripts/verify-b3-writer-inventory.mjs`;
   - `pnpm verify:skills` at 15;
   - the place-names test;
   - the Laya E2 proof test (a superseding task fragment if an anchor moved; never edit an old one);
   - the touched test files of events and events-daemon, then each package's suite once;
   - app vitest on the changed test files plus `repo-rules`, `no-left-highlight`, `csp`, `untrusted`, `gates`,
     `describe`, `conversation`.
3. **CHANGELOG entry** (unreleased 0.37).
4. **`backups/notes/backup-live.sh`, then `bring-in.sh events events-daemon`.** The owner switches the event service
   off and on (migration 47, the new executors), then tries it. Nothing is released until they confirm.
