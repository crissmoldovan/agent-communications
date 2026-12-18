# Connect Linear with the organisation's Linear app — design

Status: approved by the owner, 2026-11-26. The direction ("yes, go ahead with the Linear app") came first. The board
followed ("I looked at the board, go ahead and build it"). Board: `docs/prototypes/2026-11-16-screens/linear-app-connect.html`
and its notes, which carry the code map this design rests on (paths and lines at 48e6afb32).

Amended 2026-11-26, the same day, after the first live approval: Linear refused the authorization-code exchange of an
`actor=app` approval with `invalid_client` until the app's client secret was sent, PKCE or not, though its docs say PKCE
alone will do. The owner chose: the organisation profile carries the Linear app's client secret, exactly as it carries
Google's, and Agent Comms sends it at the exchange and at every refresh, with PKCE as well. D1, D2, D3, D4, D5 and the
Non-goals say so below.

## Why

Connecting Linear asks the person for a personal API key: find Linear's API page, make a key, paste it. The owner asked
for the Slack way instead: the organisation sets up its app once, and each person connects and approves it for their
account. Linear supports this. It uses OAuth 2.0 with PKCE and a localhost callback — and, for an app that acts as
itself (`actor=app`), the app's client secret at the exchange and every refresh, as measured on 2026-11-26. It also lets
issues be made by the app, shown as "User (via App)". The owner also asked that Connect Linear be offered wherever
Linear is needed, not only on a workflow's step. That includes the step between Discover finding a workflow and making
it (2026-11-26).

## Goals

- **G1.** When a workspace's organisation profile names a Linear app, Connect Linear… is one approval in the browser.
  Then come the existing teams step, a new "You in Linear", and the name, in the same sheet, wherever it was opened.
- **G2.** A key stays the other way (Use a key instead), unchanged. It is the only way when the profile names no app.
- **G3.** Agent Comms renews the access itself: access tokens last 24 h and refresh tokens 30 days. When a renewal is
  refused, the connection says Needs approving again, in Settings and wherever it is used. Approving again keeps its
  teams, name and workflows.
- **G4.** Issues, comments and updates through an app connection are made by the app, with `createAsUser` =
  "<name>’s agent". "Assign to me" still means the person.
- **G5.** Connect Linear… is offered in place wherever a Linear step needs a connection:
  - Describe it's question (exists);
  - a workflow's Linear step (exists; fixed 05853311d);
  - the editor's canvas link (today it jumps to Settings);
  - Refused (exists);
  - the Discover pane's finding and a kept finding's page, when its steps include Create a Linear issue (new);
  - Workspace settings › Linear, Set up and Overview (exist).

## Non-goals

- The client secret only in the organisation profile and each Mac's secret store, never on screen, in argv, logs or
  results. A person is never asked for it.
- No change to the key path's behaviour.
- No MCP tool for connecting or approving: both stay the person's, like `linear add`.
- No Linear webhooks, app mentions or assignment to the app (`app:assignable`, `app:mentionable`). They come later, if
  ever.
- No release steps. The owner tests in the live install first (hard rule).

## Anti-goals

- A connect that takes the person out of where they were.
- A token in argv, a log, a URL query of ours, the audit, or any result.
- Any reach beyond `https://api.linear.app/graphql` and `https://api.linear.app/oauth/token`.
- A refresh that changes a connection's teams, name or workspace.
- Tests that talk to Linear: they use injected fetches and loopback fakes only.

## Decisions

**D1. Profile.** A new ignorable extension `linearApp` beside `suggests` (`core/src/organisations.ts`, registry
`KNOWN_EXTENSIONS`):

```json
"extensions": { "linear-app": { "required": false, "since": "0.37.0", "clientId": "<Linear's client id>", "clientSecret": "<Linear's client secret>", "redirectPort": 53794 } }
```

- The profile's key is `linear-app`: the extension grammar (X1) allows no capitals. The record and `orgShow` call it
  `linearApp`.
