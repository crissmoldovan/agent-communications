import { aiAccountEnabledIn, jobAccount, tenantJobsEnabled, withoutTenantInAiAccounts } from '../ai-accounts.ts';
import type { GatedChange } from '../change-flow.ts';
import type { ChangeRequest, ChangeSurface } from '../changes.ts';
import { type Config, hasNames } from '../config.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import {
  askEventServiceUses,
  askEventServiceWorkflowsOn,
  type EventServiceUsesV1,
  stopEventServiceWorkflow,
} from '../event-service-ask.ts';
import { type Handoff, isCommand } from '../handoffs.ts';
import { organisationProblem, parseName, parseOrganisation } from '../name-grammar.ts';
import { nameAvailable, renameEntry } from '../names.ts';
import { holdersOf, organisationsOf } from '../organisations.ts';
import { refusePersonOnly } from '../person-only.ts';
import {
  accountsOfTenant,
  isPlaced,
  labelClaimsAll,
  RESERVED_WORKSPACE_WORD,
  readTenants,
  TENANT_PERSONAL,
  type TenantJobs,
  tenantLabelOf,
  tenantOfEntry,
  tenantStampMismatches,
  unplacedAccountNames,
  unstampedAccounts,
  withTenantJob,
  withTenantRecord,
  withTenantStamps,
} from '../tenants.ts';

/**
 * Workspaces (design 2026-11-06-workspaces §10, §12): `agentcomms workspace …` and `comms_tenant*`, one operation each
 * way. A person reads *workspace*; code says tenant (WS16).
 *
 * Reading asks nobody. Adding an empty workspace and removing one nothing belongs to are neutral, as an empty workspace
 * reaches nothing: they apply at once, from either surface, and are audited. Adopting and naming are the person's, here
 * and in the app: a label names a workspace in previews, so an agent choosing one could mislead the person reading them
 * (the security review of 0.35.0, M1). A refusal gives counts and the word asked about, and nothing else of a workspace.
 */

/** One workspace, as both surfaces show it. A label is made safe to show. */
export interface TenantViewV1 {
  word: string;
  label: string;
  /** True when no record says it exists: a word in use, or `personal`. `workspace adopt` makes it real. */
  implied: boolean;
  hasProfile: boolean;
  /**
   * Its accounts. `unplaced` marks one nothing places — no stamp and no organisation word in its name — which every
   * check reads as `personal`'s by default, and which the person can move into a workspace (`tenantMoveChange`).
   */
  accounts: readonly { name: string; id: string; platform: string; unplaced?: true }[];
  jobs: TenantJobs;
  /**
   * What belongs to it on the event service's side, as counts: on `workspace show` only, and null when no event service is
   * here or it cannot say.
   */
  uses?: EventServiceUsesV1 | null;
}

export interface TenantRemoveResultV1 {
  word: string;
  removed: true;
}

/** What adoption does, or would do, in one write (WS30 steps 1, 2). Run again, it has nothing to add. */
export interface TenantAdoptResultV1 {
  dryRun: boolean;
  /** Every workspace: `isNew` for one this writes a record for, and its label, made safe to show. */
  records: readonly { word: string; label: string; isNew: boolean }[];
  /** Each account this stamps with its workspace. */
  stamps: readonly { name: string; word: string }[];
  /** Each account whose stamp disagrees with its name or can't be read. It is left as it is, and `doctor` reports it. */
  disagreements: readonly { name: string; stamp: string; word: string }[];
  /** What to run next: the event service's half (WS30), located, or null when there is no event service here. */
  next: Handoff | null;
}

export interface TenantOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly surface: ChangeSurface;
  /** For a test: the clock a new record's date is read on. */
  readonly now?: (() => Date) | undefined;
  /**
   * The CLI's check that a person is there, for what only a person may do: an interactive terminal, or the app by its running
   * code (`assertPersonOrigin`). Beyond the markers, which can be cleared. No MCP tool reaches an act that asks it.
   */
  readonly attest?: ((what: string) => Promise<void>) | undefined;
}

interface Adoption extends Omit<TenantAdoptResultV1, 'dryRun' | 'next'> {
  readonly after: Config;
}

/** What a workspace is called when nobody has said: its profile's label, else its word. */
function defaultLabel(config: Config, word: string): string {
  const organisations = organisationsOf(config);
  return tenantLabelOf(word, Object.hasOwn(organisations, word) ? organisations[word]?.label : undefined);
}

