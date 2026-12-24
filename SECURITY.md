# Security Policy

## Supported versions

Security fixes are applied to the current `main` branch before the first release, and to the latest published release afterward.

## Reporting a vulnerability

Please do **not** open a public issue for vulnerabilities, exposed credentials, or suspected sensitive content.

Report privately through GitHub's private vulnerability reporting for this repository. If private reporting is unavailable, contact the repository owner through their verified GitHub profile and include:

- a concise description of the issue;
- affected packages, file paths or revisions;
- reproduction or validation steps; and
- whether any secret, token or email content may be exposed.

We will acknowledge a report within 7 days and provide status updates while it is triaged.

## Scope

This project reads and writes people's email and Slack workspaces. In scope, among others:

- **Sending without approval** — any way to make Gmail transmit a message without the approval flow described in
  [Sending and approvals](docs/sending.md), under any send policy.
- **Posting without approval** — any way to make Slack post a message, share a file, add a reaction, or edit or
  delete a message through this project without the approval of that exact content, under any policy — or to edit or
  delete a message the connected account did not write.
- **Loosening without a change approval** — any way to loosen a safety setting (a send or change policy, a
  workspace's mode, a mailbox's access, where credentials are kept, a trusted client), register a server, or remove
  an account without an approval bound to that exact change, or to claim one under the `confirm` change policy that
  no person approved — at a terminal, or on macOS in the signed Agent Comms or Session Board app. Core's `install` asks
  nobody: it puts the tools on a machine that has none — core's runtime, verified as below, and its launcher — registers
  no server, and changes nothing that exists; also in scope, any way to make it register a server, write over a launcher or its
  pointer, or change an install already there.
- **Approving in the app on macOS** — the signed app approves, as the person's own act, the changes it prepared
  itself: an account's send and change policy, a Slack or Resend account's mode, a mailbox's or a workspace's wider
  access as it signs in, removing an account, the update level, the background update job, a rollback, how
  long activity is kept, and what core approved there before (servers and connections, the agent label, what agents
  may do, taking, Search's settings, organisation profiles). In scope: any way for anything but the app — an agent, an
  MCP server's process, a program the app started (it starts Claude's and Codex's sign-in, and First run's install
  through npx, under `/bin/sh`, never as its own child), or the app on Windows or Linux — to have such an approval accepted (`--app-approval`); or for the
  app to approve a change other than the one it prepared. From 0.37.0 the signed app also approves what an agent
  prepared — a send (Gmail, Slack, Resend), a download's question, a change and a standing approval — once macOS has
  authenticated the device's owner (Touch ID or the login password): `approve --app-show` reads it back and issues its
  code, which the app keeps in Rust and never gives its window; after macOS's yes, `--app-answer` takes it on stdin
  (desktop design DA18). What proves the person is the attested app and macOS's authentication, never the window. In
  scope: any way for anything but the app to have such an approval accepted; for the app to approve one without macOS
  having authenticated the owner for it, or one whose preview it did not show — another approval, or one whose draft,
  message or record changed since; for its code to reach the window, an agent or a tool; or for the words macOS shows to
  hide what is approved. A Slack app's client secret and a Resend key may be typed in the app too, handed to the channel on
  stdin (`--secret-stdin`, `--key-stdin`), which reads it only from the app itself. A key typed for a change that comes
  back waiting is held in the app's Rust memory for that one approval until it is answered, revoked or ten minutes pass,
  then overwritten, so Approve does not ask for it again; in scope: any way for anything else to have the channel read
  one that way, for a held key to answer any approval but its own or outlive those three, or for the secret to reach
  argv, a log, a file, the window or a tool.
