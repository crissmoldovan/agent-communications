/**
 * Workspaces, read (design 2026-11-06-workspaces WS16 to WS18). A person reads *workspace*; code says **tenant**, because
 * `workspace` already means a Slack team and a Linear one.
 *
 * A workspace's id is its organisation word: `acme`, held to `ORGANISATION_PATTERN`, so a profile joins one by its
 * `organisation` and a new account's name says where it goes. `personal` always exists. `config.json` keeps them as
 * `tenants: { acme: { label, createdAt, jobs } }`, a key the schemas do not name, so every release sharing the file keeps
 * it through its writes, as it keeps `behaviour`; the same goes for the `tenant` stamp on an account's record, whose
 * schema is loose.
 *
 * Membership is that stamp, and the name's word when there is none: a stamp is why a rename cannot move an account
 * (WS3). A word in use with no record has an implied one, so `agent-gmail inbox add northwind/gmail` makes `northwind` a
 * workspace with nothing else done.
 *
 * Read only through here. Nothing here throws on what the file holds: a value that cannot be read allows less (no
 * record, no job, the name's word instead of a stamp), and `doctor` says so through `tenantProblems` and
 * `tenantStampMismatches`. Only `withTenantRecord`, a write, refuses: it does not put its own value over one this
 * release cannot read, which may be a later release's.
 *
 * `config.ts` will judge a change of these with this module, as it does `taking.ts`, so this one imports from it only
 * types.
 */
import { isDangerous } from './chars.ts';
import type { Config } from './config.ts';
import { CommsError } from './errors.ts';
import { parseName, parseOrganisation } from './name-grammar.ts';

export { RESERVED_WORKSPACE_WORD } from './name-grammar.ts';

import { neutralise } from './untrusted.ts';

/** The workspace an account with no organisation word belongs to, which always exists and cannot be removed. */
export const TENANT_PERSONAL = 'personal';

const PERSONAL_LABEL = 'Personal';
const LABEL_MAX = 80;
const JOB_MAX = 128;
const JOBS = ['judging', 'describe', 'analyse'] as const;

/** What a workspace uses for each job, as ids. They reach nothing until the wall holds them to what is enabled. */
export interface TenantJobs {
  judging?: string;
  describe?: string;
  analyse?: string;
}

