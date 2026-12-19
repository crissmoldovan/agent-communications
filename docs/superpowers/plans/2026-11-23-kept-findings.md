# Kept findings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Discover's findings are kept, sealed, by the event service; Workflows lists them as Found by Discover; the
list head's find searches workflows and findings by meaning; Describe it offers the closest one.

**Architecture:** One new sealed table in the event service (migration 48) with a store; Discover's run upserts into
it; seven person-only wires (list, show, writeup, remove, restore, made, find) behind CLI commands the desktop app's
allowlist calls. A find engine (words + local Ollama embeddings, fused) answers find. The app adds a group, a page and a
card. Task 0 pins the shared types on the lead first; then four builders work in parallel worktrees: **S1** (service
store and wires), **S2** (find engine), **A** (desktop list, page, pane, allowlist), **D** (Describe it).

**Tech Stack:** Node 22 TypeScript (strip-types), `node:sqlite`, `node:test`; React 19 + cue-ui, vitest; Rust (Tauri
allowlist).

**Spec:** `docs/superpowers/specs/2026-11-23-kept-findings-design.md` (read it whole; section numbers below are its).
Board: `docs/prototypes/2026-11-16-screens/workflows-kept-findings.html` + `.notes.md`.

## Global Constraints

- Every builder reads the lead's builder rules (`backups/notes/builder-rules.md`, beside the repository) and `AGENTS.md` first and follows them
  (worktree only, no real data, no attribution, scoped tests, installs, browsers, staging by path).
- Nothing is stored unsealed: every finding text, message text, ref and write-up is inside `encrypted_record`.
- Bounds (spec §4): 50 items-and-facts per finding (newest), 2,000 item keys, 500 kept findings per workspace, 20 kept
  shown to the model per ask, purge 30 s after remove, Undo toast 8 s.
- Constants: `FIND_NEAR = 0.45` (service), `SUGGEST_NEAR = 0.6` (app), find debounce 250 ms, Describe debounce 600 ms
  and at least 3 words, embed timeout 5,000 ms.
