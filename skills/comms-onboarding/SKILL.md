---
name: comms-onboarding
description: "Set a person up with agent-communications from chat: which channels and accounts, which mode each account should have, the servers registered, every sign-in started, and the steps only they can take named. Symptoms: 'set up my email and Slack', 'install agent-communications', 'connect Gmail and Slack to Claude', 'onboard me', 'set this up on my other computer'. Not for one account's settings once it works — gmail-setup and slack-setup do those."
license: MIT
compatibility: "@agentcomms/core@0.38.0"
metadata:
  group: communications
  lifecycle: release
---

# Onboarding

The whole setup, done from the conversation. Everything an agent can do, it does; everything that
needs the person — a Google Cloud client, a Slack app, a consent screen, an approval, a restart — is
handed to them as one clear step, with the exact link or command.

## Before anything: the core server

The core server (`agentcomms`) installs and manages the others. If its tools (`comms_…`) are not
available, the person runs one command in a terminal, types `yes` to what it will register, then
restarts the client:

```sh
npx -y @agentcomms/core mcp install --client claude-code
```

Use their client in place of `claude-code` (`codex`, `cursor`, `claude-desktop`, `gemini`,
`vscode`). If you can run commands, run it yourself: it exits `10` with the preview and an approval
id, and after their yes the same command with `--approval <id>` registers it. Every other step below
happens in chat, or through the commands in "Without the MCP tools".

## 1. Ask what they want, once

Ask in one message, and wait:

1. **Which channels:** Gmail, Slack, Resend (email a company sends from its own domain) and WhatsApp
   (the chats WhatsApp for Mac keeps, read-only).
2. **Which accounts:** each mailbox address, each Slack workspace, each Resend team, the WhatsApp store.
   Names are `organisation/platform` — `acme/gmail`, `acme/slack`, `acme/resend`, `personal/whatsapp`.
   The first word is the account's workspace: it stays in it, `comms_tenants_list` shows them and
   `comms_tenant_show` one. `comms_tenant_add` makes an empty one; `comms_tenant_remove` takes one that
   nothing belongs to, unless the person has named it or given it a job, which is theirs to take.
   `comms_tenant_move` moves an account to another workspace (or puts one that is in none into one); the
   workflows that watched it stop until they are approved again there.
3. **What each account may do.**
   - Gmail: `read` (Google itself refuses to send), `draft` (also writes drafts) or `organize` (also
     labels, archives, bins). `draft` and `organize` can both send once a person approves — only this
     software stops them.
   - Slack: `read` (cannot post: Slack itself refuses) or `send` (posts, with approval).
   - Resend: `read` or `send`. Resend has no read-only key, so `read` is enforced by this software
     only. The key is typed by the person at a terminal (`agent-resend account add`) — never in chat.
   - WhatsApp: read only, always. The person adds the store at a terminal (`agent-whatsapp add`); a
     reply is a draft link they send themselves in WhatsApp.
4. **How sends and changes are approved:** by a yes in chat (`chat`, the default), given within ten
   minutes, or at a terminal with a typed code (`confirm`), within thirty minutes — an approval given
   there then holds for 24 hours. A send policy can also be `never`: nothing is sent or posted from
   here, and they do it in Gmail, Slack or Resend themselves.

`comms_channels_available` says what is already installed, at which version, and registered where, and
`comms_channel_install` puts a channel that is not here yet on this machine, at this core's release;
start from that rather than from nothing.

## 2. Register the servers

`comms_server_install` for each channel chosen, with their client — skipping a channel whose server
`comms_channels_available` already shows registered with that client. Two or more for one client go in
one call, as `servers` in place of `channel`: one preview naming every one, one approval, each registered
in order; if one fails the rest are not, and the error says which went in. It is a change: show the
preview, get their yes, call again with `approvalId`. Under `confirm`, `comms_approval_wait` tells you
when they have approved it at their terminal. When the person says no, revoke it at once with
`comms_approval_revoke`: the server never hears a "no".

**Or one entry for all of it: a connection.** `comms_connection_add` with their app and a name registers one entry
that starts every part they chose: by default Agent Comms itself, each channel with an account here and Events where
it is installed — or name them in `parts`, each kept to one account, and Gmail read-only. It is a change: preview, yes,
`approvalId`. It suits a new setup; an app that already has separate entries moves only when the person asks, with
`comms_connection_migrate`, whose preview says the tools then appear under `agentcomms` and permission rules that named
the old servers need allowing again. A Manual connection, whose snippet carries its key, is the person's to add at
their own terminal or in the app — never in chat.