/**
 * What adoption makes of `config`: pure, so a dry run and a run say the same, and it refuses in the same place (a
 * `tenants` value it cannot read) whichever it is. A word with a record keeps it, label and all.
 */
function adoptionOf(config: Config, createdAt: string): Adoption {
  const records = [...readTenants(config).values()].map(({ word, label, implied }) => ({
    word,
    label: implied ? defaultLabel(config, word) : label,
    isNew: implied,
  }));
  let after = withTenantStamps(config);
  for (const { word, label, isNew } of records) {
    if (isNew) after = withTenantRecord(after, word, { label, createdAt });
  }
  return { records, stamps: unstampedAccounts(config), disagreements: tenantStampMismatches(config), after };
}

const changes = ({ records, stamps }: Adoption): boolean => stamps.length > 0 || records.some(({ isNew }) => isNew);

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/**
 * What to run for the rest of adoption: the event service's command, which writes what core cannot read (WS30). It is found
 * among the servers registered with this Mac's clients, so with no event service here there is none to name.
 */
async function nextHalf(core: Core, dryRun: boolean): Promise<Handoff | null> {
  if (core.handoffs === undefined) return null;
  const words = ['workspace', 'adopt', ...(dryRun ? ['--dry-run'] : [])];
  const handoff = (await core.handoffs.registered()).of('events', words);
  return isCommand(handoff) ? handoff : null;
}

async function resultOf(core: Core, adoption: Adoption, dryRun: boolean): Promise<TenantAdoptResultV1> {
  const { records, stamps, disagreements } = adoption;
  return { dryRun, records, stamps, disagreements, next: await nextHalf(core, dryRun) };
}

/**
 * Makes each workspace real and stamps each account with its own, in one write: the person's, once, and safe to run again
 * (WS30). A dry run is its preview and writes nothing. Nothing here loosens anything, so it needs no consent, and a run
 * with nothing to do leaves the file's bytes alone. The event service's half is its own command, which `next` names.
 */
export async function tenantAdopt(
  core: Core,
  request: { readonly dryRun: boolean },
  options: TenantOptions,
): Promise<TenantAdoptResultV1> {
  await personOnlyAct(options, 'move this Mac over to workspaces');
  const createdAt = (options.now ?? (() => new Date()))().toISOString();
  const preview = adoptionOf(await core.config.load(), createdAt);
  if (request.dryRun || !changes(preview)) return resultOf(core, preview, request.dryRun);
  // Worked out again under the lock, from the file as it is then, so what is written and what is said are the same.
  let applied = preview;
  await core.config.update((current) => {
    applied = adoptionOf(current, createdAt);
    return applied.after;
  });
  if (changes(applied)) {
    await core.audit.append({
      inboxId: '',
      operation: 'tenant.adopt',
      outcome: 'ok',
      surface: options.surface,
      reason: `${counted(applied.records.filter(({ isNew }) => isNew).length, 'workspace')}, ${counted(applied.stamps.length, 'account')}`,
    });
  }
  return resultOf(core, applied, false);
}

const PERSON_ONLY_HINT = 'Ask the person to do it in the Agent Comms app, or in their own terminal.';

/** Refused to an agent's markers, and then to anyone the CLI cannot find a person behind. */
async function personOnlyAct(options: TenantOptions, what: string): Promise<void> {
  refusePersonOnly(options.env, what, PERSON_ONLY_HINT);
  await options.attest?.(what);
}

/** The word a call names, or a refusal in the words a name with it would be refused in. */
function tenantWord(word: string): string {
  const parsed = parseOrganisation(word);
  if (parsed === null) throw new CommsError('USAGE', organisationProblem(word) ?? 'that is not a workspace');
  return parsed;
}

/** A workspace can't be called what the app calls the view of all of them. */
function refuseLabelClaimingAll(label: string): void {
  if (labelClaimsAll(label)) {
    throw new CommsError('USAGE', 'a workspace can’t be called All workspaces', {
      hint: 'That is what the app calls the view of every workspace. Choose another name.',
    });
  }
}

function noSuchWorkspace(word: string): CommsError {
  return new CommsError('NOT_FOUND', `no workspace called "${word}"`);
}

