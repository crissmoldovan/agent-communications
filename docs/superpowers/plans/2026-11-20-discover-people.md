# Discover people and profiles — build plan

**Spec:** `docs/superpowers/specs/2026-11-20-discover-people-design.md` (the owner's answers of 2026-11-20 in its §12).
**Board (normative for words and states):** `docs/prototypes/2026-11-16-screens/people-discover.html`. Every state is in
its State menu, or at `#<state>`.

## Tracks and dependencies

| Track | What | Depends on | Can start |
|---|---|---|---|
| **A** | Core: Search's store becomes profiles (schema 3); `search add`, `search aka`, `search apart`; `search person` and `search people` gain identities, Also known as and kept-apart pairs | — | now |
| **B** | The four reads: `gmail people`, `slack conversation-people` (with email), `activity people`, `linear people` | B2's email field needs C's `EMAIL_SCOPE` constant (C step 1) | now; B2 rebases on C step 1 |
| **C** | Slack's `users:read.email`: manifest, doctor, `emails` on the workspace, the sign-in finish says whether emails came, the setup skill | — | now |
| **D** | The merge agent: `people match`, on the workspace's Analyse account, with no tools and a closed answer | — | now |
| **E** | The app: Discover people, the profile page, the Slack emails sheet and the account's Emails row | Builds against the pinned shapes below with mocked IPC from day one. Its last step, wiring and e2e, needs A–D merged. | now |

**Integration order:**

1. A and C (the store and the scope);
2. B and D;
3. E's wiring and its e2e.

**Pinned:** every name and shape below. A track that needs to change one says so to the lead first.

## Global constraints

- Read the spec before starting, and follow the board's words, states and order. No explanation sentences on screen:
  those go in an ⓘ (screen text T1–T8).
- **Made-up names only**, in tests and fixtures (Dana Reyes, Mira Okafor, `*.example`). Never real mail, addresses,
  tokens or ids.
- **Never send email, post to Slack or send through Resend.**
  - Gmail tests use the fake transport (`packages/gmail/test`).
  - Slack tests use an injected `fetch` or `packages/slack/test/support/fake-slack.ts`.
  - Linear tests use a fake `LinearClient`.
  - Never read the real state folder or a secret; tests inject a temporary home.
- Anything a sender or a workspace member controls passes through the sanitiser and the untrusted-content envelope
  before it reaches a result (`UntrustedText` / `SenderWords` on screen).
- Every new command is **person-only**. Each has an exception row in `capabilities.json` with `mcp: null` and its
  `operation`, and is refused inside an MCP server's process and under an agent's marker. Each refusal is pinned by a
  test, and `pnpm verify:parity` passes.
- **Work in your own worktree and branch** (`feat/0.37-dp-<track>`). Never touch the shared checkout. Never a plain
  `pnpm install`; if one is needed, `pnpm install --frozen-lockfile --offline --filter '!@agentcomms/events-laya-runtime'`.
- **Commits:** conventional, in plain words, files staged by explicit path, and no AI attribution of any kind: no
  Co-Authored-By naming an AI, no "Generated with", no tool or vendor named.
- **Lean checks**, run under `nice -n 10`:
  - in each package you touch: `pnpm exec tsc --noEmit -p .`, `pnpm exec biome check <files>`, and the vitest files
    named in your track;
  - then that package's suite once;
  - then `pnpm verify:parity` for any track that adds a row.
  - `pnpm verify` runs once, at the lead, on integration.

---

## Track A — Search's store becomes profiles (core)

**Files**

- `packages/core/src/search/store.ts`: schema 3 and the upgrade from 2; the new store methods.
- `packages/core/src/search/capture.ts`: the Linear handle; `providerOf`.
- `packages/core/src/operations/search.ts`: `searchAdd`, `searchAka`, `searchApart`; `searchPerson` and
  `searchPeople` gain fields; `searchUnlink` and `searchLink` keep pairs.
- `packages/core/src/search/command.ts`: `search add`, `search aka`, `search apart`.
- `capabilities.json`: three rows.
- Tests:
  - new: `packages/core/test/search-profiles.test.ts`;
  - extended: `search-guards.test.ts` (refusals) and `search-cli.test.ts` (the commands).

**Store (schema 3)**

```sql
ALTER TABLE people ADD COLUMN encrypted_aka BLOB;   -- sealSearchRecord(master, 'people', `${id}/aka`, JSON)
CREATE TABLE IF NOT EXISTS handle_places (
  handle TEXT NOT NULL REFERENCES handles(handle) ON DELETE CASCADE,
  place TEXT NOT NULL,                 -- an account id (ibx_|acc_) or a Linear connection id (lnc_)
  count INTEGER NOT NULL CHECK (count >= 0),
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (handle, place)
) STRICT;
CREATE TABLE IF NOT EXISTS apart (
  a TEXT NOT NULL, b TEXT NOT NULL,
  why TEXT NOT NULL CHECK (why IN ('not-them', 'separated')),
  at INTEGER NOT NULL,
  PRIMARY KEY (a, b), CHECK (a < b)
) STRICT;
```

- **The upgrade:** `upgradeToProfiles(store)` runs 2 → 3 in one transaction, read again inside it, as `upgradeWords`
  does. `SEARCH_SCHEMA_VERSION = 3`. A schema newer than this release still throws `NEEDS_NEWER_RELEASE`.
- **The encrypted AKA:** `encrypted_aka` holds `{ "added": string[], "hidden": string[] }`, at most 20 of each, each
  checked as a label is.
- **Pruning:** `pruneEmptyPeople` is unchanged; `handle_places` goes with its handle by cascade. `apart` is kept until
  `search delete --all`.

**Pinned interfaces**

```ts
// search/capture.ts
export const SEARCH_HANDLE: RegExp; // gains |linear:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/<the same>
export type SearchProvider = 'mail' | 'slack' | 'linear';
export function providerOf(handle: string): SearchProvider | null; // email: → mail, slack: → slack, linear: → linear

// operations/search.ts
export interface SearchAddIdentity {
  readonly handle: string;            // SEARCH_HANDLE
  readonly name?: string | null;      // the provider's name for it, as given: sealed as handles.encrypted_name
  readonly place: string;             // /^(?:ibx|acc)_[A-Za-z0-9]{1,64}$/ or /^lnc_[A-Za-z0-9_-]{16}$/
  readonly count: number;             // messages, conversations or issues seen there; 0..1_000_000
}
export interface SearchAddRequest {
  readonly to?: string;               // an existing person's id; absent makes a new person
  readonly label?: string;            // checked as searchLabel checks one
  readonly identities: readonly SearchAddIdentity[]; // 1..20
}
export interface SearchAddResult {
  readonly person: string;
  readonly created: boolean;
  readonly added: readonly (string | null)[];   // handles new to the person, as shownHandle gives them
  readonly already: readonly (string | null)[]; // handles the person had; their places are updated
}
export function searchAdd(core: Core, request: SearchAddRequest, options?: SearchOptions): Promise<SearchAddResult>;
// Refusals (CommsError): USAGE (a handle, place, label or count that isn't one; 0 or >20 identities);
// NOT_FOUND (`to`); CONFLICT with details.reason 'HANDLE_TAKEN' and the handle (another person holds it: search link);
// CONFLICT with details.reason 'KEPT_APART' and the pairs (a handle kept apart from another in the request or in `to`).

export interface SearchAkaName {
  readonly name: string;              // a provider's in the untrusted-content envelope; the person's own plain
  readonly from: SearchProvider | 'you';
  readonly hidden: boolean;
}
export type SearchAkaRequest =
  | { readonly person: string }                       // list
  | { readonly person: string; readonly add: string }
  | { readonly person: string; readonly remove: string } // one the person added
  | { readonly person: string; readonly hide: string }   // a provider's
  | { readonly person: string; readonly show: string };  // a hidden one back
export interface SearchAkaResult { readonly person: string; readonly aka: readonly SearchAkaName[] }
export function searchAka(core: Core, request: SearchAkaRequest, options?: SearchOptions): Promise<SearchAkaResult>;

export interface SearchApartPair {
  readonly a: string | null;          // shownHandle, a < b by the stored form
  readonly b: string | null;
  readonly why: 'not-them' | 'separated';
  readonly at: number;
}
export type SearchApartRequest =
  | { readonly a: string; readonly b: string; readonly why: 'not-them' | 'separated' }  // keep apart
  | { readonly a: string; readonly b: string; readonly forget: true }
  | { readonly list: true; readonly person?: string };
export interface SearchApartResult { readonly pairs: readonly SearchApartPair[] }
export function searchApart(core: Core, request: SearchApartRequest, options?: SearchOptions): Promise<SearchApartResult>;

export interface SearchIdentity {
  readonly handle: string | null;     // shownHandle
  readonly provider: SearchProvider;
  readonly workspace: string | null;  // Slack team id or Linear organization id; null for mail
  readonly name: string | null;       // enveloped
  readonly seenIn: readonly { readonly place: string; readonly count: number; readonly lastAt: number | null }[];
}
// searchPerson(...)'s person gains: identities: SearchIdentity[]; aka: SearchAkaName[]; apart: SearchApartPair[].
// SearchPersonView (search people) gains: aka: string[] (visible names; providers' enveloped) and places: string[]
// (accounts of kept messages ∪ handle_places), and `accounts` keeps its meaning.
```

**CLI**

- `search add -`: a `SearchAddRequest` on stdin; it answers `SearchAddResult` with `--json`.
- `search aka <person>` lists the names; `search aka <person> --add <name>`, `--remove <name>`, `--hide <name>` and
  `--show <name>` change them.
- `search apart <handle> <handle> [--why not-them|separated]` keeps two handles apart; the default is `not-them`.
- `search apart --forget <handle> <handle>` forgets a pair; `search apart --list [--person <id>]` lists the pairs.

**Store methods** (`SearchStore`):

- `addIdentities(person: string | null, identities, label: string | undefined, now): { person; created; added;
  already }`
- `aka(person): AkaRecord`, `setAka(person, record, now)`
- `keepApart(a, b, why, now)`, `forgetApart(a, b)`, `apartPairs(handles?: string[]): SearchApartPair[]`
- `places(handle): { place; count; lastAt }[]`

**Parity rows** (`capabilities.json`)

```json
{ "id": "core.search.add", "package": "core", "cli": "search add", "mcp": null, "status": "exception", "operation": "searchAdd",
  "reason": "Keeping a person with identities no message names is the person's own act on their own store, as search link is; a tool would let an agent decide who someone is (discover people design §9; local-search S5, S13)." },
{ "id": "core.search.aka", "package": "core", "cli": "search aka", "mcp": null, "status": "exception", "operation": "searchAka",
  "reason": "The names the person knows someone by are kept sealed in their own store and are theirs to give, as search label is (discover people design §7, §9)." },
{ "id": "core.search.apart", "package": "core", "cli": "search apart", "mcp": null, "status": "exception", "operation": "searchApart",
  "reason": "Keeping two handles apart is the person's answer to Same person?; no agent may decide who is who (discover people design §5, §9)." }
```

**Tests pin**

- **The upgrade:** a schema-2 store with people, labels and messages opens as 3 with everything kept. A second open
  upgrades nothing.
- **A person with no message:** `search add` makes one, `linked`. It is listed by `search people` with `places`,
  survives `prune` and a retention prune, and `accountsOfPerson` includes its places.
- **Inputs:** a `linear:` handle is accepted; an odd handle, place, label or count is refused with `USAGE`; 21
  identities are refused.
- **Refusals:** `HANDLE_TAKEN` and `KEPT_APART` refuse with no write (row counts unchanged).
- **Also known as:**
  - a provider's names come back enveloped, the person's plain;
  - hide, show and remove work;
  - the database file holds no AKA name in plaintext (scan its bytes, as the existing sealed-label test does).
- **Kept apart:**
  - pairs are stored with `a < b`;
  - `search unlink` writes `separated` pairs against the person's other handles;
  - `search link` of two people forgets the pairs between them;
  - `search delete --all` clears `apart`.
- **Refused to agents:** all three commands, inside an MCP server's process and under an agent's marker
  (`search-guards`).

---

## Track B — The four reads

All four answer in batches, so the app can show each source's progress and Stop between calls. Each answers names in
the untrusted-content envelope, with one boundary per answer, and never a subject, message text, conversation name or
issue title.

### B1. `gmail people` (packages/gmail)

**Files**

- `src/operations/people.ts` (new).
- `src/gmail-api/transport.ts`: `getThreadHeaders(threadId, headers)`, which reads `threads.get` with
  `format: 'metadata'` and `metadataHeaders`.
- `src/cli/program.ts`: `people`.
- `src/activity.ts`: one line per batch, counts only, no items.
- `capabilities.json`: one row.
- Test: `test/people.test.ts`, with the fake transport.

```ts
export interface MailPeopleRequest {
  readonly inbox: string;
  readonly since: string;              // ISO, or 7d | 30d | 90d
  readonly cursor?: string;            // the last answer's
  readonly limit?: number;             // threads this call, 1..50, default 50
}
export interface MailPerson {
  readonly address: string;            // canonicalAddress, fits SEARCH_HANDLE's email form
  readonly name: string | null;        // the newest display name, enveloped
  readonly messages: number;
  readonly lastAt: string;
}
export interface MailPeopleResult {
  readonly inbox: string;
  readonly since: string;
  readonly threads: number;            // read in this call
  readonly estimate: number;           // Gmail's resultSizeEstimate for the whole span, capped at 500
  readonly cursor: string | null;      // null when done, or when 500 threads are read in all
  readonly people: readonly MailPerson[];
  readonly leftOut: { readonly own: number; readonly lists: number; readonly odd: number };
}
export function mailPeople(context: GmailContext, request: MailPeopleRequest): Promise<MailPeopleResult>;
```

- **CLI:** `people --inbox <alias> [--since 30d] [--cursor <c>] [--limit 50] --json`.
- **Parity row:** `gmail.people`: `cli: "people"`, `mcp: null`, `status: "exception"`, `operation: "mailPeople"`. Reason:
  it lists in bulk who a mailbox corresponds with, which Search's People keeps from agents (design §9).
- **Tests pin:**
  - the list query is exactly `in:sent after:<epoch seconds>`;
  - each thread is read with `format: 'metadata'` and only `From`, `To`, `Cc`, `List-Id` and `Date`;
  - a thread with `List-Id` is left out (`lists`);
  - the mailbox's own address and its send-as addresses are left out (`own`); an address that fits no handle is
    counted in `odd`;
  - no answer field and no Activity line holds a subject or a snippet;
  - the 500-thread cap holds across cursors;
  - it is refused to agents.

### B2. `slack conversation-people` (packages/slack)

**Files**

- `src/operations/conversation-people.ts` (new).
- `src/operations/people.ts`: a separate `personWithEmailOf`. **`personOf` and `listPeople` are unchanged, with no
  email.**
- `src/cli/program.ts`.
- `src/activity.ts`: counts only.
- `capabilities.json`: one row.
- Test: `test/conversation-people.test.ts`, with the fake Slack.

```ts
export interface ConversationPeopleRequest {
  readonly workspace: string;
  readonly since: string;
  readonly cursor?: string;
  readonly limit?: number;             // conversations this call, 1..50, default 20
}
export interface ConversationPerson {
  readonly userId: string;             // /^[UW][A-Z0-9]{2,31}$/
  readonly teamId: string;
  readonly displayName: string | null; // enveloped
  readonly realName: string | null;    // enveloped
  readonly email: string | null;       // canonical; only when `emails` is true, and never a stranger's
  readonly conversations: number;
  readonly lastAt: string | null;
}
export interface ConversationPeopleResult {
  readonly workspace: string;
  readonly teamId: string;
  readonly emails: boolean;            // the grant holds EMAIL_SCOPE (track C)
  readonly conversations: number;      // read in this call
  readonly of: number;                 // conversations you're in, in all
  readonly cursor: string | null;
  readonly people: readonly ConversationPerson[];
  readonly leftOut: {
    readonly bots: number; readonly deleted: number; readonly strangers: number;
    readonly self: number; readonly bigChannels: number; readonly quiet: number;
  };
}
export function conversationPeople(call: SlackCall, request: ConversationPeopleRequest): Promise<ConversationPeopleResult>;
```

- **CLI:** `conversation-people --workspace <name> [--since 30d] [--cursor <c>] [--limit 20] --json`.
- **Parity row:** `slack.conversation.people`: `cli: "conversation-people"`, `mcp: null`, `status: "exception"`,
  `operation: "conversationPeople"`.
- **Tests pin:**
  - only conversations you're in (`isMember || isIm`) are read;
  - a channel of 50 or more members is skipped (`bigChannels`);
  - a conversation with no message since `since` is skipped (`quiet`), with one `conversations.history` call
    (`limit: 1, oldest`);
  - bots, deleted users, strangers and yourself are left out;
  - `email` is null unless the grant has `users:read.email`, and a stranger's is always null;
  - **`slack people` and `slack_people` answer no `email` key** even when the token has the scope;
  - names are enveloped;
  - it is refused to agents.

### B3. `activity people` (packages/core, packages/slack)

**Files**

- `packages/core/src/operations/activity-people.ts` (new).
- `packages/core/src/activity.ts`: `ActivityLog.peopleLines`, a sibling of `folderLines`; `ActivitySender` gains
  `userId?`, copied by pattern.
- `packages/slack/src/activity.ts`: `posterOf` keeps `userId` when it matches `/^[UW][A-Z0-9]{2,31}$/`.
- `packages/core/src/cli-program.ts`: `activity people`.
- `capabilities.json`: one row.
- Tests: `packages/core/test/activity-people.test.ts`, and `packages/slack/test/activity.test.ts` extended.

```ts
export interface ActivityPeopleRequest {
  readonly workspace: string;          // only lines whose account is this workspace's (tenantOfAccountId)
  readonly since?: string;
  readonly until?: string;
}
export interface ActivityPerson {
  readonly handle: string;             // email:… or slack:<team>/<user>, fits SEARCH_HANDLE
  readonly channel: 'gmail' | 'slack';
  readonly name: string | null;        // enveloped
  readonly address: string | null;     // enveloped; mail only
  readonly messages: number;
  readonly sessions: number;
  readonly lastSeen: string;
  readonly accounts: readonly { readonly id: string; readonly messages: number }[];
}
export interface ActivityPeopleResult {
  readonly since: string;
  readonly until: string;
  readonly recording: boolean;
  readonly keptDays: number;
  readonly people: readonly ActivityPerson[];
  readonly leftOut: { readonly own: number; readonly noHandle: number; readonly otherWorkspace: number };
}
export function activityPeople(core: Core, request: ActivityPeopleRequest, options?: ActivityReadOptions): Promise<ActivityPeopleResult>;
```

- **CLI:** `activity people --workspace <word> [--since 30d] [--until <iso>] --json`.
- **Parity row:** `core.activity.people`: `cli: "activity people"`, `mcp: null`, `status: "exception"`,
  `operation: "activityPeople"`. Its reason mirrors `core.activity.folders`.
- **Tests pin:**
  - only `FILL_READS` lines of an agent that ended `ok`, plus sends' `recipients`;
  - another workspace's accounts are left out (`otherWorkspace`);
  - own handles are left out;
  - a Slack line with `userId` gives a `slack:` handle, and one without counts in `noHandle`;
  - **the copier's output keys are exactly the listed ones**: no subject, query, conversation, recipients' text or
    file name beyond what is named;
  - one boundary per answer;
  - it is refused to agents.

### B4. `linear people` (packages/events-daemon)

**Files**

- `src/runtime/linear-people.ts` (new).
- `src/runtime/linear-integration.ts`: the two queries.
- `src/runtime/control-operation-registry.ts`: the operation `linear-people`.
- `src/cli/program.ts`: `linear people`.
- `capabilities.json`: one row.
- Test: `test/linear-people.test.ts`, with a fake `LinearClient`.

```ts
export interface LinearPeopleRequest {
  readonly connection: string;         // lnc_…
  readonly since: string;
  readonly cursor?: string;
}
export interface LinearPerson {
  readonly userId: string;             // Linear's UUID
  readonly name: string | null;        // enveloped
  readonly displayName: string | null; // enveloped
  readonly email: string | null;       // canonical, or null where Linear gives none
  readonly member: boolean;            // listed in users
  readonly issues: number;             // issues updated in the span they are on
  readonly lastAt: string | null;
}
export interface LinearPeopleResult {
  readonly connection: string;
  readonly organization: { readonly id: string; readonly name: string }; // name enveloped
  readonly issuesRead: number;
  readonly cursor: string | null;
  readonly people: readonly LinearPerson[];
  readonly leftOut: { readonly apps: number; readonly inactive: number; readonly self: number };
}
```

- **The queries:**
  - `query AgentCommsLinearUsers($after: String) { users(first: 250, after: $after) { nodes { id name displayName
    email active } pageInfo { hasNextPage endCursor } } }`
  - `query AgentCommsLinearIssuePeople($since: DateTimeOrDuration!, $after: String) { issues(first: 100, after:
    $after, filter: { updatedAt: { gt: $since } }) { nodes { updatedAt assignee { id } creator { id } subscribers(first:
    50) { nodes { id } } } pageInfo { hasNextPage endCursor } } }`
  - How an app user is told apart, and whether `email` is always answered, are **confirmed against Linear's schema
    first**, and the answer is noted in the PR.
- **CLI:** `linear people <connection> [--since 30d] [--cursor <c>] --json`.
- **Parity row:** `events-daemon.linear.people`: `cli: "linear people"`, `mcp: null`, `status: "exception"`,
  `operation: "linearPeople"`.
- **Tests pin:**
  - the key is asked of `linearKey` with the connection's own workspace, and never appears in a result, log or error;
  - a refusal is content-free (Linear's code only);
  - apps, inactive users and the viewer are left out;
  - names are enveloped;
  - at most 10 pages per call;
  - a call with `caller` and a non-person origin are refused.

---

## Track C — Slack's `users:read.email` and signing in again (packages/slack, skills)

**Files**

- `src/manifest.ts`: `export const EMAIL_SCOPE = 'users:read.email'` (**step 1**, for B2), added to `READ_SCOPES`;
  `export const OPTIONAL_SCOPES: readonly string[] = [EMAIL_SCOPE]`.
- `src/operations/doctor.ts`: `scopeMismatch` ignores `OPTIONAL_SCOPES` in both directions; a new check
  `id: 'emails'`.
- `src/operations/workspaces.ts`: `emails: boolean` on a workspace (`workspace show`, `workspace list`).
- `src/operations/signin.ts`: the finish result gains `emails`.
- `skills/slack-setup/SKILL.md`: a section "Emails", one step at a time, own app and organisation app.
- Tests: `test/manifest.test.ts`, `test/doctor.test.ts`, `test/signed-in-name.test.ts` (or a new
  `test/emails-scope.test.ts`), and `test/people-ids.test.ts`.

**Pinned**

```ts
// workspace show / workspace list: each workspace gains
readonly emails: boolean;                         // grantedScopes includes EMAIL_SCOPE
// the sign-in finish (workspace reauth --finish, slack_workspace_finish, the app's signInFinish) gains
readonly emails: boolean;
readonly emailsReason?: 'APP_NOT_UPDATED' | 'ORGANISATION_APP'; // only when emails is false; by the account's kind
// doctor: a new check
{ id: 'emails', title: `Emails for ${alias}`, status: 'ok' | 'warn', detail: 'on' | 'off', fix: signInAgain(alias, mode) | null }
```

- **Parity:** no new rows. `manifest`, `workspace show`, `workspace list`, `workspace reauth` and the finish keep their
  rows and gain fields. Their `expect` entries are updated if any pins a whole result.
- **Tests pin:**
  - the read and send manifests both carry `users:read.email`, and `NEVER_REQUESTED` is unchanged;
  - doctor: a grant without the email scope passes `scopes` and warns in `emails` with Sign in again; a grant with it
    passes both; an unknown extra scope still fails `scopes`;
  - `emails` is right on `workspace show`;
  - a finish whose grant lacks the scope says `emails: false` with `APP_NOT_UPDATED` for an own app and
    `ORGANISATION_APP` for a profile's;
  - **renewing in the same mode still starts at once, with no approval**;
  - `listPeople` answers no `email` key.

---

## Track D — The merge agent (packages/events-daemon)

**Files**

- `src/domain/people-match.ts` (new): the request builder, the fixed prompt, and the answer's schema and validation.
- `src/runtime/people-match.ts` (new): it runs on the workspace's Analyse account through the Analyse transport. A
  subscription runs as Analyse's does (`subscriptionArgs`, the same pinned flags, no tools, no MCP servers), in its own
  folder `<state>/events/subscription-people`, emptied before and after.
- `src/runtime/control-operation-registry.ts`: `people-match`.
- `src/cli/program.ts`: `people match -`.
- `capabilities.json`: one row.
- Tests: `test/people-match-domain.test.ts` and `test/people-match-subscription.test.ts`.

```ts
export const PEOPLE_MATCH_REASONS = [
  'same-name', 'first-name-only', 'initial', 'nickname', 'name-in-address', 'same-name-other-address',
] as const;
export type PeopleMatchReason = (typeof PEOPLE_MATCH_REASONS)[number];
export interface PeopleMatchRow {
  readonly id: string;                                // /^[rk][0-9]{1,4}$/ (r: found, k: already kept)
  readonly names: readonly string[];                  // 1..8, each 1..120 characters, AKA included
  readonly handles: readonly { readonly kind: 'mail' | 'slack' | 'linear'; readonly words: string }[]; // 0..10
  readonly seen: { readonly mail: number; readonly slack: number; readonly linear: number; readonly sessions: number };
}
export interface PeopleMatchRequest {
  readonly workspace: string;
  readonly provider?: AnalyseProvider;                // Run on; else tenants.<workspace>.jobs.analyse
  readonly rows: readonly PeopleMatchRow[];           // 2..200
  readonly apart: readonly (readonly [string, string])[]; // row-id pairs never to group
}
export interface PeopleMatchGroup {
  readonly rows: readonly string[];                   // 2..5
  readonly reason: PeopleMatchReason;
  readonly confidence: number;                        // 0.6..1 after validation
}
export type PeopleMatchResult =
  | { readonly kind: 'groups'; readonly provider: AnalyseProvider; readonly groups: readonly PeopleMatchGroup[] }
  | { readonly kind: 'no-account' }
  | { readonly kind: 'failed'; readonly code: 'ANSWER_REFUSED' | 'TIMEOUT' | 'PROVIDER' | 'LIMIT' };
export function validatePeopleMatch(answer: unknown, request: PeopleMatchRequest): PeopleMatchGroup[] | null; // null: refused whole
```

- **CLI:** `people match -`, a `PeopleMatchRequest` on stdin, answering `PeopleMatchResult` with `--json`.
- **Parity row:** `events-daemon.people.match`: `cli: "people match"`, `mcp: null`, `status: "exception"`,
  `operation: "peopleMatch"`. Reason: no agent may decide who is who (`core.search.link`), and its input is who a
  workspace talks with.
- **Tests pin:**
  - **The answer:**
    - only JSON whose single key is `groups`, and each group exactly `rows`, `reason` and `confidence`;
    - an unknown id, or a group of 1 or more than 5, is dropped;
    - an id in two groups drops both;
    - a group holding an `apart` pair is dropped;
    - an unknown reason is dropped; confidence under 0.6 is dropped; at most 50 groups;
    - anything else is `failed` `ANSWER_REFUSED`.
  - **The prompt:**
    - every name and handle word is inside the untrusted-content envelope, with one boundary;
    - no Slack or Linear id can reach it (the type has no field for one);
    - the fixed instruction text is a snapshot.
  - **The account:**
    - it is `jobs.analyse` among the AI accounts enabled in the workspace (WS4), and a `provider` not enabled there is
      refused;
    - with none it answers `no-account`;
    - the subscription argv equals Analyse's, its folder is emptied before and after, and the usage is counted as
      Analyse's is.
  - It is refused to agents.

---

## Track E — The app (apps/desktop)

**Files**

- **People:**
  - `src/screens/search/People.tsx`: Discover people… under the title, and the person page becomes the profile.
    Identities by provider, with Join with… at its head; a ⋯ on each identity with Separate; Also known as with + Add,
    ⓘ and remove; the header ⋯ with Kept apart… and Copy the person's id. The quiet handle line and "Same person as…"
    go. The same-name card stays.
  - `src/screens/search/DiscoverPeople.tsx` (new): the pane.
  - `src/screens/search/discover-people-model.ts` (new, pure): exact joins, the agent's candidates, rows, drops,
    kept-apart filtering, "Adds N to".
  - `src/screens/search/ProfileParts.tsx` (new): Identities and Also known as, shared by the person page and a row's
    profile.
- **The Slack account and the sheet:**
  - `src/screens/accounts/AccountPage.tsx`: the Slack account's Permissions gain the Emails row.
  - `src/screens/accounts/SlackEmailsSheet.tsx` (new): the sheet, running `sign-in.ts` as Sign in again does.
- **Plumbing:**
  - `src/search.ts`: readers for the new shapes.
  - `src/ipc.ts`: the calls `mailPeople`, `slackConversationPeople`, `linearPeople`, `activityPeople`, `peopleMatch`,
    `searchAdd`, `searchAka`, `searchApart`, and a new `slackManifest` call (`manifest --workspace <name> --mode <mode>`)
    for Open its page.
  - `src-tauri/src/allowlist.rs`: the matching `Call` variants, each with fixed argv as `ActivityFolders` has. Open its
    page opens only `https://api.slack.com/apps/<appId>/app-manifest`, with an app id that fits its pattern.
- **Tests:**
  - new: `src/test/people-discover-model.test.ts`, `src/test/people-discover.test.tsx`,
    `src/test/people-profile.test.tsx`, `src/test/slack-emails-sheet.test.tsx`;
  - new: `e2e/people.spec.ts`. There is no People spec yet; `e2e/smoke.spec.ts` touches People's heading, so check it
    too.

**Pinned behaviour** (the board's states; the words are copied as drawn):

- **Choose (`#choose`, `#choose-ready`):**
  - only the workspace in view's accounts and Linear connections, plus Past sessions, each ticked;
  - From is 7, 30 or 90 days (30 by default);
  - Run on lists the AI accounts enabled here;
  - a Slack workspace with `emails: false` shows No emails with Sign in again….
- **Reading:**
  - each source is read in batches with its cursor, each with its own progress;
  - Stop takes effect between calls, and Go on carries on;
  - a source that fails shows its line with Try again, and the others go on;
  - the agent is asked once every source is done, or at Stop.
- **Rows** (model tests pin each):
  - **exact joins:** the same handle, or a Slack (not a stranger) or Linear email equal to an address;
  - **kept apart:** never joined or proposed;
  - **already in People:** "Adds N to <name>", and a row with nothing new drops;
  - **order:** most seen first.
- **Same person?** Join them joins the rows. Not them calls `searchApart` **at once**. A row's Separate calls
  `searchApart` with `separated` at once.
- **Add (`#adding`):** the button stays busy with its spinner, and Add, ticks, names, menus and cards are off until the
  last row is done. Each row says Adding, then Added.
  - A new row is one `searchAdd`, with its label and identities and their places and counts.
  - A row that meets someone kept is `searchAdd` with `to`.
  - A row that meets two people kept is `searchLink`, then `searchAdd` with `to`.
  - A refusal shows on its row in Done.
- **Profile (`#profile` and the profile states):**
  - grouped Mail, Slack, Linear, in that order, each identity with where it was seen;
  - Also known as from `aka`, providers' names as From outside;
  - Kept apart… lists `apart` with Forget.
- **Row profile (`#row-profile`):** › on a row opens it, with identities marked New, Add as its tick, and ‹ Found.
- **The sheet (`#signin`, `#signin-org`, `#signin-wait`):**
  - an own app has two steps, Update the app (Open its page, Done) and Sign in again;
  - an organisation's app has one;
  - Waiting for Slack shows until the finish;
  - a finish with `emails: false` goes back to step 1, or says the organisation's app doesn't ask yet;
  - a finish with `emails: true` closes it, with the toast "Emails on for Acme Slack." (made up in tests);
  - the account page's Emails row reads On.
- **Words:** "Join with…" replaces "Same person as…" everywhere it appears, including People's row menus.

**Tests pin:**

- every board state renders from mocked IPC;
- the model's joins, drops and apart rules;
- the busy Add disables every control;
- Not them and Separate call `searchApart` before anything else;
- no Slack or Linear id is shown on screen;
- names from providers render through `SenderWords`;
- the sheet's step logic for both kinds of app.

**E2E:** the new People spec opens Discover people, reads the mocked sources, answers one Same person?, adds two people
and opens one's profile.