- `clientId` matches `^[A-Za-z0-9_-]{16,64}$`, and nothing key-shaped (Linear's docs don't state the format). `redirectPort` is an integer from 1024 to 65535.
- `clientSecret` is optional and matches `^[A-Za-z0-9_-]{16,128}$`, and nothing key-shaped. A problem with it is said in
  fixed words, never with its value.
- At `org add` and `org update` the secret goes to the secret store, under `linear-app:<organisation>:secret`, by the
  same snapshot-and-restore write as `gmail.clientSecret` (`writeSecretWithRestore`), in the same locked step. The
  record, the private copy (`profiles/<organisation>.json`), every preview and `org show` never hold it: they say only
  `hasSecret: true`. Reading the private copy back takes the secret from the store; a store that lost it asks for the
  file again. `org remove` deletes it, and `secrets migrate` moves it with the rest.
- Classify: added = loosens, removed = tightens; the secret added = loosens, the secret taken away = tightens (and it is
  deleted from the store). `describe` gives "names the Linear app <first 8 of clientId>…, port N", and ", with its
  secret" when it carries one. A new secret for the same app is a rotation, "Linear app client secret: secret changed";
  one the store lost is written back at once, as a repair.
- `orgShow` returns it as `linearApp: { clientId, redirectPort, hasSecret } | null`.
- Core's `linearAppSecret(organisation, { core })` reads the secret from the store for the person's own `linear
  connect`, or null when the profile carries none.
- An older release ignores the extension (X2) rather than refusing the profile. A 0.37 build from before this amendment
  refuses a profile whose `linear-app` carries `clientSecret`, as its schema is strict: it names the key, never the
  value.

**D2. Where the flow runs.** In the event service (the owner process), which already holds the Linear secrets and the
pinned connection.

- **Start.** Control request `linear-connect-start` takes `{ tenant, clientId, redirectPort, again?: connectionId,
  clientSecret? }`.
  - The CLI reads `clientId` and `redirectPort` from the workspace's organisation profile. No flag supplies them.
  - When the profile carries the app's secret, the CLI reads it from the person's secret store through core
    (`linearAppSecret`) and sends it as `clientSecret`: never argv, never printed. The owner holds it to the same rule
    as the profile, re-checks it against nothing (it re-reads the profile for `clientId` and `redirectPort` as before),
    and keeps it in the flow's memory only.
  - The owner makes a PKCE verifier (S256) and a 128-bit `state`.
  - It listens on `127.0.0.1:<redirectPort>`, path `/linear/callback`, for at most 10 minutes.
  - It returns `{ flowId: 'lfl_' + 16 base32, url, expiresAt }`.
  - The url is `https://linear.app/oauth/authorize` with `client_id`, `redirect_uri=http://localhost:<port>/linear/callback`,
    `response_type=code`, `scope=read,write`, `state`, `code_challenge`, `code_challenge_method=S256`, `actor=app` and
    `prompt=consent`.
- **Wait.** `linear-connect-wait { flowId }` resolves when the callback arrives.
  1. The state is checked with `timingSafeEqual`. A wrong state gets a 400 and the flow keeps waiting.
  2. `error=access_denied` → `LINEAR_APPROVAL_DECLINED`.
  3. Otherwise the code is exchanged at `/oauth/token` (`grant_type=authorization_code`, `code`, `redirect_uri`,
     `client_id`, `code_verifier`, and `client_secret` when the flow has one), through the pinned connection with a new
     hosted purpose `linear-oauth`, which admits exactly that URL.
  4. The token reads the organisation, the teams and the active users.
  5. It returns `LinearAppCheckV1`: today's check, plus `people` and `suggestedMeId`. The suggestion is the user whose
     email equals an identity email of the workspace's accounts.
  6. The token bundle, with the app's secret when there is one, stays in the owner's memory, under the flow, until add,
     approve, cancel or expiry.
  7. Expiry → `LINEAR_APPROVAL_TIMEOUT`.
- **Cancel.** `linear-connect-cancel { flowId }` closes the listener and drops the flow.
- **Port in use.** It fails at start with `LINEAR_PORT_IN_USE`.

