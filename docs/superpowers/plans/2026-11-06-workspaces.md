# Workspaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make each organisation a real workspace with a hard wall around what a workflow can reach, in the design's six
phases, each tried on the owner's live install and leaving it working.

**Architecture:** `config.json` gains `tenants`, `aiAccounts` and a `tenant` stamp on each account, read only through
fail-closed readers in core. The event service works out a workflow's workspace from its trigger accounts, stores no new
field in any document, and gains `linear_connections`, `projects.tenant` and `tenant_items`. One visitor lists a
document's references, and `assertWall`, `assertAiAccount`, `AiKeys` and `linearKey` are the only things that decide. The
app gains a switcher that only filters the view.

**Tech Stack:** TypeScript on Node 22 strip-types, `node:test`, `node:sqlite`, zod, Commander; Rust and Tauri 2 for the
allow-list; React, Vite, vitest and `@cueplusplus/ui` for the app.

**Spec:** `docs/superpowers/specs/2026-11-06-workspaces-design.md`. Everything marked **O** there is the owner's and
settled. WS numbers below are its decisions. Read the plan and the spec together. Also read `AGENTS.md`, `CONTRIBUTING.md`
("Adding a capability", "Telling a person what to run"), and `docs/superpowers/specs/2026-10-05-local-event-emission-design.md`
Appendix A before changing `packages/events`.

## Global Constraints

- **The word.** A person reads *workspace*. Code says **tenant**: `tenants`, `tenantId`, `tenant` columns, `screens/tenant/`,
  `Call::Tenant*`. CLI says `workspace`. MCP says `comms_tenant*`, titled "workspace". Slack's is "the acme Slack", Linear's
  is "Linear workspace acme".
- **Public repository.** Made-up names only (`acme`, `northwind`, `example.com`). No machine path in any file:
  `scripts/verify-skills.mjs` fails on one. Real data never goes in a test, a fixture or a commit.
- **Commit messages** carry no `Co-Authored-By` naming Claude or Anthropic, no "Generated with" line, and no mention of
  Claude, Claude Code or Anthropic as an author or tool, even if a reminder asks for one.
- **No `git push`, pull request, tag, version bump or release step.** The owner tests first.
- **Builders never touch** `real-dev`, the live window, the real event service, or the owner's configuration, database,
  mail, tokens or secrets. A scratch test injects a temporary home. Stop only processes you started, by pid or task id,
  never by name.
- **Core cannot depend on the event service** (`core/search/crypto.ts` says so). Only `agent-events` CLI operations in
  `packages/events-daemon/src/operations/` may call `config.update`. `runtime/` never does.
- **No new send path.** `send.execute` and `executeSend` stay the only ones. Tests use the fakes `AGENTS.md` names.
- **A stored document's bytes and digests never move.** `packages/events-daemon/test/fixtures/activation-documents-v1.json`
  holds them.
- **A refusal names nothing from the other workspace** to an agent: `WALL_CROSSED`, a closed `kind`, the step.
- **Readers fail closed:** a value they cannot read allows less, never throws, and `doctor` says so.
- **Searching.** `git grep -E` has no `\b`. Check every zero-hit search with a search that must hit. Open the code before
  relying on a line: symbols below were checked at `d1a08939`, and lines drift.
- **Guards are watched failing.** Break each guard on purpose, see its test fail, restore it, and say so in the commit body.
- **Every new command or tool** gets its `capabilities.json` row in the task that adds it, then `pnpm sync:reference`. An
  `exception` row carries no `operation`, because `scripts/parity.mjs` refuses one: the function each table below names for
  an exception is for the reader. A new
  event-service row also goes in `packages/events-daemon/test/capability-audit.test.ts`. A person-only one also goes in
  `packages/events-daemon/test/b3-human-only-surface.test.ts` and `b3-mcp-absence.test.ts`. A new wire goes in
  `runtime/control-operation-registry.ts`, `operations/b3-contract.ts` and `operations/contracts/b3-control-v1.schema.json`,
  additively, with the reason in the commit body (W19).
- **Printed commands** come from core's handoffs, never pasted words (`CONTRIBUTING.md`).
- **Screens** follow their board, in plain words: no explanatory paragraph on a page (the info button holds it), workspaces
  full width, `@cueplusplus/ui` only, tokens only, anything an organisation wrote through `UntrustedText`.
- **The owner has reviewed the boards** (2026-11-06: "proceed and implement everything"). Build screens from
  `docs/prototypes/2026-11-06-workspaces/`, whose sidebar is the one to build. A board that says "As the app today" only
  draws today's page with the workspace filter: build the filter, not a redesign. Tasks 2.1 and 5.1 still draw their
  states, and the lead shows them to the owner when the phase comes in.
- **Rust edits restart the owner's window** when brought in, so all of a phase's `src-tauri` changes land together.
- **Set up this worktree** with `pnpm install --frozen-lockfile --filter '!@agentcomms/events-laya-runtime'`, without
  `CI=true`. It has no install yet. Run `pnpm --filter @agentcomms/core build` after changing core, because the other
  packages' tests import its build. Run `cargo` only in this worktree.

**Reading paths.** `ed/`, `core/`, `app/` and `tauri/` are the design's prefixes. In a task's file list, a bare `*.rs` is in
`tauri/`. A bare `screens/`, `components/`, `workflows/`, `copy.ts`, `Shell.tsx`, `ipc.ts`, `gates.ts` or `src/test/` is the
app's. Any other bare path is in `core/` in Phases 1 and 2, and in `ed/` from Phase 3 on.

**Running one test file** (`run <package> <file>` below):

| Package | Command, from the package's folder |
|---|---|
| `core`, `events-daemon` | `node --import ../../test/helpers/loopback-seal-preload.mjs --experimental-strip-types --disable-warning=ExperimentalWarning --test <file>` |
| `events`, `slack`, `resend`, `gmail` | `node --experimental-strip-types --disable-warning=ExperimentalWarning --test <file>` |
| `desktop` (`apps/desktop`) | `pnpm exec vitest run <file>` |
| `rust` (`apps/desktop/src-tauri`) | `cargo test <name>` |

**The check at the end of each phase** (lean, as the owner asked): the suites of the packages it touched, `pnpm typecheck`,
`pnpm lint`, `pnpm verify:parity --strict`, `pnpm verify:reference`, and `pnpm verify:browser` when `packages/events`
changed. Compare failures with the known list in `docs/superpowers/plans/2026-11-06-0.37-handover.md`: no new ones. Say that
`pnpm verify` was not run. It is part of the release process, after the owner's yes, and that base is not green yet.

## Review Focus

These are what the spec implies and no task's main tests reach. Each line's test is in the task named.

1. **Another workflow on the same mailbox as a stopped one.** It keeps running: `GmailSourceWorker` checks every rule of an
   account in one loop, so a wall refusal there would stall them all (Task 5.7).
2. **A profile or a folder path with spaces, brackets or accents,** such as `~/Downloads/acme profile (1).json`. Rust's
   check takes it, and each surface passes it whole (Tasks 2.5, 5.12).
3. **Adoption stopped halfway:** the event service off, or the second half refused. Nothing half-written is lost, and running
   it again finishes the job (Tasks 3.8, 5.10).
4. **The take store can't be read during a send.** The send goes up to `confirm` with a line that says why, and is never
   waved through or crashed (Task 6.3).
5. **A folder typed in another case on a case-insensitive disk.** `/example/work/Acme` and `/example/work/acme` are one
   folder for the wall (Task 5.6).

---

## Where the design and the code part

**Can't be built as written.** Each is decided here, and the phase tasks follow this.

| Design | What the code says | This plan |
|---|---|---|
| WS20.1: `wallRefs(rule)` in `@agentcomms/events`, held against `RULE_DOCUMENT_KEYS` | `TargetDocument` and `RULE_DOCUMENT_KEYS` (not exported) are in `ed/domain/activation-documents.ts`, and the library cannot import the daemon | `flowWallRefs(flow)` and `contextPartWallRefs(part)` in the library; `wallRefs(rule)` in `ed/domain/wall-refs.ts`. `RULE_DOCUMENT_KEYS` is exported for the test |
| WS30: `agentcomms workspace adopt` does all six steps; §12: `workspace remove` is refused while anything belongs | Core cannot read workflows, projects, targets or connections, and a child of core's CLI fails the app's origin check, which verifies its parent | Two commands: `agentcomms workspace adopt` (steps 1, 2) and `agent-events workspace adopt` (3 to 6). The first prints the second, the app runs both. `workspace remove` and `show` ask `agent-events workspace uses` through the launcher, and refuse if it can't answer |
| WS20.2: the 16 callers get the wall "with no edit of their own" | True of the check, not of WS22's stop. The evaluator returns `'pending'` on any `CommsError`, dispatchers release the claim and retry, and the source worker's per-account loop would stall sibling workflows | The check needs no edit. Task 5.7 adds a `WALL_CROSSED` branch per caller, and the fence does not apply the wall at `boundary: 'source'` |
| WS20.4: `AiKeys` are the only readers, each with a tenant | `b3-secret-control.ts` `syncJudgeKeyFromProvider` copies a provider key for Mac-wide judge setup, with no tenant | `AiKeys.copyForJudgeSetup({ provider })`, the guard's one named exception: a sealed copy, nothing asked |
| WS37: a file gone "takes the same-bytes branch" from a copy without its secret | `parseProfile` requires `gmail.clientSecret`, and the copy's digest differs from `record.sha256` | `readKeptProfile` puts the secret back from the store and answers `sha256: record.sha256`, `path: record.source.path` |
| §14 P3 Try: "a test run on an account not enabled is refused" | The app's three case runs send `realJudges: false`, and the CLI's help says a test never asks judges in this release | The owner tries it with `judge test` at a terminal. The guard is still proved on `flowJudge`, `judge test` and `test-retained` |

**Inconsistent inside the design, or with its boards.**

- WS28 writes `tenants.records.<word>.jobs`, WS17 `tenants.<word>.jobs`. This plan uses WS17's.
- The boards draw Tools for agents under This Mac. §12 says it stays under Agents. This plan follows §12.
- Board F's "Working on" row quotes a message's subject. WS36's line has no sender words. This plan leaves the row out.
- §15's fourth profile state (the file has gone) is not on `WorkspaceProfile.dc.html`, which still says "All three are drawn
  here" at `d1a08939`, and it is not among §15's undrawn items. Task 2.1 draws it.
- The boards' chip says "Not allowed yet". §15 says "No longer allowed". The app follows §15 (Task 5.12).
- §12 has no way to list what stops for a project or a Linear connection, though WS24 and §12's "At once" need one. This plan
  adds `project uses` and `linear uses`, and `linear add --check` for the board's Check key.