function viewOf(config: Config, word: string): TenantViewV1 {
  const record = readTenants(config).get(word);
  if (record === undefined) throw noSuchWorkspace(word);
  const { label, implied } = record;
  const hasProfile = Object.hasOwn(organisationsOf(config), word);
  // Only what can run: a job whose AI account has been taken out shows as none (WS28), and comes back with it.
  const jobs = tenantJobsEnabled(config, word);
  const unplaced = unplacedAccountNames(config);
  const accounts = accountsOfTenant(config, word).map((account) =>
    unplaced.has(account.name) ? { ...account, unplaced: true as const } : account,
  );
  return { word, label, implied, hasProfile, accounts, jobs };
}

/** Every workspace, `personal` last, with what belongs to it. Reads only. */
export async function tenantsList(core: Core): Promise<TenantViewV1[]> {
  const config = await core.config.load();
  return [...readTenants(config).keys()].map((word) => viewOf(config, word));
}

/** One workspace, implied or not, with what belongs to it. Reads only. */
export async function tenantShow(core: Core, word: string): Promise<TenantViewV1> {
  const checked = tenantWord(word);
  const view = viewOf(await core.config.load(), checked);
  const uses = await askEventServiceUses(core, checked);
  return { ...view, uses: typeof uses === 'string' ? null : uses };
}

/**
 * Makes a workspace with nothing in it, or gives a word in use its record. Neutral: it reaches nothing. An agent gives
 * no label, so over MCP it is its profile's or its word; naming one at a terminal is the person's, as `tenantLabel` is.
 */
export async function tenantAdd(
  core: Core,
  request: { readonly word: string; readonly label?: string | undefined },
  options: TenantOptions,
): Promise<TenantViewV1> {
  const word = tenantWord(request.word);
  if (word === RESERVED_WORKSPACE_WORD) {
    throw new CommsError('USAGE', `"${word}" is kept for the view of every workspace`, {
      hint: 'Choose another word for this one.',
    });
  }
  if (request.label !== undefined) {
    refuseLabelClaimingAll(request.label);
    if (options.surface === 'mcp') {
      throw new CommsError('USAGE', 'an agent gives no label: over MCP a workspace is called by its word', {
        hint: 'The person can name it in the Agent Comms app, or in their own terminal.',
      });
    }
    await personOnlyAct(options, 'name a workspace');
  }
  const createdAt = (options.now ?? (() => new Date()))().toISOString();
  const written = await core.config.update((current) => {
    if (readTenants(current).get(word)?.implied === false) {
      throw new CommsError('CONFIG', `"${word}" is already a workspace`);
    }
    return withTenantRecord(current, word, { label: request.label ?? defaultLabel(current, word), createdAt });
  });
  await core.audit.append({
    inboxId: '',
    operation: 'tenant.add',
    outcome: 'ok',
    surface: options.surface,
    reason: word,
  });
  return viewOf(written, word);
}

/**
 * Whether an AI account is ticked in this workspace by its word. `all` names no workspace, so removing this one takes nothing
 * from it. A value this release can't read may hold the word, so it counts.
 */
function holdsATick(config: Config, word: string): boolean {
  const stored = config.aiAccounts as unknown;
  if (stored === undefined) return false;
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return true;
  return Object.values(stored).some((entry: unknown) => {
    const reach =
      typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? (entry as { in?: unknown }).in : undefined;
    return Array.isArray(reach) ? reach.includes(word) : reach !== 'all';
  });
}

/**
 * Whether a workspace holds what only a person can set: a label other than its word, any job, or a tick of an AI account. A
 * record this release can't read may hold any of them, so it counts: reading it as nothing would let an agent take it.
 */
function holdsWhatOnlyAPersonSets(config: Config, word: string): boolean {
  if (holdsATick(config, word)) return true;
  const stored = config.tenants as Record<string, unknown> | undefined;
  const record = stored !== undefined && Object.hasOwn(stored, word) ? stored[word] : undefined;
  if (record === undefined) return false;
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return true;
  const { label, jobs } = record as { label?: unknown; jobs?: unknown };
  if (label !== undefined && label !== word) return true;
  if (jobs === undefined) return false;
  return typeof jobs !== 'object' || jobs === null || Array.isArray(jobs) || Object.keys(jobs).length > 0;
}