**D3. Storing.**
- `linear-connection-add` accepts `{ tenant, name, teamIds, flowId, meId }` in place of `hidden`. It stores the bundle and
  drops the flow. One request carries either a flow or a key, never both. The bundle carries the app's secret when the
  flow had one, so the connection's renewals can send it.
- `linear-connection-approve { id, flowId }` replaces an app connection's bundle. It refuses with `LINEAR_OTHER_WORKSPACE`
  when the flow saw another Linear organisation, and keeps teams, name, `me_id` and workflows.
- A key connection becomes an app connection only by removing it and connecting again. Not in this release.

**D4. Schema, migration 49.**
- `linear_connections` gains:
  - `auth TEXT NOT NULL DEFAULT 'key' CHECK (auth IN ('key','app'))`;
  - `app_client_id TEXT`, the client id the refresh uses, taken at connect;
  - `me_id TEXT` and `me_name TEXT`;
  - `auth_state TEXT NOT NULL DEFAULT 'ready' CHECK (auth_state IN ('ready','needs-approval'))`.
- `event_secret_generations` admits purpose `linear-app` for owner kind `linear-connection`. This uses the same
  table-rebuild pattern as the earlier purpose additions.
- The B3 writer inventory pin moves with it.
- The bundle is JSON `{ access, refresh, expiresAt, clientSecret? }`, stored like any event secret. A bundle kept before
  `clientSecret` reads as it did; one whose `clientSecret` is not one reads as no bundle.

**D5. Reading and renewing.**
- `linearKey` stays the one reader (`ai-keys-guard.test.ts`). It returns the header value: the key as today, or
  `Bearer <access>` for an app connection. `linear-client.ts` sends that value as is.
- When the access token expires within 10 minutes, the reader refreshes first (`grant_type=refresh_token`,
  `refresh_token`, `client_id`, and `client_secret` when the bundle has it). The new bundle keeps the secret. One
  refresh per connection at a time: an in-process lock, since only the owner reads.
- The new bundle is written as a new generation, so a delivery that saw the old generation goes back to wait as busy.
  That is today's rule, and it is accepted.
- `invalid_grant`, or a 400 or 401 from the refresh, sets `auth_state = 'needs-approval'`. So does `invalid_client` for a
  connection kept before its secret was: approving it again, with the profile's secret, puts it right. Reads then fail with
  `LINEAR_NEEDS_APPROVAL`, which deliveries treat like `LINEAR_KEY_MISSING`: they wait and retry.
- Network errors keep the state and retry later.
- Approving again sets the state back to `ready`.

**D6. Acting as the app.** For `auth = 'app'`:
- `issueCreate` and `commentCreate` add `createAsUser: "<me_name>’s agent"` (at most 80 characters). There is no
  `displayIconUrl`.
- `assignee: 'me'` resolves to `me_id`. `viewer` is the app's own user.
- `fillViewer` is not used for app connections. The person's list shows `me_name` as whose it is.

**D7. CLI** (`agent-events`), each person-only like `linear add` (`personSetupOrigin`):

| Command | Does |
|---|---|
| `linear connect --workspace <word> [--again <connection>] --json` | start; prints `{ flowId, url, expiresAt }` |
| `linear connect --wait <flowId> --json` | wait; prints `LinearAppCheckV1` |
| `linear connect --cancel <flowId>` | cancel |
| `linear add --workspace <w> --name <n> --teams <ids> --flow <flowId> --me <userId>` | stores, with no stdin key |
| `linear approve <connection> --flow <flowId>` | approve again |

- At a terminal, `linear connect` without `--wait` opens the browser itself, waits, and then asks the teams, "You in
  Linear" and the name, as `linear add` asks today.
- New `capabilities.json` rows for `linear connect` and `linear approve`, with status `exception` like the other
  `linear` rows and no tools. `pnpm verify:parity` stays green.

