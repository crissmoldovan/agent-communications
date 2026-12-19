# Discover people (design, 2026-11-20)

**Status:** the owner answered the board's three questions on 2026-11-20 and added the profile (§12); nothing is built.
Board: `docs/prototypes/2026-11-16-screens/people-discover.html`. Build plan: `docs/superpowers/plans/2026-11-20-discover-people.md`.

The board's states:

- **The profile:** `#ready`, `#profile`, `#profile-aka`, `#profile-separate`, `#profile-join`, `#profile-menu`.
- **Slack's emails:** `#choose`, `#signin`, `#signin-org`, `#signin-wait`, `#slack-account`, `#choose-ready`.
- **Discover:** `#runon`, `#reading`, `#stopped`, `#asking`, `#results`, `#results-no-email`, `#agent-info`, `#joined`,
  `#split`, `#join`, `#row-profile`, `#source-failed`, `#no-agent`, `#agent-failed`, `#adding`, `#done`, `#nothing`.

It replaces the first board of the day, which routed people into projects (a misreading). It follows Discover projects
(`2026-11-18-discover-projects-design.md`) in its pane, banner, Stop and Add. Screen text follows
`2026-11-13-screen-text-design.md`: meanings live in an ⓘ.

## 1. Why

The owner (2026-11-20): "When I'm in the People tab, I want a similar thing like in Project Discover … That should scan
the same way that Project scans, and I should scan things like previous sessions, things from people from Linear,
people from my email conversations … Maybe I should be able to select and choose which emails within this workspace,
then which Slack things and which Linear things. If there are people that are technically the same, they should be
merged into one, having all various connection points … I'm expecting an agent to be able to determine which one is
which. (A first name alone, and the full name, can be the same person.)"

Then, answering the board: "we need to make sure we create profiles and they have identities by different providers,
and those things I also know as" (the message was cut off there; §7 is how it is read).

So: in **People**, for the workspace shown, **Discover people…**. It reads the sources the person ticks, joins what is
certainly one person, asks an agent about the rest, and adds the people the person ticks to People. Each person is a
**profile**: a name, their identities by provider, and the names they are also known as.

## 2. Today, checked in the code

| # | Question | Where | Answer |
|---|---|---|---|
| T1 | What a person is | `packages/core/src/search/store.ts:25, 37-50` | A set of exact handles (`people`, `handles`), with the person's label and each handle's latest name sealed. Handles are `email:<address>` and `slack:<team>/<user>` only (`search/capture.ts:96-98`). |
| T2 | How a handle comes to be | `store.ts:393-418` (`#touchHandle`) | Only when a message is captured. There is no other way into the store. |
| T3 | How `search link` works | `store.ts:795-811`; `operations/search.ts:1102-1118` | It takes **two people already kept**. It moves every handle of the second to the first, marks the first `linked`, keeps the second's label when the first has none, and deletes the second. `search unlink <handle>` (`:1121-1143`) makes one handle a linked person of its own. `search label` (`:1147-1169`) seals a name of 1 to 80 characters, with no control or bidi characters. All three are refused to agents and are exception rows in `capabilities.json` (`core.search.link|unlink|label`). |
| T4 | Can it hold someone with no kept message, e.g. known only from Linear? | T1–T3; `store.ts:459-465`; `operations/search.ts:867-899`; `People.tsx:216-225` | **No.** There is no handle without a message (T2), no Linear handle kind (T1), and `link`/`label` need a kept person (T3). Two things would also hide such a person: a person shows under a workspace only through the accounts of their kept messages ("someone whose messages name no account shows only in All"), and `pruneEmptyPeople` deletes handles with no message unless the person is linked or labelled. §8 says what changes. |
| T5 | The person page today | `apps/desktop/src/screens/search/People.tsx:730-1035` | It shows the name with Rename, and ⋯ with Same person as…, Separate <handle> and Copy the person's id. Then comes one quiet line of handles and the accounts they wrote to, a "Same person as …?" card where someone else gave exactly the same name (Not them / Join them), and What they asked. |
| T6 | How a Slack workspace gets a new permission | `packages/slack/src/manifest.ts:37-49`; `operations/changes.ts:306-370`; `skills/slack-setup/SKILL.md:257-292`; `apps/desktop/src/sign-in.ts` | A token gets only what its app declares. An **own app**'s page must be saved with the new manifest first (pasted on `api.slack.com/apps/<appId>/app-manifest`, or `app update` with a configuration token). An **organisation's app** is changed by its admin once, for everyone. Then the workspace signs in again: `workspace reauth` in the same mode starts at once, with no approval here, and the app already runs Sign in again itself (`signInStart` with `again: true`, then `signInFinish`). Doctor fails a workspace whose scopes differ from its mode's list (`doctor.ts:459-473`). |

