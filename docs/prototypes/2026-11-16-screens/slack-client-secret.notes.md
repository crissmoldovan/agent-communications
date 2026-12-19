# A Slack app's client secret, typed in the app — notes for the board

Board: `slack-client-secret.html`. Prototype only; every name, id and port is made up (Acme, Ana Lopez, `A0ACME01`,
Client ID `1234567890.1234567890`, port 51234). Today a Slack app's client secret is typed only at a terminal
(`agent-slack workspace add|reauth … --with-client-secret`); CHANGELOG.md:769-774 says the app can carry it, and "No
screen asks for a Slack app's client secret yet." Paths are on `feat/0.37-ws-screens` at 20626d155.

## States

| State | What it shows |
|---|---|
| `page` | Where, 1: a Slack team on its own app whose secret this Mac no longer has. Its row and head say Sign in again; About says Client secret · Not on this Mac (ⓘ). |
| `secret` | Sign in again · Acme: the app (its id, Client ID, Open in Slack ↗) and the masked field with its own button, Sign in…. |
| `browser` | The field has emptied itself; Finish signing in in your browser, Stop. |
| `done` | Signed in again. Client secret · In this Mac’s keychain. The value is never shown again, here or on the page. |
| `menu` | Where, 2: a working team's ⋯ has Replace client secret…, for a secret made again in Slack. |
| `replace` | The same field, titled Replace client secret · Acme. |
| `refused` | Slack refused the secret (`bad_client_secret`): copy it again, the field again, Try again…. |
| `off-mac` | Windows or Linux: the app doesn't take it; Sign in… in Terminal. |
| `add-own` | Where, 3: Add an account → Slack in a workspace whose profile names no Slack app: Client ID, Port (ⓘ: the redirect URL), Mode, Client secret. |
| `add-approve` | Connecting able to post is approved first: Now / After, and core's exact change folded. |
| `add-macos` | Approve: macOS asks it's you. |
| `add-done` | Acme (Slack team) is in Acme Studio, with its defaults and Client secret · In this Mac’s keychain. |

The presses work: Sign in again, ⋯, Replace client secret…, + Add, Sign in… (the field empties, then the browser
wait), the browser wait (pretend you finished), Approve → Touch ID, Done, Esc.

## Code facts it rests on

**The call exists, and nothing calls it for Slack.**
- Rust: `channel_secret_call` (`apps/desktop/src-tauri/src/commands.rs:723-765`) runs `provider_keys::channel_secret`
  (`provider_keys.rs:225-285`): on a Mac only (Windows and Linux are refused with "…is typed at your terminal", `:244-248`);
  an answer the app prepared asks macOS for the person first (`commands.rs:742-751`); a change that comes back waiting
  keeps the secret in Rust while that approval waits, no longer than `HELD_KEY_LIFE` (`provider_keys.rs:125`).
- Its kind: `ChannelSecretCall = ResendAccountAddCall | (SignInStartCall & { clientSecret: true })`, with `clientId` and
  `port` on `SignInStartCall` (`apps/desktop/src/ipc.ts:1427-1456`); bridge `channelSecretCall(call, secret)` (`ipc.ts:1838`,
  `:1999`).
- Its words: `workspace add <name> --start --no-browser --client-id … --port … --with-client-secret --secret-stdin`, or
  `workspace reauth <name> … --port … --with-client-secret --secret-stdin` (`sign_in.rs:226-295`; tests
  `provider_keys.rs:391-426`). A Client ID only when adding, and always with its port (`sign_in.rs:239-248`).
- The field: `SecretField` (`apps/desktop/src/components/SecretField.tsx`), a bare password input with its own button; it
  empties itself before the secret is handed on, and its doc already names `slack-client-secret`. Today only Resend uses
  it (`screens/accounts/AddAccountJourney.tsx:564-590`).

**Where Slack is added and signed in again today.**
- Add an account: `sign.start({ channel: kind, account: name, again: false })` (`AddAccountJourney.tsx:376`), with no
  Client ID, so only through an organisation profile's app (`packages/slack/src/operations/changes.ts:171-205`).