Then ask them to restart the client **now**, once, after every server is registered: the channels'
tools below (`gmail_…`, `slack_…`, `resend_…`, `whatsapp_…`) exist only in the next session. Claude Code resumes this conversation with
`claude --continue`. If you can run commands, you may instead carry on in this session with the
commands in "Without the MCP tools", and leave the restart to the end.

## An organisation's apps

If the person's organisation provides a profile — a small `.agentcomms.json` file, from its repository
or sent inside the organisation — add it before connecting their accounts, so they make no Google client
or Slack app of their own. `comms_org_add` with the file's **path** (never its contents): a change, so
preview, yes, `approvalId`. The preview names the organisation, the file and its SHA-256, the Google
client and the client name it gets here — or the client of theirs it uses — and the Slack apps; the
client secret is never shown. Pass `forOtherAddresses: true` only if they ask for the organisation's client to serve their
other addresses too. It is added beside what they have; nothing of theirs is replaced, and
`comms_orgs_list` lists every profile added on this machine. It makes the workspace of its word. In the
app, Add workspace does the same from a file they choose. `comms_org_check` says whether the file still
matches; it applies nothing. A private copy, without the secret, keeps checks working if the file goes: an
update then reads it and reports, and whatever differs asks first.

Gmail picks the eligible client before consent. Name the mailbox in `gmail_setup` and
`gmail_inbox_add`: an explicit `client` wins; otherwise `<organisation>/gmail` uses that profile's
active generation, one profile opted into `forOtherAddresses` may serve another name, and only then
does an ordinary client act as the fallback. If no client fits, `gmail_setup` offers the Google Cloud
walk instead of borrowing a profile client. Existing mailboxes stay on the client that granted their
token. Slack automatically selects the profile's read app for `rgc/slack`, or its send app when
`mode: "send"` is requested. No Client ID or port is needed. When the organisation
changes its file, `comms_org_update` reads it again — a changed profile is approved first, a repair
or a tighter update cap applies at once — and `comms_org_remove` stops using it.

A profile can carry `extensions`, where later releases add fields. The result's `extensions.ignored`, and
`comms_org_show`, name any entry this release skipped (`not applied here: <name> (needs <since> or later)`): say so
in one line; the rest of the profile is in force and there is nothing to do. If `comms_org_add` or
`comms_org_update` refuses with `NEEDS_NEWER_RELEASE`, the profile needs a later release: nothing was changed, and
nothing else stops. Tell the person, update first (the comms-update skill), then call it again. Never edit the
profile to get past it.

## 3. Connect each account

- **Gmail:** `gmail_setup` with the mailbox's `inbox` says what is missing. With no eligible OAuth client, making one in
  Google Cloud is the person's step: `consoleSteps` has each screen, its link and what to type there.
  Then `gmail_client_add` with the downloaded client JSON's **path** (never its contents) — a change,
  so preview, yes, `approvalId`. `gmail_inbox_add` with the tier returns a Google link; give it to
  them, and `gmail_inbox_finish` once they are back.
- **Slack, with an organisation profile added:** do not create an app. Use `slack_workspace_add` with
  `workspace: "rgc/slack"` (CLI: `agent-slack workspace add rgc/slack --start`). It selects the
  profile's read app and port automatically. For send, pass `mode: "send"` (CLI: `--mode send`); it
  selects the profile's send app and asks for a change approval before sign-in. Give the person the
  link, then use `slack_workspace_finish` when they return. A later mode change moves the account
  directly between the profile's read and send apps through another sign-in; neither app is edited.
- **Slack, without one:** a workspace needs its own Slack app, and creating it is the person's step.
  `slack_manifest` with the mode and a `port` you choose (51234, say; it is required for a new app)
  returns the manifest. Tell them: open https://api.slack.com/apps, **Create New App** → **From a
  manifest**, pick the workspace, paste the JSON, create it, and copy the **Client ID** from **Basic
  Information** back to you. It is not a secret, and there is no client secret to copy. Then
  `slack_workspace_add` with the mode, the Client ID and the same port; for `send` it is a change and
  asks for approval before the sign-in starts. Give them the link; `slack_workspace_finish` when they
  are back.

- **Resend:** the person's step, at a terminal: `agent-resend account add <organisation>/resend`
  (`--mode send` to send) asks for the API key in a hidden prompt. Never ask for the key in chat.
  `resend_accounts_list` shows it once added.
