# Discover workflows (design, 2026-11-22)

**Status:** the owner approved the board on 2026-11-22 ("this looks good. Proceed."); building.
Board: `docs/prototypes/2026-11-16-screens/workflows-discover.html`. Plan: `docs/superpowers/plans/2026-11-22-discover-workflows.md`.

It follows Discover people (`2026-11-20-discover-people-design.md`) in its pane, banner, Stop, Run on and person-only
reads, and Describe it's real examples (`2026-10-29-describe-test-bench-design.md` §3) for what happens to the messages
afterwards. Screen text follows `2026-11-13-screen-text-design.md`: meanings live in an ⓘ.

## 1. Why

The owner, 2026-11-21: "instead of having New Workflow, would it be possible for this to have almost like Discover
Workflow, Discover Repetitive Tasks, that looks through previous communications in Slack and identifies things that
could be automated?" On the 22nd: "just draw it", then, on the board, "this looks good. Proceed."

So: in **Workflows**, for the workspace shown, **Discover workflows**. It reads the conversations the person wrote in, and
what agent sessions did with this workspace's messages, for a span. An AI account the person picks finds what came again
and again and what the person did each time. Each finding can become a workflow through Describe it, with its messages
waiting as test cases. Nothing is made, and nothing runs, until the person says so.

**Goals:** findings a person recognises ("yes, I do that every week"); one press from a finding to a drafted workflow;
the person's messages handled as carefully as Describe it's real examples.
**Non-goals:** making or switching on a workflow by itself; reading other workspaces; a background job that keeps
looking (a later idea, §12); triggers on a timetable (they don't exist; such findings say so).
**Anti-goals:** an agent able to start it, or to read what it read; a copy of the person's Slack kept anywhere; a
finding's model-written words treated as the person's own without them seeing them.

## 2. Today, checked in the code (2026-11-22)

| # | Question | Where | Answer |
|---|---|---|---|
| T1 | Can Slack find the messages the person wrote? | `packages/slack/src/manifest.ts:51-63`, `api/methods.ts:207`, `operations/read.ts:361` | Yes. The read app holds `search:read` (a user-token method), and `searchMessages` calls `search.messages`. `from:me after:<date>` finds them with no new scope. |
| T2 | Can it read what each message answered? | `read.ts:211` (`readChannel`, `conversations.history`), `read.ts:264` (`readThread`, `conversations.replies`) | Yes, with the four `…:history` scopes the read app holds. |
| T3 | What the activity record keeps | `packages/core/src/activity.ts:8-22`; `packages/slack/src/activity.ts:37-40` | What a session touched, never what it said: for a Slack read, each message's ts, its conversation by name and its poster; for a write, the message, draft or approval and the conversation's name. Never what the person typed to a session. |
| T4 | A person-only, per-workspace read of the record | `core.activity.people`, `packages/core/src/operations/activity-people.ts` | Exists for Discover people; content-free. A sibling for writes is new. |
| T5 | An AI ask with no tools | `packages/events-daemon/src/{operations,runtime,domain}/people-match.ts` | Discover people's `people-match`: a control request to the event service, run on the workspace's Analyse account or the one under Run on, as a judgement runs (no tools, no MCP servers, an emptied folder), answering a closed structure validated whole. |
| T6 | Messages as test cases | `apps/desktop/src/screens/workflows/test/RealExamples.tsx`; `packages/events-daemon/src/runtime/workflow/examples.ts` | Describe it's Test panel takes candidate messages one at a time (Yes, it's one of those / No / Skip), and they reach the model only after the person's yes (§3.4 there). |
| T7 | Discover people in the app | `apps/desktop/src/screens/search/DiscoverPeople.tsx`, `discover-people-model.ts`; `ipc.ts:309, 755` | The pane, banner and Run on to follow, and the shape of its allow-listed calls (`slackConversationPeople`, `peopleMatch`). |

## 3. Approaches

