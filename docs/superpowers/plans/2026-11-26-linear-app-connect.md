# Connect Linear with the Linear app — implementation plan

> **For agentic workers:** two builders work in parallel, one per track, each in its own worktree off
> `feat/0.37-ws-screens` at 48e6afb32. Steps use checkbox (`- [ ]`) syntax. The lead merges both, then runs one scoped
> check and the bring-in.

**Goal:** Connect Linear with one approval in the browser, when the workspace's organisation profile names a Linear
app. Agent Comms renews the access itself, and the agent acts as the app.

**Architecture:** The event service (owner) runs the OAuth flow:
- PKCE with S256;
- a listener on `127.0.0.1:<port>/linear/callback`;
- the code exchange and refreshes through the pinned connection;
- tokens stored as a `linear-app` event secret.

The CLI and the app drive it through new person-only commands. The app's one connect sheet gains the approve path, and
every place that needs Linear opens that sheet in place.

**Tech stack:** TypeScript (Node 24, zod, node:sqlite store), Rust (Tauri allowlist), React with @cueplusplus/ui.

**Spec:** `docs/superpowers/specs/2026-11-26-linear-app-connect-design.md` (D1–D9). The board and its notes are
`docs/prototypes/2026-11-16-screens/linear-app-connect.{html,notes.md}`. Read both.

## Global constraints

- Read AGENTS.md first.
- **No real Linear.** Tests use injected fetches or a loopback fake, never `linear.app` or `api.linear.app`. There is no
  real client id: use `0123456789abcdef0123456789abcdef`.
- **No client secret** anywhere.
- **No token** in argv, logs, audit, errors or results.
- **Only the two Linear URLs:** the pinned hosted purpose `linear-oauth` admits exactly
  `https://api.linear.app/oauth/token`.
- **Tests never touch the real home:** they use a throwaway HOME and FILE secrets, never the Keychain, never port 4318,
  never the real `claude`.
- **Installs:** `pnpm install --frozen-lockfile --config.confirmModulesPurge=false --filter '!@agentcomms/events-laya-runtime'`.
  Never a plain `pnpm install`.
- **Staging:** stage by explicit path. No `git stash`, no amend, no rebase of others' commits.
- **Commit messages** carry no AI attribution of any kind: no Co-Authored-By trailer naming an AI, no "Generated with" line.
- **Scoped tests only:** the tests for the files you touched, and that package's typecheck. Never the root `pnpm test`,
  never the full suite.
- **Headless browsers:** close in `finally`, one throwaway profile per run, stop only your own pid. Prefer not to start
  one.
- **Screen text** is short, with explanations behind ⓘ. Never a coloured or thick left edge on a rounded container.
- **Machine load:** run heavy commands one at a time. If `sysctl -n vm.loadavg` shows a 1-minute load above 60, wait
  before running a suite.

## Review focus

1. A callback with a wrong or missing `state` must never complete a flow. Two flows at once on the same port: the second
   start fails with `LINEAR_PORT_IN_USE`.
2. A refresh racing two readers makes one token request; the losers read the new bundle.
3. A connection whose refresh failed must not drop deliveries. They wait as for a missing key, and resume after approval.
4. Closing the sheet mid-wait cancels the flow: the listener closes and the port frees.
5. "Assign to me" on an app connection resolves to `me_id`, never the app's `viewer`.

## Shared interfaces (pinned: both tracks build to these)

CLI JSON, printed by `agent-events … --json`:

```ts
// linear connect --workspace <word> [--again <connection>] --json
type LinearConnectStartV1 = { flowId: string /* 'lfl_' + 16 base32 */; url: string; expiresAt: number /* ms */ };
// linear connect --wait <flowId> --json
type LinearAppCheckV1 = {
  flowId: string;
  organization: { id: string; name: string; urlKey: string };
  teams: { id: string; key: string; name: string }[];
  connectedIn: string | null; // a workspace word where this Linear organisation is already connected
  people: { id: string; name: string; email: string }[]; // active users
  suggestedMeId: string | null;
};
// linear add --workspace <w> --name <n> --teams <id,id> --flow <flowId> --me <userId> --json → LinearConnectionV1
// linear approve <connection> --flow <flowId> --json → LinearConnectionV1
// linear connect --cancel <flowId> --json → { flowId: string; cancelled: true }
```

Error codes, in the CLI's existing error JSON:
- `LINEAR_APPROVAL_DECLINED`
- `LINEAR_APPROVAL_TIMEOUT`
- `LINEAR_APPROVAL_CANCELLED`
- `LINEAR_PORT_IN_USE`
- `LINEAR_NO_APP` (the profile names no `linearApp`)
- `LINEAR_OTHER_WORKSPACE`
- `LINEAR_NEEDS_APPROVAL`