- All seven wires are person-only, `mcp: null`, version gate `0.37.0` (as Discover's).
- Screen copy exactly as the spec and board: "Found by Discover", "Found", "Found again", "New", "Choose a workflow",
  "Choose one", "Removed" + "Undo", "Matched words only · the local model isn't running" / "· no local model is set up" /
  "· the model isn't on this Mac", "Discover found this", "Use what was seen", "Not this", "You wrote", "Make it a
  workflow…", "Not useful", "These aren't kept: the event service's key isn't available.", "Couldn't write what was
  seen", "Try again". Main buttons are `variant="primary"` (drawn as words); no other new button style.
- Kept texts are enveloped on every read and shown with the app's `UntrustedText`; "You wrote" is the person's own.
- No release process: no version bumps, tags, PRs or dry runs.

## Review Focus

1. **Ollama hangs** during find: find answers in words mode with `note: 'not-running'` within the 5 s embed timeout;
   the list head never waits longer. → S2 Task S2.2 test `a hanging embedder falls back to words in time`.
2. **Typing fast** in find or Describe: an older answer arriving after a newer one never replaces it. → A Task A.3
   test `a stale find answer is dropped`; D Task D.1 test `a stale suggestion answer is dropped`.
3. **Another workspace's id**: show, writeup, remove, restore and made with an id kept under another workspace answer
   `missing` and change nothing. → S1 Task S1.3 test `an id from another workspace is missing`.
4. **Event service not running** when Workflows opens: the workflows still list; the Found by Discover group is absent;
   no error page. → A Task A.3 test `the list stands when the findings can't be read`.
5. **A run that finds nothing** in a group with kept findings leaves them all as they were. → S1 Task S1.2 test
   `a run with no findings keeps the group's kept ones`.

---

## File Structure

| File | Track | Responsibility |
|---|---|---|
| `packages/events-daemon/src/domain/discover-findings.ts` | 0 (types), S1 (parsers) | wire types, limits, request parsers |
| `packages/events-daemon/src/runtime/find/types.ts` | 0 | `FindEngine` contract between S2 and S1 |
| `packages/events-daemon/src/store/discover-findings.ts` | S1 | `DiscoverFindingStore`: sealed rows, upsert, bounds, purge |
| `packages/events-daemon/src/store/migrations.ts` | S1 | migration 48 |
| `packages/events-daemon/src/runtime/workflow-discover.ts` | S1 | upsert after a run; kept shown to the model; dismissed retired |
| `packages/events-daemon/src/domain/workflow-discover.ts` | S1 | item `ref`, `again`, `kept`, `notKept`, brief and answer schema |
| `packages/events-daemon/src/runtime/discover-findings.ts` | S1 | the seven operations' service side (list…made, find documents) |
| `packages/events-daemon/src/operations/discover-findings.ts` | S1 | client functions for the CLI (one per wire) |
| `packages/events-daemon/src/runtime/find/engine.ts` | S2 | words + meaning + fuse |
| `packages/events-daemon/src/runtime/find/ollama-embed.ts` | S2 | `localEmbedderState`: presence check + `/api/embed` over the pinned loopback |
| `packages/core/src/index.ts` | S2 | export `fuse`, `nearest`, `RRF_K`, `searchModelProfile`, `SearchModelProfile` |
| `apps/desktop/src/ipc.ts` | 0 (types), A | call kinds and V1 types |
| `apps/desktop/src-tauri/src/allowlist.rs` | A | `Call` variants, argv, stdin, version arms, test rows |
| `apps/desktop/src/screens/workflows/discover/*` | A | request refs, kept ids, notKept line, remove/restore |
| `apps/desktop/src/screens/events/RulesTab.tsx` (+ new `screens/workflows/found/*`) | A | group, Show, Sort, find, page |
| `apps/desktop/src/screens/workflows/conversation/Start.tsx`, `WhatWasSeen.tsx`, `Views.tsx` | D | card, You wrote |
| `apps/desktop/src/screens/workflows/test/discover-examples.ts`, `WorkflowEditor.tsx` | D | made, examples re-offered |

## Pinned interfaces (Task 0, committed on the lead before any builder starts)

### Task 0: Shared types (lead)

**Files:**
- Create: `packages/events-daemon/src/domain/discover-findings.ts` (types and limits only)
- Create: `packages/events-daemon/src/runtime/find/types.ts`
- Modify: `apps/desktop/src/ipc.ts` (new kinds and types; optional new fields on Discover's)
- Modify: `apps/desktop/src/workflows/discover-writeup-types.ts` (`DiscoverSeedV1.findingId?`, `.typed?`)

- [ ] **Step 1: Write the daemon types** — exactly these names:

```ts
// domain/discover-findings.ts
export const KEPT_FINDING_ID: RegExp; // /^fnd_[0-9a-f]{16}$/
export const KEPT_LIMITS: { itemsPerFinding: 50; itemKeys: 2000; perWorkspace: 500; shownToModel: 20; purgeMs: 30_000 };
export type KeptMark = 'new' | 'again' | null;
export interface KeptItemRef { sourceId: string; userId: string | null; files: readonly string[] }
export interface KeptFindingRowV1 { id; title /*env*/; source: 'slack' | 'mail' | 'sessions'; place /*env*/; count: number;
  last: string | null; firstFoundAt: string; foundAt: string; mark: KeptMark; made: string | null }
export interface KeptExampleV1 { channel: 'slack' | 'mail'; account: string; ref: KeptItemRef /* files enveloped */;
  place /*env*/; author: string | null /*env*/; at: string; answered: string | null /*env*/; did: string /*env*/ }
export interface KeptFindingV1 extends KeptFindingRowV1 { you /*env*/; words /*env*/; steps: readonly WorkflowDiscoverStep[];
  from: readonly { name: string /*env*/; bot: boolean }[]; provider: AnalyseChoice | null; writeup: WorkflowWriteup | null;
  examples: readonly KeptExampleV1[] }
export type KeptFindingsListResult = { kind: 'findings'; findings: readonly KeptFindingRowV1[] };
export type KeptFindingShowResult = { kind: 'finding'; finding: KeptFindingV1 } | { kind: 'missing' };
export type KeptFindingWriteupResult = WorkflowWriteupResult | { kind: 'missing' };
export type KeptFindingChangeResult = { kind: 'done'; id: string; changed: boolean } | { kind: 'missing' };
export type FindNote = 'no-model' | 'not-local' | 'not-running';
export interface FindHitV1 { id: string; near: number | null }
export type WorkflowFindResult = { kind: 'found'; mode: 'meaning' | 'words'; note: FindNote | null;
  workflows: readonly FindHitV1[]; findings: readonly FindHitV1[] };
// requests: { workspace } · { workspace, id } · { workspace, id, provider? } · { workspace, id, ruleId } · { workspace, words ≤ 500 chars }
```

```ts
// runtime/find/types.ts
export interface FindDocument { kind: 'workflow' | 'finding'; id: string; version: string; text: string }
export interface Embedder { model: string; embed(texts: readonly string[], role: 'query' | 'document'): Promise<Float32Array[]> }
export type EmbedderState = { kind: 'ready'; embedder: Embedder } | { kind: 'words'; note: FindNote };
export interface FindEngine { find(words: string, documents: readonly FindDocument[]): Promise<Omit<WorkflowFindResult, 'kind'>> }
```

- [ ] **Step 2: Write the app types** in `ipc.ts`, mirroring with `V1` names (`KeptFindingRowV1`, `KeptFindingV1`,
  `KeptExampleV1`, `WorkflowFindV1`, `FindNoteV1`), and a new union `KeptFindingsCall` joined into `Call`:

```ts
| { kind: 'workflowFindingsList'; workspace: string }
| { kind: 'workflowFindingShow'; workspace: string; id: string }
| { kind: 'workflowFindingWriteup'; workspace: string; id: string; provider?: AnalyseProvider }
| { kind: 'workflowFindingRemove'; workspace: string; id: string }
| { kind: 'workflowFindingRestore'; workspace: string; id: string }
| { kind: 'workflowFindingMade'; workspace: string; id: string; ruleId: string }
| { kind: 'workflowFind'; workspace: string; words: string }
```

  Optional additions to today's types: `WorkflowDiscoverItemV1.ref?: { sourceId: string; userId: string | null; files: string[] }`;
  `WorkflowDiscoverFindingV1.kept?: { id: string; again: boolean } | null`; the `findings` arm's `notKept?: 'NO_KEY' | null`
  (and `dismissed` made optional, removed by A). `DiscoverSeedV1.findingId?: string | null; typed?: string | null`.

- [ ] **Step 3: Typecheck** — `pnpm -C apps/desktop run typecheck` and
  `bash -c 'cd packages/events-daemon && pnpm exec tsc --noEmit -p .'`: both exit 0.
- [ ] **Step 4: Commit** `feat(events): kept findings — the shared types the four tracks build against`.

**CLI argv (pinned for S1 and A):** `workflow findings list --workspace <w>` · `workflow finding show <id> --workspace
<w>` · `workflow finding writeup <id> --workspace <w> [--provider <p>]` · `workflow finding remove <id> --workspace <w>` ·
`workflow finding restore <id> --workspace <w>` · `workflow finding made <id> --rule <ruleId> --workspace <w>` ·
`workflow find -` (stdin `{"workspace","words"}`). Wires: `workflow-findings-list`, `workflow-finding-show`,
`workflow-finding-writeup`, `workflow-finding-remove`, `workflow-finding-restore`, `workflow-finding-made`,
`workflow-find`. Output as `workflow discover dismiss` prints today.

---

## Track S2 — find engine (worktree `.agentcomms-wt/v037-kf-s2`, branch `feat/0.37-kf-s2`)

### Task S2.1: Core exports

**Files:** Modify `packages/core/src/index.ts`; Test `packages/core/test/search-exports.test.ts` (create).
- [ ] Test `core exports the ranking and model formats`: `typeof fuse === 'function'`, `RRF_K === 60`,
  `searchModelProfile('qwen3-embedding:0.6b')?.dimensions === 512`, and `profile.query('x') !== profile.document('x')`
  when the profile has both formatters (use the profile's own formatter names from `models.ts`).
- [ ] Run it (fails), add the exports, run it (passes), `pnpm -C packages/core run build`, commit
  `feat(core): export search's fusion and model formats for the event service's find`.

### Task S2.2: The engine

**Files:** Create `packages/events-daemon/src/runtime/find/engine.ts`; Test `packages/events-daemon/test/find-engine.test.ts`.
**Interfaces:** Consumes `FindDocument`, `EmbedderState`, `FindEngine` (Task 0). Produces
`createFindEngine(options: { embedderState: () => Promise<EmbedderState>; embedTimeoutMs?: number }): FindEngine` and
`export const FIND_NEAR = 0.45`.
- [ ] Tests (fake embedder returning fixed unit vectors):
  - `words: every query word must prefix a document word` — "inv rec" matches "Invoices from recruiters", not "invoices".
  - `words: rarer words rank first` (core's `ln((N−n+½)/(n+½))`, summed).
  - `meaning: a document at cosine ≥ 0.45 matches without a shared word; one at 0.44 does not`.
  - `results keep two groups, each closest first, near = cosine in meaning mode and null in words mode`.
  - `fused by reciprocal rank, k = 60` (a word-only hit and a meaning-only hit order as `fuse` orders them).
  - `vectors are reused until the document's version or the model changes` (embed called once for two finds; again
    after `version` changes; again after the embedder's `model` changes).
  - `a hanging embedder falls back to words in time` (never-resolving embed; answer within 5,000 ms + 500, `mode:
    'words'`, `note: 'not-running'`).
  - `words state passes its note through`.
- [ ] Implement; NFKC + lower case + split on non letter/digit (`\p{L}\p{N}`); vectors in a `Map` keyed
  `kind|id|version|model`; one batch `embed` for the missing ones per find.
- [ ] Run, commit `feat(events): find — workflows and kept findings by words and meaning`.

### Task S2.3: The local embedder

**Files:** Create `packages/events-daemon/src/runtime/find/ollama-embed.ts`; Test `packages/events-daemon/test/find-ollama-embed.test.ts`.
**Interfaces:** Produces `localEmbedderState(input: { url: string | null; model: string | null }): Promise<EmbedderState>`.
- [ ] Tests against a loopback fake Ollama (`node:http` on `127.0.0.1`, port 0):
  - `no model set → words, no-model`; `a model not in core's reviewed list → words, no-model`.
  - `nothing answering → not-running`; `model missing from /api/tags → not-running`.
  - `a remote model (remote_model or remote_host in /api/tags) → not-local`.
  - `an Ollama older than 0.35.0 that has the model → ready` (no `/api/version` gate).
  - `embed posts {model, input, truncate: true, keep_alive: '10m'} (+ dimensions when the profile asks) with the
    profile's query or document format, and returns unit vectors`.
  - `a non-loopback address is refused before any connection` (reuse `localSetupEndpoint`'s refusal).
- [ ] Implement over the event service's pinned connection (as `runtime/local-model-status.ts`'s `exchange` does), never
  core's `OllamaClient`; reuse its `modelState` reading of `/api/tags` (export it from `local-model-status.ts` if needed).
- [ ] Run, biome, `pnpm exec tsc --noEmit -p .` in events-daemon, commit
  `feat(events): find — the local embedder, over the event service's own loopback connection`.

---

## Track S1 — store and wires (worktree `.agentcomms-wt/v037-kf-s1`, branch `feat/0.37-kf-s1`)

### Task S1.1: Migration 48 and the store

**Files:** Modify `store/migrations.ts`, `store/aad.ts` (`PRIMARY_KEY_COMPONENT_COUNTS`), `store/records.ts`
(`RECORD_LAYOUTS`), `packages/core/src/events-kept-live.ts`, `scripts/verify-b3-writer-inventory.mjs`,
`test/b3-guard-manifests/secrets.json`; Create `store/discover-findings.ts`; Tests `test/migration-48.test.ts`,
`test/discover-findings-store.test.ts`.
**Interfaces:** Produces `class DiscoverFindingStore` with
`list(workspace): Promise<KeptFindingRowV1[]>`, `show(workspace, id): Promise<KeptFindingV1 | null>` (clears mark),
`upsert(input: KeptUpsert): Promise<{ id: string; again: boolean }>`, `remove`, `restore`, `made(workspace, id, ruleId)`,
`setWriteup(workspace, id, writeup, provider)`, `basis(workspace, id)` (the kept group, authors, items, facts for a
write-up), `forFind(workspace): Promise<{ id; version; text }[]>`, `purge(now)`; `KeptUpsert` as spec §5 (finding,
group, items with refs, facts, provider, match: `{ again: string | null; fingerprintCandidates: string[] }`).
- [ ] Tests: `migration 48 creates discover_findings from 47 and sets schema_version 48`; `the record is sealed (no
  title bytes in the row)`; `bounds: 51st item drops the oldest; 2,001st key drops the oldest; 501st finding drops the
  one found longest ago`; `remove hides at once; restore inside 30 s brings it back; purge after 30 s deletes the row`;
  `made hides it from list and find, keeps it for show`; `no cipher → upsert refuses with NO_KEY and writes nothing`;
  `kept-live classifies discover_findings as workflow_test_cases is (replace)`; `the dismissed file is deleted at
  start`.
- [ ] Implement; per-table HKDF key via `EventRecordCipher` as `workflow-cases.ts` does; ids `fnd_` + 16 hex.
- [ ] Run the two tests plus `test/b3-writer-quiescer.test.ts`, `test/owner-disable-on-start.test.ts`,
  `test/database.test.ts`, `node scripts/verify-b3-writer-inventory.mjs`; commit
  `feat(events): kept findings — migration 48 and the sealed store`.

### Task S1.2: A Discover run keeps what it finds

**Files:** Modify `domain/workflow-discover.ts`, `runtime/workflow-discover.ts`, `operations/workflow-discover.ts`,
`cli/program.ts`, `control-operation-registry.ts`, `owner.ts`, `capabilities.json`, `test/capability-audit.test.ts`;
Tests `test/workflow-discover-kept.test.ts` (+ update the existing `test/workflow-discover-*.test.ts`).
- [ ] Tests: `an item's ref is parsed (sourceId ≤ 200, userId or null, ≤ 10 files ≤ 200) and never in the model's
  input`; `kept ones of the group are shown as k1… inside the envelope, at most 20, most recently found first`;
  `again names a kept one → merged, mark again`; `again on an unsent id reads as null`; `fingerprint matches only a kept
  one not shown`; `a row made in this run is never matched`; `again named twice → first merged, second new`; `covered
  and timed are not kept (kept: null)`; `a merge keeps the first title, unions item keys, clears the write-up when keys
  were added`; `a re-run over the same items adds nothing to the count`; `a run with no findings keeps the group's kept
  ones`; `no cipher → every kept null, notKept NO_KEY`; `the result has no dismissed`.
- [ ] Remove the dismissed list, `discover dismiss|undismiss` (CLI, wires, owner dispatch, operations, capability rows
  and audit rows); add `again` to the answer schema and the brief ("answer `again` when a finding is the same repeated
  task as a kept one, even worded differently"), in both the hosted and subscription prompts.
- [ ] Run the touched discover tests, `capability-audit`, `pnpm verify:parity --strict`; commit
  `feat(events): Discover keeps what it finds; Not useful no longer remembered`.

### Task S1.3: The seven wires

**Files:** Create `runtime/discover-findings.ts`, `operations/discover-findings.ts`; Modify `cli/program.ts`,
`control-operation-registry.ts`, `owner.ts`, `capabilities.json`, `test/capability-audit.test.ts`
(`EXPECTED_DISCOVER_ROWS`), `skills/agentcomms-events/SKILL.md` (Human-only boundaries, exact reasons), the B3 contract
(`b3-control-v1.schema.json`, fixtures, seeded results, `scripts/verify-events-phase-e-prerequisites.mjs` pins and a
paragraph), `test/b3-contract-type-drift.test.ts` lists; Tests `test/discover-findings-wires.test.ts`.
**Interfaces:** Consumes `DiscoverFindingStore` (S1.1); `FindEngine` via `createFindEngine` and `localEmbedderState`
(S2 — in this worktree use a stand-in `FindEngine` behind the Task 0 type; the lead swaps in S2's at integration, one
line in `owner.ts`). Produces the wires with the Task 0 results.
- [ ] Tests: `list leaves out removed, keeps made rows with made set (the app keeps them out of the group), and deletes made ones whose workflow is removed`; `find's documents leave out removed and made`; `show clears the
  mark`; `writeup builds from the kept basis, keeps the answer, and a second call does not ask again`; `a failed
  writeup keeps nothing`; `remove/restore/made answer changed false when nothing changed`; `an id from another
  workspace is missing`; `find documents: a workflow's name + latest rule text (1,000 chars), a finding's title, you,
  words and write-up lines, never messages`; `find words are limited to 500 characters`; `each wire refuses inside an
  agent's shell and an MCP server's process (person-only)`.
- [ ] Implement; `writeup` reuses `workflowWriteupInput` and the provider choice of `workflow discover writeup`; the
  workflows for find are read as `workspaceWorkflows` reads them.
- [ ] Run the new test, `capability-audit`, `b3-contract-type-drift`, `b3-consumer-contract`, `place-names`,
  `pnpm verify:parity --strict`, `pnpm verify:skills` (no new issue over 15), `node scripts/verify-events-phase-e-prerequisites.mjs`;
  commit shared files (capabilities, B3 pins) in their own commit.

---

## Track A — desktop list, page, pane (worktree `.agentcomms-wt/v037-kf-a`, branch `feat/0.37-kf-a`)

### Task A.1: Allowlist and IPC

**Files:** Modify `apps/desktop/src-tauri/src/allowlist.rs`, `apps/desktop/src/ipc.ts`.
- [ ] Rust tests: a sample and an argv/binary/timeout row for each of the seven kinds (argv exactly as pinned; `workflow
  find -` with stdin); the Discover request validator accepts `ref` and refuses a `sourceId` over 200, an 11th file, a
  file name over 200; the two dismiss variants are gone; version arm `0.37.0` for each.
- [ ] Remove `workflowDiscoverDismiss`/`Undismiss` from `ipc.ts` and the allowlist; make `kept`, `notKept` required on
  the wire types; drop `dismissed`.
- [ ] `cargo test --lib -- allowlist::`, `cargo clippy --all-targets -- -D warnings`, app typecheck; commit.

### Task A.2: The Discover pane

**Files:** Modify `screens/workflows/discover/DiscoverWorkflows.tsx`, `discover-workflows-model.ts`, their copy; Tests
`src/test/discover-workflows.test.tsx`, `discover-workflows-model.test.ts`.
- [ ] Tests: `each item sent carries its ref (Slack ts or Gmail id, the author's U… id, file names)`; `Not useful
  removes the kept finding, the toast reads Removed with Undo for 8 s, Undo restores`; `notKept NO_KEY shows the one
  line`; `the pane's ⓘ says findings stay in Workflows under Found by Discover`; `a run's end asks the list to read
  again` (a callback the list passes); `Make it a workflow… from the pane puts the finding's kept id in the seed's
  findingId` (null when it wasn't kept).
- [ ] Implement; the KEPT map stays only for the pane's run view.
- [ ] Run the two test files; commit.

### Task A.3: Found by Discover in the list, Show, Sort, find

**Files:** Modify `screens/events/RulesTab.tsx`, `screens/workflows/Workflows.tsx`; Create
`screens/workflows/found/FoundRows.tsx`, `found/use-kept-findings.ts`, `found/use-find.ts`, `found/copy.ts`; Tests
`src/test/kept-findings-list.test.tsx` (create), update `events-rules.test.tsx`.
- [ ] Tests: `the group sits under the workflows with its count, rows as the board (title; "Mail · 7 times · last 3
  days ago"; Found / Found again / New pills, no dots)`; `Show lists Found by Discover last under a line; empty
  choices left out; only-found shows All and Found by Discover`; `Sort is Latest first and Name, A to Z, inside each
  group`; `find calls workflowFind after 250 ms and shows both groups closest first`; `words mode shows the matching
  line for each note`; `a stale find answer is dropped`; `only found ones: the group, not the empty page; nothing open
  reads Choose one`; `the list stands when the findings can't be read`; `opening a New or Found again row clears its
  pill after show`.
- [ ] Implement; findings read on open, after a run, after remove/restore/made; a `current` selection that can hold a
  finding id beside a rule id.
- [ ] Run the new and updated tests, `width-rule`, `no-left-highlight`, `repo-rules`; commit.

### Task A.4: A found one's page

**Files:** Create `screens/workflows/found/FoundPage.tsx`, `found/seed-of-kept.ts`; Tests `src/test/kept-finding-page.test.tsx`.
**Interfaces:** Produces `seedOfKept(finding: KeptFindingV1, writeup: WorkflowWriteupV1 | null): DiscoverSeedV1` with
`findingId = finding.id`, examples from `finding.examples` (from: `Name <U…>` when `ref.userId`, attachments from
`ref.files`), `request` null.
- [ ] Tests: `the page shows title + ⓘ, Make it a workflow… and Not useful, the meta line (Found 12 Nov · Mail ·
  place)`; `with no kept write-up it asks workflowFindingWriteup once and shows loading, then What was seen`; `a failed
  write-up shows Couldn't write what was seen with Try again, and the rest of the page`; `Examples folded "7 real
  messages", opened: 3 and Show all`; `How often's first line is the app's own`; `Make it a workflow… opens Describe it
  with seedOfKept`; `Not useful removes, toast Removed + Undo; Undo restores and reopens it`; `no kept text is rendered
  as HTML`.
- [ ] Run; commit.

---

## Track D — Describe it (worktree `.agentcomms-wt/v037-kf-d`, branch `feat/0.37-kf-d`)

### Task D.1: The suggestion card

**Files:** Modify `screens/workflows/conversation/Start.tsx`, `conversation/copy.ts`; Create
`conversation/SuggestCard.tsx`, `conversation/use-suggestion.ts`; Tests `src/test/describe-suggest.test.tsx`.
**Interfaces:** Produces `export const SUGGEST_NEAR = 0.6`.
- [ ] Tests: `after 600 ms and 3 words it calls workflowFind`; `offers the top finding at near ≥ 0.6, one card`;
  `nothing at 0.59; nothing in words mode`; `Not this hides that finding for this Describe; another may show`; `not
  shown when the Describe came from a finding`; `a stale suggestion answer is dropped`; `the card shows title and facts,
  ⓘ, Use what was seen (primary) and Not this`.
- [ ] Run; commit.

### Task D.2: Use what was seen, You wrote

**Files:** Modify `conversation/WhatWasSeen.tsx`, `conversation/Views.tsx`, `copy.ts`, the Describe request builder
the seed feeds; Tests `src/test/what-was-seen.test.tsx`, `src/test/describe-suggest.test.tsx`.
- [ ] Tests: `Use what was seen reads show (+ writeup when none kept) and opens What was seen with You wrote on top, the
  person's words not enveloped`; `Start gives Describe it the person's words first, then the write-up`; `the seed
  carries findingId and typed`.
- [ ] Implement; build the seed with A's `seedOfKept` signature (in this worktree a local stand-in with that exact
  signature; the lead keeps A's at integration).
- [ ] Run; commit.

### Task D.3: Made, and examples after a restart

**Files:** Modify `screens/workflows/WorkflowEditor.tsx`, `screens/workflows/test/discover-examples.ts`; Tests
`src/test/from-discover.test.tsx`, `src/test/discover-examples.test.tsx`.
- [ ] Tests: `the first save of a workflow whose seed has findingId calls workflowFindingMade once`; `a cancelled
  Describe calls nothing`; `opening a workflow whose made finding still exists offers the examples not yet cases`;
  `when none waits it calls workflowFindingRemove`.
- [ ] Run; commit.

---

## Integration (lead)

- [ ] Merge S2, then S1 (swap in `createFindEngine` + `localEmbedderState`, the config's `search.model` read with core's
  `readSearchSettings`), then A, then D (keep A's `seedOfKept`). Resolve the known traps: B3 pins and seeded results
  per vector name, capability-audit rows, skills reasons, duplicated unions.
- [ ] Lead check (`backups/notes/lead-check-1123-kf.sh`, one worker): builds of core, events, events-daemon; tsc of
  each and the app; biome on the changed files (under bash); parity --strict; reference; phase-E pins; skills; B3
  writer inventory; Laya E2; the events-daemon tests touched plus `place-names`, `b3-writer-quiescer`,
  `owner-disable-on-start`, `capability-audit`, `b3-consumer-contract`, `b3-contract-type-drift`, `database`; the app
  tests touched plus `repo-rules`, `no-left-highlight`, `csp`, `width-rule`, `untrusted`, `gates`; Rust allowlist
  tests and clippy.
- [ ] Bring in with `bring-in.sh core events-daemon` (backup first). The owner switches the event service off and on
  to load migration 48; then tests the board's flows.
