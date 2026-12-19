# Connect Linear with the Linear app — notes for the board

Board: `linear-app-connect.html` (owner ask 82, 2026-11-26: "almost like a Linear app that we can set up, same as we set up
the profiles for RGC … we just connect that app and authorize it for our account"; "yes, go ahead"). Prototype only;
every name is made up.

## Linear's side (docs read 2026-11-26)

From `linear.app/developers/oauth-2-0-authentication` and `/oauth-actor-authorization`:

- **No secret needed.** PKCE is supported (`S256`), and `client_secret` is optional at the token exchange and at refresh.
- **Callback.** A localhost callback is allowed: the docs' own example is `http://localhost:3000/oauth/callback`.
- **Token lifetimes.** An access token lasts 24 hours. A refresh token lasts 30 days from issue, and each refresh returns
  a new pair. All apps have been on this scheme since 2026-04-01.
- **Acting as the app.** With `actor=app`, issues and comments are made by the app. With `createAsUser` and
  `displayIconUrl` on `issueCreate` or `commentCreate`, Linear shows the author as "User (via Application)".
- **Not stated in the docs:** whether approving `actor=app` needs a Linear admin, and whether a private app can be
  approved from another Linear workspace. We find out at the first real approval.

## What exists today, and what is new

All paths are on `feat/0.37-ws-screens`.

| Part | Today | New |
|---|---|---|
| Profile | Linear appears only as suggestions (`urlKey`, `label`, `teams`), an extension (`core/src/organisations.ts:295-377`). The top level is strict. | A second extension, `linearApp`: `clientId` and `redirectPort`. `required: false`, `since 0.37.0`. An older release ignores it rather than refusing the profile. |
| Connection record | `linear_connections` (migration v39, `events-daemon/src/store/migrations.ts:1716`), plus `viewer_email` and `viewer_name` (v41). | A column `auth` (`key` or `app`), and the Linear user who is "you" (`me_id`, `me_name`). |
| Secret | One `event_secret_generations` row, purpose `linear-key`. Purposes are fixed by CHECKs (`migrations.ts:141,156`). | Purpose `linear-app`, holding one bundle: access token, refresh token, expiry, and a state (`ready`, `refreshing`, `needs-approval`). This needs a migration. |
| Reading the secret | One reader, `linearKey` (`runtime/linear-connections.ts:211-231`), guarded by `test/ai-keys-guard.test.ts`. The header is `Authorization: <key>` (`linear-client.ts:286-291`). | The same reader. For an `app` connection it returns `Bearer <access>` and refreshes 10 minutes before expiry, one refresh at a time, under a lock, Slack's way (`slack/src/auth/refresh.ts`). |
| Network | The pinned connection allows only `api.linear.app/graphql` (`network/pinned-connection.ts:39,160`). A test refuses `/oauth/token`. | Also `api.linear.app/oauth/token`, for the exchange and the refresh only. The test changes to allow exactly that one path. |
| Connecting | CLI `linear add` (person-only, `cli/program.ts:2031`, key on stdin). App IPC `eventsLinearCheck` and `eventsLinearAdd`. | CLI `linear connect --start` and `--finish <flow>`: Slack's detached-listener flow (`slack/src/operations/signin.ts:407-430`, flow file 0600, 10-minute life), callback `http://localhost:<port>/linear/callback`. App IPC `eventsLinearConnectStart` and `eventsLinearConnectFinish`, with Rust allowlist rows. Person-only, like `linear add`. New capabilities rows with status `exception`, like the other `linear` rows. |
| Opening the browser | The app opens only sign-in pages for Google and Slack (`src-tauri/src/links.rs:142-186`). | Also `linear.app/oauth/authorize`, and the return address `localhost:<port>/linear/callback`. |
| Creating issues | `issueCreate` (`linear-dispatcher.ts:317-336`). `assignee: 'me'` resolves through `viewer` (`:309-315`). | For `app` connections: `createAsUser` = "<name>’s agent" and `displayIconUrl` = the agent's icon. `me` resolves to the stored `me_id`, because `viewer` is now the app. Comments and updates (`linear-change-dispatcher.ts`) work the same way. |
| Refresh fails | Linear refusals fail at once as `LINEAR_<code>` (`linear-client.ts:138-153`). | The connection becomes `needs-approval`. Deliveries wait as they do for a missing key. Settings and every step that uses it show Approve again in Linear…. |

## Design calls (mine)

- **One button.** When the workspace's profile names an app, step 1 is Approve in Linear → Continue in Linear ↗. Use a key
  instead stays as a quiet link. The key path is unchanged.
- **Same steps after approval.** Approving leads to the same teams and name steps as a key, so Describe and the
  workflow's step stay in their own sheet. This is the in-place rule from the fix of 26 Nov.
- **The wrong Linear workspace.** If someone approves a different Linear workspace than the profile names, it is said
  once, and they choose: Use it, or Try again. A key that sees another workspace is handled the same way today.
- **"You in Linear"** is asked on the teams step for an app connection. It is filled in by matching your email in that
  workspace, and stored with the connection. `assign to me` uses it.
- **The agent's name.** Issues show "<name>’s agent (via <app name>)". The app name is whatever the organisation calls
  the app in Linear; this board uses "Agent Comms". This follows the agent label rule (15 Oct): what an agent sends is
  marked as the agent's.
- **Approve again.** A connection whose refresh failed (unused for 30 days, or the app removed in Linear) asks for
  approval again. Its teams, name and workflows stay.
- **The client secret.** It is never asked for or stored. PKCE alone is enough.

## What the owner does once per organisation (CUE++, RGC)

These are given one step at a time when we get there, as the setup rule asks:

1. In Linear: Settings → API → OAuth applications → New.
2. Name it **Agent Comms**, and set the callback URL to `http://localhost:<port>/linear/callback`, using the port the
   profile will carry.
3. Leave it private. Copy the **Client ID**, which is not a secret, and give it to me.
4. I add `linearApp` to the organisation's profile, and the profile update reaches each Mac in the usual way.

## Questions only the owner can answer

None open. The direction was approved on 26 Nov ("yes, go ahead with the Linear app"). The board waits for the
owner's look.

## Teams step, reworked (owner, 2026-11-26)

With RGC's 27 teams the step ran past the sheet: the buttons and You in Linear were out of sight, and there was no
Select all. Now one bar holds **Select all** (part ticked when some are), **n of N**, and **Find a team** (from nine
teams, by name or key); the teams are sorted by name, each with its key, and scroll inside a bounded list, so the
sheet's buttons stay in view. With a search, Select all becomes **Select all shown** and acts on the teams found only.
Change teams uses the same list (`LinearTeamList`).