Additions to `LinearConnectionV1` and the person's `LinearConnectionSummaryV1`:
- `auth: 'key' | 'app'`;
- `authState: 'ready' | 'needs-approval'`;
- `me?: { id: string; name: string }` (app connections).

Core `orgShow(...)` adds `linearApp: { clientId: string; redirectPort: number } | null`.

App IPC kinds (TS in `apps/desktop/src/ipc.ts`, Rust in `src-tauri/src/allowlist.rs`). Each runs the CLI command
above; none carries a key on stdin.

```ts
| { kind: 'eventsLinearConnectStart'; tenant: string; again?: string }
| { kind: 'eventsLinearConnectWait'; flowId: string }
| { kind: 'eventsLinearConnectCancel'; flowId: string }
| { kind: 'eventsLinearAddApproved'; tenant: string; name: string; teamIds: string[]; flowId: string; meId: string }
| { kind: 'eventsLinearApprove'; connection: string; flowId: string }
```

`links.rs`: the app opens a URL a `linear connect` start printed, once. Its shape must be
`https://linear.app/oauth/authorize?` with a `redirect_uri` of `http://localhost:<1024–65535>/linear/callback`.

---

## Track S — profile, event service, CLI (builder S, worktree `.agentcomms-wt/v037-linear-svc`, branch `feat/0.37-linear-svc`)

### S1: the `linearApp` profile extension (D1)
**Files:** `packages/core/src/organisations.ts` (beside `SUGGESTS`, add `LINEAR_APP` to `KNOWN_EXTENSIONS`),
`packages/core/src/operations/organisations.ts` (`orgShow` adds `linearApp`), and core's tests beside the `suggests`
tests. Also export `linearAppOf(record) → { clientId, redirectPort } | null`.
- [ ] Tests:
  - the schema accepts the D1 example;
  - it refuses a non-hex or short `clientId`, and a port outside 1024–65535;
  - classify: added = loosens, removed = tightens;
  - describe gives "names the Linear app 01234567…, port 53794";
  - `orgShow` gives `linearApp` or `null`.
- [ ] Implement, pass, commit.

### S2: migration 49 and the types (D4, D9)
**Files:** `packages/events-daemon/src/store/migrations.ts` (version 49: the columns of D4; the `linear-app` purpose in
both CHECKs, rebuilt as the earlier purpose additions were), `store/event-secrets.ts` (the purpose union),
`domain/linear-connections.ts` (types; `linearConnectionSummary` adds the fields), the B3 writer inventory pin, and
migration tests.
- [ ] Test: a schema-48 database migrates to 49 with every row kept; `auth = 'key'` and `auth_state = 'ready'` by
  default; a `linear-app` secret row is admitted for `linear-connection` and refused for others.
- [ ] Implement, pass, commit.

### S3: the OAuth flow in the owner (D2)
**Files:**
- `runtime/linear-oauth.ts` (new): the flow manager (start, wait, cancel), the PKCE helpers (copy Slack's `pkce.ts`
  approach into this package; do not import `@agentcomms/slack`), the loopback listener, and the token exchange and
  refresh client;
- `network/pinned-connection.ts`: the hosted purpose `linear-oauth` admits exactly `/oauth/token`;
- the owner's control handlers `linear-connect-start`, `linear-connect-wait` and `linear-connect-cancel`, person-only
  like the other `linear-connection-*` requests;
- tests with a fake OAuth server and an injected fetch.

Flows live in memory and expire after 10 minutes. `people` comes from the token's users read. `suggestedMeId` matches
`identityEmail` of the workspace's accounts.
- [ ] Tests: Review focus 1 and 4; the URL's exact parameters (D2); declined; timeout; the exchange stores nothing; the
  pinned test that refused `/oauth/token` now admits it for `linear-oauth` only.
- [ ] Implement, pass, commit.

### S4: add and approve with a flow; reading and renewing (D3, D5)
**Files:**
- `runtime/linear-connections.ts`: `add` takes a flow, and `approve` is new;
- `linearKey`: returns the header value, refreshes, and sets needs-approval;
- `runtime/linear-client.ts`: sends the header value as is;
- the dispatcher: `LINEAR_NEEDS_APPROVAL` waits like `LINEAR_KEY_MISSING`;
- `ai-keys-guard.test.ts`: stays green, with `linearKey` still the one reader.
- [ ] Tests: Review focus 2 and 3; add with a flow; approve keeps the teams, name and `me`, and refuses another
  organisation; key connections are unchanged.
- [ ] Implement, pass, commit.

### S5: acting as the app (D6)
**Files:** `runtime/linear-dispatcher.ts` (`createAsUser`; `me` → `me_id`), `runtime/linear-change-dispatcher.ts`
(comments: `createAsUser`; `me` → `me_id`), and `linear-connections.ts` (`fillViewer` skips app connections).
- [ ] Tests: Review focus 5; `issueCreate` and `commentCreate` inputs carry `createAsUser: "Ana’s agent"`; key
  connections send no `createAsUser`.