**D8. App.**
- IPC kinds, with Rust allowlist rows that map them to the commands in D7:
  - `eventsLinearConnectStart { tenant, again? }`
  - `eventsLinearConnectWait { flowId }`
  - `eventsLinearConnectCancel { flowId }`
  - `eventsLinearAddApproved { tenant, name, teamIds, flowId, meId }`
  - `eventsLinearApprove { connection, flowId }`
- `links.rs` lets the app open a link a `linear connect` start printed, once. Its shape must be `https://linear.app/oauth/authorize?…`
  with `redirect_uri` = `http://localhost:<port>/linear/callback`.
- **`ConnectLinearDialog`:**
  - When the workspace's profile has `linearApp` (from `orgShow`), step 1 is Approve in Linear: the app row,
    Continue in Linear ↗, and Use a key instead.
  - While waiting: Open again ↗ and Cancel.
  - Failures as on the board: declined, no answer, another Linear workspace (Use it or Try again).
  - Step 2 adds You in Linear: a select of `people`, pre-chosen `suggestedMeId`.
  - Step 3 names it, as today.
  - Closing the sheet cancels the flow.
  - An again-mode (one step) serves Approve again.
- **Settings › Linear rows:** "approved in Linear" or "with a key". An app row's menu has Change teams…, Approve again in
  Linear… and Disconnect…; Replace key… is for key rows. Needs approving again shows a warn dot and Approve in Linear….
- **New entry points (G5):**
  - The Discover pane's finding and a kept finding's page show "Linear isn’t connected · Connect Linear…" beside a
    Create a Linear issue step, when the finding's workspace has no connection. It opens the sheet in place.
  - The editor's canvas link opens the sheet in place too.
  - A Linear step whose connection needs approving again says so, with Approve in Linear… in place.
- Screen text follows the screen-text rule: short words on screens, explanations behind ⓘ.

**D9. Summary types.**
- `LinearConnectionSummaryV1` and `LinearConnectionV1` gain `auth: 'key' | 'app'` and `authState: 'ready' |
  'needs-approval'` on the person's list.
- `me?: { id, name }` is added for app connections.

## What is left to the builders

Names of internal helpers, the listener's code, how the CLI reads the profile through core, test structure, exact
wording of errors following existing ones, and doc placement (`docs/reference/events-daemon-cli.md`, the organisation
profile spec's extension table).

## Tests that pin it (scoped)

- **Core.** The extension's schema, classify and describe; `orgShow` returns `linearApp`; an unknown-to-older shape is
  ignored. The secret: its grammar, never echoed; kept in the store and in no record, copy, preview, result or other
  file; added, rotated, written back, taken away and removed with the profile; `linearAppSecret`; `secrets migrate`.
- **Event service, against a fake Linear OAuth server on loopback:**
  - start makes the right URL;
  - a wrong state keeps waiting;
  - denied → declined;
  - the exchange stores nothing until add;
  - add with a flow stores `auth=app`, `me_id` and the `linear-app` bundle;
  - the header is `Bearer`;
  - a refresh happens within 10 minutes of expiry, once under concurrency;
  - `invalid_grant` → needs-approval → `LINEAR_NEEDS_APPROVAL`;
  - approve again restores `ready`, and refuses another organisation;
  - `issueCreate` carries `createAsUser`, and `me` resolves to `me_id`;
  - the pinned connection admits `/oauth/token` only for `linear-oauth`;
  - migration 49 on a schema-48 database keeps the rows;
  - the key path is unchanged;
  - a fake token endpoint that, as Linear does for an `actor=app` app, answers 400 `invalid_client` without the secret:
    the exchange and every refresh send it, beside PKCE, and a bundle kept before it renews with none and needs
    approving again;
  - the secret is in no flow's result or error, nothing the CLI prints, and no file the event service writes outside its
    secret store.
- **CLI.** Person-only refusals for `connect` and `approve`; parity rows.
- **App.**
  - The sheet's app path, failures, You in Linear, again-mode and cancel-on-close.
  - The Discover pane and found page offer Connect in place.
  - The Settings rows.
  - Rust allowlist tests for the new kinds and the link shape.