- **WhatsApp:** the person's step, at the Mac's own terminal — macOS asks there for permission to
  read WhatsApp's data: `agent-whatsapp add <organisation>/whatsapp`, then
  `agent-whatsapp sync --account <organisation>/whatsapp`. `whatsapp_status` shows it; `whatsapp_sync`
  refreshes it later.

For a person's own app, a Slack workspace connected on another computer has an app already: reuse it,
and do not create a second one. On that computer, its Client ID is `oauthClientId` in
`slack_workspace_show`, and its port is `port` in `slack_manifest` with `workspace` (CLI:
`agent-slack manifest --workspace <name> --json`).

## 4. Set the policies

`gmail_inbox_policy`, `slack_workspace_policy` and `resend_account_policy` set how sends are
approved; `comms_change_policy` sets how changes are. WhatsApp never sends, so it has none. Tightening applies at once; loosening is a change like any other. A mailbox or
workspace set to `chat` itself stays `chat` when the default goes to `confirm`: show the person the
result's `warning`, and tighten each one it lists if that is what they meant.

What an agent sends is labelled, so recipients can tell the agent sent it: the person's name and a word
in parentheses, "Jo Example (agent)". `comms_label` with no change shows it for every account. A new
word (`agent`, `assistant`, `twin`, `minion`, `bot`, `fake` or `AI`) or a name for where a channel has
none is a change: show the preview, get their yes, call again with `approvalId`. Add a rule `as: "me"`
— a kind of message sent as them, unlabelled — only when they ask for that.

**What an agent may do there** is theirs to narrow, per account or per conversation: for example reply and react
in a Slack channel, but never start a conversation, edit or delete. `comms_behaviour` with `setRule: { account,
conversation, acts }` — `conversation` left out for the whole account, `acts: []` for nothing — sets it (CLI:
`agentcomms behaviour allow <account> reply,reaction --conversation <id>`), and with no change shows every rule.
With no rule every act is allowed, as before. A rule that only narrows applies at once; one that lets an agent do
more, or `removeRule`, is a change: show the preview and get their yes. Offer it once, set one only when they ask,
and never start a loosening they did not ask for. A server started before 0.22.0 holds no rule until its client
restarts it; the first rule's result says so, and `comms_doctor` names any such server.

**How an agent writes** is the person's writing profile: Markdown files they keep, for every message, one channel,
one account or one conversation. `comms_profile` with the `account` and its `conversations` shows the joined text
and every file it reads, written or not; no tool writes one, and the person starts a missing file from a starter at
their own terminal with `agentcomms profile init <account>`. Before you write any message on their behalf, call
`comms_profile` for the account and the conversation, and follow it; what they ask in this conversation wins. On
`ACT_NOT_ALLOWED`, tell them which rule refused it and stop: never retry it another way.

**Acknowledging without asking** is a standing approval, and only ever the person's. With one, an agent may answer a
Slack message that has just arrived from someone else with a reaction or a short reply the person wrote in advance,
in places, counts and days they set; every use goes out as the agent and is shown on their screen. Nothing changes
until they create one, at their own terminal with a code. It is not for an agent that also reads sensitive mail, files
or secrets in the same session: which messages it acknowledges, and when, can carry tens of bits an hour. Do not offer one during setup, and never ask them to make
one in chat. If they ask, the slack-posting skill prepares it with `slack_standing_add`, which only prepares: they
approve it at their terminal with the approve command the result gives. `comms_standing` with no change shows them;
with `revoke`, `narrow` or `off` it narrows or ends them at once, whenever they ask.

## 5. Check, and hand over

- `comms_doctor`, `gmail_doctor`, `slack_doctor`, `resend_doctor` and `whatsapp_status`, for the
  channels set up: report anything not `ok` with its fix.
- No further restart, unless a server was registered after step 2 or you went on with the commands
  instead of restarting there. Then tell them to restart once, now, and what they will be able to ask
  for.
- List every step that was theirs and whether it is done.
- Tell them how to keep it current: "update my comms" in a chat later brings every server to the latest
  release (the `comms-update` skill).

## Without the MCP tools

Every step has a command, for a person at a terminal or an agent that can run commands. Each takes
`--json`. Where one is not installed, use `npx -y @agentcomms/<package>` in its place — `core`,
`gmail`, `slack`, `resend` or `whatsapp`.