- [ ] Implement, pass, commit.

### S6: the CLI, parity and docs (D7)
**Files:**
- `packages/events-daemon/src/cli/program.ts`: `linear connect` and its forms, `linear add --flow --me` and
  `linear approve`. `personSetupOrigin` covers all of them. The profile is read through core. At a terminal, the
  interactive form asks teams, you and name.
- `packages/events-daemon/src/operations/linear-connections.ts`: `linearConnectStart`, `linearConnectWait`,
  `linearConnectCancel` and `linearApprove`, plus `linearAdd` with a flow.
- `capabilities.json`: rows with status `exception`.
- `docs/reference/events-daemon-cli.md`, and the extension table in
  `docs/superpowers/specs/2026-10-02-organisation-profiles-design.md` (one line).
- [ ] Tests: the person-only refusals for the new commands; `pnpm verify:parity`; the CLI JSON matches the shared
  interfaces exactly.
- [ ] Implement, pass, commit.

---

## Track A — the app (builder A, worktree `.agentcomms-wt/v037-linear-ui`, branch `feat/0.37-linear-ui`)

The tests use the fake bridge (`workflowService`, `bridgeWith`) with the shared-interface JSON. Nothing waits for
Track S.

### A1: IPC kinds, Rust allowlist and the link shape (D8)
**Files:** `apps/desktop/src/ipc.ts` (the five kinds, and the result types from the shared interfaces),
`src-tauri/src/allowlist.rs` (kinds → argv, as `EventsLinearAdd` does, with no stdin key), `src-tauri/src/links.rs` (the
Linear authorize shape and the return address), and their Rust tests.
- [ ] Tests: each kind's argv; a link with another host, path or `redirect_uri` is refused; a link opens once.
- [ ] Implement; `cargo test -p <desktop crate> <names>`; commit. **Never build into `target/live`:** use the default
  target dir or your own `CARGO_TARGET_DIR` under the worktree.

### A2: the connect sheet's approve path (D8, board states connect … other)
**Files:** `apps/desktop/src/screens/tenant/LinearPage.tsx` (`ConnectLinearDialog`: read `linearApp` through the hook
that reads `orgShow`; step 1 Approve in Linear; waiting; declined, timeout and another workspace; You in Linear on step
2; again-mode; cancel on close), plus the copy and the tests in `src/test/linear-page.test.tsx`.
- [ ] Tests:
  - with `linearApp`, step 1 is Approve in Linear, and Continue calls start, opens the link, then waits;
  - waiting → teams with You in Linear pre-chosen → name → Connect calls `eventsLinearAddApproved`;
  - Use a key instead shows today's key step;
  - without `linearApp`, the sheet is unchanged;
  - closing mid-wait calls cancel;
  - declined, timeout and another workspace show as on the board.
- [ ] Implement, pass, commit.

### A3: Settings › Linear rows (D8, board settings, settings-menu, needs)
**Files:** `LinearPage.tsx` (the rows and their menus; Approve again opens the sheet in again-mode), `WorkspacePage.tsx`
if it draws the rows too, and the tests.
- [ ] Tests: "approved in Linear" or "with a key"; the menus differ by `auth`; needs-approval shows the warn word and
  Approve in Linear…, which calls start with `again`, then `eventsLinearApprove`.
- [ ] Implement, pass, commit.

### A4: Connect in place everywhere Linear is needed (G5, D8)
**Files:**
- `screens/workflows/discover/DiscoverWorkflows.tsx` (`Steps`, or beside it): "Linear isn’t connected ·
  Connect Linear…" when a finding has a `linear-issue` step and its workspace has no connection;
- `screens/workflows/found/FoundPage.tsx`: the same;
- `screens/workflows/WorkflowEditor.tsx` with `events/RuleVisual.tsx`: the canvas link opens the sheet in place, not
  Settings;
- `screens/workflows/LinearStep.tsx`: needs-approval says so, with Approve in Linear… in place;
- tests beside the existing ones for each screen.
- [ ] Tests: each place opens the sheet for the right workspace, with nothing navigated away.
- [ ] Implement, pass, commit; then the desktop typecheck (`tsc -p tsconfig.json --noEmit`) and biome on the touched
  files.

---

## Lead: merge and check

1. Merge S, then A, into `feat/0.37-ws-screens`.
2. Run the B3 writer inventory, the place-names check and the Laya E2 proof (merge traps memory).
3. Run one scoped check: the changed packages' own tests (core organisations, events-daemon Linear and migration tests,
   the desktop's linear-page, discover and found tests, the cargo tests for allowlist and links), plus
   `pnpm verify:parity`.
4. Back up, then bring in. This needs a core and events-daemon rebuild, and a service restart, which the owner does.
5. The owner tests.
