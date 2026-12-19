# Kept findings (design, 2026-11-23)

Discover workflows' findings stay, in Workflows, until made into a workflow or removed; the list head's find searches
workflows and findings together by meaning; Describe it offers the closest finding while the person writes.

Board: `docs/prototypes/2026-11-16-screens/workflows-kept-findings.html` (states `list`, `show`, `finding`, `find`,
`find-words`, `refound`, `removed`, `describe-suggest`, `seen`, `made`, `only-found`), with its notes
`workflows-kept-findings.notes.md`. Read with: `2026-11-22-discover-workflows-design.md` (this replaces its §6 "what is
kept" and the dismissed list) and `2026-11-22-discover-handover-design.md` (the write-up and the examples, unchanged
except where §9 says).

## 1. Why

The owner, 2026-11-23: "I was expecting those discovered workflows to stay there until forever, basically forever, and
I should be able to semantically search for it. If I'm at the top, I should be able to search for it. When I create a
new one and describe one, and one of these ones matches very closely, it should offer me a suggestion of the
pre-discovered ones."

Their answers to the three questions: kept findings live in the Workflows list as **Found by Discover**, also a Show
choice; the head's find searches both, by meaning (option A); Not useful "just deletes it, and then if I do it again, it
will find it again". On the board: "proceed, build it" — every call in the board's notes stands.

**Success:** a finding seen once is still there after a restart, a week later; typing "receipt" in find shows the
invoice finding; describing "when a supplier sends an invoice…" offers that finding; nothing found is ever lost except by
Not useful or by becoming a workflow.

**Anti-goals:** a second copy of anyone's messages that is not sealed; anything sent off this Mac to search; a dismissal
list that quietly hides findings forever; a suggestion that interrupts (a dialog, a list of five).

## 2. Today, checked in the code (2026-11-23, lead 3b85e5d65)

- Findings live in the app's memory (`DiscoverWorkflows.tsx:334`, `KEPT`), gone when the app quits.
- Not useful is a fingerprint in `<state>/events/discover-dismissed.json` (`runtime/workflow-discover.ts:99`, :580-593),
  consulted after validation (:434-449); wires `workflow-discover-dismiss` / `-undismiss`.
- The fingerprint (`domain/workflow-discover.ts:793-804`) is SHA-256 of workspace, group key, the `from` authors' keys
  and the steps — both chosen by the model, so the same task can get a new one, and two tasks one. Not a reliable "same
  finding" key alone.
- The write-up is asked on each Make it a workflow…, never kept (`DiscoverWorkflows.tsx:873-896`).
- Real test cases are sealed in the event service (`workflow_test_cases`, migration 35; `EventRecordCipher`,
  `store/records.ts:413`, per-table HKDF keys). Discover's examples are not stored anywhere.
- The event service already talks to the local Ollama over its own pinned loopback connection
  (`runtime/local-model-status.ts`, `network/local-endpoint.ts`); nothing calls `/api/embed` there.
- Core Search embeds with the model the person set up (`search.model` in the config, read by `readSearchSettings`,
  exported) and fuses words and meaning by reciprocal rank (`search/rank.ts:91-115`); `fuse`, `nearest` and the model
  list are not exported from `@agentcomms/core`.
- The list head's find is a substring match on the workflow's id (`RulesTab.tsx:812`). Discover is unreleased (0.37),
  so its wires may change without a compatibility path.

## 3. Approaches

| | Where kept | Meaning search | Verdict |
|---|---|---|---|
| **A (chosen)** | the event service's database, sealed like real test cases | the event service embeds through the local Ollama with Search's model, vectors in memory | keeps message copies under the same seal as test cases; one place answers find for workflows and findings |
| B | the app's own storage | the app would need its own embedding path | unsealed copies of other people's messages in app storage; rejected |
| C | core Search's index, as a new kind | Search's own | Search is opt-in and person-filled per channel; findings are not messages; ties Discover to Search being set up; rejected |

**Matching a finding found again** — chosen: the model is shown this group's kept findings (as it is shown the
workspace's workflows for `covers`) and may answer `again: <kept id>`; when it does not, an equal fingerprint in the same
group still matches. Rejected: embedding similarity alone (absent without the local model; thresholds would decide
identity).