/**
 * Takes a workspace nothing belongs to. `personal` always exists, and a workspace an account or a profile belongs to
 * stays: the refusal counts them, as an agent may be asking about one it is not working in. One with a person's label or
 * jobs stays too, unless a person takes it. Its word leaves every AI account's list with it, so adding the word back
 * later enables nothing.
 */
/**
 * A workspace something belongs to on the event service's side is not removed, and one it cannot answer for isn't either:
 * with no event service on this Mac nothing can belong there. The refusal gives counts, and names nothing (§12).
 */
async function refuseWhatTheEventServiceHolds(core: Core, word: string): Promise<void> {
  const uses = await askEventServiceUses(core, word);
  if (uses === 'no-service') return;
  if (uses === 'unreadable')
    throw new CommsError('TRANSIENT', `the event service could not say what belongs to "${word}", so it stays`, {
      details: { reason: 'EVENT_SERVICE_UNREADABLE' },
      hint: 'Turn the event service on, then run this again. Nothing was removed.',
    });
  const held = [
    ['project', uses.projects],
    ['target', uses.targets],
    ['subscriber', uses.subscribers],
    ['Linear connection', uses.linear],
    ['workflow', uses.workflows],
  ] as const;
  const named = held.filter(([, count]) => count > 0).map(([one, count]) => counted(count, one));
  if (named.length > 0)
    throw new CommsError('USAGE', `"${word}" still has ${named.join(', ')}`, {
      hint: 'First: move or remove them. Nothing was removed.',
      details: {
        projects: uses.projects,
        targets: uses.targets,
        subscribers: uses.subscribers,
        linear: uses.linear,
        workflows: uses.workflows,
      },
    });
}

export async function tenantRemove(core: Core, word: string, options: TenantOptions): Promise<TenantRemoveResultV1> {
  const checked = tenantWord(word);
  if (checked === TENANT_PERSONAL) throw new CommsError('USAGE', 'the personal workspace always exists');
  await refuseWhatTheEventServiceHolds(core, checked);
  // Read once before the lock: the check may ask codesign, which a lock must not wait on. A speed bump either way, and the
  // markers are read again under the lock.
  if (options.surface !== 'mcp' && holdsWhatOnlyAPersonSets(await core.config.load(), checked))
    await personOnlyAct(options, `remove "${checked}", which has a name, a job or a tick of theirs`);
  await core.config.update((current) => {
    const { accounts, hasProfile } = viewOf(current, checked);
    if (accounts.length > 0 || hasProfile) {
      const held = [
        ...(accounts.length > 0 ? [counted(accounts.length, 'account')] : []),
        ...(hasProfile ? ['a profile'] : []),
      ];
      throw new CommsError('USAGE', `"${checked}" still has ${held.join(' and ')}`, {
        hint: 'First: disconnect them. Nothing was removed.',
        details: { accounts: accounts.length, profile: hasProfile },
      });
    }
    if (holdsWhatOnlyAPersonSets(current, checked)) {
      // Adding it back would make it new: a person's name for it and its jobs would be gone, by no person's word.
      if (options.surface === 'mcp') {
        throw new CommsError(
          'APPROVAL_REQUIRED',
          `only a person can remove "${checked}": it has a name, a job or a tick of theirs`,
          {
            hint: PERSON_ONLY_HINT,
          },
        );
      }
      refusePersonOnly(
        options.env,
        `remove "${checked}", which has a name, a job or a tick of theirs`,
        PERSON_ONLY_HINT,
      );
    }
    // With nothing in use and a word `readTenants` read, its record is readable and is what goes.
    const { [checked]: _removed, ...tenants } = current.tenants as Record<string, unknown>;
    return withoutTenantInAiAccounts({ ...current, tenants }, checked);
  });
  await core.audit.append({
    inboxId: '',
    operation: 'tenant.remove',
    outcome: 'ok',
    surface: options.surface,
    reason: checked,
  });
  return { word: checked, removed: true };
}

const JOB_WORDS: readonly (keyof TenantJobs)[] = ['judging', 'describe', 'analyse'];

/**
 * What a workspace uses for one job, among what is enabled there, or none with null (WS13, WS28). The person's, as a job
 * says where a person's fields go, so it is no tool's. Judging is only a default for new drafts: an approved workflow's
 * judge binds its own route (J8), and nothing that runs reads this one.
 */
