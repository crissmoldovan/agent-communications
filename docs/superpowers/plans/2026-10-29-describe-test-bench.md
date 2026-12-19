# 0.37 test round 3 — Describe it as a conversation, test cases, real examples, a simpler version, one layout: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the owner's third test build: Describe it as a streaming conversation beside a split canvas, test cases that run messages through a draft with nothing sent, real examples from the person's own messages, a simpler version checked by the cases, and one layout for every page.

**Architecture:** five tracks, each a builder in its own worktree off `feat/0.37` at `160f9f58` (the shared shapes), integrated by the lead. The event service and CLI own the model calls, cases and checks; Rust streams the CLI's progress to the window through a `tauri::ipc::Channel`; the window renders. Shared shapes are already committed: `apps/desktop/src/workflows/conversation-types.ts`, the new `Call` variants and `cliStream`/`cliStreamCancel` in `apps/desktop/src/ipc.ts`, and `describeStep`/`describeOutcome` in `packages/events/src/rules/describe-flow.ts`.

**Tech Stack:** TypeScript (Node 24, node:test), SQLite (`node:sqlite`), Tauri 2.12 (Rust), React 19 + @cueplusplus/ui 0.34.0, vitest.

**Spec:** `docs/superpowers/specs/2026-10-29-describe-test-bench-design.md` (read it whole; section numbers below are its). Also normative: `docs/superpowers/specs/2026-10-27-workflows-design.md` (W16, W21, §10.4, §11.4, §16) and `AGENTS.md`.

## Global Constraints

- **Never send email, post to Slack, or send through Resend.** Tests use the fakes (`packages/gmail/test`, `packages/slack/test/support/fake-slack.ts`, `packages/resend/test/support/fake-resend.ts`).
- **Never run the real `claude`, OpenRouter, Anthropic, Linear or the relay** from a test or a check. Daemon tests use `fakeClaude` (`packages/events-daemon/test/workflow-describe.test.ts` 120–158) and `startFakeModelProvider`.
- **Every scratch or test run injects a temporary home and secret store**, never the real `~`, Keychain or `~/.claude`.
- **No real mail, addresses, tokens or client secrets** in code, fixtures or commits. Examples use `example.com`, "Acme", "Sam".
- **Sender- and model-written text is outside text** everywhere: `UntrustedText` / `OutsideText` in the window, the untrusted envelope towards a model, never markdown, links or HTML.
- **Desktop runtime code uses no `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` or `sendBeacon`** (`apps/desktop/test/repo-rules.test.ts` 86–94).
- **cue-ui tokens only**: no hex, `rgb()` or raw px in a `className`; icons from `lucide-react` as props.
- **Plain words on screen** (memory "screens in plain words"): say what it is, what to do, what happens; no ids where a sentence fits (`describeStep`).
- **CLI–MCP parity:** every new command has a `capabilities.json` row naming its operation; person-only ones are `status: "exception"` with `mcp: null`.
- **Checks are lean:** run the tests of the packages you touch, `tsc` for them, and Biome on your files after your last edit. Not `pnpm verify`, not the release dry run, not e2e. Node tests run with `node --test --test-reporter=tap <files>`.
- **Shells:** zsh doesn't word-split `$VAR`; use `bash -c` for lists. Stop a process by its pid, never by a pattern.
- **Git:** commit on your own branch in your own worktree. Never push, never touch `main` or another track's worktree.
- **Install, when a worktree has no `node_modules`:** `CI=true pnpm install --frozen-lockfile --filter '!@agentcomms/events-laya-runtime'`, with `PATH=/opt/homebrew/bin:$HOME/.hermes/node/bin:$HOME/.cargo/bin:$PATH`.

## Review Focus