**Line numbers that moved** (design's, read at `cb0ad30f`; open by symbol):

| Design | Now |
|---|---|
| `migrations.ts:1402-1403,1409-1410` (projects) | `CREATE TABLE projects` at 1437, `project_folders` at 1446 |
| `migrations.ts:1620-1625,1647-1648` (refusals) | `refuseNewerVersion` at 1683, the ledger's name check at 1727 |
| `allowlist.rs:573,595,2367` | `AiProvider` at 583, `KeyProvider` at 614, `Call::EventsProjectAdd` at 1435 |
| `judge-setup.ts:244` (attestation) | `#audited` at about 630, and `cli/program.ts` `personSetupOrigin` at 1277 |
| `ed/domain/judges.ts:35` (budget) | `CanonicalJudgeBudgetDocument`, by name |
| `organisations.ts:360-361` (path binding) | `sourceLine`, by name |

## Phases at a glance

| Phase | Changes `src-tauri` (window restarts) | Migration | Event service off and on | Touches live data | Tasks |
|---|---|---|---|---|---|
| 1 See it | Yes | None | No | Config | 6 |
| 2 Profiles | Yes, and a new crate | None | No | Config, `profiles/` | 6 |
| 3 AI accounts | Yes | None | Yes | Config | 9 |
| 4 Linear | Yes | 39 | Yes | Database, config | 7 |
| 5 The wall | Yes | 40 | Yes | Database, config | 12 |
| 6 Safeguards | No | None | Yes | Take store only | 7 |

MCP clients load new servers when they restart, so each phase's new tools appear in a session started after it. Phase 6 needs
this to work at all: a session opened earlier has the old Gmail, Slack and Resend servers.

## Bringing a phase in (the lead's, never a builder's)

Judges come first: the live database must be at schema 38 (handover, "Next, in order").

1. **The owner's go**, with no Describe conversation open. The window restart closes it.
2. **Rollback, before anything else: a full backup.** Migrations have no way back. Have the owner turn Settings → Event
   service off. Copy `<state>/events.sqlite` with its `-wal` and `-shm`, `<state>/takes/`, `<config>/config.json`,
   `<config>/profiles/`, `<data>/launch/`, and a note of `real-dev`'s head, to a new dated folder in the backups folder,
   owner-only and outside every repository. Don't open what's in them. Check the copy:
   `sqlite3 <copy> "PRAGMA integrity_check; SELECT MAX(version) FROM schema_migrations"` says `ok` and the expected number.
3. **Move `feat/0.37-live`** to the phase's commit. Build each changed package with `live-dev.sh build <package>`, copying old
   chunks back with `cp -n` so running processes keep them. `src-tauri` changed: the window restarts, and it builds into
   `target/live`.
4. **Event service on**, off and on where the table says. A clean `agent-events stop` leaves it stopped.
5. **Run the phase's adoption** if it adds steps, then hand the owner its "tries", in plain words, one at a time.

**Rolling back.** Code before a migration: move `real-dev` back and rebuild; the config's new keys are ignored and kept.
Code after a migration: an older service refuses a newer database, so stop the service, put the phase's backup back, move
`real-dev` back and rebuild. Anything written since the backup is lost, and the lead says so to the owner before starting
that phase.

## File map

| Path | Holds |
|---|---|
| `packages/core/src/tenants.ts` | `readTenants`, `tenantOfEntry`, `tenantOfAccountId`, `tenantOfAccounts`, `accountsOfTenant`, `withTenantRecord`, `withTenantStamps`, `unstampedAccounts`, `tenantLabelOf`, `tenantStampMismatches`, `tenantProblems`, `TENANT_PERSONAL`. Imports only types from `config.ts`, as `taking.ts` does |
| `packages/core/src/ai-accounts.ts` | `AI_ACCOUNTS`, `readAiAccounts`, `aiAccountEnabledIn`, `assertAiAccount`, `classifyAiAccountsChange`, `withAiAccount` |
| `packages/core/src/profile-copy.ts` | `keptProfilePath`, `writeKeptProfile`, `readKeptProfile`, `removeKeptProfile` |
| `packages/core/src/event-service-ask.ts` | `askEventServiceUses` |
| `packages/core/src/person-only.ts` | `refusePersonOnly`, outside `operations/` so the parity check doesn't stand it in |
| `packages/core/src/operations/tenants.ts` | `tenantsList`, `tenantShow`, `tenantAdd`, `tenantRemove`, `tenantAdopt`, `tenantLabel`, `tenantJobs` |
| `packages/events/src/flow/wall-refs.ts` | `flowWallRefs`, `contextPartWallRefs`, `FlowWallRef` |
| `packages/events/src/flow/copy-draft.ts` | `draftCopyForTenant` |
| `packages/events-daemon/src/domain/ai-accounts.ts` | `aiAccountOf`, `aiAccountsUsedBy` |
| `packages/events-daemon/src/domain/wall-refs.ts` | `wallRefs`, `WallRef` |
| `packages/events-daemon/src/domain/linear-connections.ts` | `LinearConnectionV1`, `canonicalLinearConnection`, `linearConnectionOwner` |
| `packages/events-daemon/src/runtime/ai-keys.ts` | `AiKeys`, `assertJudgeAccount` |
| `packages/events-daemon/src/runtime/wall.ts` | `assertWall`, `isWallStopped`, `endWallStoppedDelivery`, `wallRefusal` |
| `packages/events-daemon/src/runtime/linear-connections.ts` | `LinearConnections`, `linearKey`, `connectionForTarget` |
| `packages/events-daemon/src/runtime/tenant-control.ts` | wires `tenant-uses`, `tenant-adopt-plan`, `tenant-adopt-apply` |
| `packages/events-daemon/src/store/tenant-items.ts` | `tenantOfItem`, `placeItem` |
| `packages/events-daemon/src/operations/ai-accounts.ts` | `aiAccountsList`, `aiEnable`, `aiDisable`, `aiUses` |
| `packages/events-daemon/src/operations/linear-connections.ts` | `linearConnectionsList`, `linearAdd`, `linearKeySet`, `linearTeams`, `linearRemove`, `linearUses` |
| `packages/events-daemon/src/operations/tenants.ts` | `eventsTenantAdopt`, `tenantUses` |
| `apps/desktop/src-tauri/src/tenants.rs` | `TenantWord`, `ProfilePath` |
| `apps/desktop/src-tauri/src/profile_file.rs` | the file dialog, the drop window, `dropped_profile_path` |
| `apps/desktop/src/tenants.ts` | the reads and types of `workspaces list` |
| `apps/desktop/src/screens/tenant/` | `TenantProvider`, `Switcher`, `AllWorkspaces`, `WorkspacePage`, `AdoptSheet`, `AddWorkspace`, `ProfilePage`, `AiAccounts`, `TakeOutSheet`, `LinearPage`, `FolderOffer`, `CreateProjectSheet`, `MoveProjectSheet`, `CopyWorkflow` |

---

## Phase 1: See it

**`src-tauri`:** yes. **Migration:** none. **Event service:** not turned off and on (`events-daemon` isn't rebuilt).
**Rollback:** the backup above; code back leaves the new config keys ignored and kept.
**Boards to review before Tasks 1.5 and 1.6:** `Workspace`, `WorkspacePersonal`, `Accounts`, `WorkspaceAddAccount`. A One
workspace is on the owner's open list (handover).

### Task 1.1: Tenant readers (WS17, WS18)

**Files:** Create `packages/core/src/tenants.ts`, `packages/core/test/tenants.test.ts`. Modify `packages/core/src/config.ts`
(`tenants?: unknown` and `aiAccounts?: unknown` on `ConfigBody`, beside `taking`; `tenant?: unknown` on `InboxConfig` and
`AccountConfig`, or passing either to `tenantOfEntry` fails TypeScript's weak-type check), `packages/core/src/index.ts`.

**Interfaces:** Produces:
```ts
export const TENANT_PERSONAL = 'personal';
export interface TenantJobs { judging?: string; describe?: string; analyse?: string }
export interface TenantRecord { word: string; label: string; createdAt: string | null; implied: boolean; jobs: TenantJobs }
export function readTenants(config: Config): ReadonlyMap<string, TenantRecord>; // always holds personal; never throws
export function tenantOfEntry(name: string, entry: { tenant?: unknown }): string; // stamp, else name's word, else personal
export function tenantOfAccountId(config: Config, accountId: string): string | null; // null: no such account
export function tenantOfAccounts(config: Config, accountIds: readonly string[]): string | null; // null: none, unknown or mixed
export function accountsOfTenant(config: Config, word: string): readonly { name: string; id: string; platform: string }[];
export function withTenantRecord<C extends Config>(config: C, word: string, fields: { label: string; createdAt: string }): C;
export function tenantStampMismatches(config: Config): readonly { name: string; stamp: string; word: string }[]; // also a stamp it cannot read
export function tenantProblems(config: Config): readonly string[]; // for doctor: each value in `tenants` read as allowing less
```
`personal` reads as `Personal` until a record says otherwise, as the boards draw it. `withTenantRecord` is a write, not a
reader: it keeps what a record holds, its `createdAt` first, and refuses with `CONFIG` to put its value over one it cannot
read, which may be a later release's. A label is neutralised, flattened and cut as it is read, because a profile can write
one and previews name it.

- [ ] **Step 1: Write the failing tests**
```ts
'personal always exists': assert.ok(readTenants(emptyConfig()).has('personal'));
'a word in use with no record is implied, labelled with the word';
  const acme = readTenants(withInbox('northwind/gmail')).get('northwind'); assert.deepEqual([acme.implied, acme.label], [true, 'northwind']);
'an unreadable tenants value reads as implied records only';
  assert.deepEqual([...readTenants({ ...withInbox('acme/gmail'), tenants: 'x' }).keys()].sort(), ['acme', 'personal']);
'a malformed jobs value reads as no jobs': assert.deepEqual(readTenants({ ...c, tenants: { acme: { jobs: 7 } } }).get('acme').jobs, {});
'a stamp wins over the name': assert.equal(tenantOfEntry('acme/gmail', { tenant: 'northwind' }), 'northwind');
'a stamp that is no word falls back to the name': assert.equal(tenantOfEntry('acme/gmail', { tenant: 'NOT A WORD' }), 'acme');
'a plain version-1 name is personal': assert.equal(tenantOfEntry('acme-tech', {}), 'personal');
'accounts of two workspaces have none': assert.equal(tenantOfAccounts(c, [acmeId, northwindId]), null);
'an unknown account makes none': assert.equal(tenantOfAccounts(c, [acmeId, 'ibx_NOPE']), null);
'no accounts make none': assert.equal(tenantOfAccounts(c, []), null);
'a word Windows reserves makes no record': assert.equal(readTenants({ ...c, tenants: { con: {} } }).has('con'), false);
'an older release keeps the keys through a write': // parse, write, parse: tenants, aiAccounts and each stamp survive
```
- [ ] **Step 2:** `run core test/tenants.test.ts`: fails, no module.
- [ ] **Step 3: Implement** each function above, with `parseOrganisation` and `parseName` from `name-grammar.ts`. No import of a value from `config.ts`.
- [ ] **Step 4:** the same command passes.
- [ ] **Step 5: Classify the account sweep (§5.3, §17).** `git grep -nE 'Object\.(values|entries)\([^)]*\.(inboxes|accounts)' -- packages apps`, with `account_id` as the control. Class each hit as a by-id lookup, a list, or a view. The count has to balance, and any hit that reaches past a workspace gets a task's test. Put the table in the commit body. (It counts more than the design's 100: the frozen `released-0.13.0` bundles alone are 72, so class those and the tests apart.)
- [ ] **Step 6: Commit** `feat(core): tenants, read from the config and the name, failing closed`

### Task 1.2: The stamp holds (WS3, WS17)

**Files:** Modify `packages/core/src/names.ts`, `packages/core/src/operations/names-migrate.ts`,
`packages/core/src/operations/maintenance.ts`, `packages/core/src/config.ts` (`onlyKeysRenamed`, or `ConfigStore.migrateNames`
refuses the stamp as a change beyond names), `packages/gmail/src/mcp/server.ts` and `packages/gmail/src/cli/program.ts` (the
rename's description), `docs/reference/`. Test `packages/core/test/names.test.ts`, `packages/core/test/tenants-doctor.test.ts`,
`packages/gmail/test/account-parity.test.ts`. Three existing tests rename across a word and move to one word:
`packages/core/test/label-operation.test.ts` and two in `packages/gmail/test/names.test.ts`.

**Interfaces:** Consumes `tenantOfEntry`, `tenantStampMismatches`.

- [ ] **Step 1: Write the failing tests**
```ts
'a rename within a word works': renameEntry(c, 'inbox', 'acme/gmail', 'acme/gmail-main');
'a rename across a word is refused': assert.throws(() => renameEntry(c, 'inbox', 'acme/gmail', 'northwind/gmail'), { code: 'USAGE' });
'a stamped plain name may not take another word': // stamp acme, plain name acme-tech -> northwind/gmail refused
'names migrate stamps again, and its preview says so': // effects holds `stamps acme/gmail in the workspace acme`
'doctor reports a stamp its name disagrees with': // { tenant: 'northwind' } on acme/gmail -> a check naming acme/gmail
'doctor says an unreadable tenants value': // tenants: 7 -> a warning, and the report still returns
```
- [ ] **Step 2:** `run core test/names.test.ts`, then `test/tenants-doctor.test.ts`: fail.
- [ ] **Step 3: Implement.** `renameEntry` throws `CommsError('USAGE', 'a mailbox or account stays in its workspace', { hint })` when `tenantOfEntry(from, row)` differs from the word of `to` and `to` has a word; the hint says to disconnect and connect again. Gmail's `inbox rename` (`packages/gmail/src/operations/inboxes.ts`) gets this through `renameEntry`, and no other package calls it. `applyNamesMigration` writes `tenant` on each renamed row, and `onlyKeysRenamed` lets through that one field, only as the word of the row's new name.
- [ ] **Step 4:** the commands pass. Remove the refusal, watch the test fail, restore it.
- [ ] **Step 5: Commit** `feat(core): an account stays in its workspace through a rename`

### Task 1.3: Adoption's first half (WS30 steps 1, 2)

**Files:** Create `packages/core/src/operations/tenants.ts`, `packages/core/src/person-only.ts`,
`packages/core/test/tenants-operations.test.ts`. Modify `packages/core/src/tenants.ts` (`tenantLabelOf`, `unstampedAccounts`,
`withTenantStamps`), `packages/core/src/operations/search.ts` (`refuseSearchToAgents` calls `refusePersonOnly`).

**Interfaces:** Produces:
```ts
export interface TenantAdoptResultV1 {
  dryRun: boolean;
  records: readonly { word: string; label: string; isNew: boolean }[];
  stamps: readonly { name: string; word: string }[];
  disagreements: readonly { name: string; stamp: string; word: string }[]; // left as they are; doctor reports them
  next: Handoff | null; // agent-events workspace adopt, from Phase 3 on
}
export function tenantAdopt(core: Core, request: { dryRun: boolean }, options: { env: NodeJS.ProcessEnv; surface: ChangeSurface }): Promise<TenantAdoptResultV1>;
```

- [ ] **Step 1: Write the failing tests**
```ts
'dry run writes nothing': // file bytes identical before and after; records and stamps listed
'a record per word, labelled from the profile, else the word': // organisations.acme.label 'Acme' -> label 'Acme'; northwind -> 'northwind'
'a plain name goes to personal';
'run twice changes nothing the second time': // second write leaves bytes equal; stamps []
'it never restamps an account whose stamp disagrees': // lists it, leaves it; doctor reports it
'refused in an MCP server process and an agent shell': // AGENTCOMMS_MCP_SERVER set -> APPROVAL_REQUIRED, reason MCP_SERVER_PROCESS
'an empty config makes only personal';
'it is audited once': // core.audit holds tenant.adopt
```
- [ ] **Step 2:** `run core test/tenants-operations.test.ts`: fails.
- [ ] **Step 3: Implement** `tenantAdopt` as one `core.config.update`, with `refuseSearchToAgents`'s two checks moved to a shared `refusePersonOnly(env, what, hint, agentHint?)` in `core/person-only.ts`, outside `operations/` so the parity check doesn't stand it in. Search's two hints differ, so the second is optional. A dry run goes through the same pure plan, so it refuses a `tenants` value it cannot read as a run does. A run with nothing to do writes nothing and audits nothing.
- [ ] **Step 4:** passes.
- [ ] **Step 5: Commit** `feat(core): workspace adopt, the words and the stamps`

### Task 1.4: The core surface (WS16, §12)

**Files:** Modify `packages/core/src/operations/tenants.ts`, `packages/core/src/cli.ts` (usage table, `case 'workspace'`, `case 'workspaces'`, `--label`, `takesAppApproval` unchanged), `packages/core/src/mcp/server.ts` (tools, `buildInstructions`), `capabilities.json`, `docs/reference/`, `packages/core/test/core-server.test.ts` (its pinned tool lists), `packages/core/test/fixtures/wording-0.6.0.json` (the greeting), and create `packages/core/test/tenants-surfaces.test.ts`.

The greeting had 8 bytes to spare under the 2,048 its test holds, so naming the tools means trimming its other words, and the
wording fixture is rewritten with `AGENTCOMMS_WRITE_WORDING=1`: the greeting is in no approval digest. The tool takes only
`word`, so a `label` is refused by the strict arguments; `tenantAdd` also refuses one from `surface: 'mcp'`, and from an
agent's shell or an MCP server's child through `refusePersonOnly`.

**Interfaces:** Produces `tenantsList(core): Promise<TenantViewV1[]>`, `tenantShow(core, word)`, `tenantAdd(core, { word, label? }, options)`, `tenantRemove(core, word, options): Promise<{ word, removed: true }>`, `tenantLabel(core, { word, label }, options)`, where
```ts
export interface TenantViewV1 { word: string; label: string; implied: boolean; hasProfile: boolean;
  accounts: readonly { name: string; id: string; platform: string }[]; jobs: TenantJobs }
```

| Row id | `cli` | `mcp` | Status | `operation` | `reason` says |
|---|---|---|---|---|---|
| `core.tenants.list` | `workspaces list` | `comms_tenants_list` | both | `tenantsList` | |
| `core.tenant.show` | `workspace show` | `comms_tenant_show` | both | `tenantShow` | |
| `core.tenant.add` | `workspace add` | `comms_tenant_add` | both | `tenantAdd` | |
| `core.tenant.remove` | `workspace remove` | `comms_tenant_remove` | both | `tenantRemove` | |
| `core.tenant.adopt` | `workspace adopt` | null | exception | (`tenantAdopt`) | moving a whole install over is the person's |
| `core.tenant.label` | `workspace label` | null | exception | (`tenantLabel`) | a label names a workspace in previews, so an agent changing one misleads the person (0.35.0's M1) |

- [ ] **Step 1: Write the failing tests**
```ts
'workspace add makes an empty workspace': // tenantAdd({ word: 'acme' }) -> listed, hasProfile false, accounts []
'over MCP a label is its word': // comms_tenant_add with label 'x' -> refused, USAGE: an agent gives no label
'a bad word is refused': // 'NOT A WORD', 'con' -> USAGE, organisationProblem's words
'personal cannot be removed': // tenantRemove('personal') -> USAGE
'a workspace with an account or a profile cannot be removed': // USAGE, names counts only
'workspace show of an implied word answers': // implied true
'an MCP refusal names nothing from another workspace';
```
- [ ] **Step 2:** `run core test/tenants-operations.test.ts`, `test/tenants-surfaces.test.ts`: fail. Once the commands and tools exist, `pnpm verify:parity --strict` fails naming the missing rows.
- [ ] **Step 3: Implement** the operations, CLI words (`workspaces list`, `workspace show|add|remove|adopt|label`, `--dry-run` on adopt) and tools, with `readsLocal` on the reads and an instructions line naming them.
- [ ] **Step 4:** `pnpm sync:reference`, the tests pass, `pnpm verify:parity --strict` passes.
- [ ] **Step 5: Commit** `feat(core): workspaces at the terminal and in a chat`

### Task 1.5: Rust rows and the app's filter (§12's "One filter")

**Files:** Create `apps/desktop/src-tauri/src/tenants.rs`, `apps/desktop/src/tenants.ts`, `apps/desktop/src/screens/tenant/TenantProvider.tsx`, `Switcher.tsx`, `apps/desktop/src/test/tenant-filter.test.tsx`. Modify `allowlist.rs` (`Call::TenantsList {}`, `TenantShow { word }`, `TenantAdd { word, label }`, `TenantRemove { word }`, `TenantAdopt { dry_run }`, `TenantLabel { word, label }`, version gate `TENANTS_VERSION`), `apps/desktop/grammar.json` and `grammar.rs`/`src/grammar.ts` (`tenantWord`, the name's first half with `reserved`), `apps/desktop/src/ipc.ts`, `gates.ts` (`tenants: '0.37.0'`), `Shell.tsx`, `copy.ts`.

**Interfaces:** Produces:
```ts
export type TenantView = { kind: 'all' } | { kind: 'one'; word: string };
export function useTenantView(): { view: TenantView; choose(view: TenantView): void; tenants: readonly TenantViewV1[];
  showsAccount(accountId: string | null): boolean };
```

- [ ] **Step 1: Write the failing tests**
```ts
// tenant-filter.test.tsx
'a row of this workspace shows': expect(showsAccount(acmeId)).toBe(true);
'a row of another does not': expect(showsAccount(northwindId)).toBe(false);
'a row naming no account shows only in All': expect(showsAccount(null)).toBe(false); // and true in All
'a chosen workspace that has gone falls back to All': // kept word no longer listed -> view kind 'all'
'an older CLI shows no switcher': // supports(installed, 'tenants') false -> Switcher renders nothing
```
```rust
// allowlist.rs
tenant_word_refuses_a_reserved_word: TenantWord::try_from("con") is Err; "acme" is Ok
tenants_list_builds_its_words: ["workspaces", "list"]
tenant_adopt_dry_run_builds_its_words: ["workspace", "adopt", "--dry-run"]
```
- [ ] **Step 2:** `run desktop src/test/tenant-filter.test.tsx`, `run rust tenant_`: fail.
- [ ] **Step 3: Implement.** The choice is kept in `localStorage` key `agent-comms.tenant-view`, as `RAIL_KEY` is. `Shell.tsx` wraps its children in `TenantProvider` and puts `Switcher` first in the sidebar. `gates.ts` carries a comment: npm already holds a 0.37.0 without this, so the gate takes the release's number when the version is bumped.
- [ ] **Step 4:** pass, including `src/test/gates.test.tsx`.
- [ ] **Step 5: Commit** `feat(desktop): the switcher, and one filter that only filters`

### Task 1.6: The workspace pages, Accounts grouped, first-open adoption

**Files:** Create `apps/desktop/src/screens/tenant/AllWorkspaces.tsx`, `WorkspacePage.tsx`, `AdoptSheet.tsx`, `apps/desktop/src/test/tenant-pages.test.tsx`. Modify `copy.ts` (`SECTION_GROUPS`: a first group with Workspace and Accounts; Tools for agents stays under Agents), `screens/Accounts.tsx` (grouped by workspace, as `Accounts.dc.html`), the screens that list rows (`Overview`, `Queue`, `Approvals`, `Messages`, `People`, `Workflows`, `Deliveries`, `Activity`: each filters through `showsAccount`), `people-names.tsx` (asks only the current workspace's Slack, All asks all), `src/test/sidebar-groups.test.tsx`, `src/test/accounts.test.tsx`.

**Interfaces:** Consumes `useTenantView`, `Call::TenantAdopt`.

- [ ] **Step 1: Write the failing tests**
```ts
'the sidebar names Workspace and Accounts first, and Tools for agents under Agents';
'the workspace page is read-only in this phase': // no Add, no Remove control; shows accounts and jobs "Nothing available"
'All workspaces rolls each up and acts on nothing': // no enabled action; Add an account asks which workspace first
'Accounts groups by workspace': // acme's rows under acme
'Search and Messages pass the workspace ids as RowFilter.accounts': // call carries accounts: [acmeId]
'People filter by handle in view only': // call unchanged; rows filtered
'the app offers adoption once, on first open, with its dry-run as the preview': // tenantAdopt dry run first; Adopt runs it; not offered once stamps are []
```
- [ ] **Step 2:** `run desktop src/test/tenant-pages.test.tsx`: fails.
- [ ] **Step 3: Implement** to the boards, with the page help behind the info button.
- [ ] **Step 4:** pass, with `sidebar-groups` and `accounts` updated.
- [ ] **Step 5: Docs.** `CHANGELOG.md` under `## Unreleased`, `docs/getting-started.md`, and `skills/comms-onboarding`, `gmail-setup`, `slack-setup`: an account's first word is its workspace. `pnpm sync:skills`.
- [ ] **Step 6: Commit** `feat(desktop): workspaces you can see, and accounts under them`

**Phase check**, then **what the owner tries:**
1. In Terminal, run the adopt command the lead gives, with `--dry-run`. It lists your workspaces and which account goes where, and changes nothing.
2. Open the app. It offers the same list. Say yes.
3. Pick acme at the top of the sidebar. Accounts, Messages and the Queue show only acme. Pick All workspaces, and each workspace rolls up with nothing to press.
4. Try to rename `acme/gmail` to `northwind/gmail`. It says no, and tells you to disconnect and connect again.

---

## Phase 2: Profiles

**`src-tauri`:** yes, with a new Rust-only crate (`tauri-plugin-dialog`). **Migration:** none. **Event service:** not turned
off and on. **Rollback:** the backup above, including `<config>/profiles/`.
**Boards to review before Task 2.6:** `WorkspaceAdd`, `WorkspaceAddPreview`, `WorkspaceAddConnect`, `WorkspaceProfile`,
`WorkspaceNewerFile`.

### Task 2.1: Draw the file-gone state

**Files:** Modify `docs/prototypes/2026-11-06-workspaces/WorkspaceProfile.dc.html`.

- [ ] **Step 1: Draw** a fourth "How it stands" card: "The file isn't there any more. Agent Comms keeps its own copy, so nothing stops." with Choose file… beside it, and change "All three are drawn here" to four. Made-up names only.
- [ ] **Step 2: Check it opens:** `python3 -m http.server --bind 127.0.0.1 8937` in that folder, stopped by its own pid afterwards.
- [ ] **Step 3: Commit** `docs(prototype): a profile whose file has gone`. The lead shows it to the owner. Task 2.6 waits for their word.

### Task 2.2: `org check` (§11)

**Files:** Modify `packages/core/src/operations/organisations.ts`, `packages/core/src/mcp/server.ts`, `packages/core/src/cli.ts`, `capabilities.json`, `docs/reference/`. Test `packages/core/test/org-operations.test.ts`, `org-surfaces.test.ts`.

**Interfaces:** Produces:
```ts
export interface OrgCheckV1 { organisation: string; state: 'up-to-date' | 'file-changed' | 'file-gone';
  before: readonly string[]; after: readonly string[]; drift: readonly OrganisationDrift[]; kept: { sha256: string } | null }
export function orgCheck(core: Core, organisation: string, platform: NodeJS.Platform): Promise<OrgCheckV1>;
```
Row: `core.org.check`, `org check`, `comms_org_check`, both, `orgCheck`, `argv: ["parity"]`, `args: { organisation: "parity" }`.

- [ ] **Step 1: Write the failing tests**
```ts
'the same bytes are up-to-date': assert.equal((await orgCheck(core, 'acme', 'darwin')).state, 'up-to-date');
'changed bytes say file-changed, with effect lines before and after': // after holds the new client's line
'no file says file-gone': // state 'file-gone'
'drift is reported beside any state': // a removed client row -> drift.length 1
'no secret in any field': assert.ok(!JSON.stringify(result).includes(FAKE_SECRET));
'it writes nothing': // config bytes equal
```
- [ ] **Step 2:** `run core test/org-operations.test.ts`: fails.
- [ ] **Step 3: Implement** with `readProfileFile` and `previewLines`, never `applyProfile`.
- [ ] **Step 4:** pass; `pnpm sync:reference`; parity passes.
- [ ] **Step 5: Commit** `feat(core): org check says whether a profile's file still matches`

### Task 2.3: The private copy (WS37)

**Files:** Create `packages/core/src/profile-copy.ts`, `packages/core/test/profile-copy.test.ts`. Modify `operations/organisations.ts` (`profileChange`, `applyProfile`, `orgRemoveChange`, `viewOf`), `config.ts` (`kept: z.looseObject({ sha256 })`, optional, on `organisationRecordSchema`).

**Interfaces:** Produces:
```ts
export function keptProfilePath(configDir: string, word: string): string; // <config>/profiles/<word>.json
export function writeKeptProfile(configDir: string, word: string, file: ProfileFile): Promise<{ sha256: string }>;
export function readKeptProfile(configDir: string, word: string, record: OrganisationRecord,
  readSecret: (ref: string) => Promise<string | null>): Promise<ProfileFile>; // path: record.source.path; sha256: record.sha256
export function removeKeptProfile(configDir: string, word: string): Promise<void>;
```

- [ ] **Step 1: Write the failing tests**
```ts
'the copy holds no secret': assert.ok(!(await readFile(keptProfilePath(dir, 'acme'), 'utf8')).includes(FAKE_SECRET));
'folder 0700, files 0600': // stat modes, POSIX only
'companions go with it': // <word>.updates.json and <word>.agent-app.json when the original has them
'org add writes it in the locked step, with one effect line': // effects holds 'keeps a private copy, without its secret, in'
'source and sha256 stay the original': // record.source.path and sha256 unchanged; record.kept.sha256 is the copy's
'update with the file gone repairs from the copy': // delete original, drift a client row, orgUpdateChange -> repaired, no approval
'a copy edited by hand is refused': // change a byte -> BAD_DATA, hint: add the file again
'a store that lost the secret says add the file again': // readSecret -> null
'a profile added before this release gets its copy on update, same bytes': // no kept -> update -> kept present, changed true
'a changed file is approved and replaces the copy';
'--source gives a new file and replaces the copy';
'org remove takes the copy, as an effect line';
'older release: the record still parses and its path is read': // schema of a record with kept passes the 0.13.0 fixture reader
```
- [ ] **Step 2:** `run core test/profile-copy.test.ts`: fails.
- [ ] **Step 3: Implement.** The copy is the profile's JSON with `gmail.clientSecret` deleted, canonical, written by `writeFileAtomic` inside `withCredentialsLock`. `profileChange` reads through a new `readProfileOrKept`: only when `sourceGiven` is false and `readProfileFile` says `NOT_FOUND` does it read the copy. A missing `kept` counts in `plan.repairs`, so `writesNothing` is false.
- [ ] **Step 4:** pass, and `org-operations`, `org-surfaces`, `organisations` still pass.
- [ ] **Step 5: Commit** `feat(core): a profile keeps a private copy, without its secret`

### Task 2.4: A profile joins its word, and `suggests` (WS2, WS31, §11)

**Files:** Modify `operations/organisations.ts` (`withPlan`), `organisations.ts` (`KNOWN_EXTENSIONS`). Test `packages/core/test/organisation-extensions.test.ts`, `tenants-operations.test.ts`.

**Interfaces:** Registry entry `suggests`: `ignorable: true`, schema `z.strictObject({ linear: z.array(z.strictObject({ urlKey: z.string().regex(/^[a-z0-9-]{1,48}$/), label: z.string(), teams: z.array(z.string()) })) })`. Added or changed `loosens`, removed `tightens`. `recorded`/`apply` keep it on the record's `suggests`.

- [ ] **Step 1: Write the failing tests**
```ts
'org add creates the workspace, labelled from the profile': // tenants.acme.label 'Acme'
'org add attaches to a workspace of that word': // createdAt unchanged
'org remove leaves the workspace': // readTenants still has it, implied false
'a suggestion is a loosening, shown first';
'a removed suggestion tightens';
for (const key of ['lin_api_x', 'ghp_x', 'github_pat_x', 'ntn_x', 'sk-x', 'xoxb-x'])
  `a string that looks like a key refuses the profile: ${key}`; // BAD_DATA
'a suggestion connects nothing': // no linear_connections call, no key asked; config has no connection
'strings are neutralised and flattened': // control characters and newlines gone in describe()
'a release that does not know it skips it': // an empty registry -> notApplied, other fields mean the same
```
- [ ] **Step 2:** `run core test/organisation-extensions.test.ts`: fails.
- [ ] **Step 3: Implement.** State the X2 review item in the commit body: without it every other field means the same and this Mac is no looser.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(core): a profile joins its workspace, and can suggest a Linear workspace`

### Task 2.5: Rust rows for profiles (§11)

**Files:** Modify `apps/desktop/src-tauri/src/tenants.rs` (`ProfilePath`), `allowlist.rs` (`Call::OrgList {}`, `OrgShow`, `OrgCheck`, `OrgAdd { file, for_other_addresses, app_approval }`, `OrgUpdate { organisation, source, app_approval }`, `OrgRemove { organisation, app_approval }`), `packages/core/src/cli.ts` (`takesAppApproval`: `case 'org'`: `add`, `update`, `remove`), `apps/desktop/src/ipc.ts`.

- [ ] **Step 1: Write the failing tests**
```rust
profile_path_takes_spaces_brackets_and_accents: ProfilePath::try_from("/example/Downloads/acme profile (1) é.json") is Ok
profile_path_refuses_a_relative_or_dotted_path: "x.json", "/a/../b.json", "/a//b.json" are Err
org_add_builds_its_words: ["org", "add", "<path>"], path one word, and --app-approval only when given
```
```ts
// packages/core/test/org-surfaces.test.ts
'org add takes --app-approval, approved in the app';
```
- [ ] **Step 2:** `run rust profile_path`, `run rust org_`: fail.
- [ ] **Step 3: Implement** `ProfilePath` as `grammar::plain` and `rule_editor::whole_folder`.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(desktop): profile calls in the allow-list, by path and never by contents`

### Task 2.6: The file dialog, the drop window and the screens (WS37, §11)

**Files:** Create `apps/desktop/src-tauri/src/profile_file.rs`, `apps/desktop/public/profile-drop.html`, `apps/desktop/src/screens/tenant/AddWorkspace.tsx`, `ProfilePage.tsx`, `apps/desktop/src/test/profile-screens.test.tsx`. Modify `src-tauri/Cargo.toml` (`tauri-plugin-dialog`), `build.rs` and `commands.rs` (`COMMANDS`, the count in their comments), `capabilities/default.json` (`allow-pick-profile-file`, `allow-open-profile-drop`; still `windows: ["main"]`, still no plugin), `lib.rs`, `src/test/window-drop.test.ts`.

**Interfaces:** Commands `pick_profile_file() -> Option<String>`, `open_profile_drop()`. Event `profile-file-dropped` `{ path }`, emitted to `MAIN`. `dropped_profile_path(paths: &[PathBuf]) -> Option<String>`: exactly one path, valid as a `ProfilePath`.

- [ ] **Step 1: Write the failing tests**
```rust
dropped_profile_path_takes_one_path: one -> Some; none or two -> None; a relative path -> None
the_drop_window_grants_no_capability: default.json's windows is exactly ["main"]
```
```ts
// window-drop.test.ts
'only the drop window listens': // profile_file.rs is the one exception; the main window still disables the handler
// profile-screens.test.tsx
'the page never holds a profile's contents': // no File or FileReader in screens/tenant; only a path string reaches ipc
'a drop on the page does nothing': // no onDrop in AddWorkspace
'step 2 is org add's preview, with the fingerprint as the first 12 digits': // 7f3a 91c2 e04d
'step 3 is a checklist kept on the workspace';
'the page shows each state: up-to-date, file-changed, drift, file-gone';
'file-gone says the board's words': // "The file isn't there any more. Agent Comms keeps its own copy, so nothing stops."
'it checks on open, on Check now, and at most hourly while open': // fake timers; nothing while closed
'a profile of another word, from a hand-made workspace, is refused and offered as new';
'remove says acme stays, and D8's refusal reads First: disconnect them';
'no Tools list, no GitHub, no Notion': // WS7, Q4
```
- [ ] **Step 2:** `run rust dropped_profile`, `run desktop src/test/profile-screens.test.tsx`, `src/test/window-drop.test.ts`: fail.
- [ ] **Step 3: Implement.** The drop window is 420 by 240, `on_navigation(is_app_origin)`, `on_new_window` deny, `on_download` false, its drag-drop handler on. `on_window_event` takes `DragDropEvent::Drop`, keeps the path, emits and closes. `build_main` is untouched. The dialog runs from Rust with a `.json` filter.
- [ ] **Step 4:** pass. Note in the commit body that only a live try proves a drop (§19).
- [ ] **Step 5: Docs.** `CHANGELOG.md`, `docs/getting-started.md`, `docs/upgrading.md` (0.20 and older refuse `suggests`, X8), `skills/comms-onboarding`, `gmail-setup`, `slack-setup`, then `pnpm sync:skills` and `pnpm verify:skills`.
- [ ] **Step 6: Commit** `feat(desktop): add a workspace from a file, picked or dropped, and its profile page`

**Phase check**, then **what the owner tries:**
1. Add workspace. Choose a profile from Downloads. See what it brings and approve it.
2. Delete the original from Downloads. Open the workspace's profile page. It says the file isn't there any more, and nothing stops.
3. Repair still works from the copy.
4. Add another by dragging it onto the small window. It should behave the same.
5. Drag a step in the workflow designer. It still drops.

---

## Phase 3: AI accounts

**`src-tauri`:** yes. **Migration:** none. **Event service:** off and on. **Rollback:** the backup above; code back leaves
`aiAccounts` ignored and kept.
**From this phase, an install with no `aiAccounts` has every judge, Analyse and Describe it refused until the person
enables one.** Task 3.8 offers the ticks at once. Approval doesn't refuse yet: that lands with the wall in Phase 5.
**Boards to review before Task 3.9:** `AiAccounts`, `WorkspaceTakeOut`, `Workspace`, `WorkspacePersonal`.

### Task 3.1: The B3 lockstep goes green first

**Files:** Modify whichever of `packages/events-daemon/test/b3-capability-contract.test.ts`, `capability-audit.test.ts` or `operations/b3-contract.ts` lacks the `workflowDescribeForget` mapping.

- [ ] **Step 1:** `run events-daemon test/b3-capability-contract.test.ts`, `test/b3-mutation-runner.test.ts`: both fail on `workflowDescribeForget`, as the handover lists.
- [ ] **Step 2: Add the mapping.** This phase adds wires, and a lockstep already red can't show a new drift.
- [ ] **Step 3:** both pass.
- [ ] **Step 4: Commit** `test(events): the B3 lockstep knows workflowDescribeForget`

### Task 3.2: `assertAiAccount` and the config (WS4, WS8, WS10, WS27)

**Files:** Create `packages/core/src/ai-accounts.ts`, `packages/core/test/ai-accounts.test.ts`. Modify `core/config.ts` (`classifyChange` calls `classifyAiAccountsChange`), `core/index.ts`.

**Interfaces:** Produces:
```ts
export const AI_ACCOUNTS: readonly { id: string; kind: 'subscription' | 'key' | 'local'; hidden?: true }[];
// claude, codex: subscription; typesafe, openrouter, vercel, openai, anthropic: key; ollama: local; laya: local, hidden
export function readAiAccounts(config: Config): ReadonlyMap<string, { in: 'all' | readonly string[] }>;
export function aiAccountEnabledIn(config: Config, account: string, tenant: string): boolean;
export function assertAiAccount(config: Config, input: { tenant: string | null; account: string }): void;
export function classifyAiAccountsChange(before: Config, after: Config): Loosening[]; // paths aiAccounts.<id>
export function withAiAccount<C extends Config>(config: C, account: string, value: { in: 'all' | readonly string[] } | null): C;
```

- [ ] **Step 1: Write the failing tests**
```ts
'a new account is enabled nowhere': assert.equal(aiAccountEnabledIn(c, 'openrouter', 'acme'), false);
'all covers a workspace added later': // { in: 'all' } -> true for 'northwind' before and after its record exists
'only the ones ticked': // { in: ['acme'] } -> acme true, northwind false
'unreadable reads as nowhere': for (const bad of ['all', 7, { in: 7 }, { in: ['NOT A WORD'] }]) // false, no throw
'an unknown account id is never enabled': // aiAccounts.nope { in: 'all' } -> assert throws
'a null tenant is refused': assert.throws(() => assertAiAccount(c, { tenant: null, account: 'claude' }), reason('AI_ACCOUNT_NOT_ENABLED'));
'the refusal names no workspace': // message and details hold no word
'enabling is a loosening': // [] -> ['acme']; ['acme'] -> 'all'; absent -> anything: config.update without consent -> LOOSENING_REFUSED
'taking out is not': // 'all' -> ['acme'], ['acme'] -> [] pass with no consent
```
- [ ] **Step 2:** `run core test/ai-accounts.test.ts`: fails.
- [ ] **Step 3: Implement.** Refuse with `CommsError('APPROVAL_VOID', 'that AI account is not enabled in this workspace', { details: { reason: 'AI_ACCOUNT_NOT_ENABLED', kind: 'ai-account' } })`.
- [ ] **Step 4:** pass. Drop the `classifyChange` call, watch `enabling is a loosening` fail, restore it.
- [ ] **Step 5: Commit** `feat(core): AI accounts are enabled per workspace, and enabling is a loosening`

### Task 3.3: `aiAccountOf` (WS27)

**Files:** Create `packages/events-daemon/src/domain/ai-accounts.ts`, `packages/events-daemon/test/ai-accounts-domain.test.ts`. Modify `apps/desktop/src-tauri/src/allowlist.rs` tests.

**Interfaces:** Produces:
```ts
export type AiAccountSource =
  | { readonly judge: CanonicalJudgeDocument } | { readonly session: SessionProvider }
  | { readonly generate: 'openrouter' | 'anthropic' } | { readonly describe: DescribeProvider } | { readonly analyse: AnalyseProvider };
export function aiAccountOf(source: AiAccountSource): string;
export function aiAccountsUsedBy(rule: CanonicalFullRuleDocument): readonly { account: string; via: 'judge' | 'session' | 'generate'; step: string | null }[];
```

- [ ] **Step 1: Write the failing tests**
```ts
'each route's judge maps to its provider, for both hosted kinds': for (const route of JUDGE_ROUTES) assert.equal(aiAccountOf({ judge: judgeOn(route) }), route.provider);
'a local-endpoint judge is ollama'; 'a Laya judge is laya';
'claude-cli is claude': assert.equal(aiAccountOf({ describe: 'claude-cli' }), 'claude');
'every account a mapping can give is in AI_ACCOUNTS';
'used by: the gate judge, flow judges, route judges, session targets, find and start steps, generate parts';
```
```rust
ai_accounts_cover_every_key_provider_but_linear: KeyProvider::ALL less Linear, each named in the fixture of AI_ACCOUNTS
```
- [ ] **Step 2:** `run events-daemon test/ai-accounts-domain.test.ts`: fails.
- [ ] **Step 3: Implement** with `flowJudgeDocuments` and exhaustive switches ending in `never`.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(events): one mapping from a job to its AI account`

### Task 3.4: The three places that ask a judge (WS20.3, §5.2)

**Files:** Create `packages/events-daemon/src/runtime/ai-keys.ts`, `packages/events-daemon/test/ai-account-judges.test.ts`. Modify `runtime/judge-coordinator.ts`, `runtime/workflow/judge-call.ts`, `runtime/judge-test.ts`, `runtime/evaluate.ts`, `runtime/owner.ts`.

**Interfaces:** Produces `assertJudgeAccount(config: Pick<ConfigStore, 'load'>, input: { accountId: string | null; judge: CanonicalJudgeDocument }): Promise<void>`. Consumes `assertAiAccount`, `aiAccountOf`, `tenantOfAccountId`. Each of the three takes a required `judgeAccount` option. Tests injecting a stand-in pass one explicitly.

- [ ] **Step 1: Write the failing tests**
```ts
for (const judge of [hosted, local, laya]) {
  `${judge.kind}: the coordinator refuses, with nothing reserved`: // { kind: 'closed', reason: 'ai-account-not-enabled', reservationId: null }; 0 reservation rows; 0 transport calls
  `${judge.kind}: a flow's judge step fails closed`: // { kind: 'failed', code: 'AI_ACCOUNT_NOT_ENABLED' }
  `${judge.kind}: judge test refuses`: // { kind: 'refused', code: 'AI_ACCOUNT_NOT_ENABLED' }
}
'enabled in the run's workspace, it asks': // transport called once
'enabled only in another workspace, it refuses': // run's account in northwind, { in: ['acme'] }
'judge test takes its authority rule's workspace': // activeRuleAuthority's rule, and testPending's
'a test case with real judges is refused, through the no-op fence': // case-run with input.judge from flowJudge
'workflow test-retained is refused': // same; engine.ts's fence is a no-op
```
- [ ] **Step 2:** `run events-daemon test/ai-account-judges.test.ts`: fails.
- [ ] **Step 3: Implement.** The gate comes after `buildJudgeInput` and before the Laya and hosted branches, so a local judge and a Laya judge meet it with no key in play.
- [ ] **Step 4:** pass, with `judge-*` suites still passing. Remove the gate from `judge-call.ts`, watch the local case fail, restore it.
- [ ] **Step 5: Commit** `feat(events): a judge is asked only where its AI account is enabled`

### Task 3.5: `AiKeys`, the only readers (WS20.4, §5.2, §5.3)

**Files:** Modify `runtime/ai-keys.ts`, `runtime/owner.ts`, `runtime/b3-secret-control.ts`, `runtime/rule-analyse.ts`, `runtime/workflow-describe.ts`, `runtime/context-generate.ts`, `runtime/session-dispatcher.ts`. Test `packages/events-daemon/test/ai-keys.test.ts`, `ai-keys-guard.test.ts`.

**Interfaces:** Produces:
```ts
export class AiKeys {
  constructor(input: { secrets: Pick<EventSecretStore, 'readLiveGenerations'>; cipher: EventRecordCipher; config: Pick<ConfigStore, 'load'>; database: DatabaseSync });
  provider(input: { tenant: string | null; account: EventSecretProvider }): Promise<string | null>;
  judge(input: { tenant: string | null; judge: { judgeId: string; version: number; document: CanonicalJudgeDocument } }): Promise<HostedJudgeCredential | null>;
  copyForJudgeSetup(input: { provider: EventSecretProvider }): Promise<{ generation: number; secretDigest: string; material: string } | null>;
}
```

- [ ] **Step 1: Write the failing tests**
```ts
'provider refuses an account not enabled, before reading': // no readLiveGenerations call
'judge refuses likewise'; 'an enabled account gets its key';
// ai-keys-guard.test.ts: a syntax-tree scan of packages/events-daemon/src
'only AiKeys passes provider-key or judge-key to readLiveGenerations': // ai-keys.ts; the Linear readers until Task 4.7; object-secret-readiness.ts, named: its purpose is a variable, and it keeps nothing it reads
'the sweep balances': // 14 `.readLiveGenerations(` calls + 1 definition: 10 key readers, 4 discards, each classified by file
'the guard fires': // a fixture with a second reader fails it
'a generate part with its account not enabled says not-enabled, and the record stays readable': // GENERATE_FAILURES holds 'not-enabled'
```
- [ ] **Step 2:** `run events-daemon test/ai-keys.test.ts`, `test/ai-keys-guard.test.ts`: fail.
- [ ] **Step 3: Move** `owner.ts`'s three `keyFor` closures and four `hostedApiKeyFor` closures to `AiKeys`, once each, and `syncJudgeKeyFromProvider` to `copyForJudgeSetup`. `keyFor` gains `{ tenant }`. `generate` takes the tenant from the delivery's account.
- [ ] **Step 4:** pass, with `git grep -nF '.readLiveGenerations(' -- packages/events-daemon/src` recorded in the commit body, the discards named, and `account_id` as the control.
- [ ] **Step 5: Commit** `feat(events): one reader for an AI key, asked with a workspace`

### Task 3.6: `ai` at the terminal and in a chat (WS9, WS11, WS12, §12)

**Files:** Create `packages/events-daemon/src/operations/ai-accounts.ts`. Modify `cli/program.ts`, `mcp/server.ts`, `runtime/owner.ts`, the wire files, `capabilities.json`. Test `packages/events-daemon/test/ai-accounts-operations.test.ts`.

**Interfaces:** Wires `ai-accounts-list`, `ai-accounts-uses`.

| Row id | `cli` | `mcp` | Status | `operation` | `reason` says |
|---|---|---|---|---|---|
| `events-daemon.ai.list` | `ai list` | `events_ai_accounts_list` | both | `aiAccountsList` | |
| `events-daemon.ai.enable` | `ai enable` | null | exception | `aiEnable` | WS11: only the person, or under `chat` an agent could claim its approval |
| `events-daemon.ai.disable` | `ai disable` | null | exception | `aiDisable` | it tightens, but stops workflows, so it is the person's (0.35.0's M1) |
| `events-daemon.ai.uses` | `ai uses` | null | exception | `aiUses` | it names workflows, for the person's confirmation |

```ts
export interface AiAccountV1 { id: string; kind: 'subscription' | 'key' | 'local'; hasCredential: boolean | null; in: 'all' | readonly string[] }
// hasCredential: a key's slot presence; null for a subscription or ollama unless the person's CLI asked (`--check`)
```

- [ ] **Step 1: Write the failing tests**
```ts
'ai list over MCP says id, kind, has a key and where enabled, and never runs a program': // hasCredential null for claude; no child process; no local-model probe
'ai enable with no key or sign-in is refused': // WS9, reason NO_CREDENTIAL
'ai enable --all and --workspace write the config, with its one consent path': // aiAccounts.openrouter
'ai enable is refused in an MCP process, an agent shell and an unattested origin';
'the app's tick is attested and audited, as judge setup is': // audit surface 'app', approvedBy 'desktop-app'
'ai disable tightens at once';
'ai uses names the active workflows in that workspace': // reads aiAccountsUsedBy over active versions
'removing a key clears its enablement': // provider key remove -> aiAccounts.openrouter gone; a key added later starts enabled nowhere (WS8)
'the sign-in check reads only the exit status': // fake claude and codex on PATH; `claude auth status --json` loggedIn, `codex login status` exit code; nothing printed
'the first config.update in this package is in operations only': // a scan: 0 in src/runtime, src/domain, src/store; control: config.load > 0
```
- [ ] **Step 2:** `run events-daemon test/ai-accounts-operations.test.ts`: fails.
- [ ] **Step 3: Implement** with `personSetupOrigin('enable an AI account', { where: 'AI accounts', terminal: 'output', unattested: { words } })`, and `config.update(..., { consent: { kind: 'loosening-consent', paths: [`aiAccounts.${id}`] } })` after it passes. The event service runs no program (W §10.3): the CLI asks, in the person's process.
- [ ] **Step 4:** pass; `pnpm sync:reference`; parity passes.
- [ ] **Step 5: Commit** `feat(events): enable an AI account, as the person`

### Task 3.7: Jobs, Analyse and Describe it held to a workspace (WS13, WS28, §5.2)

**Files:** Modify `packages/core/src/operations/tenants.ts` (`tenantJobs`), `core/cli.ts`, `core/gateway/describe.ts`, `core/gateway/serve.ts`, `ed/operations/workflow-describe.ts`, `ed/domain/describe-agent.ts`, `ed/runtime/workflow-describe.ts`, `ed/runtime/rule-analyse.ts`, `ed/cli/program.ts` (`--tenant`; `judge routes` gains `aiAccount`), `capabilities.json`. Test `packages/core/test/gateway-describe.test.ts`, `tenants-operations.test.ts`, `packages/events-daemon/test/workflow-describe.test.ts`, `rule-analyse.test.ts`.

**Interfaces:** Row: `core.tenant.jobs`, `workspace jobs`, null, exception, `tenantJobs`, reason: WS28, a job says where a person's fields go. Produces `describeAccounts(config, names, tenant)`; `agentcomms mcp --describe --accounts <a,…> --tenant <word>`; `agent-events workflow describe --tenant <word>`.

- [ ] **Step 1: Write the failing tests**
```ts
'a job takes only what is enabled there': // tenantJobs acme describe claude, not enabled -> USAGE
'taking out a job's account leaves it Nothing available': // read gives jobs.describe undefined-as-nothing
'changing Judging changes no approved workflow': // only a default for new drafts: digests equal
'Analyse takes the job first, and refuses another not enabled': // model.reason 'AI_ACCOUNT_NOT_ENABLED', ran false
'Describe with a key takes the job first';
'Describe with claude asks assertAiAccount before starting it': // fake claude not spawned
'with no --tenant it uses the one workspace of its accounts, else USAGE': // an older app keeps working
'the gateway leaves an account of another workspace': // left holds it, why: 'in another workspace'
'an account argument of another workspace is refused before its part': // slack_read northwind/slack
'lists answer with this workspace only': // slack_workspaces_list, gmail_inboxes_list, events_rules_list, events_sources_list, comms_orgs_list
'the names a key draft may use are this workspace's': // WorkflowDescribeService accounts
```
- [ ] **Step 2:** the four files: fail.
- [ ] **Step 3: Implement.** `DescribePolicy` gains the event-service and core lists, and `DESCRIBE_ACCOUNT_ARGUMENTS` is unchanged. Task 5.9 adds `events_targets_list`, once targets have a workspace.
- [ ] **Step 4:** pass; `pnpm sync:reference`.
- [ ] **Step 5: Commit** `feat: Analyse and Describe it work inside one workspace`

### Task 3.8: Adoption's AI step, the second half begins (WS30 step 5)

**Files:** Create `packages/events-daemon/src/runtime/tenant-control.ts`, `operations/tenants.ts`. Modify `cli/program.ts`, `runtime/owner.ts`, wire files, `core/operations/tenants.ts` (`next`), `capabilities.json`. Test `packages/events-daemon/test/tenant-adopt.test.ts`.

**Interfaces:** Row: `events-daemon.tenant.adopt`, `workspace adopt`, null, exception, `eventsTenantAdopt`, reason: moving a whole install over is the person's; it writes this Mac's AI accounts and the event service's tables. Wire `tenant-adopt-plan`.
```ts
export interface EventsTenantAdoptResultV1 { dryRun: boolean; aiAccounts: readonly { id: string; in: readonly string[] }[]; offers: readonly string[] }
export function eventsTenantAdopt(request: { dryRun: boolean }, options: Options & { origin: PersonSetupOrigin }): Promise<EventsTenantAdoptResultV1>;
```

- [ ] **Step 1: Write the failing tests**
```ts
'each account with a key or sign-in is enabled in the workspaces whose active workflows use it';
'Describe it and Analyse leave no record, so the preview offers their ticks': // offers ['claude', 'anthropic']
'jobs fill from what is enabled';
'--dry-run writes nothing': // config bytes equal
'it never narrows what the person already enabled': // second run leaves 'all'
'with the event service off it says so, and writes nothing': // TRANSIENT, config bytes equal
'after a refused second half, core's half stands and running again finishes': // Review Focus 3
'core's half prints this command, located': // result.next is a Handoff; none when no events CLI is registered
'refused in an MCP process and an agent shell';
```
- [ ] **Step 2:** `run events-daemon test/tenant-adopt.test.ts`: fails.
- [ ] **Step 3: Implement.** The CLI asks the plan over the wire, then writes the config with the consent paths it lists.
- [ ] **Step 4:** pass; parity passes.
- [ ] **Step 5: Commit** `feat(events): adoption enables AI accounts where workflows use them`

### Task 3.9: The screens

**Files:** Create `apps/desktop/src/screens/tenant/AiAccounts.tsx`, `TakeOutSheet.tsx`, `apps/desktop/src/test/ai-accounts-screen.test.tsx`. Modify `allowlist.rs` (`Call::EventsAiList`, `EventsAiEnable { account, tenants }`, `EventsAiDisable`, `EventsAiUses`, `TenantJobs`, `EventsTenantAdopt { dry_run }`; `EventsWorkflowDescribe` and `EventsRuleAnalyse` gain `tenant`), `ipc.ts`, `copy.ts` (This Mac gains AI accounts), `screens/Settings.tsx` (AI providers moves), `WorkspacePage.tsx` (jobs), `screens/Judges.tsx`, `AdoptSheet.tsx`, `screens/workflows/Describe.tsx`, `NewWorkflow.tsx` (asks which workspace in All), `CHANGELOG.md`, `docs/`, skills.

- [ ] **Step 1: Write the failing tests**
```ts
'Available in reads All workspaces, also covering ones added later, or Only these': // WS10's words
'no key or sign-in: Set it up first, and no tick': // WS9
'a tick runs ai enable, and the app's attestation is its approval': // no approval card
'taking out lists the workflows that stop, then applies at once': // ai uses, then ai disable; WS12
'Remove key lists the same first';
'a job offers only what is enabled, and Nothing available where none';
'J10's dialog says a route's account isn't enabled, as it says no key';
'Laya is hidden'; 'adoption's second half runs after the first, and shows both';
```
```rust
tenant_jobs_takes_closed_words: judging a route id; describe, analyse a closed provider word
```
- [ ] **Step 2:** `run desktop src/test/ai-accounts-screen.test.tsx`, `run rust tenant_jobs`: fail.
- [ ] **Step 3: Implement** to the boards.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(desktop): AI accounts, what each workspace may use and what stops`

**Phase check**, then **what the owner tries:**
1. Open AI accounts. Add your OpenRouter key, and enable it in acme only.
2. Make a workflow in acme with a judge on OpenRouter, and turn it on. Run the `judge test` command the lead gives. It answers.
3. Take OpenRouter out of acme. The sheet lists that workflow as stopping. Confirm.
4. Run `judge test` again. It's refused, saying the AI account isn't enabled here.
5. Enable it again. The workflow is back with nothing else to do.
6. In acme, Describe it uses the job you chose, and looks only in acme's accounts.

---

## Phase 4: Linear

**`src-tauri`:** yes. **Migration:** 39. **Event service:** off and on. **Rollback:** the full backup above, before anything.
Migration 39 has no way back, and restoring loses what was written since. Task 4.7 waits for the owner's word, because the
old slot is what an older release reads.
**Boards to review before Task 4.6:** `LinearConnections`, `LinearRefused`, `WorkflowIssueNone`, `WorkflowIssueOne`,
`WorkflowIssueStep`.

### Task 4.1: Migration 39 (WS25, §13)

**Files:** Modify `packages/events-daemon/src/store/migrations.ts`, `store/event-secrets.ts` (`EventSecretOwnerKind` gains `linear-connection`, `EventSecretPurpose` gains `linear-key`, `assertPurpose`, the row reader). Test `packages/events-daemon/test/migration-39.test.ts`.

**Interfaces:** Version 39, name `linear-connections-v1`:
```sql
CREATE TABLE linear_connections (
  id TEXT PRIMARY KEY CHECK (length(id) = 20 AND substr(id, 1, 4) = 'lnc_'),
  tenant TEXT NOT NULL, name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  organization_id TEXT NOT NULL UNIQUE, organization_name TEXT NOT NULL, organization_url_key TEXT NOT NULL,
  teams TEXT NOT NULL CHECK (json_valid(teams)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE (tenant, name)) STRICT
```
and `event_secret_generations` rebuilt as `subscriberSlotTableStatements` rebuilds it, with `owner_kind = 'linear-connection' AND purpose = 'linear-key'` in its CHECK. `linear` stays in the provider values.

- [ ] **Step 1: Write the failing tests**
```ts
'a database at 38 comes through with every secret row as it was': // as migration-37-38-rows.test.ts: rows, indexes, current-generation index
'the same organization id twice is refused': // UNIQUE
'a linear-key row with another owner kind is refused': // CHECK
'the ledger records 39, and an older binary refuses it': // refuseNewerVersion
'no stored document digest moves': // activation-documents-v1.json
```
- [ ] **Step 2:** `run events-daemon test/migration-39.test.ts`: fails.
- [ ] **Step 3: Implement,** with a new statements function beside `subscriberSlotTableStatements`, and the same `meta` update.
- [ ] **Step 4:** pass, with `migrations.test.ts`, `migration-37-38-rows.test.ts`, `test/b3-writer-quiescer.test.ts` still passing.
- [ ] **Step 5: Commit** `feat(events): migration 39, Linear connections and their key slot`

### Task 4.2: Connections and their keys (WS5, WS25)

**Files:** Create `domain/linear-connections.ts`, `runtime/linear-connections.ts`. Modify `runtime/linear-integration.ts` (`WORKSPACE_QUERY` gains `organization { id name urlKey }`). Test `packages/events-daemon/test/linear-connections.test.ts`.

**Interfaces:** Produces:
```ts
export interface LinearConnectionV1 { id: string; tenant: string; name: string;
  organization: { id: string; name: string; urlKey: string }; teams: readonly { id: string; key: string; name: string }[]; createdAt: number; updatedAt: number }
export function linearConnectionOwner(id: string): EventSecretOwner; // kind 'linear-connection', version 1, digest of its identity
export class LinearConnections { check(key): Promise<{ organization; teams }>; add(input: { tenant; name; key; teamIds }): Promise<LinearConnectionV1>;
  replaceKey(id, key); setTeams(id, teamIds); remove(id); list(): readonly LinearConnectionV1[]; uses(id): readonly { ruleId: string }[] }
export function linearKey(deps, input: { tenant: string | null; connection: string }): Promise<{ generation: number; secretDigest: string; material: string } | null>; // the only reader of linear-key
```

- [ ] **Step 1: Write the failing tests**
```ts
'one workspace can hold several': // acme: example-north and example-labs
'connecting a Linear workspace again anywhere is refused, in the board's words';
  // "The Linear workspace example-north is already connected in acme. A Linear workspace belongs to one workspace."
'that refusal over a non-person origin names no workspace': // kind only
'a new key for the same organization replaces';
'a new key that sees another organization is refused': // reason LINEAR_KEY_OTHER_WORKSPACE, slot unchanged
'teams must be ones the key sees';
'removing a team and disconnecting apply at once';
'linearKey refuses a connection of another workspace': // null, 0 reads
'the guard: only linearKey passes linear-key to readLiveGenerations': // ai-keys-guard extended
```
- [ ] **Step 2:** `run events-daemon test/linear-connections.test.ts`: fails.
- [ ] **Step 3: Implement** on the fake Linear client the existing tests use. No test talks to Linear.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(events): Linear connections, one Linear workspace to one workspace`

### Task 4.3: What a target names (WS26)

**Files:** Modify `domain/linear-target.ts`, `domain/linear-change-target.ts`, `domain/flow.ts`, `runtime/linear-connections.ts` (`connectionForTarget`), `runtime/linear-integration.ts` (`assertActivation`), `runtime/linear-dispatcher.ts`, `runtime/linear-change-dispatcher.ts`. Test `packages/events-daemon/test/linear-target.test.ts`, `linear-change.test.ts`, `linear-dispatch.test.ts`, `linear-integration.test.ts`.

**Interfaces:** Both documents gain `readonly connection?: { readonly id: string; readonly organization: string }`. Produces `connectionForTarget(database, target, tenant): LinearConnectionV1 | null`.

- [ ] **Step 1: Write the failing tests**
```ts
'a target with no connection keeps its bytes and digest': // the v1 fixtures
'a new version's connection is in the digest': // two differing connections differ
'a stored target with no connection resolves by its team id': // acme's connection holding the team
'none holds it: stopped, with the reason': // delivery ends; reason LINEAR_NO_CONNECTION
'activation refuses a connection of another workspace';
'activation refuses a team outside teams';
'activation checks team and labels against that connection's key': // not the old slot
'a Linear change must use its create step's connection': // flow check, W15
'the dispatcher reads that connection's key, and a replaced key waits for its next try': // generation compare on the connection's owner
```
- [ ] **Step 2:** the four files: fail.
- [ ] **Step 3: Implement.** Left out of the canonical form when absent, as optional fields are. Until Task 4.7, with no connection on this Mac and an old slot present, activation keeps today's path.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(events): a Linear target names its connection`

### Task 4.4: The surface (§12)

**Files:** Create `operations/linear-connections.ts`. Modify `cli/program.ts`, `mcp/server.ts`, `operations/integrations.ts`, `operations/targets.ts`, wire files, `capabilities.json`. Test `packages/events-daemon/test/linear-owner.test.ts`.

**Interfaces:** Wires `linear-connections-list`, `linear-connection-check`, `-add`, `-key`, `-teams`, `-remove`, `-uses`. `target-add` gains optional `tenant`, used here only to choose a connection and not yet stored (Task 5.5 stores it).

| Row id | `cli` | `mcp` | Status | `operation` | `reason` says |
|---|---|---|---|---|---|
| `events-daemon.linear.list` | `linear list` | `events_linear_connections_list` | both | `linearConnectionsList` | |
| `events-daemon.linear.add` | `linear add` | null | exception | `linearAdd` | a key is the person's (`provider key set`'s rule) |
| `events-daemon.linear.key` | `linear key` | null | exception | `linearKeySet` | the same |
| `events-daemon.linear.teams` | `linear teams` | null | exception | `linearTeams` | what Linear shows the person, and what workflows may use |
| `events-daemon.linear.remove` | `linear remove` | null | exception | `linearRemove` | stops workflows, so it is the person's |
| `events-daemon.linear.uses` | `linear uses` | null | exception | `linearUses` | names workflows, for the person's confirmation |
| `events-daemon.integration.show-linear-connection` | `integration show` | null | exception | `integrationShow`, `argv: ["linear", "--connection", "lnc_parity"]`, `expect: { "connection": "lnc_parity" }` | what Linear shows the person |

`linear add --workspace <word> --check` reads the key, answers its organisation and teams, and stores nothing. Without `--check` it also takes `--name` and `--teams`.

- [ ] **Step 1: Write the failing tests**
```ts
'linear list over MCP gives id, name, workspace and Linear workspace's name, and no team or key';
'a key comes from hidden input or the app's stdin, never argv': // as provider key set
'each is refused in an MCP process and an agent shell';
'--check stores nothing': // 0 rows, 0 secrets
'target add writes the only connection in': // kind linear, one in acme, tenant acme
'with several, it refuses, asking which'; 'with none, it refuses, offering to connect one';
'integration show linear keeps its shape': // an older app
```
- [ ] **Step 2:** `run events-daemon test/linear-owner.test.ts`: fails.
- [ ] **Step 3: Implement** with `personSetupOrigin`, and `providerKeyInput` for the key.
- [ ] **Step 4:** pass; `pnpm sync:reference`; parity passes.
- [ ] **Step 5: Commit** `feat(events): Linear connections at the terminal`

### Task 4.5: Adoption's Linear step (WS30 step 6, §13)

**Files:** Modify `runtime/tenant-control.ts` (wire `tenant-adopt-apply`), `operations/tenants.ts`, `runtime/b3-secret-control.ts` (`provider key set linear` mirrors the only connection). Test `packages/events-daemon/test/tenant-adopt.test.ts`.

**Interfaces:** `eventsTenantAdopt` gains `linear: { tenant?: string }`: the person's choice when workflows don't say. The result gains `linear: { tenant: string; organization: string } | { needsChoice: true } | null`.

- [ ] **Step 1: Write the failing tests**
```ts
'the one key becomes one connection, in the workspace of the workflows that use it';
'with none using it, the person chooses': // needsChoice, nothing written until given
'the key is re-sealed, the slot still holds it': // same material under both owners, digests equal
'its teams are those active workflows name, listed in the preview, and none when none is named';
'run again changes nothing';
'until the old slot goes, provider key set linear replaces the only connection's key, and refuses with several';
```
- [ ] **Step 2:** `run events-daemon test/tenant-adopt.test.ts`: fails.
- [ ] **Step 3: Implement,** following `syncJudgeKeyFromProvider`, inside `withExclusive`.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(events): adoption turns the one Linear key into a connection`

### Task 4.6: The screens

**Files:** Create `apps/desktop/src/screens/tenant/LinearPage.tsx`, `apps/desktop/src/test/linear-page.test.tsx`. Modify `allowlist.rs` (`Call::EventsLinearList`, `EventsLinearCheck`, `EventsLinearAdd`, `EventsLinearKey`, `EventsLinearTeams`, `EventsLinearRemove`, `EventsLinearUses`; `IntegrationShow` gains `connection`), `provider_keys.rs` (the key on stdin), `ipc.ts`, `screens/workflows/StepSettings.tsx`, `components/Integrations.tsx` and `screens/Settings.tsx` (Linear moves out), `WorkspacePage.tsx`, `AddWorkspace.tsx` (a suggestion's row), `CHANGELOG.md`, `docs/`.

- [ ] **Step 1: Write the failing tests**
```ts
'None: the step offers Connect one here': // WorkflowIssueNone
'One: chosen, because it is the only one in acme': // WorkflowIssueOne
'Two: the person chooses': // WorkflowIssueStep; the choice is written to the target's connection
'Check key shows what it sees, and refusal offers Go to acme': // LinearRefused
'a key that sees another urlKey than suggested warns, and the person decides';
'a suggestion draws a row and connects nothing';
'removing a team or disconnecting lists what stops, then applies at once';
'Settings no longer shows Linear';
```
- [ ] **Step 2:** `run desktop src/test/linear-page.test.tsx`: fails.
- [ ] **Step 3: Implement** to the boards.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(desktop): Linear connections in each workspace`

### Task 4.7: The old slot goes (after the owner has tried Phase 4)

**Files:** Modify `domain/providers.ts`, `runtime/linear-integration.ts`, `runtime/b3-secret-control.ts`, `runtime/tenant-control.ts`, `packages/events-daemon/test/ai-keys-guard.test.ts`, `allowlist.rs` (`KeyProvider::Linear` goes), `apps/desktop/src/providers.ts`, `docs/upgrading.md`.

- [ ] **Step 1: Wait for the owner's word** that Phase 4 works. An older release sharing this database loses Linear from here, so say so first.
- [ ] **Step 2: Write the failing tests**
```ts
'linear is no provider': assert.equal(isEventSecretProvider('linear'), false);
'the slot's generation is retired by adoption, once a connection holds the key': // reconcileRetiredGenerations; 0 live rows
'a retired slot with no connection refuses nothing new': // no migration: the CHECK keeps naming linear, and nothing writes it
```
- [ ] **Step 3:** run them: they fail.
- [ ] **Step 4: Implement,** then `run rust key_provider`.
- [ ] **Step 5:** pass; `pnpm sync:reference`.
- [ ] **Step 6: Commit** `refactor(events): the one Linear slot goes`

**Phase check**, then **what the owner tries:**
1. Run adoption's second half. Your one Linear key becomes a connection in the workspace that uses it.
2. In acme, add a second connection with a key that sees another Linear workspace. Tick its teams.
3. Add a Linear connection in northwind with a key that sees the Linear workspace already in acme. It's refused, and says where it is.
4. In a workflow, Add an issue. With two connections you choose, with one it's chosen, with none it offers to connect one.
5. Say when it's right, and the old slot goes in a separate step.

---

## Phase 5: The wall

**`src-tauri`:** yes. **Migration:** 40. **Event service:** off and on, then adoption at once: a target with no workspace
stops its workflow until adoption places it. **Rollback:** the full backup above, before anything. Migration 40 has no way
back.
**Boards to review before Tasks 5.11 and 5.12:** `ProjectAdd`, `Projects`, `ProjectMove`, `WorkflowCopy`, `WorkflowRefused`,
`WorkflowLooseFolder`, `WorkflowLooseSheet`, and the `WorkflowFolder*` seven (`Taken`, `Holds`, `InCheckout`, `NotAllowed`,
`StreamList`, `System`, `TooBroad`), `AgentsReached`'s folder list, and Task 5.1's two.

### Task 5.1: Draw the two items left (§15)

**Files:** Modify `docs/prototypes/2026-11-06-workspaces/WorkflowRefused.dc.html`, `AgentsReached.dc.html`, `canvas.json` and `index.html` if a board is added. The rest of WS33 and WS38 is drawn: don't redraw it.

- [ ] **Step 1: Draw**, in the words those boards already use:
  1. A worktree step refused because its route can choose a folder project: why, in plain words, and the fix.
  2. A Claude Stream folder that holds several workspaces: it has no workspace of its own, so its row names none.
- [ ] **Step 2: Check they open** at `http://localhost:8937/`, then stop the server by its own pid.
- [ ] **Step 3: Commit** `docs(prototype): the two folder states left to draw`. The lead shows them to the owner. **The owner reviews a new screen before it is built:** Task 5.12 waits for their word, and work with no screen goes on.

### Task 5.2: Migration 40 (§13)

**Files:** Modify `store/migrations.ts`. Create `store/tenant-items.ts`, `packages/events-daemon/test/migration-40.test.ts`.

**Interfaces:** Version 40, name `projects-tenant-folder-v1`, `rebuildsParentTable: true`. `projects` gains `tenant TEXT NOT NULL DEFAULT 'personal'`, and `repo` becomes `TEXT CHECK (repo IS NULL OR repo GLOB 'github.com/?*/?*')`. `project_folders.kind` also takes `folder`. New:
```sql
CREATE TABLE tenant_items (kind TEXT NOT NULL CHECK (kind IN ('target', 'subscriber')), id TEXT NOT NULL,
  tenant TEXT NOT NULL, placed_at INTEGER NOT NULL, PRIMARY KEY (kind, id)) STRICT
```
Produces `tenantOfItem(database, kind, id): string | null`, `placeItem(database, kind, id, tenant, now): void`.

- [ ] **Step 1: Write the failing tests**
```ts
'a database at 39 comes through with every project and folder as it was': // tenant 'personal'; foreign keys hold; PRAGMA foreign_key_check empty
'a null repo is taken, and a bad one refused'; 'a folder kind is taken';
'a folder stays one project's': // PRIMARY KEY
'no stored document digest moves'; 'the writer inventory lists tenant-items': // test/b3-guard-coverage.test.ts
```
- [ ] **Step 2:** `run events-daemon test/migration-40.test.ts`: fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** pass, with `projects.test.ts`.
- [ ] **Step 5: Commit** `feat(events): migration 40, a project's workspace and folder projects`

### Task 5.3: `wallRefs` is total (WS20.1, §5.1)

**Files:** Create `packages/events/src/flow/wall-refs.ts`, `packages/events/test/wall-refs.test.ts`, `packages/events-daemon/src/domain/wall-refs.ts`, `packages/events-daemon/test/wall-refs.test.ts`. Modify `domain/activation-documents.ts` (export `RULE_DOCUMENT_KEYS`), `domain/ai-accounts.ts` (`aiAccountsUsedBy` becomes a filter of `wallRefs`), `packages/events/src/flow/index.ts`.

**Interfaces:** Produces:
```ts
export type WallRef =
  | { kind: 'trigger-accounts'; accountIds: readonly string[] }
  | { kind: 'target'; targetId: string; version: number; step: string | null }
  | { kind: 'subscriber'; subscriberId: string; version: number }
  | { kind: 'folder'; path: string; via: 'session-target' | 'place' | 'file'; step: string | null }
  | { kind: 'lane'; lane: string; step: string | null }
  | { kind: 'project'; projectId: string; folders: readonly string[]; step: string }
  | { kind: 'ai-account'; account: string; via: 'judge' | 'session' | 'generate'; step: string | null }
  | { kind: 'linear'; targetId: string; version: number; teamId: string; connection: string | null; step: string | null }
  | { kind: 'chain'; pattern: string };
// FlowWallRef, in the library: folder, lane, project, target by id and version, chain, `session` (a provider), `generate` (a provider), `judge` (its AgenticConditionV1).
// wallRefs maps the last three to `ai-account` with aiAccountOf.
export function flowWallRefs(flow: FlowDocumentV1): readonly FlowWallRef[]; // in the library
export function contextPartWallRefs(part: ContextPart): readonly FlowWallRef[]; // in the library
export function wallRefs(rule: CanonicalFullRuleDocument): readonly WallRef[]; // in the daemon
```

- [ ] **Step 1: Write the failing tests**
```ts
// every row of §5.1, one each
'trigger accounts'; 'webhook and SSE targets'; 'subscribers bound by SSE targets'; 'queue target's lane';
'find.folder and Place folder'; 'find.lane and Place lane'; 'file parts'; 'session, find and start providers';
'generate parts'; 'gate, flow and route judges'; 'Linear and Linear change'; 'route candidates and Place project';
'Place worktree and a worktree step resolve to their route's candidates'; 'flow.on.raised';
'Place thread, notify, condition, wait, split and a dry-run target give nothing';
// totality
'every RULE_DOCUMENT_KEYS key is classified': assert.deepEqual(Object.keys(WALL_KEYS).sort(), [...RULE_DOCUMENT_KEYS].sort());
'every step kind is classified': for (const kind of STEP_KINDS) assert.ok(kind in STEP_REFS);
'an unknown target kind, step kind, context part or Place throws': // as any, TypeError, four cases
'aiAccountsUsedBy agrees with wallRefs': // one derives from the other
```
- [ ] **Step 2:** `run events test/wall-refs.test.ts`, `run events-daemon test/wall-refs.test.ts`: fail.
- [ ] **Step 3: Implement** with switches that end in `never`.
- [ ] **Step 4:** pass. Then, for each of a target kind, a step kind, a context part and a `Place`, add a member locally, see `pnpm typecheck` fail on the `never`, and restore it. List the four in the commit body (§18). `pnpm verify:browser`.
- [ ] **Step 5: Commit** `feat(events): wallRefs, every outside reference a workflow makes`

### Task 5.4: Folder projects, and no broad folder (WS38)

**Files:** Modify `domain/projects.ts` (`ProjectDocument.repo: string | null`, `ProjectFolderV1.kind`, `canonicalProject`), `runtime/projects.ts` (`#checkFolders`), `operations/contracts/b3-control-v1.schema.json`, `operations/b3-contract.ts`. Test `packages/events-daemon/test/projects.test.ts`.

**Interfaces:** Produces in `runtime/projects.ts`:
```ts
export function broadFolderProblem(real: string, input: { home: string; systemFolders: readonly string[]; denied: readonly string[] }): 'home' | 'root' | 'system' | 'agent-comms' | null;
export const SYSTEM_FOLDERS: readonly string[]; // /System, /Library, /Applications, /bin, /sbin, /usr, /etc, /var, /private, /opt, /tmp, /Volumes: the folder itself, not what is inside
```
Refused with `FOLDER_TOO_BROAD`, and with `FOLDER_HOLDS_OTHER_WORKSPACE` for a folder that holds or sits inside one of another workspace.

- [ ] **Step 1: Write the failing tests**
```ts
'a folder project: repo null, every folder kind folder, no branch, no worktree root';
'canonicalProject refuses a mix': // repo null with a checkout; a repo with a folder kind
'a project with a repository is unchanged': // bytes of its document
'a folder keeps the placing rules': // not its own realpath, an Agent Comms folder, outside the roots
'a folder skips the git checks': // a plain folder with no .git passes; no git run
for (const bad of ['home', 'a folder that holds home', '/', 'a system folder', 'a symlink to home']) `${bad} is refused`;
'holding another workspace's project is refused, by real path, same reached by a symlink';
'sitting inside one is refused';
'nesting inside one workspace is allowed';
'each holds at add, update and move';
'both kinds of project are held to it';
```
- [ ] **Step 2:** `run events-daemon test/projects.test.ts`: fails.
- [ ] **Step 3: Implement.** `isTooWideRoot` covers home and root; add `SYSTEM_FOLDERS` beside it.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(events): a project can be any folder a session may work in`

### Task 5.5: Things in a workspace (WS19, WS24, §12)

**Files:** Modify `runtime/projects.ts` (`Projects.list`, `move`), `operations/projects.ts` (`projectMove`), `operations/targets.ts`, `operations/subscribers.ts`, `runtime/owner.ts` (`addTarget`), `runtime/b3-operator-control.ts` (`addSubscriber`), `cli/program.ts`, `mcp/server.ts`, wire files, `capabilities.json`. Test `packages/events-daemon/test/projects.test.ts`, `tenant-items.test.ts`.

**Interfaces:** `ProjectV1` gains `tenant`. `project add --workspace <word>`: the wire's args are `{ document, tenant }`, and `tenant` goes to `projects.tenant`. `target-add` and `addSubscriber` take `tenant` beside their document and store it through `placeItem`, so no digest moves. Row: `events-daemon.project.update-workspace`, `project update`, null, exception, `projectMove`, `argv: ["{\"projectId\":\"parity\"}", "--workspace", "parity"]`, `expect: { "tenant": "parity" }`, reason: as every project act, an agent never reads or moves one.

- [ ] **Step 1: Write the failing tests**
```ts
'project add writes its workspace; left out with several, refused';
'moving a project takes its worktrees and hints with it';
'moving is refused where the folder rule says': // WS38 at move
'moving is person-only': // caller, MCP process, agent shell
'target add stores the workspace; left out with several, refused': // USAGE
'left out with one workspace, it takes that one';
'a dry-run target needs no workspace': // the app's new workflow keeps working; a dry-run target touches nothing
'subscriber add likewise';
'a target's document digest is unchanged by its workspace';
'targets are not moved': // no such wire
```
- [ ] **Step 2:** `run events-daemon test/tenant-items.test.ts`: fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** pass; `pnpm sync:reference`; parity passes.
- [ ] **Step 5: Commit** `feat(events): projects, targets and subscribers belong to a workspace`

### Task 5.6: `assertWall` at approval (WS14, WS20.2, WS32, §17)

**Files:** Create `runtime/wall.ts`, `packages/events-daemon/test/wall.test.ts`. Modify `runtime/activations.ts` (`prepareRule` beside `#assertSessionTargets` and `#assertLinearTargets`; again at the claim's completion).

**Interfaces:** Produces:
```ts
export interface WallContext { database: DatabaseSync; config: Config; realFolder(path: string): Promise<string | null>; laneTenant(lane: string): string | null } // the workspace of the active target that carries it
export function assertWall(rule: CanonicalFullRuleDocument, context: WallContext): Promise<void>;
export function wallRefusal(kind: WallRef['kind'], step: string | null): CommsError; // APPROVAL_VOID, reason WALL_CROSSED, details { kind, step }
export function isWallStopped(error: unknown): boolean;
```

- [ ] **Step 1: Write the failing tests**
```ts
'accounts spanning two workspaces have none': // kind 'trigger-accounts'
'one per reference kind passes in, and fails out': // target, subscriber, lane, project, folder, file, ai-account, linear, chain: a table, each both ways
'a loose folder is refused': // kind 'folder'; nothing in any project
'a subfolder of a project's folder is in it';
'a symlink inside a checkout that leads out is refused': // realpath, §17
'a folder gone is refused, not thrown': // realFolder null
'a folder typed in another case is the same folder': // skipped on a case-sensitive volume; real paths compared
'a lane no active target carries is refused'; 'a lane another workspace's target carries is refused';
'a worktree step whose route can choose a folder project is refused, in plain words': // WS38
'acceptEdits stays refused outside a run-made worktree': // flow.ts, unchanged
'a thread place and a dry-run target pass';
'a refusal names only the kind and step': // no project, folder, lane or workspace in message or details
'it fires': // a reference with no check would pass: remove the project branch, see its row fail, restore
```
- [ ] **Step 2:** `run events-daemon test/wall.test.ts`: fails.
- [ ] **Step 3: Implement** with `realpath` and `isInside` on real paths, never `isInside` on words. If the case test fails with `node:fs/promises` `realpath`, compare by `realpath.native`.
- [ ] **Step 4:** pass, with `activation-*` suites given a fixture workspace.
- [ ] **Step 5: Commit** `feat(events): a workflow that crosses the wall is refused when it is approved`

### Task 5.7: The wall at use, and what stops means (WS20.2, WS22)

**Files:** Modify `runtime/disclosure-fence.ts`, `runtime/decisions.ts`, `domain/messages.ts`, `operations/contracts/b3-control-v1.schema.json`, `runtime/evaluate.ts`, `runtime/workflow/engine.ts`, `runtime/owner.ts` (`rules-list`), and in `runtime/`: `dispatcher.ts`, `webhook-dispatcher.ts`, `linear-dispatcher.ts`, `linear-change-dispatcher.ts`, `queue-dispatcher.ts`, `session-dispatcher.ts`, `sse-dispatcher.ts`, `wall.ts`, `apps/desktop/src/messages/read.ts`. Test `packages/events-daemon/test/wall-stop.test.ts`, `disclosure-fence-matrix.test.ts`.

**Interfaces:** Produces `endWallStoppedDelivery(database, deliveryId, now): void`. The fence calls `assertWall` in both branches unless `boundary === 'source'`. Decision outcome `wall-stopped`, content-free, as `not-chained` is, and needing no migration: `decisions.outcome` has no CHECK. `rules-list` rows gain `stopped: { kind, step } | null`, worked out and never stored (WS22).

| Caller | Today, on a `CommsError` | On `WALL_CROSSED` |
|---|---|---|
| `evaluate.ts` | returns `'pending'` | commits `wall-stopped`, drops the projection, `'terminal'` |
| `engine.ts` | `#cancelForAuthority(row, rule, reasonOf(error))` | the same, with code `WALL`, and undelivered events cancelled |
| Every dispatcher (dry-run, webhook, Linear and Linear change, queue, session, SSE) | releases the claim and retries | `endWallStoppedDelivery`, `{ state: 'terminal' }` |
| `scheduler.ts`, `source-worker.ts` (`source`) | any throw stops the whole account's scan | not applied at this boundary |
| `activations.ts`, enable-all (`recovery`) | throws | unchanged: refused |
| `queue.ts`, `sse-server.ts`, `stream-replay.ts` (`read`) | not shown | unchanged |
| `event-fence.ts`, `owner.ts`'s write fence and hold authorise | refused | unchanged |

- [ ] **Step 1: Write the failing tests**
```ts
'a message while stopped decides wall-stopped, content-free': // encrypted_record null; projection gone; no deliveries
'a run in flight ends at its next fence, code WALL': // state cancelled; events cancelled
for (const dispatcher of EVERY_DISPATCHER) `${dispatcher}: a claimed delivery ends cancelled, not retried, with no attempt sent`;
'another workflow on the same mailbox keeps deciding': // Review Focus 1: two rules, one account, one stopped
'the source boundary never throws the wall': // scan completes
'enable-all refuses a version that crosses';
'the fix brings it back with nothing renewed': // enable the account; next message matches; approval and digest unchanged
'nothing is retried': // no next_at set
'a stand-in fence does not meet the wall, and that is only ever a test': // scheduler's no-op is the materialiser's, and evaluation still holds
'the message story names wall-stopped': // messages.ts outcome, schema enum, app read
'workflows list says which is stopped, by kind and step, and nothing is stored': // no column, no digest
'a removed account still purges': // isRemovedAccountError unchanged, ordered first
```
- [ ] **Step 2:** `run events-daemon test/wall-stop.test.ts`: fails.
- [ ] **Step 3: Implement** each row, beside `isRemovedAccountError`.
- [ ] **Step 4:** pass, with the fence and dispatcher suites. Drop the evaluator's branch, watch the first test fail, restore it.
- [ ] **Step 5: Commit** `feat(events): a workflow past the wall stops, and comes back when its gap is fixed`

### Task 5.8: Raised events, chains, target test, test runs (§5.1, §5.2)

**Files:** Modify `runtime/events/event-fence.ts` (third authority), `runtime/events/chains.ts`, `runtime/b3-target-test-control.ts`, `runtime/workflow/case-run.ts`. Test `packages/events-daemon/test/wall-events.test.ts`.

- [ ] **Step 1: Write the failing tests**
```ts
'a raised event reaches only a subscriber in its workspace': // reason SUBSCRIBER_OTHER_WORKSPACE; delivery cancelled
'a subscriber with no workspace receives nothing';
'a chain naming a workflow of another workspace is refused at approval, and never starts';
'target test answers in the target's workspace': // a binding of another workspace is not live for it
'a test case's message account must be in the workflow's workspace': // buildCaseEvent: CaseError, plain words
```
- [ ] **Step 2:** `run events-daemon test/wall-events.test.ts`: fails.
- [ ] **Step 3: Implement.** W35's two authorities are unchanged, and this is the third.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(events): raised events, chains and tests stay inside the workspace`

### Task 5.9: The person's reads, and `workflow check` (WS20, WS33, §12)

**Files:** Create `packages/core/src/event-service-ask.ts`. Modify `runtime/projects.ts`, `operations/projects.ts`, `runtime/tenant-control.ts`, `operations/tenants.ts`, `runtime/workflow/flow-test.ts` (`checkRuleDocument` becomes async), `runtime/owner.ts`, `operations/rule-check.ts`, `cli/program.ts`, `core/operations/tenants.ts`, `core/gateway/describe.ts` (`events_targets_list`), wire files, `capabilities.json`. Test `packages/events-daemon/test/project-folder.test.ts`, `rule-check-wall.test.ts`, `packages/core/test/event-service-ask.test.ts`.

**Interfaces:** Produces:
```ts
export type ProjectFolderState =
  | { state: 'in-project'; projectId: string }
  | { state: 'other-workspace'; project: string; tenant: string }
  | { state: 'checkout'; repo: string | null } // create from this folder
  | { state: 'inside-checkout'; checkout: string; repo: string } // from this checkout, or just this folder
  | { state: 'plain' } // a folder project, with one line
  | { state: 'outside-roots'; relayRoots: boolean } // why, and how to allow it
  | { state: 'not-allowed'; why: 'not-whole' | 'home' | 'root' | 'system' | 'agent-comms' | 'holds-other-workspace' }; // no create
export function projectFolder(path: string, tenant: string, options: Options): Promise<ProjectFolderState>;
export function askEventServiceUses(core: Core, word: string): Promise<{ projects: number; targets: number; subscribers: number; linear: number; workflows: number } | 'no-service' | 'unreadable'>;
```
`TenantViewV1` gains `uses`, those counts or null, on `tenantShow` only.

| Row id | `cli` | `mcp` | Status | `operation` | `reason` says |
|---|---|---|---|---|---|
| `events-daemon.project.folder` | `project folder` | null | exception | `projectFolder` | an agent never reads the project list (taking T7) |
| `events-daemon.project.uses` | `project uses` | null | exception | `projectUses` | it names workflows, for the person's confirmation |
| `events-daemon.tenant.uses` | `workspace uses` | null | exception | `tenantUses` | counts core asks by its launcher; `comms_tenant_show` carries them to a chat |

- [ ] **Step 1: Write the failing tests**
```ts
// each row of WS33's table
'in a project of this workspace'; 'in or inside a project of another': // no create; project and workspace named to the person
'a GitHub checkout or worktree, in no project'; 'inside such a checkout';
'no git, an origin not on GitHub, or a config naming a program: plain';
'outside the folders a session may work in'; 'home, /, system, Agent Comms', holding another's: not-allowed';
'refused to an MCP process, an agent shell, and a caller': // project folder and project add
'workflow check tells a person the kind, the step and the fix': // origin given
'workflow check over MCP says kind and step only': // no folder, project or offer
'an agent's shell gets the MCP form': // agent marker set
'workspace remove asks the service, and refuses while anything belongs': // fake launcher in a temp home answers counts
'no events CLI here: nothing can belong, and it passes': 'no-service'
'it can't answer: refused, nothing removed': 'unreadable'
'comms_tenant_show carries counts and no names';
'Describe's target list is this workspace's';
```
- [ ] **Step 2:** the three files: fail.
- [ ] **Step 3: Implement.** The launcher is found as `gateway/serve.ts` finds it (`readPointer`, `launcherName(serverFacts('events').packageName)`), and run by `execFile`, bounded, never a shell.
- [ ] **Step 4:** pass; `pnpm sync:reference`; parity passes.
- [ ] **Step 5: Commit** `feat: the person's offer for a loose folder, and wall reasons in workflow check`

### Task 5.10: Adoption's last steps (WS15, WS21, WS30 steps 3, 4)

**Files:** Modify `runtime/tenant-control.ts`, `operations/tenants.ts`, `core/operations/tenants.ts`. Test `packages/events-daemon/test/tenant-adopt.test.ts`.

**Interfaces:** The result gains `placed: readonly { kind: 'project' | 'target' | 'subscriber'; id: string; tenant: string; how: 'word' | 'workflows' | 'unplaced' | 'disagreed' }[]` and `crossing: readonly { ruleId: string; kind: WallRef['kind']; step: string | null }[]`.

- [ ] **Step 1: Write the failing tests**
```ts
'a whole segment of the id, name or repo owner places it': // acme-site -> acme; northwind/reports -> northwind
'a partial word does not': // acmeish -> not acme
'no word: the workspace of the workflows that name it, if they agree';
'otherwise personal, listed Unplaced';
'word and workflows disagree: by the word, and listed';
'a workflow that crosses is listed by name with each crossing, and stops': // never moved
'with no workflow crossing the list is empty';
'run again places only what is new, and never moves what the person moved';
'the event service writes its tables, the CLI the config': // a scan: no config.update under runtime/
```
- [ ] **Step 2:** `run events-daemon test/tenant-adopt.test.ts`: fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(events): adoption places projects, targets and subscribers, and lists what crosses`

### Task 5.11: Copy a workflow as a draft (WS23)

**Files:** Create `packages/events/src/flow/copy-draft.ts`, `packages/events/test/copy-draft.test.ts`, `apps/desktop/src/screens/tenant/CopyWorkflow.tsx`, `apps/desktop/src/test/copy-workflow.test.tsx`. Modify `apps/desktop/src/workflows/flow.ts` (re-export), `screens/workflows/WorkflowEditor.tsx`, `WorkflowMenu.tsx`.

**Interfaces:** `draftCopyForTenant(document: JsonRecord, ruleId: string): JsonRecord`. The app keeps the target workspace beside the open draft and offers only its accounts.

- [ ] **Step 1: Write the failing tests**
```ts
'it keeps the steps and the words';
'it leaves out the trigger account and conversations': // source.accountIds []; options' conversations gone
'it leaves out the Linear connection, team and labels; candidates; lanes; targets';
'it carries no id from the first workspace': // no acc_, ibx_, lnc_, project id, lane, folder in JSON.stringify
'it carries no case': // cases are the first workspace's sealed content
'the event service stores nothing': // the app makes no call until Save
'Save needs an account of the target workspace';
'there is no workflow move, and no workflow copy command': // capabilities.json has neither
'the menu says Copy to another workspace…, and no Move';
```
- [ ] **Step 2:** `run events test/copy-draft.test.ts`, `run desktop src/test/copy-workflow.test.tsx`: fail.
- [ ] **Step 3: Implement.** Pure, no I/O, JSON in and out. `pnpm verify:browser`.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat: copy a workflow to another workspace, as an unsaved draft`

### Task 5.12: The screens (WS24, WS33, WS38)

**Files:** Create `apps/desktop/src/screens/tenant/FolderOffer.tsx`, `CreateProjectSheet.tsx`, `MoveProjectSheet.tsx`, `apps/desktop/src/test/folder-offer.test.tsx`. Modify `allowlist.rs` (`Call::EventsProjectFolder { path, tenant }`, `EventsProjectUses`, `EventsProjectMove`; `EventsProjectAdd`, `EventsTargetAdd`, `EventsSubscriberAdd` gain `tenant`), `profile_file.rs` (`pick_folder() -> Option<String>`, WS37's dialog in a folder mode), `build.rs`, `commands.rs`, `capabilities/default.json`, `ipc.ts`, `workflows/types.ts` (`repo: string | null`, `kind`), `screens/projects/AddProject.tsx`, `shared.tsx`, `screens/Projects.tsx`, `screens/workflows/Workflows.tsx` (the Stopped card), `StepSettings.tsx` (`RoutePart` keeps `folder` kinds; the folder place shows `FolderOffer`), `Approve.tsx`, `components/Integrations.tsx` (the folder list), `AdoptSheet.tsx`.

- [ ] **Step 1: Write the failing tests**
```ts
// one per WS33 state, at StepSettings and at Approve, from the one read
'in this workspace: nothing'; 'in another: its words, no create';
'a checkout: Create a project from this folder'; 'inside: from this checkout, with Just this folder beside it';
'plain: a folder project, with its one line'; 'not allowed: why, no create';
'outside, no relay roots: why, and Allow this folder, which adds it to the list';
'outside, relay roots: why, and no button: it has to be allowed in Claude Stream';
'Refused at approval draws each reason with its fix': // "Enable OpenRouter in acme", "Use TypeSafe instead", "Connect one here"
'a worktree step whose route can choose a folder project is refused in Task 5.1's words';
'a stopped workflow says what stopped it, with its fix, then Back on. It picks up the next message.';
'the folder list says In acme through a project; a root holding several names none': // §15, board E
'a project whose folder the list no longer holds says No longer allowed': // §15, not the boards' Not allowed yet
'the sheet: folder filled, name from the folder, workspace shown and fixed, profile and hints empty, the draft stays open';
'a folder with spaces and brackets passes whole': // Review Focus 2
'Add project offers A folder on this Mac, chosen or typed': // pick_folder from Rust; no plugin granted to the page
'Projects says A folder where it shows the repository';
'a route step's candidates keep folder kinds': // the line that filtered to checkouts
'Move lists the workflows that stop, and says Moving site stops the workflows in acme that use it': // no talk of accounts
'Projects filters by the project's own workspace';
'adoption shows Unplaced and anything that crosses';
```
```rust
project_folder_takes_a_path_with_spaces: EventsProjectFolder builds ["project", "folder", "<path>", "--workspace", "acme"]
project_document_takes_a_null_repo: ProjectDocument::try_from(json!({ "projectId": "site", "repo": null })) is Ok // it checks no repo today, so this pins it
```
- [ ] **Step 2:** `run desktop src/test/folder-offer.test.tsx`, `run rust project_`: fail.
- [ ] **Step 3: Implement** to the boards, only after the owner's word on Task 5.1.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Docs.** `CHANGELOG.md`, `docs/architecture.md`, `docs/troubleshooting.md`, `skills/agentcomms-events`: what stops and how it comes back, and that a session the person opens is not limited. `pnpm sync:skills`, `pnpm verify:skills`.
- [ ] **Step 6: Commit** `feat(desktop): make the project on the spot, from any folder, and move one`

**Phase check**, then **what the owner tries:**
1. Run adoption's second half. It places your projects and lists anything Unplaced. Say if any is in the wrong place, and move it.
2. Make a workflow in acme with a session step that names a lane of northwind. Approval refuses it, and says why.
3. Put a session step on a loose folder. The step offers Create a project from this folder, and so does Approve, with the draft still open behind it.
4. Choose a plain folder with no git. It becomes a project, and a session starts there, asking before it acts.
5. Try a folder that holds a project of northwind. It's refused, in plain words, with no create.
6. Copy a workflow to northwind. It opens as a draft with no account. The original keeps running.
7. Move a project to northwind. The sheet lists what stops first.
8. A session you opened yourself still reaches everything.

---

## Phase 6: Safeguards

**`src-tauri`:** no: the preview's line reaches the app through the Approvals calls it already has. **Migration:** none.
**Event service:** off and on. **Sessions:** start new ones, so they load the new Gmail, Slack and Resend servers.
**Rollback:** the backup above. Hand-off files are in `<state>/takes/handoffs/`, which older code passes over.
**Board to review before Task 6.7:** `SendPreflight`.

### Task 6.1: The workspace line (WS35)

**Files:** Modify `packages/events/src/context/index.ts` (`SessionPromptInput.workspace`, `buildSessionPrompt`), `packages/events-daemon/src/domain/lanes.ts` (`LanePointer.workspace`, `lanePointerText`), `runtime/lanes.ts`, `runtime/session-dispatcher.ts`, `runtime/workflow/flow-test.ts`, `runtime/queue.ts` (`events_lane_item` gains `workspace`), `operations/contracts/b3-control-v1.schema.json`. Test `packages/events/test/context.test.ts`, `packages/events-daemon/test/lane-domain.test.ts`, `lane-owner.test.ts`, `session-context.test.ts`.

**Interfaces:** `workspace: string`, required, checked against the organisation pattern; a value that fails it refuses the prompt.

- [ ] **Step 1: Write the failing tests**
```ts
'the prompt says it in the fixed frame': assert.ok(value.includes('This is about the workspace acme.'));
'it comes after the header and before any part': // index order
'a label never appears, only the word': // tenants.acme.label 'Acme Ltd' -> absent
'no sender word can reach it': // a value with a space or newline refuses
'the pointer says it': assert.match(lanePointerText({ ...pointer, workspace: 'acme' }), /workspace acme/);
'events_lane_item returns workspace beside the account';
'no approved digest moves': // activation-documents-v1.json
'a try's prompt shows it too': // flow-test
```
- [ ] **Step 2:** the files: fail.
- [ ] **Step 3: Implement,** with `tenantOfAccountId` at the dispatcher and lane. `pnpm verify:browser`.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(events): every hand-off says its workspace`

### Task 6.2: Hand-offs that last (WS36)

**Files:** Modify `packages/core/src/takes.ts`, `packages/events-daemon/src/runtime/take-offers.ts`, `runtime/queue.ts`. Test `packages/core/test/takes-handoffs.test.ts`, `packages/events-daemon/test/take-offers.test.ts`.

**Interfaces:** Produces on `TakeStore`:
```ts
export const TAKE_HANDOFF_MS: number; // 24 hours
recordHandOff(input: { message: TakeMessage; to: TakeWindow; at: number }): Promise<void>; // <takes>/handoffs/<accountId>/<sha>.json
endHandOff(ref: TakeMessageRef): Promise<void>;
workingOn(caller: TakeCaller): Promise<readonly { accountId: string; id: string; how: 'taken' | 'offered' | 'handed' }[]>;
```

- [ ] **Step 1: Write the failing tests**
```ts
'a hand-off is written with taking off': // required false: no offer, yes hand-off
'a lane delivery and a session target each write one';
'it refuses nobody': // another session's gate passes; state stays as it was
'it never writes taken': // record unchanged
'workingOn reads across accounts';
'a done or lapsed take does not count';
'it ends when the lane item is done or dismissed';
'it ends when the take is done or handed back';
'it ends after 24 hours': // fake clock
'an offer still lasts fifteen minutes': // TAKE_OFFER_MS unchanged
'a person or an unmatched shell holds none': // caller null, unmatched -> []
'the record listing ignores the folder': // recordsIn and list unchanged
'a failed write never fails or delays a delivery': // as offers
```
- [ ] **Step 2:** `run core test/takes-handoffs.test.ts`: fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat: a hand-off counts until the work is done`

### Task 6.3: `otherWorkspaceCheck` (WS36)

**Files:** Modify `packages/core/src/take-flow.ts`, `packages/core/src/index.ts`. Test `packages/core/test/other-workspace.test.ts`.

**Interfaces:** Produces:
```ts
export const OTHER_WORKSPACE_FLAG = 'other-workspace';
export interface OtherWorkspaceResult { crossing: boolean; line: string | null }
export function otherWorkspaceCheck(store: TakeStore, config: Config, input: {
  caller: TakeCaller; sendAccountId: string; answers: TakeMessageRef | null }): Promise<OtherWorkspaceResult>;
```

- [ ] **Step 1: Write the failing tests**
```ts
// each row of WS36's table
'holds nothing': assert.deepEqual(result, { crossing: false, line: null });
'only in the send's workspace'; // no crossing
'only in another': // 'This session is working on a message in acme. This would send from northwind/gmail, in northwind.'
'in several others': // '…on messages in acme and northwind.'
'in both, answering a message it took, from that account'; // no crossing
'in both, anything else': // crossing, naming both
'a person is no session': // caller null: no read at all
'an unmatched shell is none';
'the store can't be read': // Review Focus 4: crossing true; "Agent Comms couldn't read what this session is working on, so this send needs your yes."
'the line holds no label and no sender word';
```
- [ ] **Step 2:** `run core test/other-workspace.test.ts`: fails.
- [ ] **Step 3: Implement** with `workingOn` and `tenantOfAccountId`.
- [ ] **Step 4:** pass; `pnpm --filter @agentcomms/core build`.
- [ ] **Step 5: Commit** `feat(core): one check for a send from another workspace`

### Task 6.4: Gmail

**Files:** Modify `packages/gmail/src/operations/send.ts` (`send prepare`, `previewFor`, the claim beside `answeredAtClaim`). Test `packages/gmail/test/send-other-workspace.test.ts`, on the fake transport.

- [ ] **Step 1: Write the failing tests**
```ts
'a crossing adds the flag and raises to confirm, with riskEscalation off too';
'its line is first in the preview, before a security line';
'the flag and line are in the approval record';
'an agent cannot claim it under chat'; 'under never nothing sends';
'a matching send: not one byte of its preview changed': // snapshot equal to a run with no check
'a crossing that appeared since the prepare refuses at the claim': // APPROVAL_VOID, "prepare it again"; nothing sent
'a person at a terminal: nothing changes';
```
- [ ] **Step 2:** `run gmail test/send-other-workspace.test.ts`: fails.
- [ ] **Step 3: Implement.** Only `send.execute` sends.
- [ ] **Step 4:** pass, with `test/send-path.test.mjs` at the root.
- [ ] **Step 5: Commit** `feat(gmail): the preflight, before a send from another workspace`

### Task 6.5: Slack, and standing approvals

**Files:** Modify `packages/slack/src/operations/send.ts` (post, reaction), `amend.ts` (edit, delete), `ack.ts`, `packages/core/src/standing.ts` (`StandingRefusal` gains `other-workspace`, and its words). Test `packages/slack/test/other-workspace.test.ts`, with the injected `fetch`.

- [ ] **Step 1: Write the failing tests**
```ts
for (const act of ['post', 'reaction', 'edit', 'delete']) {
  `${act}: a crossing adds the flag, requiredPolicy confirm, and otherWorkspace beside taken`;
  `${act}: a matching one is unchanged byte for byte`;
  `${act}: a crossing since the prepare refuses at the claim`;
}
'a standing use is refused before the mint, with no count spent': // reason 'other-workspace'; mintStandingUse not reached; ledger unchanged
'the agent is told to stop and ask the person': // askInstead's words
```
- [ ] **Step 2:** `run slack test/other-workspace.test.ts`: fails.
- [ ] **Step 3: Implement.** In `ack`, ask after `requireSlackTake` and before the mint.
- [ ] **Step 4:** pass.
- [ ] **Step 5: Commit** `feat(slack): the preflight, and a standing approval doesn't cover it`

### Task 6.6: Resend

**Files:** Modify `packages/resend/src/operations/send.ts`. Test `packages/resend/test/other-workspace.test.ts`, on the loopback fake with fake keys.

- [ ] **Step 1: Write the failing tests**
```ts
'a crossing joins study.flags and raises to confirm, its line beside taken';
'a matching send is unchanged byte for byte';
'a crossing since the prepare refuses at the claim';
```
- [ ] **Step 2:** `run resend test/other-workspace.test.ts`: fails.
- [ ] **Step 3: Implement.** Only `executeSend` sends.
- [ ] **Step 4:** pass, with `test/send-path.test.mjs`.
- [ ] **Step 5: Commit** `feat(resend): the preflight, before a send from another workspace`

### Task 6.7: The app and docs

**Files:** Modify `apps/desktop/src/components/ApprovalCard.tsx`, `screens/accounts/AccountPage.tsx`, `components/TakingSettings.tsx`. Test `apps/desktop/src/test/send-preflight.test.tsx`. Docs: `CHANGELOG.md`, `docs/sending.md`, `skills/gmail-send`, `slack-posting`, `resend-sending`, `agentcomms-events`.

- [ ] **Step 1: Write the failing tests**
```ts
'the card leads with the line, and Approve in Terminal is its way on': // SendPreflight board, with no "Working on" row
'a matching send's card is unchanged';
'the account's page says in plain words what requiring a take gives': // a take first, so a reply can be checked; `required` stays off by default
```
- [ ] **Step 2:** `run desktop src/test/send-preflight.test.tsx`: fails.
- [ ] **Step 3: Implement** to the board. `pnpm sync:skills`.
- [ ] **Step 4:** pass, `pnpm verify:skills` passes.
- [ ] **Step 5: Commit** `feat(desktop): the preflight in Approvals, and what a take gives`

**Phase check**, then **what the owner tries:**
1. Start a new session. Have it take a message in acme.
2. Ask it to send something from `northwind/gmail`. The approval's first line says it's working on acme and this would send from northwind, and it needs your yes in Terminal.
3. Have it answer the acme message from acme. Nothing is different from today.
4. Have a workflow hand a message to a session. Its prompt says "This is about the workspace acme.", and for the next 24 hours the same check holds, unless the item is done first.
5. With a Slack standing approval in place, the same act is refused, and the agent stops and asks you.
6. If you want it for replies too, turn on "must take first" for an account. Nothing else needs it.