export async function tenantJobs(
  core: Core,
  request: { readonly word: string; readonly job: string; readonly value: string | null },
  options: TenantOptions,
): Promise<TenantViewV1> {
  await personOnlyAct(options, 'choose what a workspace uses');
  const word = tenantWord(request.word);
  const job = JOB_WORDS.find((each) => each === request.job);
  if (job === undefined) throw new CommsError('USAGE', 'a job is judging, describe or analyse');
  const { value } = request;
  const createdAt = (options.now ?? (() => new Date()))().toISOString();
  const written = await core.config.update((current) => {
    if (!readTenants(current).has(word)) throw noSuchWorkspace(word);
    if (value !== null) {
      const account = jobAccount(job, value);
      if (account === null) throw new CommsError('USAGE', `that is not something ${job} can use`);
      if (!aiAccountEnabledIn(current, account, word)) {
        throw new CommsError('USAGE', `that AI account is not enabled in ${word}, so ${job} cannot use it`, {
          hint: 'Enable it there first, in AI accounts.',
          details: { reason: 'AI_ACCOUNT_NOT_ENABLED' },
        });
      }
    }
    return withTenantJob(current, word, job, value, createdAt);
  });
  await core.audit.append({
    inboxId: '',
    operation: 'tenant.jobs',
    outcome: 'ok',
    surface: options.surface,
    reason: `${word}: ${job}`,
  });
  return viewOf(written, word);
}

/** What a workspace is called. The person's, and only theirs, so it is no tool's: an implied one becomes real. */
export async function tenantLabel(
  core: Core,
  request: { readonly word: string; readonly label: string },
  options: TenantOptions,
): Promise<TenantViewV1> {
  await personOnlyAct(options, 'name a workspace');
  const word = tenantWord(request.word);
  refuseLabelClaimingAll(request.label);
  // Made safe first, as what is left is what would show: a label of only spaces or controls says nothing.
  if (tenantLabelOf('', request.label) === '') throw new CommsError('USAGE', 'a label needs some words in it');
  const createdAt = (options.now ?? (() => new Date()))().toISOString();
  const written = await core.config.update((current) => {
    if (!readTenants(current).has(word)) throw noSuchWorkspace(word);
    return withTenantRecord(current, word, { label: request.label, createdAt });
  });
  await core.audit.append({
    inboxId: '',
    operation: 'tenant.label',
    outcome: 'ok',
    surface: options.surface,
    reason: word,
  });
  return viewOf(written, word);
}

/**
 * What `workspace move` did: the account by the name it was asked by, the workspace it is in now by its word and its label
 * made safe, the workspace it was in, its name for agents now, and the workflows that watched it and were stopped.
 */
export interface TenantMoveResultV1 {
  account: string;
  word: string;
  label: string;
  /** Its name for agents now: the new workspace's word, or the name it had when that was its word already or it has none. */
  name: string;
  /** The workspace it was in: `personal` for one nothing placed, as every check read it. */
  from: string;
  /** Each workflow that watched it, stopped to be approved again in its new workspace (WS23). Empty when none did. */
  stopped: readonly string[];
}

/** The account's row by its exact name, and which map holds it: a mailbox's or another channel's. */
function rowOf(
  config: Config,
  name: string,
): {
  kind: 'inbox' | 'account';
  row: { id: string; tenant?: unknown; organisation?: unknown; client?: unknown };
} | null {
  const inbox = Object.hasOwn(config.inboxes ?? {}, name) ? config.inboxes?.[name] : undefined;
  if (inbox !== undefined) return { kind: 'inbox', row: inbox };
  const account = Object.hasOwn(config.accounts ?? {}, name) ? config.accounts?.[name] : undefined;
  return account === undefined ? null : { kind: 'account', row: account };
}

/** `config` with the account called `name` stamped with `word`, and nothing else on its row or any other moved. */
function withStamp(config: Config, kind: 'inbox' | 'account', name: string, word: string): Config {
  if (kind === 'inbox') {
    const inboxes = config.inboxes ?? {};
    return { ...config, inboxes: { ...inboxes, [name]: { ...inboxes[name], tenant: word } } } as Config;
  }
  const accounts = config.accounts ?? {};
  return { ...config, accounts: { ...accounts, [name]: { ...accounts[name], tenant: word } } } as Config;
}