## 3. Sources and their reads

Only the workspace in view is read. Its mailboxes and Slack workspaces are its accounts (`useTenantView`). Its Linear
workspaces are its connections (`linear list`). Past sessions means its accounts' lines in the activity record. Under
All workspaces, Discover asks which workspace first. Another workspace's accounts are never offered (workspaces design
WS1, WS3; a Linear key is read only for its own workspace, `linear-connections.ts:30-45`).

| Source | What it reads | Exists today | New |
|---|---|---|---|
| **Mail**, each mailbox | From, To and Cc of **the threads you wrote in** during the span (owner, 2026-11-20). It finds them with `in:sent after:<span>`, then reads `threads.get` with `format=metadata`, only those headers and `List-Id`, so lists are left out. At most 500 threads, newest first. Counts: messages per address. | `gmail contacts` (`operations/contacts.ts:173-188`) reads the same headers for one query and 25 messages. | `gmail people` |
| **Slack**, each workspace | The people in the conversations you're in that had a message in the span: direct messages and group DMs, and channels of at most 50 members. Each person is named with `users.info`, with their **email** when the workspace granted it (§4). Bots, deleted users, people from another organisation (`is_stranger`) and you are left out. Counts: conversations shared. | `slack channels`, `slack people --ids`, `conversations.members` with paging bounds (`places.ts:33-50`). | `slack conversation-people` |
| **Linear**, each connection | Members (`users`: id, name, displayName, email, active), and the people on issues updated in the span (assignee, creator, subscribers). Apps, inactive users and you are left out. Counts: issues. | One query: viewer, organisation, teams (`linear-integration.ts:52`). | `linear people`, in the event service, through the pinned client; the key never leaves it. |
| **Past sessions** | The senders of messages agent sessions read whole (`gmail.message.read`, `gmail.thread.read`, `slack.read`, `slack.thread`), and the recipients of what they sent, for this workspace's accounts. Counts: messages. | The record keeps a Gmail sender's `{ name, address }` (`activity.ts:81-100`) and a send's `recipients`; a Slack author by name only (`slack/src/activity.ts:106-115`). | `activity people`, content-free. Slack's recorder also keeps `from.userId` from now on, an id and never words. |

### 3.1 Scopes and permissions (each checked 2026-11-20)

- **Gmail.** A mailbox holds `gmail.readonly` (read tier) or `gmail.modify` (`packages/gmail/src/auth/scopes.ts:11-33`).
  - Either allows `format=metadata` and `q`. **No new scope.**
  - The narrower `gmail.metadata` is never requested. It "cannot be used" with `q` (users.messages.list), so it could
    not find threads you wrote in.
- **Slack.** The read app holds `channels:read`, `groups:read`, `im:read`, `mpim:read`, the four `…:history` scopes and
  `users:read`. These cover the lists, the members, a one-message check per conversation, and `users.info`.
  - **New, by the owner's yes:** `users:read.email`. Slack says it "must be requested at the same time as users:read".
    It adds `email` to `users.info` and `users.list`, and nothing else.