## 4. What is kept

A new event-database table, **`discover_findings`** (migration 48), one row per kept finding:

- **Plain columns** (content-free): `id` (`fnd_` + 16 random hex), `workspace`, `group_kind`, `group_key` (the group's
  SHA-256 key as sent today), `fingerprint`, `first_found_at`, `found_at` (last time a run found it), `mark`
  (`new` | `again` | null), `removed_at` (null, or the Not useful time), `made_rule_id` (null, or the workflow made
  from it, §9), `created_at`.
- **Sealed record** (`encrypted_record`, bound to `id`, the table's own HKDF key): `title`, `you`, `words` (as the model
  answered, raw — enveloped again on every read), `steps`, `timed`, `covers` (always null for kept ones), `source`,
  `place` (the group's name), `from` (authors: name, key, bot), `provider` that found it, `items` and `facts` the finding
  cites with their texts exactly as the request carried them, each item's **ref** (§5), `itemKeys` (the distinct
  keys counted, §5), `last` (newest item or fact time), and `writeup` (null until first opened, §8) with its provider.
- **Bounds:** at most 50 items-and-facts kept per finding (the newest; the write-up's own limit), at most 2,000 item
  keys, at most **500 kept findings per workspace** (on overflow the one found longest ago is dropped). No expiry by
  time.
- **Not kept:** findings with `covers` (a workflow does this already) and `timed` ones (can't be a workflow yet) stay in
  the pane only, as today. *(Lead's call.)*
- `events-kept-live.ts` classifies the table exactly as `workflow_test_cases` (`mode: 'replace'`): kept across a
  switch off/on; on a backup restore the live rows win, so a restore never brings back a removed or made finding. The B3 writer inventory, `PRIMARY_KEY_COMPONENT_COUNTS`, `RECORD_LAYOUTS` (key
  rotation) and the database's `schema_version` test take the table.
- **No key:** with no record cipher (the event service's key unavailable), nothing is kept, as real test cases: every
  finding's `kept` is null and the result's `notKept` is `'NO_KEY'`; the pane shows one quiet line, "These aren't kept:
  the event service's key isn't available." Nothing is ever stored unsealed.
- **Retired:** `discover-dismissed.json` is no longer read; the event service deletes it on start (best effort). The
  dismiss / undismiss wires, CLI commands, capability rows and B3 contract entries are removed.

## 5. A Discover run keeps what it finds

- **Request:** each item gains `ref` — what a test case needs to read the message again and match a trigger, as the
  hand-over's examples use it today (`discover-examples.ts:129,166`): `{ sourceId, userId, files }` — the channel's
  message id (Slack ts, Gmail message id; at most 200 characters), the Slack author's `U…` id or null, and the
  attachment names (at most 10, each at most 200 characters; someone else's words, enveloped when read). It is stored
  with the item and **never sent to the model**. Facts have no ref.
- **Item keys** (for counting distinct messages across runs): an item's is SHA-256 of
  `item/1|<source>|<account>|<placeKey>|<yours.at>`; a fact's of `fact/1|<kind>|<at>|<placeKey>|<project>|<author key>`.
  A re-run over the same days adds nothing.
- **Shown to the model:** beside the workflows, this group's kept findings that are not removed — `{ id: 'k1'…,
  title, you }` (run-local ids, the texts inside the envelope), at most 20, most recently found first. The answer's
  finding gains `again: 'kN' | null`; an id not sent reads as null. The brief says: answer `again` when a finding is the
  same repeated task as a kept one, even worded differently.
- **Upsert, per valid finding without `covers` and not `timed`:**
  1. `again` names a kept one → that one; else an equal fingerprint, in the same workspace and group, on a kept one
     that was **not shown to the model in this ask** (past the 20, or cut to fit) → that one; else a new row,
     `mark = 'new'`. A kept one shown and not named is never matched by fingerprint, and a row made earlier in the same
     run is never matched at all. An `again` named twice in one answer merges the first finding; the next is a new row.
  2. Matched: the new items and facts join its own (dedupe by item key, keep the newest 50), `itemKeys` union, `last` =
     the newest, `found_at` = now, `mark = 'again'` unless it is still an unopened `new`. Its title, you, words, steps
     and `from` stay the first ones, so the row stays recognisable *(lead's call)*. When new item keys were added, the
     kept write-up is cleared, so it is written again over the larger set on the next open.
  3. A removed one (inside the Undo window) is not matched; a later run makes a new row.
- **Result:** each finding gains `kept: { id, again: boolean } | null` (null for covered and timed ones); the result
  gains `notKept: 'NO_KEY' | null`. `dismissed` is removed from the result.

## 6. Not useful and Undo

- **Not useful** (on the finding's page and in the pane's ⋯): `workflow finding remove <id>` sets `removed_at`. Every
  read leaves it out at once. A removed row is deleted for good — record and all — 30 seconds after `removed_at`, by the
  next write to the table or the service's start, whichever is first.
- **Undo** (the status line at the window's foot, 8 s, as the board's `removed`): `workflow finding restore <id>` clears
  `removed_at` if the row is still there; the list puts it back where it was and opens it.
- No confirm dialog. Nothing is remembered: a later run can find it again, as a new row.

## 7. Find, by meaning

One wire answers the list head's find for workflows and findings together: **`workflow find`** `{ workspace, words }`
→ `{ mode: 'meaning' | 'words', note: 'no-model' | 'not-local' | 'not-running' | null, workflows: [{ id, near }], findings:
[{ id, near }] }`, each list closest first.

- **Documents:** a workflow's — its name (dashes and underscores read as spaces) and its latest version's rule text, the
  first 1,000 characters; a kept finding's — its title, you, words and, once written, the write-up's lines. Never its
  messages.
- **Words:** NFKC, lower case, split on anything not a letter or digit; a document matches when every query word is a
  prefix of one of its words; scored by rarity (core's `ln((N−n+½)/(n+½))`, summed).
- **Meaning:** the model and address in the config's `search.model` (`readSearchSettings`), from the reviewed list
  only; embedded with the model's `query()` / `document()` formats over the event service's own pinned loopback
  connection (`POST /api/embed`), never core's `OllamaClient`. A document is a meaning match when its cosine is at
  least **`FIND_NEAR` = 0.45**.
- **Fused** by reciprocal rank, k = 60 (core's `fuse`, exported from `@agentcomms/core` with the model list's
  formatters for this). `near` is the cosine in meaning mode, null in words mode.
- **Vectors** live in the event service's memory only, keyed by document, its version (rule version id; finding
  `found_at` + write-up presence) and the model; built on the first find after a start or change, in one batch.
- **Meaning only when:** a model is set in `search.model` (whether Search itself is on or off — the model sees only
  find's words and these documents, on this Mac), and the event service's check of that address answers as core
  Search's `check()` does: Ollama answers `/api/tags`, the model is there, and it is local (not a cloud or remote
  model). Ollama's version is not checked (the 0.35.0 minimum is for decision models).
- **Words only** otherwise: no model set (`note: 'no-model'`), a cloud or remote model (`'not-local'`), anything else
  (`'not-running'`). The app shows one quiet line above the results: "Matched words only · the local model isn't
  running" ("· no local model is set up", "· the model isn't on this Mac"). No button.
- The words never leave this Mac; only the loopback Ollama sees them.

## 8. A found one, opened

- `workflow finding show <id>` returns the kept finding for its page — title, you, words, steps, source, place, from,
  count, last, first/last found, provider, the write-up or null, and the examples (each: ref, place, author, time, the
  message answered and what you did, every text enveloped) — and clears its `mark`.
- **What was seen** is written the first time a found one is opened with no kept write-up: `workflow finding writeup
  <id> [--provider]` builds the write-up request from the kept items, facts, authors and group (today's
  `workflowWriteupInput`, unchanged), asks the provider that found it or the workspace's Analyse account, keeps the
  answer in the record and returns it. While it is written the page shows What was seen as loading; a failure shows
  "Couldn't write what was seen" with Try again, and the rest of the page.
- The page is the board's `finding`: title + ⓘ, **Make it a workflow…** (main, words only), **Not useful**; the meta
  line ("Found 12 Nov" / "Found again today" · "Mail · ana@acme.example"); What was seen in reading form; Examples
  folded ("7 real messages"; opened: the first 3 and Show all). How often's first line is the app's own ("7 times · last
  3 days ago"), then the AI's lines.

## 9. Making a workflow from a kept finding

- **Make it a workflow…** on a found one's page (or in the pane) opens Describe it as today, with the seed built from
  the kept finding (`DiscoverSeedV1` gains `findingId`; its examples come from the kept refs; `request` is no longer
  needed for a kept one, since the event service holds the basis).
- On the workflow's **first save** (a draft counts) the app calls `workflow finding made <id> --rule <ruleId>`: the
  finding gets `made_rule_id` and leaves the list and find at once. If Describe it is cancelled, it stays.
- **Its record stays, hidden, while its examples wait:** the examples become test cases as today (re-read from the
  channel by ref; `from: 'discover'`), once the draft's trigger reads. Opening that workflow again — after a restart
  too — finds its made finding (`workflow findings list` rows carry `made`) and offers the examples that are not cases
  yet, from the kept record, as the Test panel's From Discover group does today. When none waits (each added or
  dropped), the app calls `workflow finding remove <id>` and the record goes as §6. A made finding whose workflow is
  removed is deleted by the next list.
- A later run that finds the same task is answered `covers` by the model, as today, and shows under "A workflow does
  this already" in the pane.

## 10. Describe it offers the closest one

- On Describe it's start page, while the person types (debounced 600 ms; at least 3 words), the app asks `workflow
  find` and takes the findings only.
- **Offered** when the top finding's `near` is at least **`SUGGEST_NEAR` = 0.6** (meaning mode only; in words mode
  nothing is offered) *(lead's call: words alone can't judge "matches very closely")*. One card, never a list, under
  the text box: "Discover found this", the finding's title and facts (source · N times · last), ⓘ (why it's offered),
  **Use what was seen** (main) and **Not this**.
- **Not this** hides that finding's card for this Describe it only; another finding may still be offered.
- **Use what was seen** opens What was seen for that finding (writing it first if needed, §8) with **You wrote** on
  top — the person's own words, theirs (not From outside). Start then gives Describe it both: the person's words first,
  then the write-up, as one description; the seed carries `findingId`, so §9's made applies.
- Not on a Describe it that already came from a finding.

## 11. The list

As the board draws it:
- **Found by Discover (N)** under the workflows, its own group heading; rows: title alone on line one; "Mail · 7 times ·
  last 3 days ago" on line two; the mark where a workflow's status sits — **Found** (quiet grey pill), **Found again**
  (slightly stronger grey), **New** (accent). No dots.
- **Show:** All, the workflow choices that have something, then a line and **Found by Discover**. A choice with nothing
  is left out; All stays. With only found ones: All and Found by Discover.
- **Sort:** **Latest first** (workflows by last run; findings by `found_at`, ties by `last`) and **Name, A to Z**. Sort
  orders inside each group; Found by Discover always stays under the workflows. This replaces this morning's three
  (Where it stands, Name, Did something last). *(Board's call.)*
- **Find:** the head's find calls `workflow find` (debounced 250 ms); results keep the two groups, each closest first;
  the find-words line as §7.
- **Nothing open:** "Choose a workflow"; with only found ones, "Choose one".
- **Only found ones:** the list shows just the group, not the empty page.
- The list reads `workflow findings list --workspace` on open, after a Discover run ends, and after remove, restore and
  made; each row's summary only (no examples).
- The Discover pane keeps showing its run's results as today; its ⓘ and Not useful follow §6; its toast is "Removed"
  with Undo.

## 12. Wires, CLI, parity

All person-only (refused inside an MCP server's process and an agent's shell, like Discover), `mcp: null`, rows in
`capabilities.json`, each calling one function in `packages/events-daemon/src/operations/`:

| CLI | wire | operation |
|---|---|---|
| `workflow findings list --workspace <w>` (rows carry `made: ruleId \| null`) | `workflow-findings-list` | `workflowFindingsList` |
| `workflow finding show <id> --workspace <w>` | `workflow-finding-show` | `workflowFindingShow` |
| `workflow finding writeup <id> --workspace <w> [--provider <p>]` | `workflow-finding-writeup` | `workflowFindingWriteup` |
| `workflow finding remove <id> --workspace <w>` | `workflow-finding-remove` | `workflowFindingRemove` |
| `workflow finding restore <id> --workspace <w>` | `workflow-finding-restore` | `workflowFindingRestore` |
| `workflow finding made <id> --rule <ruleId> --workspace <w>` | `workflow-finding-made` | `workflowFindingMade` |
| `workflow find <words> --workspace <w>` | `workflow-find` | `workflowFind` |

Removed: `workflow discover dismiss` / `undismiss` and their wires. Changed: `workflow discover -` (request `ref`,
result `kept`, no `dismissed`). The app's allowlist (`src-tauri/src/allowlist.rs`) gains a `Call` variant, argv, version
arm (0.37.0) and test rows for each; the B3 control contract (schema, fixtures, regenerated vectors, the phase-E
prerequisites' pins and paragraph), the type-drift and capability-audit tests take the new and removed wires.

## 13. Untrusted text

- Every kept text — title, you, words, write-up lines, message texts, names — is someone else's or derived from it.
  It is stored raw in the sealed record and enveloped on every read, exactly as today's results; the app shows it as
  From outside.
- Kept titles shown to the model for `again` go inside the envelope, with run-local ids.
- The person's own words ("You wrote") are theirs and are not enveloped.
- `ref`s are ids, never shown to the model, never shown on screen.

## 14. Tests that pin it

- Store: migration 48 from 47; sealed record round trip; the bounds (50 items, 2,000 keys, 500 per workspace); purge
  30 s after remove; restore inside the window; the dismissed file deleted at start; the kept-live classification
  (`replace`); no cipher → nothing kept, `notKept: 'NO_KEY'`; a made finding hidden, kept, and deleted once its
  workflow is removed.
- Discover: upsert by `again`, by fingerprint (only for kept ones not shown), new; `again` named twice; no merge into
  a row made in the same run; counts by item key (a re-run over the same items adds nothing);
  covered and timed not kept; the first title kept; write-up cleared when items are added; `ref` never in the model's
  input (a test reads the built input).
- Find: words mode (prefix match, rarity order); meaning mode against a fake loopback Ollama (fixed vectors), `FIND_NEAR`
  cut, fusion order; `no-model` and `not-running`; vectors reused until a version changes.
- Writeup: built from the kept basis; kept; not asked again; a failure keeps nothing.
- Wires: parity, capability audit rows, B3 contract vectors, person-only refusals, the allowlist rows.
- App: the board's states — list with the group and marks, Show, Sort, find results and the words line, the finding
  page (write-up loading then shown; examples folded), Not useful + Undo, only-found, Describe's card (offered at 0.6,
  not in words mode, Not this, Use what was seen with You wrote), made removing the row; no kept text rendered as HTML.

## 15. Decided, and what is left to the builder

**The owner:** the board, as drawn, with its notes' calls; Not useful deletes; find searches both by meaning.

**The lead's calls, which the owner may change:**
- Covered and timed findings are not kept.
- A finding found again keeps its first title and words; its write-up is written again when it gained messages.
- At most 500 kept findings per workspace; no time expiry.
- Describe's card only in meaning mode, at `SUGGEST_NEAR` 0.6; find's meaning cut `FIND_NEAR` 0.45. Both constants are
  tuned on the owner's install.
- Making a workflow hides the kept finding; its record goes once its examples are settled or the workflow is removed.
- An item's `ref` carries the Slack author id and the attachment names, so examples from a kept finding still match a
  trigger after a restart.
- The fingerprint backstop matches only kept findings the model was not shown; a run never merges into a row it made.
- Meaning mode needs only a local model set for Search, not Search switched on.
- With no event key, nothing is kept and the pane says so in one line.
- Vectors are never stored.

**Left to the builder:** the exact SQL of migration 48 and its indexes; the module split inside the event service;
debounce plumbing; how the list's rows share `RowLines`; the find's words tokenizer details beyond §7.

**Later, not in this build:** Discover looking again on its own; meaning search over the findings' messages.