/**
 * The organisations whose app this account signs in through: a Slack team's profile (`organisation` on its row), or a
 * mailbox's Google client that an organisation holds or marks. Moved, it would still sign in as theirs.
 */
function organisationAppsOf(config: Config, found: NonNullable<ReturnType<typeof rowOf>>): readonly string[] {
  const own = found.row.organisation;
  if (found.kind === 'account') return typeof own === 'string' && own !== '' ? [own] : [];
  const client = found.row.client;
  if (typeof client !== 'string') return [];
  const marker = Object.hasOwn(config.clients ?? {}, client) ? config.clients?.[client]?.organisation : undefined;
  return [...new Set([...holdersOf(config, client), ...(typeof marker === 'string' && marker !== '' ? [marker] : [])])];
}

/**
 * Its name for agents in the workspace `word` (WS3, the owner on 28 Nov): the word, its platform, and the next free number
 * when that is taken, as Add an account names one, past every live name and every former one. A plain version-1 name says
 * nothing of where it belongs, and one with the word already keeps it.
 */
function nameIn(config: Config, kind: 'inbox' | 'account', name: string, word: string): string {
  const parsed = parseName(name);
  if (parsed === null || !hasNames(config) || parsed.org === word) return name;
  const plain = `${word}/${parsed.platform}`;
  for (let count = 1; count < 100; count += 1) {
    const candidate = count === 1 ? plain : `${plain}-${count}`;
    if (nameAvailable(config, kind, candidate, parsed.platform).ok) return candidate;
  }
  throw new CommsError('CONFIG', `there is no free name for it in "${word}"`, {
    hint: 'Rename or disconnect one of the accounts there first. Nothing was moved.',
  });
}

/** What a move is, as the file holds it now. */
interface Move {
  readonly kind: 'inbox' | 'account';
  readonly id: string;
  readonly word: string;
  readonly label: string;
  readonly from: string;
  readonly fromLabel: string;
  /** Whether a stamp or its name placed it before: one nothing placed moves out of no workspace of its own. */
  readonly placed: boolean;
  /** Its name for agents after the move. */
  readonly name: string;
}

/**
 * The account to move and where to, as the file holds them now, or the refusal: the account must be there with a stamp this
 * release can read, signed in through no organisation's app but the new workspace's, and not in that workspace already;
 * the workspace must be one this file has, never the view of them all. A refusal names no other workspace.
 */
function moveOf(config: Config, request: { readonly account: string; readonly word: string }): Move {
  const word = tenantWord(request.word);
  if (word === RESERVED_WORKSPACE_WORD) {
    throw new CommsError('USAGE', `"${word}" is kept for the view of every workspace`, {
      hint: 'Move it into one of the workspaces: workspaces list names them.',
    });
  }
  const found = rowOf(config, request.account);
  if (found === null) {
    throw new CommsError('NOT_FOUND', `no account called "${request.account.slice(0, 80)}"`, {
      hint: 'workspaces list names every account, under its workspace.',
    });
  }
  const { tenant } = found.row;
  if (tenant !== undefined && (typeof tenant !== 'string' || parseOrganisation(tenant) === null)) {
    // It may be a later release's: not one to write over.
    throw new CommsError('USAGE', 'the workspace this account is in can’t be read, so it stays where it is', {
      hint: 'doctor says more. Nothing was moved.',
      details: { reason: 'TENANT_STAMP_UNREADABLE' },
    });
  }
  const apps = organisationAppsOf(config, found);
  if (apps.length > 0 && !apps.includes(word)) {
    throw new CommsError('USAGE', 'it signs in through an organisation’s app, so it stays in its workspace', {
      hint: 'To have this account in another workspace, connect it again there. Nothing was moved.',
      details: { reason: 'ORGANISATION_APP' },
    });
  }
  const tenants = readTenants(config);
  const record = tenants.get(word);
  if (record === undefined) throw noSuchWorkspace(word);
  const placed = isPlaced(request.account, found.row);
  const from = tenantOfEntry(request.account, found.row);
  if (placed && from === word) {
    throw new CommsError('USAGE', `${request.account.slice(0, 80)} is in that workspace already`, {
      details: { reason: 'ALREADY_THERE' },
    });
  }
  return {
    kind: found.kind,
    id: found.row.id,
    word,
    label: record.label,
    from,
    fromLabel: tenants.get(from)?.label ?? from,
    placed,
    name: nameIn(config, found.kind, request.account, word),
  };
}

