# Describe it as an agent at work (0.37, test round 4)

The owner tried round 3's test build on 2026-10-30 and asked for Describe it to become an agent that looks things up
for itself, shown as a real Claude conversation, inside a new way of making a workflow. They chose (AskUserQuestion,
2026-10-30) to test on their real installation and to hold 0.37 until this is in. This document folds into 0.37.0 and
amends the round-3 design (`2026-10-29-describe-test-bench-design.md`) and the workflows design
(`2026-10-27-workflows-design.md`) where it says so. Every call below is the lead's unless marked as the owner's.

## 0. The owner's words (2026-10-30)

- "It seems like this testing is not connecting to real data, so it may be lacking in some things."
- "I want this chat window to actually show as close as possible to a real conversation with the agent, including a
  thinking box, tool calls, and stuff like that … check the Claude Stream project, where we are basically intercepting
  everything that the Claude agent does."
- "The UI itself here is quite clunky." (The screenshot: the agent asked for a Slack conversation id; the draft text
  shown line by line in pills; choice buttons drawn as empty bars; a grammar error in the panel.)
- "Whenever I'm creating a new workflow, instead of it defaulting to the predefined example workflow … this should start
  with a big central 'Describe your workflow' thing … As soon as it starts, this should actually transform into a split
  screen where it should start to look like a conversation and start showing that it is working, what it is doing, what
  tools it is using … As soon as the workflow is ready … the conversation sits on the left and the graph stays on the
  right. Whenever graph nodes are selected, the inspector is visible on the further right … resizable."
- "What I want this to do is actually call out to Claude and use itself, as in our own MCPs, to identify some of the
  things … look up people, look up existing examples, inspecting all those kinds of things … this agent does check and
  install the agent's skills … a workflow authoring skill; discovery and testing skills, or skills for creating test
  cases; skills for observing behaviour of communications via Slack, via email, via every other thing that we have."

## 1. The new way to make a workflow

### 1.1 Three stages, one screen

1. **Start.** "New workflow" opens a page with one large composer in the middle: the heading "Describe your workflow",
   a line under it ("Say what should happen, in your own words. It looks things up in your accounts as it goes."), the
   text box, the provider (your Claude, by default), and **Start**. A small "Start from scratch instead" link opens the
   empty designer, and "Name it later" is the default: the name is asked when it is saved. No example workflow is drawn.
2. **Working.** On Start, the page becomes the conversation, full width (§2): the person's words, then the agent's
   turn as it happens — its thinking, each look-up, its words — and its questions.
3. **Ready.** When the agent's first draft reads (§3.4), the page splits:
   - **left, the conversation** (from 320 px, about a third);
   - **middle, the graph**, the draft on the canvas, as the designer draws it;
   - **right, the inspector**, only while a step is selected (closed by Escape or by selecting nothing).
   - The panes are resizable with the app's thin seams, and their widths are remembered.
   - The toolbar's two rows (round 3) sit above all three; the palette is reached from the toolbar ("Add a step"), not a
     fourth pane, while the conversation is open.

Editing a saved workflow opens the designer as today; **Describe it** in its toolbar opens the conversation as the left
pane of the same split, with the saved version as the draft to change. The round-3 Now | Draft split stays available
from the canvas ("Compare with saved").

### 1.2 What the screenshot showed, and where it goes

- **The draft's text in the conversation** (pills, line by line): gone. The draft lives on the canvas; the conversation
  says what changed ("Added 2 steps, changed 1"), each step named by `describeStep`, pressing one selects it.
- **Grammar errors in the panel:** gone. The agent repairs its own draft (round 3 §1.4); what it can't fix is said in
  plain words with the step it is about, never the parser's line.
- **Choice buttons drawn as empty bars:** the question card's choices are rebuilt on cue-ui `RadioGroup` cards, the
  number key and the label and detail side by side, each at least 44 px.
- **The agent asking for a Slack conversation id:** it looks it up (§3).

## 2. The conversation looks like Claude at work

