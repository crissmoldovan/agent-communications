# Accounts named by who they are (0.37)

Status: approved by the owner on 2026-11-10 ("it's okay if I proceed with implementing everything?") from the board
`AccountIdentity.dc.html` (docs/prototypes/2026-11-10-account-names/). Read with `2026-11-06-workspaces-design.md`; where
they differ about how an account is named or shown, this is the later word.

## 1. What the owner asked

"We should definitely say which email is for each client. By default, each account gets the email as a name, but I
should be able to rename them. The email should also be visible in the details. This is valid for any kind of account
that we have, and the fetching of that thing should be done immediately after being connected." And, the same day:
accounts signed in natively (Claude and Codex use the Mac's own sign-in, the one Terminal uses) are marked as such.

## 2. Decisions

- **A1. Two names.** Every account keeps its **name for agents** (`cue/gmail`, `rgc/slack`, a Linear connection's id,
  an AI account's id), which agents, the CLI, workflows and profiles use and which never holds an email
  (`name-grammar.ts`). It gains a **shown name**, for the person's screens only.
- **A2. The shown name's default is the account's identity** (§3). The person may rename it; a renamed account shows
  their name, with its identity under it, and its details offer "Use the email as the name again" (or "…the default
  name…" where there is no email).
- **A3. A shown name belongs to one identity.** It is kept with the identity it was given for, and applies only while
  the account still is that identity, so an account removed and added again under the same name, or signed in to
  another account, never inherits a name the person gave another. An account with no identity (an API key) keeps its
  shown name by id.
- **A4. Renaming is the person's.** A shown name labels an account in previews and approvals, so an agent changing
  one could mislead the person, exactly as with a workspace label (`core.tenant.label`): refused inside an MCP
  server's process and under an agent's marker, with no tool.
- **A5. Identity is read when the account is connected,** on its checks, and on the person's own list; never guessed.
  For Claude and Codex, whose sign-in runs in Terminal, the app checks again by itself after Sign in… until the
  program answers signed in (every 3 seconds for up to 5 minutes, and whenever the app comes back to the front), so
  no Check again is needed.
- **A6. Slack shows the workspace and the person's Slack name, not an email:** an email needs `users:read.email`, a
  new permission every workspace would approve again (owner's default taken, 2026-11-10).
- **A7. Native sign-ins are marked.** Claude and Codex rows say "Signed in on this Mac" and "Uses Claude Code's own
  sign-in on this Mac, the same one Terminal uses. Agent Comms keeps no copy: sign out or switch accounts there, and it
  changes here too." (Codex: the same with Codex.)

## 3. Identity, per kind of account

| Kind | Identity (default shown name) | Under the name | Read | Who sees it |
|---|---|---|---|---|
| Gmail | its email | "Gmail" | at connect (`getProfile`), on doctor | as today |
| Slack | "<workspace> · as <your Slack name>" | "Slack" | at connect (`users.info` of the signed-in user, scope `users:read`, already granted), on doctor | as today; both are Slack-controlled text, enveloped |
| Resend | its verified sending domain(s), first one, "+N" | "Resend" | at add (`GET /domains`, when the key can) | as today |
| Resend, sending-only key | "Resend · sending-only key" | "Resend" | at add | as today |
| WhatsApp | "WhatsApp for Mac" or "WhatsApp Business" | "WhatsApp" | from its config | as today |
| Linear | the email of the person the key belongs to | "Linear workspace <name>" | at add, on check, on key replace (`viewer { email name }` in the same query) | the person's list only |
| Claude subscription | its email | "Claude Code <version>" | on the person's own check (`claude auth status --json`: `email`, `orgName`, `subscriptionType`) | the person only; never kept on disk, never given to an agent |
| Codex subscription | "Codex · ChatGPT account" (or "Codex · API key") | "Codex <version>" | on the person's own check (`codex login status`'s first line: how it is signed in; it names no account) | the person only |
| API keys (OpenRouter, Anthropic, OpenAI, Vercel, TypeSafe) | the provider's name | what it bills | — (a key does not say whose account it is) | — |
| Ollama | "Ollama on this Mac" | where it answers | as today | as today |

`subscriptionSignedIn` (events-daemon `operations/ai-accounts.ts`) read only `loggedIn` on purpose, because the output
names the person's account. That changes here, by the owner's request: the identity is read for the person's own
screens, never written to disk, a log, an activity record or an agent's answer.

## 4. Interfaces

**Core** (`packages/core`):

- Kept beside the workspace labels in core's config, Mac-wide: `accountNames: { "<kind>:<id>": { label, identity? } }`,
  `kind` one of `gmail | slack | resend | whatsapp | linear | ai`, `id` the name for agents (Linear: the connection id;
  AI: the account id). `identity` is the identity string the label was given for (§3's first column, or for Linear and
  Claude the email); absent for an account with none.
- A label is 1–60 characters after trimming, with no control or bidirectional formatting characters.
- `agentcomms account name <kind> <id> <label> [--identity <identity>]` sets it; `agentcomms account name <kind> <id>
  --reset` removes it; `agentcomms account names [--json]` prints `{ names: [{ kind, id, label, identity? }] }`.
  Both are person-only (A4): capabilities rows `core.account.name` and `core.account.names`, `mcp: null`, status
  `exception`, with A4 as the reason; no operation runs for an agent.

**Channel views** (additive, optional fields; the app's `cli-types.ts` follows):

- Gmail `InboxView.email` (exists).
- Slack `WorkspaceView.you?: string` — the signed-in person's Slack name, kept in the workspace's config at connect,
  refreshed by doctor.
- Resend `AccountView.domains?: string[]` and `AccountView.keyAccess?: 'full' | 'sending'`, kept at add.
- WhatsApp: its account view's `app: 'mac' | 'business'` (from config).

**Event service** (`packages/events-daemon`; B3 contract additive, pins moved by the prerequisites script's rule):

- `LinearConnectionV1.viewer?: { email: string; name: string }` and `LinearConnectionSummaryV1.viewer?` on the
  person's list only.
- `ai list --check`, on the person's own call only, adds per subscription `identity?`: Claude `{ email, organisation?,
  plan? }`, Codex `{ via: 'chatgpt' | 'api-key' | 'other' }`. An agent's `ai list` is unchanged and content-free.

**App** (`apps/desktop`): Accounts, AI accounts, the workspace page and the Linear page show the shown name (label, else
the default of §3), the identity under a renamed name, and a details side sheet with "Signed in as", for Claude
"Organisation" and "Plan", "Name for agents" (mono, "What agents and the Terminal command call it. Renaming doesn't
change it."), "Checked", Rename… (inline, Save / Cancel) and the reset action. The allow-list takes `account name` and
`account names`. Text from Slack, Linear or a provider is shown as untrusted text.