/** `config` with the move written: the stamp first, so the rename that follows is to the word it is in now. */
function movedConfig(config: Config, move: Move, account: string): Config {
  const stamped = withStamp(config, move.kind, account, move.word);
  return move.name === account ? stamped : renameEntry(stamped, move.kind, account, move.name);
}

const shownAs = (label: string, word: string): string => (label === word ? word : `${label} (${word})`);

/** What approving does, besides the write, in the preview's words. Never empty, so every move is approved first. */
function effectsOf(account: string, move: Move, stops: readonly string[]): string[] {
  const to = shownAs(move.label, move.word);
  const effects: string[] = [];
  if (move.name !== account) {
    effects.push(`its name for agents becomes ${move.name}: the old name, ${account}, tells agents the new one`);
  }
  if (move.from !== move.word) {
    effects.push(
      `${account} joins the workspace ${to}: its workflows, projects and agents may use it from then on, and those of ${shownAs(move.fromLabel, move.from)} no longer may`,
    );
  }
  effects.push(
    move.placed
      ? 'its sign-in and settings go with it: nothing is signed in again'
      : `${account} is placed for good: it can move to another workspace, never back to none`,
  );
  if (stops.length > 0) {
    effects.push(
      stops.length === 1
        ? `stops 1 workflow that watches it, to be approved again in ${to}: ${stops[0]}`
        : `stops ${stops.length} workflows that watch it, each to be approved again in ${to}: ${stops.join(', ')}`,
    );
  }
  return effects;
}

/**
 * The workflows that watch the account and stop if it moves out of the workspace every check reads it in (WS23). None
 * when it stays there, and none with no event service on this Mac. One that can't say refuses the move, as a move that
 * left a workflow on under an approval made for another workspace would be the wall's one door.
 */
async function stopsOf(core: Core, move: Move): Promise<readonly string[]> {
  if (move.from === move.word) return [];
  const watching = await askEventServiceWorkflowsOn(core, move.id);
  if (watching === 'no-service') return [];
  if (watching === 'unreadable') {
    throw new CommsError('TRANSIENT', 'what would stop could not be read, so nothing was moved', {
      hint: 'Turn the event service on, then try again.',
      details: { reason: 'EVENT_SERVICE_UNREADABLE' },
    });
  }
  return watching;
}

/**
 * Stops each workflow, then reads again what still watches the account, and stops what is left once more. What still runs
 * after that refuses the move, naming it, with the ones that did stop in `details.stopped`: they stay stopped, as a stop
 * only allows less. Returns every one stopped.
 */
async function stopAll(core: Core, move: Move, planned: readonly string[]): Promise<readonly string[]> {
  const stopped = new Set<string>();
  const tried = new Set<string>();
  let left = planned;
  for (let round = 0; round < 2 && left.length > 0; round += 1) {
    for (const ruleId of left) {
      tried.add(ruleId);
      if ((await stopEventServiceWorkflow(core, ruleId)) === 'stopped') stopped.add(ruleId);
    }
    const still = await askEventServiceWorkflowsOn(core, move.id);
    if (still === 'no-service') return [...stopped].sort();
    if (still === 'unreadable') {
      throw notStopped([...stopped].sort(), [], 'what still runs could not be read, so nothing was moved');
    }
    // One no longer active has stopped, whatever its own answer said.
    for (const ruleId of tried) if (!still.includes(ruleId)) stopped.add(ruleId);
    left = still;
  }
  const done = [...stopped].filter((ruleId) => !left.includes(ruleId)).sort();
  if (left.length > 0) {
    throw notStopped(done, left, `${left.join(', ')} could not be stopped, so nothing was moved`);
  }
  return done;
}

function notStopped(stopped: readonly string[], left: readonly string[], message: string): CommsError {
  const said =
    stopped.length === 0 ? '' : ` ${stopped.join(', ')} stopped: approve them again in Workflows to have them back.`;
  return new CommsError('TRANSIENT', message, {
    hint: `Look in Workflows, then try again.${said}`,
    details: { reason: 'WORKFLOWS_NOT_STOPPED', stopped: [...stopped], left: [...left] },
  });
}