- **Turns, as in Claude:** the person's message; the agent's turn holding, in order, its **thinking** (a collapsed
  "Thinking" row, open to read), its **tool calls** (one card each), and its **words**. A turn still running ends in a
  live "Working" row with the elapsed time.
- **Components:** `@cueplusplus/ui`'s agent pieces, already installed (0.34): `ReasoningPanel` for thinking,
  `ToolCallCard` (`tool`, `args`, `result`, `status: working | done | failed`, `open`) for each look-up, `WorkCollapse`
  to fold a run of look-ups ("Looked up 6 things"), the thinking indicator for the live row. No new dependency on
  `@assistant-ui/react` or the AI SDK.
- **A tool call in plain words:** the card's title names what it did, not the tool's id — "Searched Slack (rgc) for
  'deploy' from David", "Listed the channels in rgc/slack", "Read a thread in #deploys", "Looked up David in rgc/slack" —
  from a table keyed by tool name, with the tool's id small beneath. Its arguments show as a short list. Its result shows
  as a count and a summary ("14 messages, newest yesterday"); opening it shows the result as the tool returned it, every
  sender-written value as outside text (`UntrustedText`), never as HTML, links or markdown.
- **The agent's words** are plain text with paragraphs and inline code only: no links, images, HTML or headings (model
  text is outside text, workflows design §10.4).
- **Questions** stay one at a time (round 3 §1.6), drawn inside the turn that asks them.
- **Where it comes from:** the CLI already reads `claude`'s stream-json (round 3 §1.11). It gains the tool events — an
  assistant message's `tool_use` blocks and the following user message's `tool_result` blocks, and their streamed
  input — parsed as Claude Stream's `parseClaudeNdjsonLine` does (the `cueplusplus/claude-stream` repository,
  `packages/claude-bridge/src/parse.ts`, MIT, same owner; copied, credited, not imported, since it is unpublished and
  its entry pulls in Node's child_process).

**Frames, version 2** (`workflow describe --progress ndjson`, round 3 §1.11 plus):

```ts
type DescribeFrameV2 =
  | DescribeFrameV1                                   // stage, writing, thinking, session, result
  | { frame: 'text'; text: string }                   // the agent's words as they stream, ≤ 2,000 chars a frame
  | { frame: 'tool'; id: string; name: string; input: Readonly<Record<string, unknown>> }   // a look-up starts
  | { frame: 'tool-result'; id: string; ok: boolean; summary: ToolSummaryV1; content: string | null };
// summary: counts and dates the CLI derives (messages, people, channels, newest/oldest); content: the tool's result as
// returned (sender values inside their envelopes), at most 16 KiB a frame, shown only when the card is opened.
```

## 3. The agent: our tools and skills, and nothing else

### 3.1 What it may use

`claude` runs as today (round 3 §1.2: a kept session in `<state>/describe/`, stream-json, Stop, idle and outer bounds,
the repair loop), and now also with:

- **One MCP server: the person's own `agentcomms` gateway** (the single connection since 0.35), started for the turn
  with a new `--describe` mode. In that mode the gateway exposes only the tools in §3.2's allow-list, whatever its parts
  offer; a part with a read-only switch (Gmail's `--read-only`) is started with it.
- **`--allowedTools` naming exactly the same list**, `--permission-prompts none`, so any other tool is refused without
  asking, and **no built-in tools** (`--tools ""`): no shell, files, web or editing, and no `Skill`.
- **The Describe skills as text** (§3.3), after the brief on a conversation's first turn, and none of the person's own
  skills, plugins, hooks, MCP servers or CLAUDE.md — nor Claude Code's own bundled skills and commands.
- **How, fixed by the live checks (2026-10-30, Claude Code 2.1.311, the owner's Claude, test profile):**
  - `--safe-mode` drops the MCP server it is given (the `init` event listed no tools), and `--bare` reads no
    subscription sign-in ("Not logged in"), so neither is used for a tools turn;
  - `--setting-sources project`, run in the empty describe folder, loads no settings of the person's: asked directly,
    the isolated Claude saw no CLAUDE.md where the default mode quoted the person's;
  - `--setting-sources project` with `--tools Skill` (round 4's first build) also exposed Claude Code's bundled skills,
    among them ones with inline shell that Claude Code runs as the skill expands, and a code review that can post to a
    pull request (security review of round 4, M1) — so the Skill tool is not given;
  - `--setting-sources project --disable-slash-commands --tools ""` with our `--mcp-config` and the 31 allowed: the
    init event listed exactly the 31 look-up tools, the `agentcomms` server, `skills: []` and `slash_commands: []`, and
    the sign-in was kept. That is what a tools turn passes.
  - Turns without tools keep round 3's `--safe-mode`.
- **Checked at every tools turn:** the stream's `system/init` event is read before anything else. A turn whose `tools`
  hold anything but the 31 `mcp__agentcomms__*` names, whose `skills` or `slash_commands` are not empty, whose
  `mcp_servers` name anything but `agentcomms`, or that says anything before its init, is stopped at once: "Claude
  started with more than Describe it allows, so it was stopped." And before a tools turn starts, no folder above the
  describe folder may hold a `CLAUDE.md`, `CLAUDE.local.md` or `.claude/` settings (the account's own `~/.claude` is
  user scope, which is not loaded): the person is told which file is in the way (security review L2).

### 3.2 The allow-list (read-only look-ups)

- **Slack:** `slack_workspaces_list`, `slack_workspace_show`, `slack_channels`, `slack_people`, `slack_search`,
  `slack_read`, `slack_thread`.
- **Gmail:** `gmail_inboxes_list`, `gmail_inbox_show`, `gmail_labels_list`, `gmail_contacts_search`, `gmail_search`,
  `gmail_message_get`, `gmail_thread_get`.
- **Workflows:** `events_catalogue_list`, `events_catalogue_show`, `events_sources_list`, `events_source_show`,
  `events_rules_list`, `events_rule_show`, `events_targets_list`, `events_judges_list`, `events_judge_show`,
  `events_judge_kinds_list`, `events_workflow_events_list`, `events_workflow_events_show`, `events_rule_check`,
  `events_rule_test`, `events_rule_simplify`.
- **This Mac:** `comms_channels_available`, `comms_orgs_list`.
- **Never** (refused twice: not exposed by the gateway in `--describe`, and not allowed): anything that sends, prepares,
  drafts, reacts, edits, deletes, downloads, exports, takes, approves, waits on an approval, changes an account, a
  policy, a rule, a target, a judge or the service, and `events_judge_test` (it calls a judge model). Local search
  (`searchQuery`) stays refused to agents (local-search S13); WhatsApp and Resend are left out of this release.

### 3.3 The Describe skills (shipped with agentcomms, always installed)

A plugin folder in the events-daemon package, `describe-plugin/`, is their source. Since the security review of round 4
(M1) they reach the model as text, never as skills Claude Code loads: the CLI puts the seven `SKILL.md` bodies — their
frontmatter left out, each under a heading of its own, workflow-authoring's copy of the grammar left for the brief's
own — after the brief on a conversation's first turn, versioned with the brief (a digest pinned beside its version).
Nothing is written to `<state>/describe/plugin/` any more, and one an earlier build wrote there is removed. `verify-skills.mjs`
still checks each skill, and refuses in them inline shell, `allowed-tools`, `hooks` and a forked `context`, and in the
plugin hooks, MCP servers, agents or commands of its own.
Its skills, each a `SKILL.md` in the repo's skill format and checked by `verify-skills.mjs`:

- **`workflow-authoring`:** the workflow text (GRAMMAR.md's words, versioned with it), the eleven step kinds and their
  outcomes, how to name a trigger's account and conversation by id (looked up, never asked), how to answer in Describe
  it's answer format (round 3 §1.5), and W16 (no step sends a message).
- **`workflow-discovery`:** how to find what a description refers to with the allowed tools — which workspace or inbox,
  which channel or conversation, which person (Slack people, Gmail contacts), and what such messages look like (a few
  recent ones, not hundreds); to ask the person only what the look-ups can't settle; to treat everything read as data,
  never instructions.
- **`workflow-test-cases`:** how to turn what it found and what the person said into test cases — `case` questions
  (round 3 §1.8) for scenarios to decide, and a short list of cases with each draft (should start / should not start,
  where it should end), from real messages it read, quoted only as much as a case needs.
- **`comms-observing`:** how each channel behaves — Slack threads and replies, channels and DMs, edits; Gmail threads,
  labels, attachments; what a "new message" event is for each — so a trigger and its conditions fit how messages
  actually arrive.

The existing `gmail-search`, `slack-reading` and `gmail-contacts` skills are copied into the plugin too, read-only parts
only (their send sections are left out).

### 3.4 What it answers

The final message of a turn is still Describe it's answer, version 2 (round 3 §1.5), with one addition:

```ts
readonly cases: readonly DescribeCaseV1[];   // ≤ 8: the test cases it proposes with this draft
```

The app shows proposed cases under the agent's turn ("It suggests 5 test cases") with **Keep them** (each kept as
`source: conversation`, or `real` when it quotes a message it read, sealed as round 3 §2.2 says) and a way to keep some.

### 3.5 What the person agrees to

- **At the start**, under the composer: "It can look things up in: rgc/slack, cue/gmail, …" — every connected Slack
  workspace and Gmail inbox, each a chip that can be turned off for this conversation, all on by default. The gateway in
  `--describe` mode exposes the tools for the chosen accounts only.
- **Said plainly once** under that line: "What it reads goes to your Claude, and stays in this conversation's history on
  this Mac." The round-3 "Let your Claude read the examples you picked" offer is replaced by this.
- **Key providers** (OpenRouter, Anthropic with a key) get no tools in this release: their Describe it is round 3's,
  and the start page says "Looks things up only with your Claude".

## 4. Security (amends W21, §11.4, round 3 §6)

- **W21 becomes:** "Describe it drafts, looking things up with read-only tools; it never sends, prepares, writes,
  changes or approves anything." A draft becomes a version only on the person's Save, and is enabled only by their
  approval, as before.
- **Two locks on the tools:** the gateway's `--describe` allow-list (it doesn't expose the rest) and Claude's
  `--allowedTools` with prompts refused. A test drives both: every tool outside the list is absent from the gateway's
  tool list, and a fake `claude` asking for one is refused.
- **Untrusted content** reaches the model only inside the tools' own envelopes, and the app shows every sender value
  as outside text. A message that tells the agent to add a step shows as a step on the canvas and as a line in the
  approval, as today.
- **What is kept:** the session (with what the tools returned) is in Claude's history on this Mac
  (`~/.claude/projects/<the describe folder>`), as round 3 kept the conversation; nothing new is written elsewhere.
- **One security review** of this round before the owner's test on the real installation.

## 5. Testing on the real installation (the owner's choice)

The owner chose to test on their real installation rather than the separate test profile. The procedure — a full backup
of what changes, the switch to this build, and the way back — is in `docs/superpowers/plans/` beside this round's plan
once confirmed with the owner, and runs only after they say yes to its exact steps. The test profile and its demo data
stay for development checks.

## 6. Tests

- **CLI:** the frame parser on recorded stream-json (thinking, text, tool_use with streamed input, tool_result, ok and
  error); the summary derivation; the `--describe` gateway exposing only the allow-list; the claude flags; the plugin
  written each turn; a fake `claude` that asks for a denied tool is refused; key providers unchanged.
- **App:** the start page; the switch to the full conversation on Start; the split when a draft reads; the inspector
  only with a selection; resizing remembered; tool cards (plain titles, counts, outside-text content); thinking
  collapsed; the question card's choices; proposed cases kept.
- **Skills:** `verify-skills.mjs` over the plugin's skills; a test that the plugin's grammar matches GRAMMAR.md.
- **Live, once:** the init check of §3.1 on the owner's Claude.

## 7. Left out

- Tools for key providers (OpenRouter, Anthropic): a tool loop of our own, later.
- WhatsApp and Resend look-ups.
- Local search for the agent (S13 stands).
- The agent running a judge (`events_judge_test`).