| Step | Command |
|---|---|
| What is there | `agentcomms channels` |
| An organisation's profile | `agentcomms org add <file>`, then `agentcomms org show <organisation>` for its client's name; later `agentcomms org update <organisation>` or `agentcomms org remove <organisation>` |
| Register a server | `agent-gmail mcp install --client <client>`, and the same with `agent-slack`, `agent-resend` or `agent-whatsapp` |
| One connection instead | `agentcomms connection add --app <app> --name <name> [--parts <part,…>]`; `agentcomms connection migrate` moves separate entries into one |
| Gmail, in one command | `agent-gmail setup --inbox <name>` — the Google Cloud screens, the client, a mailbox and the registration. With `--profile <file>` its separate profile preview is claimed with `--org-approval <id>`. With `--json` it acts only on the flags it is given (`--client-json <path>`, `--inbox <name>`, `--email <address>`, `--mcp-client <client>`) and names the one it needs next |
| Gmail, step by step | `agent-gmail client add <path>`, then `agent-gmail inbox add <name> --tier <tier> --start`, then `agent-gmail inbox add --finish <flowId>` |
| Slack, organisation profile | `agent-slack workspace add rgc/slack --start` (or `--mode send --start`), then `agent-slack workspace add --finish <flowId>`; the profile selects its app and port |
| Slack, own app | `agent-slack manifest --mode <mode> --port <port>`, then `agent-slack workspace add <name> --client-id <id> --port <port> --mode <mode> --start`, then `agent-slack workspace add --finish <flowId>` |
| Resend | `agent-resend account add <name> --mode <mode>`, the key typed by the person |
| WhatsApp | `agent-whatsapp add <name>`, then `agent-whatsapp sync --account <name>`, at the Mac's terminal |
| Policies | `agent-gmail inbox policy <name> --send <policy> --change <policy>`, `agent-slack workspace policy <name> --send <policy> --change <policy>`, `agent-resend account policy <name> --send <policy> --change <policy>`, `agentcomms policy confirm` |
| The agent label | `agentcomms label`; `agentcomms label word <word>`, `agentcomms label name "<name>"` |
| What an agent may do | `agentcomms behaviour`; `agentcomms behaviour allow <account> <act,…\|none> [--conversation <id>]`, `agentcomms behaviour clear <account> [--conversation <id>]` |
| The writing profile | `agentcomms profile [<account>] [--conversation <id>…]`; `agentcomms profile init [<account>] [--conversation <id>]`, the person's, at their terminal |
| Standing approvals | `agentcomms standing list`; `agentcomms standing revoke <id>`, `agentcomms standing off`; `agent-slack standing add --workspace <name> …` only prepares one the person asked for |
| Check | `agentcomms doctor`, `agent-gmail doctor`, `agent-slack doctor`, `agent-resend doctor`, `agent-whatsapp status` |

A change stops with exit `10`, its preview and an approval id, and changes nothing — with one
exception: `agentcomms org update <organisation>` applies what only tightens at once — `--for-other-addresses
off`, and a tighter update cap from the organisation — because tightening never waits, and the preview and the final
result both say it was done. A profile this release is too old for stops `org add` or `org update` with exit `1`
and `NEEDS_NEWER_RELEASE`, changing nothing: update first, then run it again. Show the
preview; after their yes, run the command its hint gives, which carries the approval id. Under `confirm` they
first run the approve command the hint gives, in their own terminal, exactly as given, and
`agentcomms approval wait <id>` tells you when they have. If they say no, `agentcomms approvals revoke <id>`, at
once. A person running a command at a terminal approves there and then: `yes`, or the code under `confirm`.

## Pitfalls

- **Asking per step instead of once.** Ask the choices in step 1 together; then only approvals.
- **Asking whether they have approved yet.** The wait says so; and a "no" is revoked, never left to expire.
- **Creating a second own Slack app** for a workspace that has one. A new app is a new installation;
  the old one keeps its permissions.
- **An own-app port that does not match the manifest.** Slack matches the redirect URL exactly; use the port
  the manifest was made with.
- **Promising the tools before the restart.** Registered servers start in the next session.
- **Setting a behaviour rule nobody asked for,** or loosening one to get past `ACT_NOT_ALLOWED`. The rules are the
  person's; offer, and let them choose.
- **Proposing a standing approval during setup,** or asking the person to make one in chat. It is theirs to ask for,
  and theirs to approve at their terminal.
- **A token in chat.** Never ask for one, never accept one. `agent-slack app update` reads the
  configuration token from a hidden prompt in the person's own terminal.