1. **Stop, leaving the builder, or closing the window during a turn** must leave no `claude` running. Owner: D5 (Rust kills the CLI's process group) and D1 (the CLI ends `claude`'s group on SIGTERM). Test: D1's "SIGTERM ends the fake's group", D5's "cancel kills the group".
2. **A model answer that parses but overreaches:** unknown step ids in `highlight` or `step`, six questions, five choices, 5,000-character strings, a `case` naming a type the trigger doesn't take. It must be trimmed or dropped, never shown raw or crashing. Owner: D2. Test: D2's "v2 answer is bounded and filtered".
3. **One bad case in Run all:** a case whose type the trigger doesn't take, or a draft that doesn't parse, gives that case an `error`, and the other cases still run. Owner: T2. Test: T2's "one case's error doesn't stop the others".
4. **Real judge calls:** none unless `realJudges`; at most 20 in a Run all, with the count said. Owner: T2. Test: T2's "real judges are counted and capped at 20".
5. **A real message in a case** renders as outside text in every place it shows (list row, detail, examples card, conversation), and no MCP tool reaches a case. Owner: U-B (rendering), T1 (rows). Tests: U-B's "real case text renders as outside text", T1's capability-row test.

---

## Track L — one layout (desktop only)

Worktree `.agentcomms-wt/v037-r3-l`, branch `feat/0.37-r3-l`. Spec §5.

### Task L1: grouped sidebar
**Files:** modify `apps/desktop/src/copy.ts` (SECTIONS → `SECTION_GROUPS`), `apps/desktop/src/Shell.tsx` (128–136); test `apps/desktop/src/test/sidebar-groups.test.tsx`.
**Interfaces:** Produces `SECTION_GROUPS: readonly { label: string; sections: readonly { screen: Screen; label: string; isNew?: true }[] }[]` with the five groups and order of spec §5.1 (Settings inside "This Mac"). `SECTIONS` stays as the flattened list for existing readers.
- [ ] Test: the sidebar renders five `Sidebar.Section`s labelled Today, Conversations, Automations, Agents, This Mac, with the screens in §5.1's order; Search still lights Messages.
- [ ] Implement; run `npx vitest run src/test/sidebar-groups.test.tsx` → PASS; commit.