/**
 * Moves an account to another workspace (workspaces design WS3, as the owner changed it on 2026-11-28; screens rework
 * design §4a): `agentcomms workspace move <account> <word>` and `comms_tenant_move`, this one operation. An account in no
 * workspace is placed in one; an account in a workspace moves to another. In the same write it is stamped with the new
 * word and renamed to it (`nameIn`): its former name keeps pointing at its id. Its sign-in, kept by its id, and its
 * settings go with it. One signed in through an organisation's app stays where it is.
 *
 * **Every active workflow that watches it stops** (WS23), to be approved again in its new workspace: the preview names each,
 * and they are bound to the approval, so one switched on in between voids it. At the claim each is stopped with the event
 * service's `workflow disable` first, and only then is the file written. If they can't be read or stopped, nothing moves.
 *
 * **Its class (parity design §3.1): a change approved first, every time.** From then on the new workspace's wall lets its
 * workflows, projects and agents reach the account, and its profile and its jobs apply where they apply to its accounts:
 * that widens what agents may do with it. Into `personal`, where every check reads one in no workspace already, nothing
 * widens, but it is placed for good, as nothing takes an account out of every workspace: that is approved first too. Each
 * is prepared, shown and approved under the account's change policy — `chat` in the conversation, `confirm` at the
 * person's terminal, `--app-approval` in the Agent Comms app on a Mac.
 *
 * The plan is made again at the claim, from the file and the event service as they are then: an account moved, renamed or
 * placed in between, a name taken, a workspace gone or another workflow watching refuses, and the change is prepared again.
 */
export function tenantMoveChange(
  core: Core,
  request: { readonly account: string; readonly word: string },
  options: { readonly surface: ChangeSurface },
): GatedChange<TenantMoveResultV1> {
  let planned: { move: Move; stops: readonly string[] } | null = null;
  return {
    plan: async (config: Config): Promise<ChangeRequest> => {
      const move = moveOf(config, request);
      const stops = await stopsOf(core, move);
      planned = { move, stops };
      const shown = shownAs(move.label, move.word);
      return {
        ...(move.kind === 'inbox' ? { inbox: request.account } : { account: request.account }),
        before: config,
        after: movedConfig(config, move, request.account),
        summary: move.placed
          ? `Move ${request.account} to the workspace ${shown}`
          : `Put ${request.account} in the workspace ${shown}`,
        effects: effectsOf(request.account, move, stops),
      };
    },
    apply: async (consent) => {
      if (planned === null) throw new CommsError('UNEXPECTED', 'the move was applied before it was planned');
      const { move, stops } = planned;
      // The same move as approved, as the file is now, before anything is stopped: a refusal here stops nothing.
      const same = (now: Move): boolean => now.word === move.word && now.from === move.from && now.name === move.name;
      const changed = (): CommsError =>
        new CommsError('APPROVAL_VOID', 'the account changed since this move was approved, so nothing was moved', {
          hint: 'Prepare the move again.',
          details: { reason: 'MOVE_CHANGED' },
        });
      if (!same(moveOf(await core.config.load(), request))) throw changed();
      const stopped = stops.length === 0 ? [] : await stopAll(core, move, stops);
      try {
        await core.config.update(
          (current) => {
            // Worked out again under the lock, so what is written is the file as it is now, and is what was approved.
            const now = moveOf(current, request);
            if (!same(now)) throw changed();
            return movedConfig(current, now, request.account);
          },
          consent ? { consent } : {},
        );
      } catch (error) {
        if (stopped.length === 0 || !(error instanceof CommsError)) throw error;
        throw new CommsError(error.code, error.message, {
          hint: `${stopped.join(', ')} stopped all the same: approve them again in Workflows to have them back.`,
          details: { ...error.details, stopped: [...stopped] },
        });
      }
      const renamed = move.name === request.account ? '' : ` as ${move.name}`;
      const count = stopped.length === 0 ? '' : `, ${counted(stopped.length, 'workflow')} stopped`;
      await core.audit.append({
        inboxId: '',
        operation: 'tenant.move',
        outcome: 'ok',
        surface: options.surface,
        reason: `${request.account} → ${move.word}${renamed}${count}`,
      });
      return {
        account: request.account,
        word: move.word,
        label: move.label,
        name: move.name,
        from: move.from,
        stopped,
      };
    },
  };
}