- **Linear.** A personal API key, possibly limited to Read, Write, Admin, Create issues or Create comments, and to some
  teams (linear.app/docs "API and Webhooks").
  - These reads need **Read**. A team-limited key sees those teams' issues.
  - **Checked against Linear's published schema** (`linear/linear`, `packages/sdk/src/schema.graphql`, read 2026-11-20):
    - `User.email` is `String!`. Every member Linear lists comes with an address. The field has no permission of its
      own: a key that may not read users is refused whole.
    - `User.app` (`Boolean!`, "an installed application rather than a person") tells an app user apart. An issue an
      integration made has `creator: null`.
    - `users` leaves disabled and suspended accounts out unless asked `includeDisabled: true`. `User.isMe` names the
      key's own user.
    - So the members' question asks `includeDisabled: true` and `app isMe` too, beyond the plan's first draft. An inactive
      user on an old issue is then known to be inactive, rather than read as someone Linear does not list.
- **Past sessions.** The record is local, and the read is person-only, as `activity folders` is.

## 4. Emails from Slack (owner: yes)

- **The manifest.** `READ_SCOPES` gains `users:read.email`, so the read and send manifests both carry it (`send`
  includes read). A new app has it from the start. A workspace signed in before has a grant without it until it signs
  in again.
- **Where it shows.** Each shows "No emails" with **Sign in again…**, and each opens the same sheet:
  - Discover's **Read** list, on the Slack row (`#choose`);
  - the results, on one line (`#results-no-email`);
  - the Slack account's page (`AccountPage.tsx`), as a row **Emails · Off** under Permissions (`#slack-account`).
- **The sheet, in the fewest steps** (`#signin`, `#signin-org`, `#signin-wait`):
  - **Your own app, two steps.**
    1. **Update the app.** Open its page copies the app's new manifest (`manifest --workspace <name>`) and opens that
       app's manifest page. The person pastes and saves, then presses Done. The ⓘ names the terminal way:
       `app update <name> --mode read` with a configuration token, never typed in the app.
    2. **Sign in again** (`signInStart` with `again: true`, then `signInFinish`, as today). Slack's own consent screen
       names the new permission.
  - **An organisation's app, one step:** Sign in again. Its admin adds the permission to the organisation's app once,
    for every member (`app update` by that admin). For the owner's own organisations, that admin is the owner.
  - **When Slack grants no email** (the app wasn't saved, or the organisation's app hasn't been updated), the finish says
    so (`emails: false`, reason `APP_NOT_UPDATED` or `ORGANISATION_APP`). The sheet goes back to step 1, or says the
    organisation's app doesn't ask yet. Nothing else changes.
- **No approval here.** The same mode signs in again at once, as today (T6). Emails only widen what Slack's people
  carry, and Slack's consent screen is where the person allows it. This is the lead's call (§12).
- **A workspace that hasn't signed in again** keeps working as now: reading, posting, Search.
  - Discover still reads its people, by name and id. Their rows stand apart from mail and Linear, and Same person? asks
    about them (`#results-no-email`).
  - Doctor shows a separate check, **Emails · Off**, as a warning with Sign in again. It is never the `scopes` failure:
    `users:read.email` is optional there, and neither missing nor extra.
- **Agents never get emails from this.** `slack people` and `slack_people` stay as they are, without email: `personOf`
  leaves it out. Only the person-only `conversation-people` copies it.

## 5. How rows are joined

1. **Exact, with no agent.** These follow Search's own rule, "a person is a set of exact handles" (S5).
   - **The same handle** from two sources.
   - **The same address** from another provider: a Slack member's email (not a stranger's), or a Linear user's email,
     canonicalised, equals an address seen in mail or sessions. That provider's address becomes one of the row's
     `email:` handles.
   - **A handle already in People:** the row joins that person ("Adds 2 to Dana Reyes"). A row with nothing new drops.
   - **Two people already kept, met by one row:** the row says "Joins 2 people", and Add uses `search link`.
