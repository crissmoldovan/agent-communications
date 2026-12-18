# Backups before updates

2026-11-20. The owner, after Discover people moved Search's store to schema 3: "I just need to make sure that all this
data is backed up between updates." Asked, they chose: **all the data, the secrets folder too**, kept **on this Mac,
the last 3, private** — left out of Time Machine as Search is today, and cleared by Delete everything.

Today nothing does this. `update` saves only the client entries it replaces (`backupPath`); the event service's
migrations have no way back (`migrations.ts`, version 39: "what rolls it back is the person's backup taken before
it"); and the live install's bring-ins were backed up by hand.

## 1. What a backup holds

One folder per backup, `<data>/backups/<UTC time>-<from>-to-<to>/` (`<data>` is `paths.dataDir`,
`~/.local/share/agent-communications` on a Mac; a backup for no update is `<UTC time>-<from>`), with a `manifest.json`
saying what it holds, from which version, for which update, each part's size, and which event master keys its event
database is sealed under (`eventMasterKeys`, §2: bookkeeping only, never shown). All the data, in five parts:

- **config** — the configuration folder's own files (`config.json`, `compose/`, `profiles/`, the rest), without the
  state and secrets folders inside it, which are parts of their own.
- **secrets** — `<config>/secrets/` as it is on disk, files copied byte for byte (owner's choice). Keys kept in the macOS
  Keychain are not read or copied: no update removes them.
- **app** — the app's own two files in its settings folder (`~/Library/Application Support/com.cueplusplus.agentcomms`,
  `.test` for a test profile): `event-service.json` and `settings.json`. Nothing else of that folder.
- **state** — the whole state folder: approvals, the audit log, standing approvals, takes, taint, plans, sends,
  activity, the update records, the event service's database and its own secrets store (`events/secrets/`), drafts,
  WhatsApp's index, the Sigstore cache, and whatever else is there.
- **search** — `<state>/search/`: `search.sqlite`, `inbox/`, `key-id`, `fill.json`, `capture-failure.json`, taken under
  Search's own lock so the indexer takes nothing meanwhile.

Every SQLite database in them (`*.sqlite`: the event service's, Search's, WhatsApp's index) is a consistent copy taken
while it may be running (`VACUUM INTO` from a read-only connection, never a plain file copy of a live WAL database). The
event service's secrets stay as they are on disk: sealed.

**Left out**, because each is in flight or belongs to one running process, and is never removed by a restore either:

| What | Why |
|---|---|
| `*.lock`, anywhere | a lock belongs to the process holding it |
| `*.tmp`, anywhere | a file being written, renamed into place when it is whole |
| `*.sqlite-wal`, `-shm`, `-journal` | folded into the consistent copy of their database |
| sockets and links, anywhere | not data: the control socket is the running service's |
| `events/instance.json` | the running event service's record of itself: its process and socket |
| `events/control.token` | the running service's control token, made anew at each start |
| `events/socket/` | the running service's control socket |
| `events/last-stop.json` | the last run's clean-stop marker, which the restore itself writes |
| `events/service.log` | what the running service prints, appended while it runs, capped at 1 MB |
| `events/restoring.json` | says a restore is under way, for as long as it is |
| `events/disable-on-start.json` | says the next start switches collection off, until it has |
| `gateway/<connection>.<pid>.json` | each running gateway's status of itself, removed when it ends |
| `flows/`, `slack/flows/` | Gmail and Slack sign-ins in progress and their listeners' logs, each good for minutes |
| `search/.stop`, `search/.backup-excluded` | Delete everything's word to a run, and the Time Machine marker |

Never in a backup: Agent Comms' own runtimes and launchers (the update brings those), downloads, the macOS Keychain, and
anything outside Agent Comms' folders. The list is `STATE_LEFT_OUT` in `packages/core/src/backups.ts`. A link is never
followed: each one a backup passes over is named in its manifest (`links`), and `backup create` says so.

A data folder that is, or is inside, the configuration or state folder is refused: a backup would hold itself.

## 2. Where, and how many

- `<data>/backups/`, the folder 700 and every file 600, excluded from Time Machine once (`tmutil addexclusion`, as
  `search/folder.ts` does), on this Mac only. An exclusion `tmutil` refused, whichever path took the backup, shows in
  `update --status` (`backups.timeMachine`) and the doctor.
- The last **3** kept: a fourth removes the oldest, only once it is written whole — every file and folder flushed to
  disk before it is renamed into place, and the folder before the prune.
- **Before a restore** has a slot of its own, `before-restore`: not one of the 3, never removed by a rotation — backups
  of updates, or of updates that failed, do not push it out — and replaced by the next restore that finishes. Restoring
  it undoes the last restore. The rules that keep it (decision of the third review round, 2026-11-20):
  - **While the last restore failed or did not finish** (`.last-restore.json` says `failed`, or `running` with no
    restore under way), only `before-restore` is restored. Anything else is refused, saying what would be lost — what
    was there before which restore, kept when — unless the person passes `--replace-before-restore` (their own origin,
    as every restore), which gives that copy up. A restore that fails before it touches anything leaves the last
    record as it was.
  - **An undo restores from the slot in place.** Its own snapshot of what is there is taken first, apart, as
    `.slot-next-…`, and swapped into the slot only once the undo has finished: a failed undo leaves the slot exactly as
    it was, and the snapshot it took is removed, said in its error; an interrupted one leaves both.
  - **The slot is swapped, never overwritten**: the new snapshot is written whole as `.slot-next-…`, the slot there
    set aside as `.slot-prev-…`, the snapshot renamed in, and only then the old one removed. Neither prefix is one the
    cleanup of `.incomplete-…` (an unfinished backup) touches.
  - **The old slot is never removed while it holds the only copy of your event settings** (eighth review round,
    2026-11-21): when its event database holds rows of its own (`EVENTS_KEPT_LIVE`) and neither the snapshot taking
    its place nor the live event database holds any of them by key — a database made afresh since — it stays set
    aside as `.slot-prev-…`, recoverable, and the restore's result names it (`slotKeptAside`).
  - **What a crash leaves set aside** — `.slot-next-…`, `.slot-prev-…`, or an earlier release's `.restore-source-…` —
    is shown by `backup list` as recoverable, is never removed by a later backup or restore, and is restorable by its
    name (`backup restore .slot-prev-…`), which uses it up.
  - **A crash that leaves only the slot's copies** — the slot itself gone, between the swap's two renames (decision of
    the fourth review round, 2026-11-20, E): the unfinished-restore refusal, and `backup restore before-restore`, name
    each copy with its exact command, `.slot-next-…` first (what was there before the restore that was cut short), and
    `backup list` names it as what undoes the last restore. Restoring that copy needs no `--replace-before-restore`.
- **Delete everything** in Search also deletes every backup whole: each holds Search's part and, with the file secret
  store, Search's key. It holds the backups' lock from before the folder goes until after the key has, so no backup is
  taken between them.
- **The event service's master keys** (decision of 2026-11-21, after the ninth review round). A backup holds the event
  database sealed under the master key that was current when it was taken, never that key: master keys live in the
  keychain by default, and `events/secrets/` is never put back. Every key change in the event service — a judge key, a
  subscriber's token, a target's or subscriber's secret, a provider or Linear key — re-encrypts everything under a new
  master key; it used to delete the old one at once, so the sealed rows in every earlier backup could never be opened
  again. Now:
  - **A rotation retires the old master key instead of deleting it** while any kept backup — the last 3, `before-restore`,
    or a copy a crash set aside — was taken under it (`EventSecretStore.destroyRetiredMaster` returns `kept`). A retired
    key never seals again — only a key not retired does (`currentMaster`) — and only opens. Its use counts go either way,
    as before, once every live record has moved off it.
  - **Each backup names its keys** in its manifest (`eventMasterKeys`, core's `eventMasterKeysOf`), read from its own
    copy of the event database when `backup create` takes it: every key not retired there, and every retired one whose
    use counts are still there — a rotation not finished, whose records may still be under it. A key retired once every
    record moved off it has no use counts left, so a backup taken afterwards does not name it, and no key is kept for
    ever by backups that never needed it. A manifest without the field (taken before it) is read from its database copy.
  - **A retired key no kept backup needs is deleted** (`sweepRetiredMasters`): at the rotation, as before; as the event
    service starts; and while it runs, within a minute of a backup going — pruned by a fourth, or by Delete everything —
    each time what is due changes (`RetiredMasterSweeper`). It reads the kept backups from its own data folder
    (core's `eventMasterKeysKept`). While a backup is being taken (`.incomplete-…`), or any backup's keys cannot be read,
    no retired key is deleted. One a live record still names is never deleted.
  - `backup list` and `backup create` show nothing new.

## 3. When

Before anything that changes Agent Comms' data format or code:

- `agentcomms update` (core's `updateChange`), before it changes anything;
- the background update job's run (`update --background`), before it installs;
- the app's own updater, before it installs;
- `live-dev.sh build` (the live install's bring-ins), before it rebuilds.

A backup that fails stops the update, with what failed, unless the person says to go on without one
(`update --no-backup`). It is never silent: it is noted beside the backups (`last-failure.json`) until one is made, and
`update --status` and the doctor say so; the background run says so in its notice and audit line too, and the app's
updater notes every failure there itself — a backup killed at its 300 seconds, or refused by a core too old to take
one, never got to write it.

## 4. The commands

`agentcomms backup list`, `backup create`, `backup restore <id> [--settings] [--replace-before-restore]` — the
person's alone (no MCP tool, refused to an agent and inside an MCP server, an exception row in `capabilities.json`).
`backup restore` and `update --no-backup` take more: the person's own origin (`assertPersonOrigin`) — an interactive
terminal, or the Agent Comms app by its running code.

**Decision (the lead's, on safety, 2026-11-20): restore puts back data, and never loosens or re-arms anything.**

- **By default** a restore puts back data only: the state folder's data — the event service's database, the activity
  record, drafts, downloads records, WhatsApp's index and the like — and Search.
- **A database the backup does not hold is never deleted or replaced by its absence** (eighth review round,
  2026-11-21): a backup from before the event service was used holds no `events.sqlite`, and the live one stays, as
  does a live `search.sqlite` or WhatsApp index the backup lacks. Nothing of it is switched off, since nothing was put
  back; the result names each (`keptDatabases`), and says "the backup holds no event database; yours is kept".
- **Never put back**, whatever is asked (`NEVER_RESTORED`); each stays exactly as it is live:

  | What | Why |
  |---|---|
  | `approvals/` with their `<id>.claim` markers | no approval is ever re-armed; one not final live stays as it is |
  | `standing/` | standing approvals' uses: a revoked or spent one stays so |
  | `sends/` | send records, and the rate counts read from them |
  | `audit/` | the audit log stays append-only; the restore adds its own line |
  | `taint/` | what is marked untrusted stays marked |
  | `plans/` | single-use plan tokens |
  | `resend/prepared/`, `resend/sends/`, `resend/throttle.json` | messages prepared to send, send records, rate counts |
  | `slack/app-posts/` | what the app posted, which its edits and deletions are checked against |
  | `update-check.json`, `update-held.json`, `update-job.json` | this Mac's update records: a pause, a held release |
  | `sigstore/` | the trust root release checks read, fetched again from Sigstore |
  | `takes/` | which session has each message and which are done: a take ended or made since the backup stays as it is (eighth round) |

- **`--settings` is repair only** (decision of the third review round, 2026-11-20). It puts back only the
  configuration and secret files that are missing or unreadable here — missing, unparsable, or for `config.json` not a
  configuration this version reads. It never overwrites a file that reads, never writes through a link, and removes
  nothing. Three are narrower still (eighth review round, 2026-11-21):
  - **The app's `settings.json` never comes back**: it holds only the folders the app runs from
    (`{folders:{config,state,data}}`), which decide which code and which state run; there is no key in it without a
    path to put back, so the live file is kept whole, and the result says so.
  - **`whatsapp-chats.json` comes back only when there is none here**: a chat list only hides chats, and one that does
    not read hides every chat — the strictest — so a live file, readable or not, is always the stricter, and stays.
  - **No secret is written as a plain file when the live configuration keeps its secrets in the Keychain** (the store
    `config.json` names, the keychain when it names none): each secret left is named, with a sign-in to do.
  - **When the live `config.json` loads**, a secret file comes back only for a connection or account that
    configuration still names (a `secretRef` in it): a removed connection's token never comes back.
  - **What counts as "does not load"** (decision of the fifth review round, 2026-11-20, M1): only a `config.json` that
    is not there (`ENOENT`), or is there but is not JSON or not a configuration this release reads. Any other read
    failure (`EACCES`, `EIO`, `EMFILE` and the like) refuses the repair before anything is touched, saying so; so does a
    configuration whose version is newer than this release reads — or whose `naming` is (sixth round) — saying to
    update first. And the rewrite at the
    strictest needs the person's own `--strictest` (their origin, as every restore): without it the restore is refused
    before anything is touched, with what the rewrite would do — every MCP connection cut off, every send policy
    `never` and change policy `confirm`, Slack read only, caps 0 and the rest below, and no secret put back.
  - **When the live `config.json` was missing or did not load** (decision of the fourth review round, 2026-11-20, A),
    the repaired one comes back **at its strictest** (`strictestConfig`), and **no secret file comes back at all**:
    each connection whose secret is not here says it needs a sign-in again (Gmail's and Slack's `AUTH_REQUIRED`, with
    the command). What the configuration here allowed is not known, so nothing the backup allowed is taken as the
    person's word for this machine; the person loosens each setting again through the usual gated change. Every
    setting `classifyChange` judges a loosening, and what the repair leaves it at (`STRICTEST_KNOBS`):

    | Setting (as `classifyChange` names it) | At its strictest |
    |---|---|
    | `defaults.sendPolicy`, `inboxes.<name>.sendPolicy`, `accounts.<name>.sendPolicy` | `never` |
    | `defaults.changePolicy`, `inboxes.<name>.changePolicy`, `accounts.<name>.changePolicy` | `confirm` |
    | `accounts.<name>.mode` | the platform's narrowest: `read` on Slack; a word on a platform this release cannot describe is kept, since any other word would read as a widening |
    | `defaults.riskEscalation` | on |
    | `defaults.updates` (and `defaults.updateCheck`) | `auto` (and `on`) |
    | `defaults.sendCaps` | 0 an hour, 0 a day |
    | `defaults.attachRoots` | none |
    | `defaults.attachDeny` | kept: taking an entry away loosens, and there is none to add |
    | `defaults.downloadsDir` | unset: the built-in folder under Agent Comms' own state |
    | `defaults.confirm.elicitationClients` | none |
    | `inboxes.<name>.internalDomains` | none |
    | `agentLabel.rules` | no rule that sends as the person; the rules that label kept |
    | `agentLabel.show`, `agentLabel.accounts` (their switches), `repeatName` | every part on |
    | `agentLabel.slackStyles` | `app`, Slack's own APP tag, for every workspace |
    | `agentLabel.word`, `.name`, `.icon`, `.slackIcons`, an account's own words and icons | kept: any change to them waits for the person, so as they are is the strictest |
    | `behaviour.rules` | every connected account allows nothing |
    | `activity.record` | off |
    | `activity.retentionDays` | kept: fewer days would delete the log, and with recording off it grows no more |
    | `search.enabled` | off |
    | `search.accounts`, `search.model` | kept: taking one out deletes what Search kept of it, and with Search off nothing is kept or sent |
    | `taking.<name>.required` / `.acknowledge` / `.unclaimed.afterMinutes` / `.unclaimed.notify` | true / nothing / 5 / true |
    | `aiAccounts.<id>` | none enabled |
    | `connections[<connection>]` | every connection cut off: added again, it has a new key (a key from the backup's day may since have been cut off for a reason) |
    | `secrets.store` | the live file's value where it still parses as JSON, otherwise the backup's: it names where the secrets are, and moving them is `secrets migrate`, never a repair |

    `pendingRevocations` is the union of the backup's and the live file's (where it still parses as JSON), the live
    entry winning for one `ref`: no token queued for revocation is ever dropped. Organisations' records (each re-read
    from its profile by `org update`), clients and names are kept; none is a setting `classifyChange` judges. `strictest-config.test.ts` holds the list to the classifier:
    going to the strictest loosens nothing, and coming back to the backup's values asks for every one.
  - A repaired `config.json` is the backup's, without its `legacyDrain` and its organisations' Google client
    generations: what the live file held of those is not known, so ConfigStore's defaults stand.
  - **After any repair, every outstanding approval is voided** (decision of the fourth review round, 2026-11-20, C):
    every pending or approved one, of every kind — send, change, download, standing, disclosure — is marked `expired`
    through the approvals store's own path, each under its own lock (`ApprovalStore.expireOutstanding`); one from an
    earlier release, made before epochs, is retired in its own shape (`revokeLegacy`). Then, through
    `ConfigStore.update` — its own lock and fencing, never a raw write — every send epoch and the standing epoch rise by
    one above the higher of what the configuration holds and what any approval on this Mac was made under, so none made
    before can be claimed, whatever the repaired configuration said.
  - The result lists exactly the files repaired, those left (and why), whether `config.json` came back at its
    strictest, and how many approvals were marked expired: "Every approval not yet used was voided: N were marked
    expired, and every send epoch and the standing epoch were raised".
  - The event service's keys (`events/secrets/`) and `orphaned-secrets.jsonl` are never put back, `--settings` or not:
    a removed connection's key never comes back, and an old list of secrets to remove never removes a live one.
- **The app's `event-service.json` is never put back**: it is the supervisor's per-run record, as `instance.json` is.
- **After the event database is restored, nothing that ran before runs until the person says so again** (decision of
  the third review round, 2026-11-20). The restore leaves `<state>/events/disable-on-start.json`; the service, whoever
  starts it next, as it starts — before any sweep, recovery or tick:
  - switches collection off, as `disable-all` leaves it, cancelling what waited for an approval;
  - switches every workflow that was on off, through `rule disable`'s own path: its versions stay, and each needs its
    approval again (`rule enable`);
  - switches every judge kind off, through its own disable, which raises its disable generation: each needs its
    standing approval to come on again;
  - makes every subscriber inert again, its undelivered events cancelled: each needs its approval again
    (`subscriber enable`).

  - ends every lane binding, as collection going off ends them, so no window reads a lane of what ran before.

  Switching collection on again re-arms none of these: enable-all's approval names only workflows with an active
  pointer — there are none — and never a judge kind or a subscriber. The service writes a line in its log and an audit
  line (`events.restored-switched-off`) saying how many of each it switched off.
- **A switch-off that fails never kills the service** (decision of the sixth review round, 2026-11-20, MED 1). When
  the switch-off through each part's own path throws, the start does it in plain SQL, in one transaction: collection
  off (`event_settings.enabled = 0`) with its `switch_generation` raised; every workflow's and judge kind's pointer
  deleted from `active_versions`, and every judge kind's disable generation raised; every active subscriber made
  inert; every lane binding deleted; every workflow run cancelled; every delivery that was queued or waiting to retry
  cancelled, and every approval that waited cancelled. Then the note is recorded as acted on, an audit line says
  `failed` (in plain SQL), service.log says so, and the start goes on. If even that fails, the service starts
  **held**: its control socket answers — `status` carries `held`, with why and how to fix it (undo the restore, or
  repair the database, then start it again) — every other request is refused with that, and nothing else runs: no
  sweep, recovery, tick, source or listener. Held, the note is not recorded as acted on and stays, taken aside, for
  the next start.
- **The person's own settings in the event database keep their live values** (decision of the fourth review round,
  2026-11-20, B). Before the database is put back, the restore reads them from the live one and carries them in the
  note (`kept`); the service, as it starts, writes them back over the restored rows in the same writer lease as the
  switch-off, before anything runs, and says so in its log and an audit line (`events.restored-kept-live`). A table
  the live database does not have comes back empty. The list is core's (`EVENTS_KEPT_LIVE`), read by both sides, and
  `owner-disable-on-start.test.ts` holds it to the schema — and holds every foreign key into a kept table to a table
  that is itself kept, merged, or usage that merges:
  - **No trusted live values** — no live database, one the restore could not read, a note no recorded restore wrote,
    or a write-back that failed (decisions of the fifth round, M2, and the sixth, MED 3): what lets something reach
    further comes back **empty** — the relay's home and port and `allowed_folders` (the row removed), and the judge
    budget's pointer removed, so there is no budget (its versions stay, which reservations name). Keys, projects,
    test cases and local models keep the backup's rows; usage is merged and placeholders made as far as live values
    are known (none, without them). Everything is still switched off. The restore's result says so
    (`eventSettings: backup`), and so does the service's audit line (`events.restored-kept-live`, `cleared: yes`).
  - **The write-back never stops the start** (fifth round, H1): one that fails is rolled back whole, the backup's rows
    stay but for what is emptied above, everything is still switched off, the failure is logged and audited, and the
    note is recorded as acted on.

  | Table | Kept live | Written only by |
  |---|---|---|
  | `agent_session_settings` | replaced | `integration set` (the relay's home and port) and Claude Stream's link (`allowed_folders`) |
  | `judge_budget_versions` | merged: the live versions written over the restored by key, the restored ones kept — `judge_budget_reservations.budget_version` points at them, with no `ON DELETE` | `judge setup`, and `budget update` once the person approves it |
  | `active_versions` where `kind = 'judge-budget'` | replaced: the pointer takes the live value | written with the budget's versions |
  | `projects`, `project_folders` | replaced; `project_folders.project_id` points at `projects` with `ON DELETE CASCADE`, both kept | `project add`, `update`, `remove`, `scan` |
  | `linear_connections` | replaced | `linear add`, `key`, `teams`, `remove` |
  | `event_secret_generations` | replaced | every key and secret slot: `provider key set/remove`, `judge key set/rotate`, `linear key`, a target's `secret create/rotate` and `url set`, a subscriber's `token`, `secret` and `url set` — a key rotated since never comes back |
  | `event_secret_masters` | merged, the live rows winning by key | the master keys every slot and record is sealed under; their keys are in `events/secrets/`, never put back. The backup's others stay, so its sealed records still open — their keys kept, retired, while a kept backup needs them (§2) — and `nonce_counters.key_id` points at them |
  | `workflow_test_cases` | replaced | `workflow cases add`, `update`, `remove`, `forget-real` — a real message the person forgot never comes back |
  | `laya_models` | replaced | `judge setup` and `judge local-pull`: the model files are never put back |
  | `meta` `event_secret_store` | kept live by core (`EVENTS_KEPT_LIVE_META`): read from the live database and written into the restored one before any owner opens it, a key the live one lacks taken out | which store holds the master keys — the keychain or files — chosen by the person's `secrets migrate`: the owner reads it as it opens, before the note, so it is never the backup's, and a restore never moves the keys to disk |

  Checked and not kept: `lane_bindings` (they end when collection goes off, by the database's own trigger, so after a
  restore there are none), `decision_sender_domains` (written by every judged decision, for Analyse: data),
  `workflow_settings` (nothing writes it), `tenant_items` (follows the targets and subscribers restored), and
  `event_settings`, the workflows' and judge kinds' pointers and `subscriber_versions` (switched off, above).

  **Every table is classified** (eighth review round): kept live (above), merged (counters, usage, revocations and
  version floors, below), checked and not kept (above), or restored as the backup holds it — the event service's data,
  history and own bookkeeping, none of which the person sets and none of which can run again unapproved
  (`EVENTS_RESTORED`, each with why). `owner-disable-on-start.test.ts` holds the schema to it: a new table is in a
  class, or the test fails.
- **Counters never go backwards** (the lead's decision, 2026-11-20, before the merge). Every use count and generation
  in the event database a restore could rewind (`EVENTS_COUNTERS`) is read live with the settings above, carried in
  the note, and written back in the same writer lease, before anything can seal a record or prepare an approval: each
  row keeps the higher of its live and restored value, a row only in the backup keeps the backup's, and a row only
  live is written back whole. Then the switch-off raises the switch and judge kinds' generations from there, so every
  approval prepared before the restore is stale. A note that carries no counters — one this release did not write, or
  a live database the restore could not read — starts a new event master key instead, so nothing is sealed again under
  a key whose count may have gone back. The service says which in its log and an audit line
  (`events.restored-counters-kept`), and a restore is refused when the installed event service does not do this.

  | Counter | Why it must not go back |
  |---|---|
  | `nonce_counters.invocations`, per master key and table | the event records are AES-256-GCM with random 96-bit nonces, each master key held to 2^32 − 1 seals: a rewound count would let a key seal past that bound |
  | `event_settings.switch_generation` | every prepared approval to switch collection on is bound to it |
  | `judge_kind_disable_generations.generation` | every prepared approval to switch a judge kind on is bound to it |
  | `delivery_order_counters.next_sequence` | the order a target sees its deliveries in: no number goes to a second delivery |
  | `meta` `reset_epoch` | the epoch targets are told after a system reset |

  What else a restore puts back, looked at for a counter or nonce it could rewind:

  | Store | What it holds | Found | Done |
  |---|---|---|---|
  | `search/search.sqlite`, the inbox's sealed lines | AES-256-GCM, random 96-bit nonces, keys derived from `search-index` in the secret store | no counter or nonce state anywhere; the key is never put back by a data restore | nothing to rewind |
  | the event secret store (`events/secrets/`, or the keychain) | the master keys; each slot's reference sealed through the event record cipher | its use is counted in `nonce_counters` | counted above; `events/secrets/` is never put back |
  | the file secret store (`secrets/`) | each secret as a 600 file, not encrypted by Agent Comms | no cipher, no counter | nothing to rewind; put back only by `--settings`, as §4 says |
  | takes, Slack drafts, activity, WhatsApp's index | plain files and a plain database | no cipher, no counter | nothing to rewind |
  | approvals, standing approvals, sends | the epochs approvals are bound to are in `config.json` | never put back by a restore | a settings repair raises them (above) |
- **Usage never goes backwards** (decision of the fifth review round, 2026-11-20, M3). Each table a limit counts
  (`EVENTS_USAGE`) — `judge_budget_reservations`, `judge_test_charges`, `workflow_effects`, `target_test_charges`, and
  since the eighth round `delivery_cap_charges`, a workflow's hourly delivery cap — is
  read live with the settings and merged into the restored one in the same lease: a live row wins over the restored
  row with its key (taken out and written whole, so the reservations' state machine never reads it as a transition),
  and a restored row the live database lacks stays. What a live row names that the restored database lacks
  (`EVENTS_USAGE_PARENTS`: the rule and judge versions a reservation or a judge test points at) is copied in first, so
  every foreign key holds: a rule version that was active comes in revoked, every judge version revoked — history,
  never in use. A cap charge names its delivery: one whose delivery the restored database holds is merged, and one
  whose delivery came after the backup cannot keep its key, so it is passed over and counted in the audit line.
- **A revocation or removal is never undone** (eighth review round, 2026-11-21). Each live one (`EVENTS_REVOCATIONS`)
  is read with the settings, carried in the note, and merged into the restored database in the same lease, before the
  switch-off, the live one winning where it is the stricter; the service says so (`events.restored-revocations-kept`),
  and one that fails never stops the start. A restore goes only to an event service that does this.

  | Table | Merged as |
  |---|---|
  | `object_revocations` | a target or judge version removed: written in unless the restored database has it |
  | `revocations` | the revocation ledger: written in unless there |
  | `account_revocations` | an account removed: written in, or at the later of the two times |
  | `workflow_removals` | a workflow removed: written in, so none of its versions is made or switched on again |
  | `rule_versions` where revoked | revoked here too, with its live approval columns, and its work purged |
  | `judge_versions`, `target_versions`, `subscriber_versions`, `judge_kind_versions` where revoked | revoked here too, at the live time |

  A version the restored database does not hold is left to the placeholder versions (below).
- **Version numbers never go backwards** (fifth round, M3; as the sixth round decided, MED 2): nothing is refused.
  For each workflow, subscriber, target and judge the restored database holds at a lower highest version than the
  live one did, the service fills the gap with **placeholder versions** up to the live highest (at most 500 for one
  object; a wider gap is filled at its top), so every allocator that numbers the next version as the highest plus one —
  the app's workflow save, the rule editor, subscribers, judge setup — lands above every number the live database
  used, unchanged. Each placeholder repeats the restored latest document under its own number and is never in use.
  How they show: a workflow's in `rule show` as a version never approved and never saved (no state, no save time),
  whose document is the restored latest one — they cannot be hidden from that list, since the app numbers the next
  version from it; a subscriber's, target's or judge's as a revoked version. An object the restored database does not
  hold gets none (Known gaps).
- **The note is bound to its restore** (fifth round). The restore gives itself an id, kept in `.last-restore.json`
  and carried in the note (`restore`). The service trusts what a note carries — the live settings, counts and usage —
  only when the last restore core recorded is that one, running, done, or failed after it touched something. A note
  that is not bound — forged, or left from elsewhere — is logged and audited (`events.restore-note-unbound`), its
  contents ignored: the restored rows stay and a new master key is started. It still switches everything off, which
  can only make less run; a restored database whose note could not be bound never runs unswitched. With nothing
  trusted, the relay, the folders and the judge budget come back empty (above).
- **The note is acted on once** (decision of the fourth review round, 2026-11-20, D). Anything by its name counts — a
  folder too. The service takes it to a handled name (`disable-on-start.handled-…`) before it acts, records it as
  acted on in the event database (its id, or its inode and time, which a rename keeps), and then removes it as
  itself. One it cannot take is recorded all the same; one it cannot remove is logged and never stops the start; and
  either is not acted on again, so a stuck note does not switch everything off at every start. A handled note the
  database does not yet record as acted on — a start that took it and then stopped — still counts as waiting (below),
  and no backup holds a handled note (`STATE_LEFT_OUT`).
  The restore also marks the event database it put back (`meta` `restored_by`), which every owner clears as it starts
  (above, "A restore while a note waits").
- **Which event service a restored database goes to** (decision of the fourth review round, 2026-11-20, F). A restore
  that would put the event database back is refused, before anything is touched, when the installed event service's
  code does not handle it — switch it off and write the person's settings back (it is read where its launcher points)
  — and when no event service is installed at all, saying to install or update first. While the note waits, until the
  service has started once and acted on it, only an event service runtime that reads the note (`READS_RESTORE_NOTE`
  in its code) may be put in place (sixth round, MED 1): `update --rollback` to one that does not, a person's update
  or `install` that would switch the launcher to one that does not, and the background run (held) are refused; a
  newer, fixed release can always be installed. A note waits by its own name, or by a handled name the event database
  does not record as acted on (read through a read-only connection; one that cannot be read counts as waiting).
- **A restore while a note waits** (decision of the sixth review round, 2026-11-20, HIGH; the seventh round's on the
  undo). Until the event service has started and acted on the last restore's note — by its own name, or taken aside
  and not yet recorded — every restore is refused, saying so, but the undo (`backup restore before-restore`);
  `--replace-before-restore` cannot bypass it, and an undo then takes no `--settings`. The refusal says what that undo
  will do: put back exactly, or — when the conditions below do not hold — restore as any restore does, switched off.
  - **The undo is exact only when every one of these holds**, read once the service is stopped, so a starting owner
    has finished or been stopped first: (1) the note is there under its own name, none is taken aside, and it is bound
    — its `restore` is the restore id `.last-restore.json` recorded before this undo; (2) that last restore was not
    itself an undo; (3) the before-restore slot is that restore's (`beforeRestoreOf`); (4) no owner has started on the
    restored database since — the restore marks it (`meta` `restored_by` = its restore id), every owner that starts
    clears the mark (in the same lease that acts on a note, and again as it starts, note or none), and the undo asks
    it is still there with the same id; (5) nothing in the folders an undo puts back changed since that restore
    (eighth review round, 2026-11-21) — the CLI and the MCP servers write there with the event service off: activity,
    Slack drafts, Search's and WhatsApp's indexes, Gmail's history. Each restore records what it left in the
    state folder (as a restore puts it back) and Search's, file by file — path, size, mtime and SHA-256 — in
    `<data>/backups/.last-restore-written.json`, bound to its restore id, before the service starts again; the undo
    compares, and any file new, gone or changed, or no record of that restore, fails it; (6) every database the
    restore left there is in the slot too, since an undo never removes one.
  - **The exact undo** puts the before-restore slot back exactly: the slot is the true state before the restore, and
    nothing has run or changed since, so there is no write-back of live values, no counter or usage merge, no note and
    no switch-off — counters, generations and the person's own settings come back exactly as they were. **It still
    keeps what it puts aside** (eighth round): its snapshot is taken first, as any undo's, and becomes the new
    before-restore copy once it has finished. It then removes the waiting note, by every name it has, and the restore's
    records (`.last-restore.json`, `.last-restore-written.json`), so the service starts on that state as it was. A
    settings repair the undone restore made stays, and so do the approvals it voided. The result says `undo: exact`,
    and "nothing had changed since — checked file by file" only then.
  - **Otherwise the undo is a restore like any other**: it takes its snapshot, writes a note of its own, has the
    service write the person's settings back with the counters, usage, revocations and placeholder versions, and
    switch everything off. The result says `undo: restore`, and what changed since the restore (`changedSinceRestore`,
    at most 20 files).
  - **A failed undo keeps the snapshot it took** of what was there — never deleted, listed by `backup list` as
    recoverable, and named in the error with its command (`backup restore .slot-next-…`).
  Once the note has been acted on, the normal rules apply: an undo is a restore like any other.
- **What an undo restores for the event service**, once the note was acted on, or when it is not exact: restoring
  `before-restore` is a restore like any other. The event database it puts back comes back switched off in the same
  way — its workflows, judge kinds and subscribers each need their approval again. **The person's own settings in it
  come from the before-restore copy** (eighth review round, 2026-11-21): it is what was there before the restore the
  undo undoes, so the undo never takes them from a database made, or put back, since — a fresh one the service made
  after a restore deleted the old would wipe them. Counters, usage, revocations and version floors are still read live
  and merged at the higher or stricter. The result says `eventSettings: before-restore`. A copy still marked by a
  restore (`restored_by`: one an exact undo set aside, holding a backup's database no owner ran) holds a backup's
  values, not the person's: then they are read live, as any restore reads them, and with a live database a restore put
  back and no owner has run since, they come back empty, as with no trusted live values.
- **The audit log gains a line**: `backup.restore`, what was put back, from which backup, and by whom (`origin`: the
  terminal or the app); a restore that fails says so too.

How a restore goes:

1. The backup is checked against its manifest before anything is touched: each part listed is a folder of its own
   (never a link, as nothing inside it may be), every database a regular file, and each part holds the files and bytes
   its manifest says. A backup made by a newer version than the one installed is refused, with what to do.
2. It writes `<state>/events/restoring.json` (`{"version":1,"pid":…,"at":…}`), renews its time every minute while it
   works, and removes it only once the service runs again, or the restore has given up.
3. It stops the service with `agent-events stop --for restore`, whose clean-stop marker says `restore`. Only an events
   CLI that does not know `--for` gets the plain stop; a timeout or a busy socket refuses the restore, the service still
   running.
4. What is there now goes into the `before-restore` slot (§2) — for an undo, only once it has finished; then the parts
   go back. Every database copy is one self-contained file (`journal_mode=DELETE`, nothing beside it), and is made in
   a worker thread, so a long `VACUUM INTO` never holds the thread that renews the restore's note and the backups'
   lock. A file the backup does not hold is removed — but never a database (above). A link in a live folder — or on
   the way to a file the backup holds — is never followed, written over or removed: it is left as it is, and named.
   What the restore left is then recorded file by file, for its undo (above).
5. It starts the service again when it was running. One that does not start is said, with how to start it: the app
   starts it at its next look, or `agent-events run` at a terminal. A put-back that fails says the service is stopped
   and how to start it, and that `backup restore before-restore` undoes what was done.

The app's supervisor and a restore: it starts nothing while the note holds — written, renewed within ten minutes and
not more than two minutes ahead of the clock, and its process still running and still `backup restore`; a note that is
stale, from the future, or whose process has gone or is another program holds nothing. A `restore` marker keeps its
switch on, and the service is started again at the next look, with no wait and no failure counted — or the one the
restore started is adopted. Either way one owner runs, the switch on. A command line is taken for the restore when
`restore` follows `backup` past any options (`backup --json restore`, `backup --settings restore`).

## Known gaps

Logged, not fixed in this release (the review rounds of 2026-11-20):

- An object the restored database does not hold gets no placeholder versions: a workflow, subscriber, target or judge
  made only after the backup, and made again under the same id, starts at version 1, reusing numbers the live database
  used. Approvals bind a version's digest as well, so none made for the old one fits the new.
- Placeholder versions show in `rule show` as never-approved versions repeating the restored latest document; the app
  numbers the next version from that list, so they cannot be hidden there.
- Judge kinds' own versions get no placeholders; their raised disable generation already stales every approval made
  before the restore.
- The rule and judge versions copied in so that live usage has its parents show as revoked history, a workflow absent
  from the backup among them.
- A settings write-back that fails leaves live reservations that name a live-only budget version unmerged: the
  restored usage stays, and the audit line says so.
- The note is bound through `<data>/backups/.last-restore.json`: an event service that resolves another data folder
  than the CLI's reads the note as unbound — everything switched off, nothing it carries trusted.
- An exact undo leaves a settings repair the undone restore made, and the approvals it voided, as they are.
- An event service from before the seventh round does not clear a restore's mark as it starts; an undo after one ran
  is still not exact, since a start takes the note aside and the exact undo asks for it under its own name.
- The event service's owner tests set the file store through the shared test support, and the test preload refuses the
  system keychain (merged 2026-11-20).
- From the re-check of round 5: if raising the counters and starting a new master key both fail, the start goes on with
  use counts that may have gone back (an audit line only); a failed usage merge leaves the restored, older usage; a
  strictest repair still leaves modes on platforms this release can't describe, Search's accounts and model, and
  Activity's retention days as the backup had them, and a missing `whatsapp-chats.json` comes back as the backup had
  it (a list only hides chats); a forged note still switches everything off once and purges queues (accepted);
  `is_restore_command_line` knows only some options that take a value.
- From the eighth round (2026-11-21):
  - An undo that is not exact brings the event database's own settings back as the before-restore copy holds them: one
    the person changed in the event database after the restore — a folder taken out, a key rotated — is in the new
    before-restore copy, not live, and is set again by hand. Everything is switched off either way.
  - A live cap charge whose delivery came after the backup is passed over: its foreign key names a delivery the
    restored database does not hold. The cap counts one hour, and every workflow needs its approval again first.
  - The key store selector is kept live only from a live event database that reads; with none, the backup's stands. A
    crash between putting the database back and writing the selector leaves the backup's value until the next restore.
  - The record of what a restore wrote hashes every file in the state and Search folders after each restore, and again
    at an exact undo's check: on a large install that takes as long as reading them.
  - A before-restore copy kept aside because nothing else held its rows is never removed by any cleanup: it stays
    until it is restored by name, or Delete everything removes it. Whether a database continues the copy's is judged by
    the keys of its own rows (`EVENTS_KEPT_LIVE`, but the singleton relay row and the budget pointer), so one whose
    rows the person removed by hand keeps a copy aside too.
  - Takes are never put back: a restore does not bring back takes lost since the backup.
- From the master-key fix (2026-11-21, §2):
  - The event service reads the kept backups from its own data folder (`agent-events run --data-dir`, or core's): one
    that resolves another data folder than the CLI's sees no backups there, and deletes a retired key at the rotation,
    as before.
  - A retired key kept for a backup is deleted within a minute of that backup going while the service runs, and at its
    next start otherwise — never by the prune itself, which core does without the event service's keys.
  - A retired key a live record still names — a rotation cut short — is kept, and looked at again only when what is due
    changes or the service starts.
  - Backups taken before this release name no keys: their database copies are read instead, at every look while they
    are kept; one that cannot be read keeps every retired key until it is pruned.
  - Keeping a retired master key for a backup keeps that backup's sealed rows readable for as long as it is kept: the
    trade the owner chose over losing them.

## Restore: held after 0.37's reviews

The owner, 2026-11-20: "Backups now, Restore later". Nine review rounds of the restore each found deep problems, so
0.37 ships backups and holds the restore: `RESTORE_AVAILABLE` (core's `backup-command.ts`) and `RESTORE_SHOWN` (the
app's Settings › Updates) stay off, and §4 describes the restore as built, not as released. What the ninth round found
that is still open:

- **(a) Two restores in a row lose for good what existed only before the first.** Each restore replaces the
  `before-restore` copy with a snapshot of what is there now (`restoreLocked`, `takeBackup(…, { slot: true })` and
  `promoteSlot`): after the first restore has been taken up by the event service, a second one replaces the copy that
  held the state from before the first — a Slack draft, a workflow in the event database — and the copy is kept aside
  only when nothing else holds the event database's own rows (`onlyCopyOfRows`), which says nothing of the other files.
- **(b) `--settings` puts back any missing configuration-folder file,** `whatsapp-spike.json` among them: the WhatsApp
  channel's one-time migration then moves its account into `config.json` again, re-adding an account the person
  removed. The repair needs an allowlist of the files it may put back, not a list of exceptions.
- **(c) The restore never holds the event service's lock.** It stops the service and puts the database back, and
  between the stop and the start only `restoring.json`, which the app's supervisor reads, keeps another owner off a
  half-restored database — `agent-events run` at a terminal does not read it. The restore should create
  `<state>/events/events.lock` once the service has stopped, and release it just before it starts the service again.
- **(d) Delete everything while a restore's note waits loses the person's event settings.** The note carries them
  (`kept`); Delete everything deletes the backups — `before-restore` and `.last-restore.json` with them — so the note
  is no longer bound to a recorded restore, its contents are ignored, and the settings come back empty.
- **(e) An undo that is not exact mixes two databases.** It puts the before-restore copy back and merges the live
  counters and usage into it, so the counters and usage of the database the restore put back, and of what ran on it,
  end up in the copy from before.
- **(f) The exact undo ignores changes still in a `-wal`.** Its check of what changed since the restore compares the
  files a restore left, and a change the event database holds only in its write-ahead log, not yet folded into
  `events.sqlite`, is not seen: the undo is taken as exact when it is not.
- **(g) `linear_moved_over` is not kept live.** The `meta` row that says this Mac has moved over to Linear connections
  — which nothing takes back (`hasLinearConnections`) — comes back as the backup had it: a backup from before the move,
  restored once the last connection was disconnected, lets the old single key slot decide again, reopening Linear
  through the key the person was told had gone.
- **(h) A crash during the first restore's snapshot points to an undo that does not exist.** `.last-restore.json` says
  `running` before the before-restore snapshot is whole, so a crash there leaves a record whose refusal allows only
  `backup restore before-restore`, and on a first restore there is no such copy.

**The architecture, for the next design.** Merging a backup into a live, encrypted, key-rotating database — keeping
some tables live, merging counters, usage, revocations and version floors, switching everything off, binding a note to
its restore — has needed nine rounds and is still not right. The next design should consider a **whole-install
rollback** instead: the event service stopped and its lock held for the whole of it; every folder put back as it was,
nothing merged; and the master keys **kept with the backup** (sealed to the person, or kept for as long as the backup
is, §2), so a backup's database opens without the live install's key store. What a rollback cannot keep — approvals,
the audit log, send records — would then be the short list, rather than what it puts back.

## 5. In the app

Settings › Updates shows the backups (when, which update, size) with Restore… — a new screen part, drawn on a board
first (owner's rule), built after their look.