export interface TenantRecord {
  word: string;
  /** Made safe to show: one line, no controls, no role markers. A profile can write this, and previews name it. */
  label: string;
  createdAt: string | null;
  /** True when no readable record says this workspace exists: a word in use, or `personal`. */
  implied: boolean;
  jobs: TenantJobs;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Text from the file on one short line: neutralised, flattened, and cut. */
function oneLine(value: string, max: number): string {
  const line = neutralise(value).text.replace(/\s+/gu, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Whether a label says what the app's view of every workspace says, and so could pass for it. */
export function labelClaimsAll(raw: string): boolean {
  return oneLine(raw, LABEL_MAX).normalize('NFKC').toLowerCase() === 'all workspaces';
}

/**
 * What a workspace is called: this text made safe to show, or its word when there is no text, or text that could pass
 * for the view of them all: core refuses that when it is given, and a file or a profile that holds it reads as no label.
 */
export function tenantLabelOf(word: string, raw: unknown): string {
  const label = typeof raw === 'string' ? oneLine(raw, LABEL_MAX) : '';
  if (label !== '' && !labelClaimsAll(label)) return label;
  return word === TENANT_PERSONAL ? PERSONAL_LABEL : word;
}

/** A job names a route or an AI account by its id: one short word, with nothing in it a terminal or a prompt acts on. */
function isJobValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value.length <= JOB_MAX &&
    !/\s/u.test(value) &&
    ![...value].some((char) => isDangerous(char.codePointAt(0) ?? 0))
  );
}

function jobsOf(raw: unknown): TenantJobs {
  if (!isRecord(raw)) return {};
  const jobs: TenantJobs = {};
  for (const job of JOBS) {
    const value = Object.hasOwn(raw, job) ? raw[job] : undefined;
    if (isJobValue(value)) jobs[job] = value;
  }
  return jobs;
}

/** Every account in the file, by name: mailboxes, then every other channel. Tolerates a file with neither map. */
function entriesOf(config: Config): readonly { name: string; id: string; platform: string; tenant: unknown }[] {
  const rows: { name: string; id: string; platform: string; tenant: unknown }[] = [];
  for (const [name, inbox] of Object.entries(config.inboxes ?? {})) {
    rows.push({ name, id: inbox.id, platform: inbox.provider, tenant: inbox.tenant });
  }
  for (const [name, account] of Object.entries(config.accounts ?? {})) {
    rows.push({ name, id: account.id, platform: account.platform, tenant: account.tenant });
  }
  return rows;
}

/**
 * The organisation words the file has profiles for. Plain names have none, as `organisationsOf` reads them: that one
 * asks `hasNames`, a value of `config.ts`, which this module may not import.
 */
function profileWords(config: Config): readonly string[] {
  const named = config.version === 2 || (config.version === 3 && config.naming === 2);
  const organisations = (config as { organisations?: unknown }).organisations;
  if (!named || !isRecord(organisations)) return [];
  return Object.keys(organisations).flatMap((word) => parseOrganisation(word) ?? []);
}

/**
 * Every workspace: `personal` always, each readable record, and each word in use with no readable record (implied).
 * The words in order, with `personal` last, as the boards list them. An unreadable `tenants` reads as no records.
 */
export function readTenants(config: Config): ReadonlyMap<string, TenantRecord> {
  const stored = isRecord(config.tenants) ? config.tenants : {};
  const records = new Map<string, TenantRecord>();
  for (const [key, value] of Object.entries(stored)) {
    const word = parseOrganisation(key);
    if (word === null || !isRecord(value)) continue;
    const createdAt = typeof value.createdAt === 'string' ? value.createdAt : null;
    records.set(word, {
      word,
      label: tenantLabelOf(word, value.label),
      createdAt,
      implied: false,
      jobs: jobsOf(value.jobs),
    });
  }
  const inUse = [...entriesOf(config).map((row) => tenantOfEntry(row.name, row)), ...profileWords(config)];
  for (const word of [...inUse, TENANT_PERSONAL]) {
    if (!records.has(word)) {
      records.set(word, { word, label: tenantLabelOf(word, undefined), createdAt: null, implied: true, jobs: {} });
    }
  }
  const words = [...records.keys()].filter((word) => word !== TENANT_PERSONAL).sort();
  return new Map([...words, TENANT_PERSONAL].map((word) => [word, records.get(word) as TenantRecord]));
}

/**
 * Whether something places this account in its workspace: a stamp of any kind, or an organisation word in its name. One
 * with neither — a version-1 plain name nobody stamped — is in no workspace of its own: every check reads it as
 * `personal`'s, by default (WS30 step 2), until adoption stamps it there or the person moves it (`tenantMoveChange`). A
 * stamp this release can't read still places it: it may be a later release's, and is not one to write over.
 */
export function isPlaced(name: string, entry: { tenant?: unknown }): boolean {
  return entry.tenant !== undefined || parseName(name)?.org !== undefined;
}

/** The names of the accounts nothing places (`isPlaced`). */
export function unplacedAccountNames(config: Config): ReadonlySet<string> {
  return new Set(entriesOf(config).flatMap((row) => (isPlaced(row.name, row) ? [] : [row.name])));
}

/** The workspace an account belongs to: its stamp, else its name's word, else `personal`. */
export function tenantOfEntry(name: string, entry: { tenant?: unknown }): string {
  const stamp = typeof entry.tenant === 'string' ? parseOrganisation(entry.tenant) : null;
  return stamp ?? parseName(name)?.org ?? TENANT_PERSONAL;
}

/** The workspace of the account with this id, or null when no account has it. */
export function tenantOfAccountId(config: Config, accountId: string): string | null {
  const row = entriesOf(config).find((entry) => entry.id === accountId);
  return row === undefined ? null : tenantOfEntry(row.name, row);
}

/**
 * The one workspace all of these accounts belong to (WS18). Null for none, for an account this file does not have, and
 * for accounts of two workspaces: the caller's wall treats null as belonging nowhere, so each of them allows less.
 */
export function tenantOfAccounts(config: Config, accountIds: readonly string[]): string | null {
  const tenants = new Set(accountIds.map((id) => tenantOfAccountId(config, id)));
  if (tenants.size !== 1) return null;
  const [tenant = null] = tenants;
  return tenant;
}

/** The accounts of one workspace, by name. */
export function accountsOfTenant(
  config: Config,
  word: string,
): readonly { name: string; id: string; platform: string }[] {
  return entriesOf(config)
    .filter((row) => tenantOfEntry(row.name, row) === word)
    .map(({ name, id, platform }) => ({ name, id, platform }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * `config` with this workspace's record written: the label given, made safe, and everything else the record already
 * holds, its date of creation first. A write, so it refuses rather than reading what it cannot read as nothing and
 * overwriting it.
 */
export function withTenantRecord<C extends Config>(
  config: C,
  word: string,
  fields: { label: string; createdAt: string },
): C {
  if (parseOrganisation(word) === null) {
    throw new CommsError('USAGE', 'a workspace is named by an organisation word', { details: { field: 'word' } });
  }
  const stored = config.tenants ?? {};
  if (!isRecord(stored)) {
    throw new CommsError('CONFIG', 'tenants in config.json cannot be read, so nothing is written over it', {
      hint: 'Correct it, or remove it. If a later release wrote it, update agent-communications.',
    });
  }
  const existing = Object.hasOwn(stored, word) ? stored[word] : undefined;
  if (existing !== undefined && !isRecord(existing)) {
    throw new CommsError('CONFIG', `tenants.${word} in config.json cannot be read, so nothing is written over it`, {
      hint: 'Correct it, or remove it. If a later release wrote it, update agent-communications.',
    });
  }
  const createdAt = typeof existing?.createdAt === 'string' ? existing.createdAt : fields.createdAt;
  const label = tenantLabelOf(word, fields.label);
  return { ...config, tenants: { ...stored, [word]: { ...existing, label, createdAt } } };
}

/**
 * `config` with this one job of this workspace's record set, or taken out with null, and everything else the record holds
 * as it was. A write, so as `withTenantRecord` it refuses to go over what it cannot read. The caller has checked the value.
 */
export function withTenantJob<C extends Config>(
  config: C,
  word: string,
  job: keyof TenantJobs,
  value: string | null,
  createdAt: string,
): C {
  const named = withTenantRecord(config, word, {
    label: readTenants(config).get(word)?.label ?? word,
    createdAt,
  });
  const stored = named.tenants as Record<string, Record<string, unknown>>;
  const record = stored[word] as Record<string, unknown>;
  if (record.jobs !== undefined && !isRecord(record.jobs)) {
    throw new CommsError(
      'CONFIG',
      `tenants.${word}.jobs in config.json cannot be read, so nothing is written over it`,
      {
        hint: 'Correct it, or remove it. If a later release wrote it, update agent-communications.',
      },
    );
  }
  const { [job]: _replaced, ...others } = (record.jobs ?? {}) as Record<string, unknown>;
  const jobs = value === null ? others : { ...others, [job]: value };
  return { ...named, tenants: { ...stored, [word]: { ...record, jobs } } };
}

/**
 * Each account with no stamp, and the workspace a stamp would say: its name's word, else `personal`. A stamp it cannot
 * read is not one to replace, as it may be a later release's: `tenantStampMismatches` lists that one.
 */
export function unstampedAccounts(config: Config): readonly { name: string; word: string }[] {
  return entriesOf(config)
    .filter((row) => row.tenant === undefined)
    .map((row) => ({ name: row.name, word: tenantOfEntry(row.name, row) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** `config` with every account in `unstampedAccounts` stamped, and nothing else on any row moved. */
export function withTenantStamps<C extends Config>(config: C): C {
  const stamped = <T extends { tenant?: unknown }>(map: Record<string, T>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(map).map(([name, row]) => [
        name,
        row.tenant === undefined ? { ...row, tenant: tenantOfEntry(name, row) } : row,
      ]),
    );
  return { ...config, inboxes: stamped(config.inboxes ?? {}), accounts: stamped(config.accounts ?? {}) };
}

/**
 * Every stamp that does not say what its name says, or that cannot be read, for `doctor`. An older release's rename can
 * leave one (WS17). A plain name has no word to disagree with, so a readable stamp on one is fine.
 */
export function tenantStampMismatches(config: Config): readonly { name: string; stamp: string; word: string }[] {
  const mismatches: { name: string; stamp: string; word: string }[] = [];
  for (const row of entriesOf(config)) {
    if (row.tenant === undefined) continue;
    const readable = typeof row.tenant === 'string' && parseOrganisation(row.tenant) !== null;
    const word = parseName(row.name)?.org;
    if (readable && (word === undefined || word === row.tenant)) continue;
    const stamp = typeof row.tenant === 'string' ? row.tenant : String(JSON.stringify(row.tenant));
    mismatches.push({ name: row.name, stamp, word: word ?? TENANT_PERSONAL });
  }
  return mismatches;
}

/** One sentence for each value in `tenants` read as allowing less, for `doctor` to show. Empty when all were read. */
export function tenantProblems(config: Config): readonly string[] {
  const stored = config.tenants;
  if (stored === undefined) return [];
  if (!isRecord(stored)) return ['tenants cannot be read, so only the workspaces in use are listed, with no jobs'];
  const problems: string[] = [];
  for (const [key, value] of Object.entries(stored)) {
    const shown = `"${oneLine(key, 40)}"`;
    if (parseOrganisation(key) === null)
      problems.push(`${shown} in tenants is no organisation word, so it is left out`);
    else if (!isRecord(value)) problems.push(`tenants.${key} cannot be read, so it counts as no record`);
    else {
      if (value.label !== undefined && typeof value.label !== 'string') {
        problems.push(`tenants.${key}.label cannot be read, so it is called by its word`);
      }
      if (value.jobs !== undefined && !isRecord(value.jobs)) {
        problems.push(`tenants.${key}.jobs cannot be read, so it counts as no jobs`);
      } else if (isRecord(value.jobs)) {
        for (const job of JOBS) {
          if (Object.hasOwn(value.jobs, job) && !isJobValue(value.jobs[job])) {
            problems.push(`tenants.${key}.jobs.${job} cannot be read, so it counts as no job`);
          }
        }
      }
    }
  }
  return problems;
}