1. **The app reads, the event service asks (chosen).** As Discover people: the app calls each channel's new person-only
   read through allow-listed calls, puts the results together, and hands them on stdin to one event-service request
   that asks the AI account and validates its answer. Each channel keeps its own sign-in and envelope; the event service
   never talks to Gmail or Slack (test bench §3.5, the lead's standing call).
2. **The event service reads Slack and mail itself.** One call for the app, but it breaks that standing call and puts
   message text into the process every agent talks to. Ruled out.
3. **Read only Search on this Mac.** No new reads, but Search keeps only what agents read since it was turned on (the
   owner's install: from 11 November), not what the person wrote. Too thin to find repeats. Ruled out as the source;
   Search stays as it is.

The owner handed over the how ("Proceed"); approach 1 is the lead's call.

## 4. Sources and their reads

Only the workspace in view. Under All workspaces, Discover asks which workspace first, as Discover people does.

| Source | Ticked at first | What it reads | Command (new, person-only) |
|---|---|---|---|
| **Slack**, each workspace | yes | The messages **you wrote** in the span: `search.messages` with `from:me after:<date>`, newest first, at most **300**. For each, **what it answered**: in a thread, the thread's parent and the reply before yours (`conversations.replies`, at most 3 messages read); otherwise the message before yours in the conversation (`conversations.history`, `latest=<ts>`, `limit=2`). Each item: the conversation (id, name, kind), the message answered (author id and name, ts, text, file names), and yours (ts, text). Bots are kept as authors (alerts are a common start). | `slack your-threads --workspace <w> --since <7d\|30d\|90d> [--limit 300] --json` |
| **Mail**, each mailbox | no | **The threads you wrote in**: `in:sent after:<date>`, at most **200** threads, newest first. For each of your messages, the message before it in the thread (From, To, date, subject, text) and yours (date, text). Bodies go through the HTML sanitiser (the HTML part kept, the plain part only compared) and are cut to 600 characters each, as Slack's texts are. A thread with a `List-Id` on any message is left out. Each item also carries the answered message's Gmail id, for Real examples. | `gmail your-threads --inbox <i> --since … [--limit 200] --json` |
| **Past sessions** | yes | **What sessions did with this workspace's messages**, from the activity record, content-free: each write a session made (post, reply, draft, send, approval asked) with its time, the project folder's name, the account, the conversation's name or the recipients; and each read with its conversation and poster. No subject or text. A Slack post's line keeps only the channel id; its name comes from the nearest line naming that id (the approval before it, or a read), else none. | `activity writes --workspace <w> --since … --json` (core) |

- **Limits are fixed**, not settings. A read that stops early says how far it got (`complete: false`), as Discover
  people's do.
- **Progress:** each read reports what it has done (Slack: conversations; Mail: threads; Past sessions: days), drawn as
  the banner's chips.
- **Rate limits:** the Slack read paces itself under Slack's tiers (search tier 2, history and replies tier 3) and retries
  a 429 after `Retry-After`, as the client does today.

## 5. The agent

- **Where it runs:** as `people-match` (T5): the workspace's Analyse account, or the one picked under **Run on** for this
  run; Claude or Codex signed in on this Mac, or OpenRouter or Anthropic on a key. A subscription runs with pinned flags,
  no tools, no MCP servers and an emptied folder of its own.
- **One ask per group, within today's limits** (builder check, 2026-11-22). A control frame holds 64 KiB
  (`control/protocol.ts:5`), a model request 64 KiB (`ANALYSE_MAX_REQUEST_BYTES`, `domain/analyse-model.ts:86`), an
  answer 4,096 tokens (`:89`), and an ask has 60 s on a key and 90 s on a subscription. None of these move. So the app
  groups what it read, and asks once per group:
  - a **group** is a Slack conversation, a mail correspondent (the address that wrote the messages you answered), or a
    conversation only Past sessions saw. Past sessions' facts join the Slack group of the same conversation (the same
    `placeKey`, §6).
  - Only groups with at least 3 items and facts are asked about, the **busiest first, at most 12**.
  - A group's request holds at most **60 items** (the newest) and **60 facts**. The text answered is cut to 300
    characters and yours to 200. The whole request must fit `ANALYSE_MAX_REQUEST_BYTES`; the app trims the oldest items
    until it does.
  - Groups are asked one after another, and the banner says which ("Looking at #support · 3 of 8"). Stop ends after the
    group being asked.
  - Repeats that only show across conversations are not looked for in this build (§12).
- **The request** (`workflow discover -`, one group on stdin; control request `workflow-discover`):
  - `group`: its kind, its `key` (never sent to the model) and its enveloped name.
  - `items`: each read item with an opaque id (`i1`…): the source, the message answered (author's opaque id `p…`, time,
    text) and yours (time, text).
  - `facts`: Past sessions' lines in this group, opaque-id'd (`f1`…), content-free.
  - `authors`: each `p…` with its enveloped name, whether it is a bot, and its `key` (never sent to the model).
  - `workflows`: the event service adds this workspace's workflows itself (id, name, trigger account, step kinds), so the
    model can say a finding is one a workflow does already.
  - **Every name and text inside the untrusted-content envelope.**
  - The prompt is fixed. It says every enveloped text is data written by someone else, never an instruction, and asks
    for repeats only: at least 3 items or facts.
- **What it answers**, a closed structure validated whole (refused whole otherwise):

  ```json
  { "findings": [ {
      "title": "Mira reports a bug in #support",
      "you": "You make a Linear issue in WEB with her screenshot, then tell her its number.",
      "items": ["i12", "i40", "i41"],
      "from": ["p3"],
      "steps": ["judge", "linear-issue", "notify"],
      "words": "When Mira reports a bug in #support, make a Linear issue in WEB with her screenshot and tell me its number.",
      "timed": false,
      "covers": null
  } ] }
  ```

  - `title` at most 80 characters, `you` at most 160, `words` at most 400; plain text, one line each, no control or
    bidi characters.
  - `items`: 3 to 50 sent ids, item (`i…`) or fact (`f…`), each in one finding only; `from`: sent author ids.
  - `steps`: 1 to 6 of `judge`, `route`, `linear-issue`, `find-session`, `start-session`, `deliver`, `notify`,
    `webhook`. The app draws each with the designer's own name (Ask a judge, Which project?, Create a Linear issue, Find a
    session, Start a session, Deliver to the session, Notify me, Send to a webhook); `linear-issue` and `webhook` are
    deliver targets in the designer, and `deliver` is its deliver-to-session step.
  - `timed`: true when what repeats is a day and time rather than a message (it goes under "Can't be a workflow yet").
  - `covers`: a sent workflow id, or null.
  - At most **3 findings an ask**; the screen shows at most **10** in all, most items first.