- **Approving in the Session Board app on macOS** — from 0.39.0 a second signed app, Session Board's release
  (`com.crissmoldovan.session-board`, Apple's anchor and the same team), may answer an approval the person was shown there, and do
  nothing else here. It may read back and answer, with its code, a send (Gmail, Slack, Resend), a change and a standing
  approval (`approve --app-show`, `--app-answer`), and approve a workflow and the event service's switching on, for the
  digest it showed (`workflow approve`, `collection approve`). It may read back a download's question, and not answer it.
  It may not: approve a change of its own (`--app-approval`); make, read or hand in a secret, token or key; do any of the
  person's acts below; restore a backup, or update without one; or see what is kept from agents (a session's transcript,
  what a send that crosses workspaces says, test cases, findings, runs). The check refuses it unless a command says it
  takes it, one table lists every command that asks (`test/helpers/desktop-origin-callers.mjs`), and a test fails for one
  that is not in it. The approval's record and the audit log name the app that approved, `approvedBy: session-board`. In scope:
  any way for Session Board's app to do one of the things it may not; or for its Dev app, an ad-hoc or differently
  signed build of it, or anything it starts other than as its own child, to have an approval accepted.
- **What the check of the app does not stop** — for either app. It asks whether the process that started the command is,
  at that moment, running code the team signed: a speed bump against agents, not a boundary against code running as the
  person. A program running as the person can start the command and then become the signed app itself (`exec` keeps its
  process id), and the check then says yes; or it can leave the command out, and write Agent Comms' files or approve
  in-process (below). Nor does the command see what the app did: that it showed the preview, kept the code from its
  window and had macOS authenticate the owner is the app's own duty, which nothing here checks, and any release of
  either app the team ever signed passes. What the check does stop is an agent's ordinary shell, an MCP server's process
  and any other app running the command. A way past it that needs none of the above is in scope.