2. **Proposed by an agent, decided by the person** (§6). These appear as **Same person?** cards: two people, the reason
   in the app's own words, and **Not them** / **Join them**, People's own words. Nothing is joined until Join them.
3. **By hand.** A row's ⋯ offers **Join with…** (a searchable list) and **Separate <handle>**, one for each handle when
   it has two or more. A row's **›** opens the profile it would make, where the same two actions sit (`#row-profile`).
4. **Remembered** (owner: yes). Not them, and Separate (here or on a profile), are written at once as pairs of
   handles kept apart (§8).
   - Discover never joins or proposes two rows with a pair between them.
   - Join with… on such a pair asks first, then forgets the pair.
   - A profile's ⋯ → **Kept apart** lists the pairs, each with Forget (`#profile-menu`).

Names never join by themselves (S5: "anyone can take a name").

## 6. The agent

- **Where it runs.** On the AI account this workspace uses for Analyse (`tenants.<word>.jobs.analyse`, core
  `tenants.ts:38-45`), among those enabled here (WS4). **Run on** changes it for this run, as Analyse's does.
  - The choices are Claude or Codex signed in on this Mac, or OpenRouter or Anthropic on a key (`ipc.ts:101-105`).
  - A subscription runs as a judgement does: pinned flags, no tools, no MCP servers, an emptied folder of its own
    (`events-daemon/src/runtime/subscription-judge.ts:34-60`, `domain/subscription-analyse.ts`).
  - The screen shows the account, with an ⓘ that says what it is sent (`#agent-info`).
- **What it is sent.** Only rows that could be someone else, chosen locally: rows sharing a name word, a first name with
  an initial, or a name and an address's local part. That includes people already in People, with their AKA. At most
  200 rows and 50 groups a call. For each row:
  - an opaque id;
  - its names and its **Also known as** names (§7), each inside the untrusted-content envelope;
  - its handles as kind and words (the address, the Slack name, the Linear name), never a Slack or Linear id;
  - its counts by source.
  - Never a subject, message text, a conversation's name or anything an agent wrote.
  - Pairs kept apart are never sent as candidates.
  - **Decided (security review, 2026-11-20):** for someone already kept, only their handles seen in this workspace are
    sent, never another workspace's; their label and Also known as names are sent, as evidence, by the owner's wish.
  - The prompt is fixed and says the names are data.
- **What it returns:** a closed structure, validated as a judge's answer is, and refused whole otherwise.

  ```json
  { "groups": [ { "rows": ["r11", "r1"], "reason": "same-name-other-address", "confidence": 0.82 } ] }
  ```

  - `rows` is 2 to 5 sent ids; an unknown id, or one in two groups, drops those groups.
  - `reason` is one of `same-name`, `first-name-only`, `initial`, `nickname`, `name-in-address` or
    `same-name-other-address`; the screen shows the app's words.
  - `confidence` is 0 to 1; groups under 0.6 are dropped, and the rest are ordered by it but not shown.
  - At most 50 groups. Nothing in the answer is followed or shown as text.
- **When it can't:** "No AI account" with Set up…, or "Couldn't ask Claude" with Try again (`#no-agent`,
  `#agent-failed`). Exact joins, rows and Add work as before.
- **When it is asked:** once every ticked source is read, or at Stop, on the rows so far.

## 7. The profile (owner, 2026-11-20)

The cut-off sentence is read as three things: a person is a profile; it has identities by provider; and it has the
names the owner also knows them by.