### Task L2: Workflows, Judges and Deliveries as screens; Events goes
**Files:** modify `copy.ts` (`Screen`: add `judges`, `deliveries`; remove `events`), `App.tsx` (screen map), `navigation.tsx` (`Destination`, `askFor`), `screens/workflows/Workflows.tsx` (a screen of its own rendering `RulesTab`'s content), `screens/Events.tsx` (split: export `JudgesScreen`, `DeliveriesScreen`; the tabs go); create `screens/Deliveries.tsx` (two sections, "Who gets events" = `SubscribersTab`, then "What was delivered" = `DeliveriesTab`); test `src/test/screens-split.test.tsx`; update tests that open Events on a tab.
- [ ] Test: each of Workflows, Judges, Deliveries opens from the sidebar as its own screen with its own title and help; no tab list; every former `askFor('events', { tab })` lands on the screen.
- [ ] Implement; vitest on the new and touched tests → PASS; commit.

### Task L3: Settings → Event service
**Files:** modify `screens/Settings.tsx` (a section "Event service" second, after "This app"), move `events/Watching.tsx`'s `Watching` and `WatchWords` and `Events.tsx`'s `Service` into `components/EventServiceSettings.tsx`; `components/TakingSettings.tsx` 79 ("Switch it on in Settings → Event service"); `takeDestination('settings', …)` gets `section: 'event-service'`; test `src/test/event-service-settings.test.tsx`.
- [ ] Test: Settings shows Event service second, with the switch, pause/resume, watching on/off, restart, Full Disk Access and watch words; a `Destination` to `settings`/`event-service` scrolls there.
- [ ] Implement; vitest → PASS; commit.

### Task L4: one banner when the service is stopped
**Files:** create `hooks/use-event-service.ts`, `components/ServiceBanner.tsx`; modify `screens/Screen.tsx` (`ScreenFrame` takes `service?: string`, the page's consequence, and renders the banner above the content when not running) and the screens of §5.3 with their consequence; remove the raw `EVENTS_NOT_RUNNING` rendering where a list fails for that code (show its empty state); test `src/test/service-banner.test.tsx`.
**Interfaces:** Produces `useEventService(): { state: 'running' | 'starting' | 'stopped' | 'failed' | 'paused'; start(): Promise<void> }` from `useAppData()`'s `eventService` and `events`.
- [ ] Test: stopped → each §5.3 screen shows "The event service is stopped, so <its consequence>." with Start it (calls `setEventService(true)`) and Details (to Settings → Event service); running → no banner; Queue failing with `EVENTS_NOT_RUNNING` shows its empty state, not the code.
- [ ] Implement; vitest → PASS; commit.

### Task L5: one width rule
**Files:** modify `screens/Screen.tsx` (`width: 'full' | 'reading'`, default `full`, never centred; `reading` caps at the measure, left-aligned) and every `ScreenFrame` caller (Settings, Updates → `reading`; the rest `full`); the People person page's `PageShell width="wide"`; test `src/test/width-rule.test.tsx`.
- [ ] Test: no screen renders centred content (`mx-auto` absent on frame content); Settings and Updates cap at the measure; Your agents, Overview, Accounts, Approvals, Doctor are full.
- [ ] Implement; vitest on all desktop tests that render screens → PASS; `tsc`; Biome; commit.

---

## Track D — Describe it as a conversation (event service, CLI, Rust)

Worktree `.agentcomms-wt/v037-r3-d`, branch `feat/0.37-r3-d`. Spec §1.2–§1.5, §1.10, §1.11.

### Task D1: `claude` streams, keeps a session, and has no 120-second wall
**Files:** modify `packages/events-daemon/src/domain/claude-cli.ts`; test `packages/events-daemon/test/workflow-describe.test.ts` (extend `fakeClaude` with modes `stream`, `quiet-after`, `trickle`).
**Interfaces:** Produces
`runClaudeTurn(options: { prompt: string; system: string; session: { id: string; resume: boolean }; folder: string; onFrame: (frame: DescribeFrameV1) => void; signal: AbortSignal; idleMs?: number /* 120_000 */; boundMs?: number /* 900_000 */ }): Promise<{ text: string; model: string | null; session: { id: string; folder: string } }>`.
Pinned flags: today's minus `--no-session-persistence`, plus `--output-format stream-json --verbose --include-partial-messages`, plus `--session-id <id>` on a first turn or `--resume <id>` after. `folder` = `<state>/describe/`, made `0700`. Refusal codes: `DESCRIBE_IDLE` ("Claude stopped answering for 2 minutes. Your conversation is kept: send a message to carry on."), `DESCRIBE_BOUND`, `DESCRIBE_STOPPED` ("Stopped. Send a message to carry on.").
- [ ] Tests: flags (no `--no-session-persistence`; `--session-id` then `--resume`); cwd is the folder, mode `0700`; stream events become `writing` frames (at most every 250 ms) and `thinking` frames (≤ 2,000 chars); a fake silent for `idleMs` ends with `DESCRIBE_IDLE` and its words; `boundMs` with `DESCRIBE_BOUND`; aborting `signal` ends with `DESCRIBE_STOPPED` and kills the fake's process group (spawned `detached: true`; kill `-pid`); the 256 KiB cap on the final text; "SIGTERM to the CLI ends the fake's group".
- [ ] Implement; run the file → PASS; commit.

### Task D2: answer version 2
**Files:** modify `packages/events-daemon/src/domain/describe-brief.ts` (`DESCRIBE_ANSWER_SCHEMA` v2, `DESCRIBE_BRIEF` text, `readDescribeAnswer`, `describePrompt` for turns), `runtime/workflow-describe.ts` (result v2; read request v2; step ids filtered against the parsed draft); keep v1 requests answering v1 results; tests in `workflow-describe.test.ts`.
**Interfaces:** Consumes `DescribeRequestV2`, produces `WorkflowDescribeResultV2` (`apps/desktop/src/workflows/conversation-types.ts`, mirrored as daemon types in `runtime/workflow-describe.ts`). Bounds: `say` ≤ 600, ≤ 5 questions, `question` ≤ 300, `why` ≤ 200, ≤ 4 choices (label ≤ 80, detail ≤ 120), ≤ 6 `highlight`, question `id` `^[a-z][a-z0-9-]{0,31}$`; a `case` whose `message.type` the trigger doesn't take is dropped. The brief tells the model: name steps with plain ids, ask one thing per question with `why`, give choices with a detail, use `case` for a scenario, and `highlight` the steps a reply is about.
- [ ] Test "v2 answer is bounded and filtered": over-long strings trimmed at a word boundary with "…", sixth question dropped, fifth choice dropped, unknown ids dropped from `highlight` and `step`, bad `case` dropped; a v1 request still answers v1.
- [ ] Implement; run → PASS; commit.

### Task D3: the repair loop and `--progress ndjson`
**Files:** modify `packages/events-daemon/src/operations/workflow-describe.ts` (turn loop: brief → turn → read+check → up to two repair turns), `cli/program.ts` 713–743 (`--progress ndjson`); tests in `workflow-describe.test.ts` and a CLI test beside it.
**Interfaces:** frames in spec §1.11 order: `session`, `stage:reading`, `stage:names`, `stage:writing`, `writing`…, `stage:checking`, (`stage:repairing` with detail "2 problems")…, `stage:asking`, then `result` as the last line. Key providers emit `stage:waiting-provider` with detail "OpenRouter"/"Anthropic". With a session, a turn sends the model only the turns it hasn't had and the draft only when given.
- [ ] Tests: the fake answering `matched` on a condition gets one repair turn carrying the parser's message and line, and its second answer is the result with `repairs: 1`; two failed repairs return the problems with `repairs: 2`; `--progress ndjson` prints frames then the result last, one JSON per line; without it, one document as today.
- [ ] Implement; run → PASS; commit.

### Task D4: `cli_stream` in Rust
**Files:** modify `apps/desktop/src-tauri/src/commands.rs` (commands `cli_stream`, `cli_stream_cancel`, registered in `lib.rs`), `runner.rs` (a streaming run: stdout read line by line; every line but the last parsed and sent on the channel; the last line is the result as `parse_output` reads it), `allowlist.rs` (`EventsWorkflowDescribe` accepts the v2 request and adds `--progress ndjson` when streamed; only it may stream), `state` (running streams by id → child pid); Rust tests.
**Interfaces:** `cli_stream(call: Call, stream_id: String, on_frame: tauri::ipc::Channel<serde_json::Value>) -> Result<CliResult, AppError>`, `cli_stream_cancel(stream_id: String) -> Result<(), AppError>`. The CLI is spawned in its own process group (Unix `process_group(0)`, cancel = `killpg(SIGTERM)` then `SIGKILL` after 2 s; Windows `taskkill /T /F /PID`). Bounds: a line over 64 KiB or 8 MiB in all ends the call with `AppError` "Describe it sent more than the app takes." The main window's close and the builder's unmount call cancel (window side in Track U-A).
- [ ] Tests: a fake launcher printing three frames then a result: three frames arrive in order and the result settles; a 65 KiB line ends it; cancel kills the group (the fake's child is gone); a non-streaming call kind is refused.
- [ ] Implement; `cargo test` in `apps/desktop/src-tauri` for the new tests → PASS; commit.

---

## Track T — test cases, real examples, a simpler version (event service, CLI, Rust allowlist)

Worktree `.agentcomms-wt/v037-r3-t`, branch `feat/0.37-r3-t`. Spec §2, §3.5, §4.

### Task T1: cases are kept
**Files:** modify `packages/events-daemon/src/store/migrations.ts` (v35 `workflow-test-cases-v1`, spec §2.2); create `packages/events-daemon/src/store/workflow-cases.ts` (`WorkflowCaseStore`), `src/runtime/workflow/cases.ts` (validation, limits), `src/operations/workflow-cases.ts`; wire `runtime/control-operation-registry.ts`, `runtime/owner.ts`, `cli/program.ts` (`workflow cases list|show|add|update|remove|forget-real`), `capabilities.json` (rows `events-daemon.rule.cases-<verb>`, `status: "exception"`, `mcp: null`); tests `test/workflow-cases.test.ts`.
**Interfaces:** Produces `WorkflowCaseStore` with `list(ruleId)`, `get(caseId)`, `add(ruleId, input: WorkflowCaseInputV1): WorkflowCaseV1`, `update(caseId, input)`, `remove(caseId)`, `forgetReal(ruleId): number`, `setLast(caseId, result: CaseResultV1)`. Ids `c_<16 hex>`. Limits: 200 per workflow (`CASES_FULL`), text ≤ 8,000, ≤ 10 attachments, name ≤ 80, expect steps checked only at run. Removing a workflow removes its cases (in the same transaction as the rule's removal).
- [ ] Tests: migration 35 applies after 34 and sets `schema_version` 35; add/show/list/update/remove; the 201st add is refused with `CASES_FULL`; forget-real removes only `source.kind === 'real'`; removing the workflow removes its cases; each command refuses an agent origin (`PERSON_SETUP_ONLY`); the capability rows exist with `mcp: null` and `verify:parity` passes for them.
- [ ] Implement; run the file and `test/capability-audit.test.ts` → PASS; commit.

### Task T2: running cases
**Files:** create `packages/events-daemon/src/runtime/workflow/case-run.ts`; modify `flow-test.ts` (export what the run needs: `tryFlow` with its `answer` hook), `operations/workflow-cases.ts` (`workflowCasesRun`), `cli/program.ts` (`workflow cases run [<workflow>] -`, stdin `CasesRunRequestV1`), the registry, owner, capability row; tests `test/workflow-case-run.test.ts`.
**Interfaces:** Produces `runCase(input: { rule: CanonicalFullRuleDocument; kase: WorkflowCaseInputV1; caseId: string | null; judge: FlowJudge | null; budget: { left: number } }): Promise<CaseResultV1>` and `runCases(request: CasesRunRequestV1, ruleId: string | null): Promise<CasesRunResultV1>`. The event: the trigger's catalogue example 0 for `message.type` with the case's fields set (Slack: `author`, `channel`, `text`, `files[].name`; Gmail: `from`, `subject`, `snippet`/`body`, `attachments[].filename`), sanitised by `sanitiseSenderFields`, fresh ids. Steps as spec §2.3. `wentWrongAt`: the last step on the path from which the expected end (with the `through` steps still to pass, in order) was still reachable in the graph — where the run went another way; for a failed `not-started` case, `trigger`.
- [ ] Tests: the trigger not matching → `started: false`, passing a `not-started` case; a condition evaluated for real both ways; a judge answering from `answers`, then `yes` by default; route/find/wait answering from `answers`, then their first outcome; `ends-at` with `through` passing and failing with the right `wentWrongAt`; "one case's error doesn't stop the others" (a wrong type, and an unparseable document each give `error`); "real judges are counted and capped at 20" (the fake model provider counts 20 calls for 25 judge steps, the rest answer `yes` and the result says so); `keep: false` writes no `last`; nothing else is written (row counts of every table but `workflow_test_cases` unchanged).
- [ ] Implement; run → PASS; commit.

### Task T3: real examples from the record, and classifying hits
**Files:** create `packages/events-daemon/src/runtime/workflow/examples.ts`, `src/operations/workflow-examples.ts`; CLI `workflow examples -` (stdin `ExamplesRequestV1`); registry, owner, capability row (`exception`); tests `test/workflow-examples.test.ts`.
**Interfaces:** Produces `findExamples(request: ExamplesRequestV1): ExamplesResultV1`. With `hits: null`: the retained messages the event service holds for the trigger's accounts within `since`, each built into a `CaseMessageV1`. With `hits`: those. Each runs the trigger (T2's event building + `matchesRuleCondition`): `might-start` when it matches, else `close`. Newest first, `might-start` first, at most `limit` (≤ 20). `looked` in words.
- [ ] Tests: record candidates for the trigger's account only; `since` honoured; hits classified both ways; the limit; text fields come back sanitised.
- [ ] Implement; run → PASS; commit.

### Task T4: a simpler version
**Files:** create `packages/events/src/flow/simplify.ts` (pure, exported from the package index), `packages/events-daemon/src/operations/workflow-simplify.ts`; CLI `workflow simplify -`, MCP `events_rule_simplify` in `mcp/server.ts`, capability row `events-daemon.rule.simplify` with both; tests `packages/events/test/simplify.test.ts`, daemon CLI test.
**Interfaces:** Produces `simplifyFlow(rule: CanonicalFullRuleDocument): SimplifyResultV1` with the four rules of spec §4.1; each proposal's `why` in plain words naming steps with `describeStep`; `all` = every proposal applied, or null when none.
- [ ] Tests: each rule found on a fixture; never proposes removing a start-session, worktree, deliver, notify or raise; arrows into a removed step re-point to its single next step; `all` parses and passes `checkRuleDocument`; MCP and CLI answer the same.
- [ ] Implement; run → PASS; commit.

### Task T5: the app's calls
**Files:** modify `apps/desktop/src-tauri/src/allowlist.rs` (Rust `Call` variants and argv for every `Call` added in `ipc.ts` at `160f9f58`: the cases, examples and simplify calls with their stdin documents; `GmailSearch` → the Gmail launcher's `search <query> --inbox <inbox> --limit <n>` with JSON output, `SlackSearch` → the Slack launcher's `search <query> --workspace <ws>` with its limit flag — check each CLI's own `search` options in `packages/gmail/src/cli/program.ts` 1071 and `packages/slack/src/cli/program.ts` 1193 and use them exactly); the minimum CLI version for the new events calls is 0.37.0; Rust tests.
- [ ] Tests: argv for each new variant; stdin documents bounded at 256 KiB; a query over 500 characters refused.
- [ ] Implement; `cargo test` for the new tests → PASS; commit.

---

## Track U-A — the conversation and the split canvas (desktop)

Worktree `.agentcomms-wt/v037-r3-ua`, branch `feat/0.37-r3-ua`. Spec §1.1, §1.6–§1.9, §1.11–§1.12. Read the designer as builder W left it (`apps/desktop/src/screens/workflows/`, commit `6c4304ff`) and the Design canvas boards 1–3 (described in the spec). Build against `bridge.cliStream` and the fake bridge; the Rust side is Track D's.

### Task UA1: step sentences on every box
**Files:** the designer's canvas box component (`screens/workflows/` — the node renderer), `workflows/canvas.ts`; test `src/test/step-sentences.test.tsx`.
- [ ] Test: every step box shows `describeStep`'s sentence as its title, the id small beneath; Try it's and the properties' step names use the sentence too.
- [ ] Implement; vitest → PASS; commit.

### Task UA2: the conversation panel
**Files:** create `screens/workflows/conversation/Conversation.tsx`, `conversation/frames.ts` (frame reader and stage words), `conversation/use-conversation.ts` (the turn state machine over `bridge.cliStream`), `conversation/read-describe-v2.ts` (reads `WorkflowDescribeResultV2` at the edge); replace `screens/workflows/Describe.tsx`'s panel; tests `src/test/conversation.test.tsx`.
**Interfaces:** Consumes `bridge.cliStream`, `bridge.cliStreamCancel`, `DescribeRequestV2`, `DescribeFrameV1`, `WorkflowDescribeResultV2`. Produces `useConversation(ruleId: string | null): { turns; activity; question; send(turn: DescribeTurnV2): void; stop(): void; session: { id: string; folder: string } | null; draft: string | null; highlight: readonly string[] }`. Stage words exactly as spec §1.1; the error words exactly as spec §1.3; "Open in Claude" copies `cd '<folder>' && claude --resume <id>` through `bridge.copyText`. Unmounting cancels a running turn.
- [ ] Tests: frames appear as activity lines in order with the moving mark on the last; `thinking` is a collapsed line that opens; Stop calls `cliStreamCancel` and shows "Stopped. Send a message to carry on."; a `DESCRIBE_IDLE` failure shows its words; unmount cancels; the session id from the result is sent on the next turn; `say` renders as plain text; closing Describe it and opening it again on the same workflow offers "Carry on the last conversation" (spec §1.12).
- [ ] Implement; vitest → PASS; commit.

### Task UA3: one question at a time
**Files:** create `conversation/QuestionCard.tsx`; test `src/test/question-card.test.tsx`.
- [ ] Tests: chips per question (answered ✓, current, to come) and pressing one goes there; keys 1–4 pick, Enter goes on; Something else's text marks the answer `typed: true`; Skip leaves it to the agent; the review lists every answer with Change; Send answers sends one `answers` turn.
- [ ] Implement; vitest → PASS; commit.

### Task UA4: the split canvas
**Files:** create `screens/workflows/SplitCanvas.tsx` (Now | Draft, the marks), `workflows/compare.ts` (`compareDrafts(now: JsonDocument | null, draft: JsonDocument): Map<string, 'new' | 'changed' | 'same'>` by step id and canonical JSON); modify the designer to show it while Describe it is open and fold the palette; tests `src/test/split-canvas.test.tsx`.
**Interfaces:** Produces `SplitCanvas` props `{ now: JsonDocument | null; draft: JsonDocument; marks: { undecided: readonly string[]; asked: string | null; highlight: readonly string[]; path?: readonly { step: string; n: number }[] }; onPick(stepId: string): void; hideNow: boolean }`. Track U-B's simplify view uses it with `now` = yours and `draft` = the simpler.
- [ ] Tests: Now shows the saved version read-only, "Nothing saved yet." for a new one; new/changed marks with their words; dashed undecided; the asked step highlighted; Hide Now; the palette folds and comes back.
- [ ] Implement; vitest → PASS; commit.

### Task UA5: talking about a step, and a case played out
**Files:** modify `Conversation.tsx` (the "Talking about" chip), `SplitCanvas` pick → topic; create `conversation/PlayedCase.tsx` (runs a question's `case` with `eventsWorkflowCasesRun` `keep: false`, numbers the path, the "Playing out a case" strip, "Keep this as a test case"); test `src/test/talk-and-case.test.tsx`.
- [ ] Tests: pressing a draft step shows the chip and the next message carries `about`; × clears it; pressing a highlighted step's name in the agent's reply selects it on the canvas; a question with a `case` runs it inline and marks the path ①②③; answering with "Keep" adds a case (`eventsWorkflowCaseAdd`, `source: conversation`) for a saved workflow, or holds it for the first save of a new one.
- [ ] Implement; vitest → PASS; `tsc`; Biome; commit.

---

## Track U-B — test cases, real examples, a simpler version (desktop)

Worktree `.agentcomms-wt/v037-r3-ub`, branch `feat/0.37-r3-ub`, started after Track L lands (it shares the toolbar). Spec §2.5, §3.1–§3.4, §4.2. Uses `SplitCanvas` from UA4 once merged.

### Task UB1: the Test panel
**Files:** create `screens/workflows/test/TestPanel.tsx`, `test/CaseForm.tsx`, `test/use-cases.ts`, `test/read-cases.ts`; replace Try it's toolbar button and panel; the toolbar score; the review line; tests `src/test/test-panel.test.tsx`.
- [ ] Tests: the list with marks and words; Run all (asks first when real judges would be called, with the count); pressing a case lights its path; the failed strip's words; New case starts from the trigger's catalogue example; the form's answers per outside step; "Should not start" / "Should end at"; the toolbar's "8 of 9 cases pass"; "real case text renders as outside text"; an unsaved workflow's cases held and added on first save; Ask Describe it to fix the draft opens the conversation with the failed case as the topic.
- [ ] Implement; vitest → PASS; commit.

### Task UB2: Find real examples
**Files:** create `test/RealExamples.tsx`, `test/search-hits.ts` (Gmail and Slack search results → `ExampleHitV1`); the consent offer in the conversation (sends an `examples` turn); tests `src/test/real-examples.test.tsx`.
- [ ] Tests: what was looked through, in words; candidates one at a time, might-start first; Yes runs it and asks whether the end is right; No adds a `not-started` case; Skip; "Added so far"; the consent offer and that only picked examples are sent.
- [ ] Implement; vitest → PASS; commit.

### Task UB3: a simpler version
**Files:** create `screens/workflows/simplify/SimplifyPanel.tsx`, `simplify/check.ts` (`checkProposal(current, proposal, cases): Promise<{ same: number; total: number; differs: string[] }>` using `eventsWorkflowCasesRun` `keep: false` on both); tests `src/test/simplify-panel.test.tsx`.
- [ ] Tests: rule proposals with no cases show "No test cases to check it against; this rule can't change what the workflow does."; an agent's proposal with no cases isn't offered; a proposal whose cases differ isn't offered; "12 of 12 cases still pass"; Use ① only applies one; Use the simpler version puts it in the draft; nothing saves.
- [ ] Implement; vitest → PASS; `tsc`; Biome; commit.

---

## Integration (the lead)

- [ ] Merge L, D, T, U-A, U-B into `feat/0.37` in that order; resolve `ipc.ts`, `allowlist.rs`, `program.ts`, `capabilities.json`, `copy.ts`.
- [ ] Run: the events-daemon and events package tests touched, the desktop vitest suite, `tsc` for both, Rust tests for the new commands, Biome.
- [ ] One security review of the round (spec §6), while the owner tries the build.
- [ ] Build the owner's test app: `scripts/local-test-release.sh feat/0.37`, then give the owner what to try, in plain words. No release step until they say it works.