- **The person's acts in the app on macOS** — from 0.37.0 the signed app also does, as the person's own act, what only
  a terminal did before: a subscriber's or a target's token or signing secret, copied once by Rust to the pasteboard
  (concealed, cleared after a minute) and never shown in the window, or a secret address typed only in the app; binding
  a lane; turning the local judge on; and sending again a webhook delivery that gave up, once
  (desktop design DA18 part 2). As for an approval an agent prepared, what proves the person is the attested app and
  macOS's authentication of the device's owner, never the window: each act is its own command, and Rust asks macOS
  before it runs anything, with words it builds from the act's checked arguments. In scope: any way for anything but
  the attested app or a person's interactive terminal — an agent, an MCP server's process, a program the app started,
  or the app on Windows or Linux — to do one of these; for the app to do one without macOS having authenticated the
  owner for it, or through a call other than its own command; for the words macOS shows to hide what is done; or for a
  token, signing secret or secret address to reach an agent, model context, a log, a file, the app's own storage, an
  argument list or another screen. Who checks what: the app checks the device's owner; the events CLI checks the app's
  origin (codesign, through core's `desktopAppOrigin`); the event service trusts the CLI's check, taking the origin as a
  label the control client declares. An agent that can read the event service's control token, or edit a launcher,
  runs as the person and can declare that label itself: it is outside this boundary, as below.
- **Still at a terminal, in the app or out:** a hosted judge's key and the secret store's migration. On Windows and
  Linux, where nothing attests the app: every approval an agent prepared, every change core and the channels ask an
  approval for, every sign-in, every secret, and the four acts above.
- **Token and credential exposure** — OAuth refresh tokens, client secrets or approval keys leaking into logs, output,
  files with loose permissions, or model context.
- **Prompt injection through email content** — a crafted message that escapes the untrusted-content envelope, hides
  text from the sanitiser, or makes a tool act on instructions found in mail.
- **Disclosure without a standing authorisation** — any webhook or subscriber stream receiving event-derived content, or any hosted or local judge being invoked with it, without an active, digest-bound standing disclosure authorisation for exact approved versions, or versions derived from them by a whitelisted tightening, including the complete validated derivation lineage for the exact effective rule, target, subscriber and judge versions; after that authorisation is revoked; while the judge's kind is not enabled; outside its approved mapping, retention or delivery rate cap; or without successful taint recording before disclosure.
- **Network access by the Laya worker** — on macOS, the only platform where this version offers Laya, any network connection the Laya worker process makes, a Unix-domain socket connection included; the Laya runtime or model being loaded before the `sandbox-exec` boundary has passed its start-up check; or any runtime or model file being loaded that does not match the release's runtime lock and model manifest.
- **The Laya worker acting outside its profile** — beyond the network, the worker's `sandbox-exec` profile denies it starting another process, sending an Apple event, looking up any Mach service (its allow-list is empty) and writing anywhere but its own temporary folder and `/dev/null`. Any of these succeeding is in scope. Each worker start proves, before anything loads, that a network connection and a process start are refused; the other denials are the profile's, checked by the repository's macOS test and by the owner's real-Mac gate before a release offers the worker.
- **A standing disclosure authorisation is not approval of each event.** Once a person enables one at the terminal or in the app, future unseen content that matches its approved rule may leave automatically through its approved target or be evaluated by its approved judge. agent-events doctor and the app list every active authorisation. Disabling or removing any bound rule, target, subscriber or judge, or disabling a judge kind, revokes it immediately; content already in a network operation cannot be recalled.
- **An unlabelled send nobody chose** — any way to make a Slack post, reaction, edit or file, a Gmail send or a
  Resend send go out as the person, with no agent label, when neither the person's word for that message (`as`) nor
  one of their confirmed label rules said so. Also in scope: any way to get the label's word, name or Slack icon
  changed without an approval of that exact change, or to make the preview's first line state a different identity
  from the one that is sent.
- **An update that installs what it should not** — any way to make the background update job, `comms_update` or
  `agentcomms update` install, register or switch to a package that was not built by this repository's `release.yml`
  from the tag of its own version on a GitHub-hosted runner, as its Sigstore provenance proves, or to a runtime that
  does not hold the tarball that was verified; to leave a global package that is not its verified tarball reported as
  updated; to make an update believe a release is a security fix or needs a decision when its verified tarball does
  not say so, or not believe it when it does; to skip the release hold, or shorten it by counting it from any time but
  the one Rekor signed or this machine's first sight of the release; to skip a major version's or a needs-decision
  release's wait for the person, a rollback's hold, or an organisation's cap; or to switch a runtime a running server
  is using.
- **Registry text reaching an agent** — any way to make an update's notice, refusal, preview or background run result
  repeat a string the npm registry or an unverified attestation wrote (a manifest's `needsDecision` words, a version's
  prerelease or build words, a certificate's identity, ref or runner), instead of this project's fixed words.
- **Path traversal** — attachment downloads or exports writing outside their directory, a download written into a
  folder its deny list refuses (a hidden folder anywhere outside `.claude/worktrees/<name>`, a package folder, a Python
  installation or virtual environment, `~/Library`, PowerShell's profile folders, this package's own folders, a system
  folder, or Windows's own folders reached from WSL on a Windows drive, wherever and however it is mounted), or
  attachments being read from outside the allowed roots.
- **A saved file that runs** — a Gmail or Slack download saved with an extension outside its inert list (documents,
  images, sound and video, archives, calendar, contact and mail files, Apple documents) instead of with `.download`
  after its name, a name a tool reads by name saved without the suffix, a `.doc`, `.xls`, `.ppt` or OpenDocument file
  saved without the question saying it can hold macros, a saved file left without its internet mark
  (`com.apple.quarantine` on macOS, `Zone.Identifier` on Windows) without the result saying so, or marked only after
  its bytes are written, a Windows program this package starts being taken from the current folder, or a link a
  browser opener hands to a shell.
- **Installation and supply chain** — unsafe installation instructions, CI compromise, or published packages that do
  not match the repository.
- **Acting beyond a standing approval** — any way to make a standing approval send words or an emoji it does not hold,
  acknowledge a message it does not allow (not fresh, not the newest, not from another person, interactive, already
  acknowledged) or in a place it does not cover, exceed or refund its counts, go out as the person unlabelled, outlive
  its revocation, its expiry or `standing off`, or be created or widened without the code typed at a terminal (below).

## Standing approvals

A standing approval is the one way a Slack message goes without the person's yes to its exact content: their yes in
advance, approved only with its code — typed at a terminal or, on a Mac, given by the signed Agent Comms or Session Board
app, which has macOS authenticate the device's owner first — to a few
acknowledgements — standard emoji reactions, or short
fixed replies they wrote — on a message that has just arrived from another person, within places, counts and days
they set ([design](docs/superpowers/specs/2026-10-19-standing-approvals-design.md), §4). In short:

- **Injected text cannot choose the words, the message or the place.** There is no free text: the gate builds the post
  from the person's own content, named by digest. The target is fixed by what just happened — the newest message from
  someone else, at most 15 minutes old, not yet acknowledged — and the places are the ones named, or threads the
  person posted in themselves. Each act goes 5 to 30 seconds after it is decided, by a pause drawn from the operating
  system's random source, and at most 3 a day answer any one person's messages.
- **No loops, no floods, no false yes.** Only messages from people, by an allow-list that refuses bots, apps,
  workflows, Slackbot and this account's own posts; nothing with buttons or menus; once a thread across every standing
  approval, with hourly and daily caps spent at the moment of use and never refunded; `eyes` by default, and a warning
  for an emoji, or a reply's words, that read as approval; no emoji in a reply's words.
- **It never looks like the person.** A reply goes as the app or labelled; a reaction only as the app, where the app
  is a member.
- **Nothing creates or widens one but a person at a terminal.** It is a change approval forced to `confirm` whatever
  the change policy — no typed `yes`, no client's form, no answer in chat — and an agent's proposal says so in the
  preview. Revoking one, `standing off`, tightening the change policy, a send policy of `never` and removing the
  account each end them, and loosening again revives none.
- **Visibility does not rest on the agent.** Every act raises an operating-system notification and is audited with
  the acknowledged message's digest and whether it had been edited; `standing list` and `doctor` show them.

**What it can still leak.** An agent that has taken in instructions it should not follow still chooses which of the
messages that arrive to acknowledge, with which content, and when, and whoever watches the acts can read those choices.
At the defaults — 10 acts an hour, up to 10 contents, any fresh message in the places covered — that is tens of bits an
hour: a token or a password within a day. The pause and the per-person cap narrow it; neither closes it. **Do not
create a standing approval for an agent that also reads sensitive mail, files or secrets in the same session.**

**What it does not defend.** It defends against an agent acting through this project's MCP tools. **An agent with an
unrestricted shell, running as the person, is out of reach:** it can already get past the terminal check (below), edit
the configuration and run the CLI as the person — and so can anyone who can write to the configuration directory. An
operating-system user-presence check (Touch ID, Windows Hello) for creating one would reach further, and is future
work. Under the `chat` send policy the tools already act on an agent's word, so there a standing approval adds limits,
not freedom, and an agent that ignores the skills and takes the ordinary path is today's risk, unchanged.

## What the safety model does not claim

The send gate protects against a mistaken or prompt-injected agent that uses this project's tools. Stated plainly:

- **An agent with a shell is outside the boundary.** A program that runs as your user with shell or file access can
  read the stored tokens and call Gmail directly, and can make any command believe it runs in a terminal. Terminal
  approval and the agent-marker checks are speed bumps against that, not walls. The markers are variables coding
  agents set — `CLAUDECODE`, `CODEX_SANDBOX`, `CODEX_HOME` and a few more — so a person who exports one themselves is
  refused as that agent is; the refusal names the variable and how to clear it. For coding agents, use the `confirm`
  policy with a client whose approval form you have verified, or the `never` policy and send from Gmail — and the
  `confirm` change policy (`agentcomms policy confirm`), so moving a mailbox back to `chat` needs the code too.
- **Under the default `chat` change policy the software cannot tell your yes from an agent's.** An agent can loosen
  a mailbox or workspace from `confirm` or `never` to `chat`, move credentials out of the keychain, or remove an
  account on its own claim. Each such change is audited. Set `agentcomms policy confirm` for an agent you do not
  watch.
- **An approval a person gave outside the chat can be used for 24 hours.** Once a send or change is approved at a
  terminal or in a form, any process that shares the approval store can claim it — once, for exactly what was
  approved — until 24 hours have passed; approvals are not bound to the process that prepared them. A hostile process
  running as you is already outside the boundary (above); inside it, the approval's binding means whoever claims it
  does exactly what was approved, and nothing else.
- **A "no" said in the chat is not seen.** The server cannot read the conversation. When the person says no, the
  skills tell the agent to revoke the approval at once; an agent that does not leaves an approval waiting for a yes in
  the chat usable for the rest of its ten minutes.
- **A plain address is syntax, not identity.** Prepare, send, approval and audit results leave an address outside the
  untrusted-content envelope only when it matches the channel's strict address grammar. This says that it is safe to
  display as an address; it does not say who owns it or that mail which supplied it was trustworthy. Subjects and
  every non-plain sender-controlled field are sanitised and enveloped.
- **A send whose provider never answered may have gone.** Its outcome is reported as unknown, and the process that
  claimed it may still record a late result; nothing reconciles it but looking in Sent or the channel.
- **Under the default `chat` policy, a message that asks you to reply to its own sender with private data** is
  caught only by you reading the preview. Risk escalation covers being told by a message to write to *someone
  else*; `confirm` covers both.
- **An MCP client's name is self-reported.** One name (`claude-code`) covers the interactive CLI, SDK-hosted agents
  and Claude Cowork. That is why approval forms are trusted only for clients you have added after a probe.
- **`.download` is not a guarantee against every folder.** It stops a program that loads a file by its extension or
  by a name it knows — Python's `.pth`, git's hooks, an agent's `CLAUDE.md`, Explorer's `.lnk`. It does not stop one
  that loads every file in a folder whatever it is called: a zsh completions folder, an application's plugin or
  startup folder, a watched import folder. The deny list refuses the folders every machine of its kind has, and those
  a file in them makes plain (a Python installation, a virtual environment); a folder some program was told to load
  whole cannot be known from here, and saving into it is the person's choice, made when they answer the question.
  Under WSL, a file saved onto a Windows drive carries no internet mark.

- **An update verifies this project's packages, not everyone's.** Every `@agentcomms` package an update installs or
  switches to is held to its Sigstore provenance, and so is every `@agentcomms` package npm puts in a runtime or a
  global package beside it. The packages of others that a runtime or a global package depends on are checked by npm
  alone, against the integrity the registry gives: nothing pins who builds them. No package's install script runs as
  an update installs (`--ignore-scripts`), so their code first runs when a server or command starts. A global package
  is installed from its verified tarball, handed to `npm install -g` as a private file so that npm does not look the
  name up again, and checked afterwards: every file of that tarball must be installed with the same bytes, nothing it
  does not list may sit outside the package's own `node_modules/`, a package that is a link is a mismatch and is not
  followed, and every `@agentcomms` package inside it must verify and match its own tarball the same way. The check
  comes after npm has written the files, so on a mismatch every `@agentcomms` package of the global install that does
  not match is removed before the step fails — the global package itself when it is the one — and the step names what
  it removed. Left in place, it would run: a nested `@agentcomms/core` that npm fetched from the registry is the core a
  channel hands its day's update check to, and starts as you. A removal never follows a link (a link is removed as a
  link, and what it points to is left alone) and touches nothing outside the folder `npm root -g` names. A channel
  carries core's code in its own files, so with its core removed it still works, and checks for updates on its own,
  unverified; a removed global package's command is gone until it is installed again. The update records each global
  package it found a mismatch in — its name, the release, and when, in `removed-globals.json` in the state directory —
  and the next update installs it again from its verified file, even when npm lists it at its latest release or no
  longer lists it, until an install of it checks out. An npx registration's client fetches its package from npm each
  time it starts, which only that client checks.
- **A first install is verified only when core makes it.** A managed `mcp install` through core's command or
  `comms_server_install` holds the runtime it fetches to the same provenance as an update, and so does core's
  `install`, which the desktop app's first run runs: a release that does not verify, or a runtime that is not the
  tarball that verified, writes nothing, and what npm fetched is removed. A channel's own command
  carries no Sigstore: it installs only the release it is running itself — the same package and version npx already
  fetched to run it, so nothing new runs — says in its preview and its result that it was not verified, and records
  `verified: false` in the runtime's `.agentcomms-install.json`; any other release it refuses, naming core's command.
  Core holds a runtime already on the machine to the same: its release is verified and its lockfile must show the
  attested tarball for every `@agentcomms` package, or core registers nothing on it and says how to fetch a verified
  one; one that passes has its receipt marked `verified: true`. A `--launcher npx` install through core verifies the
  release the entry names, the package its client will fetch, before the preview and again at the claim, and writes
  nothing for one that does not verify; its preview gains no line, so a channel's own command prepares the same change
  and core checks it when it is claimed. A channel's own command uses a runtime already there as it finds it, and its
  own `--launcher npx` registers without checking, as it cannot. Either way the client fetches an npx package from npm
  again each time it starts it, unverified, as above; the managed launcher's runtime, installed or checked by core, is
  the verified one.
- **What a release declares is believed only from its verified tarball.** Whether a release is a security fix, and
  whether it needs a decision before it installs (`agentcommsRelease` in core's `package.json`), is read from
  `package/package.json` inside the release's own tarball, once its provenance verifies, and only from bytes whose
  SHA-512 is the digest that provenance signs, wherever the registry or a mirror served them. The registry's copy of the
  manifest decides nothing, so a registry or mirror that adds or removes a flag on a genuine release moves no hold,
  turns no notice on or off and skips no decision. Nor does which releases it lists: a decision a release needs is
  carried forward in every later release's own declaration (`needsDecisionSince`, the newest release that needed one,
  which the release check holds to the changelog), so an update reads the release it would install and no other. A
  registry that leaves out the release needing a decision, lists one that does not verify, or lists hundreds changes
  nothing and costs no request. A declaration that cannot be read is unknown: the background run installs nothing that
  run, and no notice or preview claims a security fix or its absence. The daily check stops the read 30 seconds into its
  two-minute claim, and counts it unknown after that. Only core carries the verifier, so a channel's server
  or command hands its day's check to core's CLI at the channel's own version; where that cannot be found or started,
  the channel's own check records the latest version and keeps what core verified of that same release, or else records
  its flags as unknown, never as absent. What none of this catches is a release built by a compromised release workflow
  or maintainer account, which declares whatever it was made to: provenance proves where a release was built, not that
  it is safe.
- **A hold counts from a time the registry cannot set.** The background run holds a release for 72 hours, or 24 for a
  security fix, from the time Rekor signed for its provenance, and a set of packages from the latest of their times;
  every package of the set is verified before the hold is decided. That time is used only when the bundle carries
  exactly one transparency-log entry whose inclusion promise sigstore-js verified against the trusted root, and a
  promise that does not verify refuses the release, and so does a bundle whose only entry carries an inclusion proof
  and no promise, which gives no signed time at all (since 0.26.2). A release with no single signed time (two entries)
  is held from when this machine first saw it, recorded at this machine's own clock. No hold reads the
  registry's `time`, and its `Date` can only make the clock earlier, so a registry can lengthen a hold but never
  shorten it. The machine's own clock is trusted: one running behind when a release is first seen shortens that
  release's hold by as much.
- **There is no way past verification** (the owner's decision, 2026-10-22). A release whose provenance does not verify
  cannot be installed by core in any way: not by `agentcomms update` or `comms_update`, not by the background run, and
  not by a first install core makes, on the managed launcher or the npx one — registering an npx entry is installing
  the release its client fetches, so core verifies that release first, as a by-hand update does. Nothing turns that
  off: no flag, setting, environment variable, approval or code. `--no-verify` skips only starting a registered server
  to check that it answers. A broken release is replaced by a new one that verifies. A channel's own `mcp install`,
  which carries no Sigstore, installs only the release it is running, and says so (above). What stays a limit is that
  npx fetches the package again each time a client starts the entry, which nothing here verifies: the managed
  launcher's runtime is the verified one.
- **Laya is kept off the network by the operating system, and only where stated.** On macOS the boundary is a `sandbox-exec` profile that denies all network access, Unix-domain sockets included, and Apple marks `sandbox-exec` deprecated; if it stops applying, Laya is not offered. Laya is not available on Linux or Windows in this version. Code inside the worker that refuses network calls is defence in depth, not the boundary. The boundary does not protect against another process of the same user, and the daemon's one-time downloads of the Laya runtime and model are ordinary network traffic.

Reports that restate these documented limits are welcome as documentation improvements, not as vulnerabilities.

- **A Slack app's bot token can post under any name.** Posting as the app needs `chat:write.customize`, which lets
  whoever holds the bot token choose any `username` and icon; Slack still shows its APP badge. This project only ever
  sets the label's phrase and the person's own icon, but the token belongs to the workspace's installation of the app:
  everyone who connected the same organisation app may hold it, and a program outside this project could use it to
  post under another member's name, badged as the app. The client secret of an app connected with
  `--with-client-secret` is kept in the secret store beside the tokens and is as sensitive as they are.