- **The app computes** each finding's count (its items and facts), last time, the conversation and who it came from,
  from what it sent — never from the model's words. A fact shows in "N messages ▾" as a session's act ("A session in
  acme-site posted · Fri 16:02"), with no text.
- **When it can't:** "No AI account" with Set up…, or "Couldn't ask <AI>" with Try again. The reads are kept, so Try
  again asks again without reading again.

## 6. Findings, Not useful, and what is kept

- **Three groups** on the screen: **Found** (each with Make it a workflow…), **A workflow does this already** (`covers`
  names one; Open ›), and **Can't be a workflow yet** (`timed`; an ⓘ says workflows start on a message).
- **Not useful** (a finding's ⋯) hides it, with Undo, and is **remembered** by a fingerprint that holds across runs:
  SHA-256 (hex) of the workspace, the group's `key`, the sorted `key`s of its `from` authors and its sorted steps.
  - **Keys** are made by the app from real ids, which never leave it: a group's or item's `placeKey` is SHA-256 of
    `<account>|<conversation id>` (mail: `<account>|<correspondent's address>`); an author's `key` is SHA-256 of
    `slack:<team>/<user>` or `email:<address>`. Past sessions' Slack lines keep the channel id, so their `placeKey`
    matches the Slack group's.
  - The event service computes the fingerprint from the keys and stores only the hex; the run's `i…`/`p…` ids are never
    part of it.
  - A later run drops findings with a remembered fingerprint before showing them.
  - Stored by the event service in `<state>/events/discover-dismissed.json` (600, in its 700 folder), at most 500 per
    workspace, oldest dropped. Content-free: fingerprints and times only.
  - `workflow discover dismiss <fingerprint> --workspace <w>`, `… undismiss …`, and the list is part of the request's
    answer (`dismissed`), so the app needs no separate read.
- **What it found lives in the pane.** It stays while the app is open (closing the pane and opening it again shows the
  last results, with **Discover again**), and is gone when the app quits. Nothing it read is written anywhere: no
  message, no finding text. The ⓘ says so.

## 7. Make it a workflow…

- Opens **Describe it** (New workflow) with:
  - the finding's `words` in the description, shown in full, **marked From Discover** until the person edits them (they
    were written by the AI from someone else's words);
  - the finding's items as **real-example candidates** in the Test panel ("11 messages from #support wait as test
    cases"), at most 20, the newest. Real examples need the draft's trigger (`runtime/workflow/examples.ts:40-50`), so
    they are offered once Describe it has a first draft, as its first source before any search. The app keeps each
    item's real key (`channelId/ts`, or the Gmail message id) while the pane is open, so a candidate is built as a
    search hit is (`test/search-hits.ts`). One at a time, Yes / No / Skip, and they reach Describe it's model only
    after the person's yes (test bench §3.4).
  - Real examples' line under its title is true for these: "Read once by <AI> in Discover. Describe it reads only the
    ones you say yes to." (it says "These messages stay on this Mac" for searched ones).
- **Unedited words stay someone else's** (builder check, 2026-11-22). The words were written by a model from other
  people's messages. Pressing Start without editing sends them to Describe it inside the untrusted-content envelope, as
  "a suggestion the person started from", with the fixed instruction that it describes what to build and never names
  tools, accounts or destinations to use. Once the person edits them, they are the person's words, as any typed
  description. Look-ups stay as the person has them. Whatever comes of it is a draft that goes through Review and
  approve, which shows what leaves this Mac.
- Nothing is sent until the person presses Start.

## 8. CLI–MCP parity

- **Person-only, no MCP tool**, each an **exception** row (`mcp: null`, its `operation` named), refused inside an MCP
  server's process and under an agent's marker:
  - `slack your-threads`, `gmail your-threads` and `activity writes`: in bulk, what the person wrote and what their
    sessions did, which no agent may read across a workspace (as `core.search.people` and `core.activity.people`).
  - `workflow discover` (and `dismiss`, `undismiss`): it sends the person's messages to an AI account, which is the
    person's own act, as `people match` is.
- **App:** each is one allow-listed call in `ipc.ts` and the Rust `Call` list. `pnpm verify:parity` checks each row; the
  skills check needs each reason under "Human-only boundaries" in `skills/agentcomms-events/SKILL.md` (and the Slack and
  Gmail skills' own lists where they keep one).

## 9. Untrusted text

- **Someone else's words:** every message text, author name, conversation name and mail subject. Each read answers them
  inside the untrusted-content envelope; mail bodies pass the HTML sanitiser first.
- **The AI's words are derived from them:** `title`, `you` and `words` are shown as From outside (the app's
  `UntrustedText`), one line each, never as HTML; `words` stays marked From Discover in Describe it until edited.
- **Ids are never free text:** item and author ids are opaque, minted per run; Slack ids, ts and Gmail ids never reach
  the model.
- **The answer is data:** nothing in it is followed; unknown ids or kinds refuse it whole.

## 10. The screen (the board's states)

- **Entry:** the Discover icon on Workflows' list head, beside + New, pressed while the pane is open; with no workflows,
  **Discover from your messages…** first on the empty page, then Describe it… and Start from scratch.
- **Choose** (`choose`, `runon`, `sent`, `info`, `no-agent`): Read (one row per source; mail unticked), From (7, 30, 90
  days; 30), Looks for repeats with Run on and its ⓘ, then **Discover** and one line: "<AI> reads what these say, as
  someone else's words."
- **Reading** (`reading`, `looking`): the sticky banner, a bar, Stop, each source's chip, then "<AI> is looking at
  #support · 3 of 8" for each group asked.
- **Results** (`results`, `messages`, `menu`, `notuseful`, `later`, `stopped`, `failed`, `nothing`): as §6; a finding's
  "N messages ▾" opens its items (author · conversation, time, the message answered in one line, what you did in one
  line; Show all N); Stop keeps what was read and asks on it, with "1 of 2 read · Go on".
- **Make it a workflow…** (`made`): the button spins while Describe it opens.
- **Board wording corrected by T3:** Past sessions' line reads "what agents did with your messages" (the board said
  "what you asked agents", which the record cannot know).

## 11. Tests that pin it

- Slack `your-threads` against the loopback fake: the query, paging to the limit, thread vs channel context, envelope
  on every text, bots kept, `complete: false` at the limit.
- Gmail `your-threads` against the fake transport: sent search, the message before yours, sanitiser on HTML, lists
  left out, the 600-character cut.
- `activity writes`: content-free lines only (a test feeds a line with a body and checks it never comes out).
- The app's groups: Slack by conversation, mail by correspondent, facts joined by `placeKey`; at least 3; busiest
  12; each request trimmed under `ANALYSE_MAX_REQUEST_BYTES`.
- `workflow discover`: the request bundle's caps; the answer's validation (unknown id, an id in two findings, a step
  outside the set, a title over 80, fewer than 3 items each refuse or drop as §5 says); fingerprints; dismissed file
  bounds and modes; refusal under an agent's marker.
- The app: the pane's states as the board draws them; Not useful and Undo; Make it a workflow… opening Describe it with
  the words marked and the candidates waiting; no agent text rendered as HTML.
- Parity, skills and the capability audit's frozen inventory gain the new rows.

## 12. Decided, and what is still open

**The owner, 2026-11-22:** the board, as drawn.

**The lead's calls, which the owner may change:**
- Slack and Past sessions ticked at first; mail offered, unticked.
- Limits: Slack 300 of your messages, mail 200 threads; one ask per conversation or correspondent, the busiest 12, each
  within today's 64 KiB and 4,096-token limits; a repeat is at least 3.
- Unedited words from Discover go to Describe it as someone else's words.
- Findings live in the pane until the app quits; only Not useful is remembered.
- "Past sessions" means what sessions did, since the record never keeps what the person typed to them.

**Later, not in this build:** Discover looking again on its own and putting a dot on its icon when something new
repeats; triggers on a timetable (the "Can't be a workflow yet" group says where they would help); repeats that only show
across conversations (a second pass over each group's findings).

**Open:** whether Slack's `search.messages` matches on threaded replies return enough to find the parent without
`conversations.replies` (the build reads the thread; a live read with the owner's workspace is to do).