- **A person is a profile:** a name (the person's label, else the newest name a provider gave), and what follows.
- **Identities by provider**, grouped: **Mail** (addresses), **Slack** (workspace, user, as named), **Linear**
  (workspace, user). Each identity says where it was seen and how much ("ana@acme.example · 9 messages", "Acme · 3
  conversations", "Acme · 2 issues"). A later provider is one more group, from its handle's prefix.
- **Also known as:** the other names they go by.
  - Each identity's own name as its provider shows it (Slack display name, Linear name, a mail display name), marked by
    provider.
  - Names the person adds.
  - The person can add a name (`#profile-aka`), or remove one: a provider's name is hidden, a person's is deleted.
  - Same person? reads them (§6).
- **The page** is People's person page, rebuilt around this (`#profile`):
  - the name with Rename, and ⋯ (Kept apart…, Copy the person's id);
  - **Identities**, with Join with… at its head and a ⋯ on each identity with **Separate** (`#profile-separate`,
    `#profile-join`);
  - **Also known as**, with + Add and an ⓘ;
  - **What they asked**, as today.
  - The quiet line of handles and Same person as… in ⋯ go. Identities and Join with… replace them, and Join with… is
    the one word for it everywhere.
  - The existing same-name question card stays above What they asked.
- **From Discover**, a row's › opens the same layout for the row (`#row-profile`). Its name is editable and its
  identities are marked New, with Add (its tick), Join with… and Separate, and "‹ Found" goes back. Done's Open › opens
  the kept profile.

## 8. What is stored, and how it maps onto Search's store

The least change: keep `people` and `handles` as they are, and add one sealed column and two small tables. The schema
becomes 3.

| Profile part | Stored as | Change |
|---|---|---|
| The person | a `people` row: `id`, `linked`, `encrypted_label` | None. People added by Discover are `linked = 1`, so pruning keeps them (`store.ts:459-465`). |
| An identity's provider | the handle's prefix: `email:` Mail, `slack:` Slack, `linear:` Linear | **New prefix** `linear:<organizationId>/<userId>` in `SEARCH_HANDLE`, `shownHandle` and the app's `handleParts`. |
| An identity's handle | a `handles` row: `handle`, `person_id`, `encrypted_name`, `last_seen_at` | None. |
| An identity's workspace | inside the handle: Slack's team id, Linear's organisation id; none for mail | None. The app names them from its accounts and `linear list`. |
| An identity's seen-in | its messages' `account_id` (today), and **`handle_places(handle, place, count, first_seen_at, last_seen_at, PRIMARY KEY (handle, place))`**, where a place is an account id or a Linear connection id `lnc_…` | **New table.** `accountsOfPerson` answers from both, so a person with no kept message shows under the workspace that saw them (T4). |
| Also known as, a provider's | the handle's `encrypted_name` (the newest name it gave) | None. |
| Also known as, the person's own, and hidden ones | **`people.encrypted_aka`**: `{ "added": [names], "hidden": [names] }`, sealed with `sealSearchRecord(master, 'people', '<id>/aka', …)` (`search/crypto.ts:38-60`), as the label is sealed under `'people'` with the person's id | **New column.** There is no new key purpose; the AAD keeps it apart from the label. |
| Kept apart (Not them, Separate) | **`apart(a, b, why, at, PRIMARY KEY (a, b), CHECK (a < b))`**, `why` being `not-them` or `separated`, the handles plain as `handles.handle` is | **New table.** `search unlink` writes `separated` pairs between the handle and the person's other handles. `search link` of two people forgets the pairs between them. |

- **What keeps and what goes.** Pruning still drops unlinked, unlabelled people and their handles. Places go with their
  handles. Kept-apart pairs stay until Search's Delete everything, so a person who comes back is still kept apart.
- **The upgrade, 2 to 3:** `ALTER TABLE people ADD COLUMN encrypted_aka BLOB`, the two tables, and `meta.schema = 3`,
  in one transaction. A release before it refuses a schema-3 store with `NEEDS_NEWER_RELEASE`, as today.
- **While Discover runs:** only Not them and Separate are written (§5.4). Rows and proposals live in the pane. Add
  writes people, identities, places and names.
- **Nothing else** stores anything: no project, no hint, no message.

## 9. CLI–MCP parity

- **Person-only, with no MCP tool**, each an **exception** row (`mcp: null`, its `operation` named) that refuses inside
  an MCP server's process and under an agent's marker:
  - `gmail people`, `slack conversation-people`, `linear people` and `activity people` list **in bulk who a workspace's
    accounts talk with**. That is what `core.search.people` keeps from agents ("a tool would hand one project's
    correspondents to another"), and activity design S3 too.
  - `search add`, `search aka` and `search apart` are "the person's own act", like `search link` and `label`.
  - `people match` would let an agent decide who is who, which the link row forbids ("no agent may decide that two
    handles are one person").
- **Unchanged:** `gmail contacts`, `slack people`, `slack channels` and `workspace reauth` keep their tools. `slack
  people` gains no email (§4).
- **App:** each new command is one allow-listed call in `ipc.ts` and the Rust `Call` list. `pnpm verify:parity` checks
  each row. The plan pins every name and shape.

## 10. Untrusted text

- **Names are someone else's words:** mail display names, Slack display and real names, Linear names, and every Also
  known as from a provider.
  - Each read answers them inside the untrusted-content envelope (Slack's pass `senderField`, `people.ts:5-18`).
  - The app shows them as From outside (`SenderWords`, screen text T5).
  - They reach the agent only enveloped.
  - A name the person adds, and the label, are the person's own words, checked as `search label` checks a label.
  - A name prefilled from a provider is cleaned, and is From outside until edited.
- **Handles are never free text.**
  - An address is canonicalised and pattern-checked (`SEARCH_HANDLE`); a Slack email passes the same check.
  - A Slack id is `U…`/`W…` with its team; a Linear id is a UUID with its organisation's.
  - The screen shows words, never ids (W1).
- **Not there at all:** subjects, message text, conversation names and issue titles.
- **The agent's answer is data:** a closed structure, with reasons shown in the app's own words.
- **Refusals** show with `UntrustedText`, beside Try again. The other sources still show.

## 11. The screen

- **The entry:** Discover people… under People's title.
- **Choose:** Read (one row per source, ticked; Slack's says "No emails" until it signs in again), From (7, 30 or 90
  days; 30 by default), Same person? with Run on and its ⓘ, then Discover.
- **Reading:** a sticky banner with a spinner, a bar, Stop, and each source's own progress. Rows come in as each source
  finishes.
- **Results:**
  - the selection bar;
  - any line for a source that failed or has no emails;
  - Same person? cards;
  - **Found:** each row with its name, its identities as chips (a handle already in People is dashed), "Adds N to
    <name>" where it joins someone, where they were seen, ⋯ (Join with…, Separate) and › (open).
- **Adding:** the Add button stays busy with its spinner, and everything is off, until the last row is done (the owner,
  2026-11-20).
- **Done:** each person with Open ›, Done, and Show the other N.
- **Nothing is ticked at first**, as in Discover projects. The board's `#results` ticks five only to show the bar.

## 12. Decided, and what is still open

**The owner, 2026-11-20:**

1. **Slack emails: yes.** Ask each Slack workspace for `users:read.email`, so Slack and mail join by address (§4).
2. **Mail counts only the threads you wrote in**, at most 500 (§3).
3. **Remember Not them and Separate: yes** (§5.4, §8).
4. **People are profiles**, with identities by provider and Also known as (§7).

**The lead's calls, which the owner may change:**

- Signing in again for emails needs no approval in the app; Slack's consent screen is the one yes (§4).
- Kept-apart pairs outlive pruning, until Delete everything (§8).
- "Join with…" replaces "Same person as…" everywhere (§7).

**Open:**

- **Linear `email`:** the schema answers it (§3.1): every listed member's, for any key that may read users. The schema
  cannot say how a team-limited key is answered; a live read with one is still to do.
- **Profile manifests:** whether an organisation profile should name its apps' scopes, so the sheet can tell before
  signing in that the organisation's app has no emails yet. Today it learns only from Slack's answer.