- Sign in again on the account's page: `sign.start({ channel, account, again: true })` (`screens/Accounts.tsx:1350-1360`),
  through `useSignInHere` (`screens/accounts/sign-in-here.tsx`); its head's primary is Sign in again when the row warns,
  and ⋯ holds Sign in again, Open writing profile, Copy name for agents, Disconnect… (`Accounts.tsx:652-686`).
- Off macOS the same press opens Terminal (`sign-in-here.tsx:84-100`); "Sign in… in Terminal" is its words.

**When a secret is needed, and where it is kept.**
- The Slack CLI reads it only from a process the app started (`secretFromApp`, `packages/core/src/app-approve.ts:493-530`:
  one line, no spaces, at most 4096 characters; audited as `slack.client-secret.app` with no word of it).
- Kept as `slack/client-secret/<appId>` in core's secret store (`packages/slack/src/operations/workspaces.ts:628-634`), the
  Keychain unless a file store was chosen (`packages/core/src/secrets.ts:13-17`). A first sign-in keeps it by Client ID
  until Slack says which app it is (`signin.ts:171-180`, `:1312-1318`, `:1377-1379`).
- Used again by itself: each renewal sends it (`session.ts:131-152`), and Sign in again uses the kept one when none is
  typed (`changes.ts:357-362`). So it is asked for only when adding with your own app, when this Mac no longer has it
  (the renewal stops: "the app's client secret is not stored on this machine…", `session.ts:141-150`; the finish says
  the same, `signin.ts:1681-1691`), or to replace it.
- Never for an organisation's app: "an organisation's app signs in through its profile, not with its client secret"
  (`signin.ts:165-169`). The board offers it only for a team on its own app.
- Adding able to post is approved first; core's preview lines are `postingSignIn` and `SECRET_SIGN_IN`
  (`changes.ts:104-108`, `:137-138`), quoted in `add-approve`.
- A wrong secret is refused only at the code exchange, after the browser: Slack answers `bad_client_secret` ("Value passed
  for client_secret was invalid", Slack's `oauth.v2.access` reference, read 2026-11-27).
- The app may open `api.slack.com` pages (`apps/desktop/src-tauri/src/links.rs:20-23`): Open in Slack ↗ and Open Slack's
  apps page ↗. The redirect URL is `http://localhost:<port>/slack/callback` (`packages/slack/src/operations/app.ts:129-131`).

## What building it needs (found while drawing)

1. **The page can't tell yet.** `WorkspaceView` (`workspaces.ts:78-123`) says nothing of a client secret, and a Slack row
   never warns (`Accounts.tsx:1190`, `warning: false`). `page` needs the channel to say it, e.g. `clientSecret: 'kept' |
   'missing'` for a team on its own app's secret.
2. **A wrong secret on Sign in again replaces the right one.** The start writes `slack/client-secret/<appId>` before Slack
   has checked it (`signin.ts:171-180`). A first sign-in keeps a pending copy; a renewal should too, and keep the old one
   until the exchange succeeds.
3. **Today's refusal words** are "Slack refused the sign-in: bad_client_secret", with a hint about the redirect URL and
   PKCE (`packages/slack/src/auth/authorize.ts:290-300`), which is wrong for a client-secret sign-in.
4. **Add an account's own-app step is new:** Client ID, port and mode in the window; the Rust call already takes them.

## Design calls (mine)

- Three places: Sign in again when the secret isn't on this Mac; ⋯ Replace client secret… on a working team; Add an
  account → Slack where the profile names no Slack app.
- The field is SecretField, its button Sign in… (Try again… after a refusal). It empties at once. Afterwards the page
  says only "In this Mac’s keychain"; there is no Show.
- Explanations only behind ⓘ. The add step's mode uses the app's own words, Reads only / Reads and posts.

## Questions only the owner can answer

1. Should Add an account offer your own Slack app (Client ID, port, secret) at all, or stay with the organisation
   profiles' apps, so the field is only for Sign in again and Replace?
2. For a new app of your own, should the app also give you its manifest (PKCE off) to paste into Slack, or is that left
   to `agent-slack manifest --mode send --with-client-secret` at a terminal? The app's manifest call today is only for a
   connected team (`slackManifest`, `ipc.ts:1100`).
