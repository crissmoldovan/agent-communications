/**
 * AI accounts (design 2026-11-06-workspaces WS4, WS8, WS10, WS27): what a job runs on. They live on this Mac and may be
 * used only in a workspace they are enabled for: `config.json` keeps `aiAccounts: { claude: { in: 'all' | [<word>…] } }`,
 * a key the schemas do not name, so every release sharing the file keeps it through its writes.
 *
 * Read only through here. A new account is enabled nowhere, and so is one whose value this release cannot read: a hand
 * edit or a later release's word can only allow less. Nothing here throws on what the file holds. `assertAiAccount` is
 * the only decider (WS20.3) and it refuses by throwing, with a refusal that names nothing of any workspace. Only
 * `withAiAccount`, a write, refuses a value: it does not put its own over one this release cannot read.
 *
 * `config.ts` judges a change of these with this module, as it does `taking.ts`, so this one imports from it only types.
 */
import type { Config, Loosening } from './config.ts';
import { CommsError } from './errors.ts';
import { parseOrganisation } from './name-grammar.ts';
import { readTenants, type TenantJobs } from './tenants.ts';

export const AI_ACCOUNTS: readonly { id: string; kind: 'subscription' | 'key' | 'local'; hidden?: true }[] = [
  { id: 'claude', kind: 'subscription' },
  { id: 'codex', kind: 'subscription' },
  { id: 'typesafe', kind: 'key' },
  { id: 'openrouter', kind: 'key' },
  { id: 'vercel', kind: 'key' },
  { id: 'openai', kind: 'key' },
  { id: 'anthropic', kind: 'key' },
  { id: 'ollama', kind: 'local' },
  { id: 'laya', kind: 'local', hidden: true },
];

/** Where one account may be used: every workspace, those added later too, or only the ones named. */
export interface AiAccountReach {
  in: 'all' | readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One entry of the file as what it allows, or null when it cannot be read. A list holding one bad word is unreadable. */
function reachOf(value: unknown): AiAccountReach | null {
  if (!isRecord(value)) return null;
  const reach = Object.hasOwn(value, 'in') ? value.in : undefined;
  if (reach === 'all') return { in: 'all' };
  if (!Array.isArray(reach)) return null;
  const words = reach.map((word: unknown) => (typeof word === 'string' ? parseOrganisation(word) : null));
  if (words.some((word) => word === null)) return null;
  return { in: [...new Set(words as string[])] };
}

function isKnown(account: string): boolean {
  return AI_ACCOUNTS.some(({ id }) => id === account);
}

/**
 * Every entry this release can read, by id, known ids or not: an id it does not know still counts when a change is
 * judged, as a later release may honour it. Only `aiAccountEnabledIn` says what may be used.
 */
export function readAiAccounts(config: Config): ReadonlyMap<string, AiAccountReach> {
  const accounts = new Map<string, AiAccountReach>();
  if (!isRecord(config.aiAccounts)) return accounts;
  for (const [id, value] of Object.entries(config.aiAccounts)) {
    const reach = reachOf(value);
    if (reach !== null) accounts.set(id, reach);
  }
  return accounts;
}

/**
 * Whether this account may be used in this workspace. `all` covers a workspace with no record yet (WS10), so a word in
 * use is enough. Anything else, an id no release of this list has or a word that is no word, is false.
 */
export function aiAccountEnabledIn(config: Config, account: string, tenant: string): boolean {
  if (!isKnown(account) || parseOrganisation(tenant) === null) return false;
  const reach = readAiAccounts(config).get(account);
  if (reach === undefined) return false;
  return reach.in === 'all' || reach.in.includes(tenant);
}

/**
 * The one check that this AI account is enabled here (WS20.3), asked where a model is about to be asked. A null tenant
 * is a run with no workspace: its accounts are unknown or span two, so it is refused. The refusal names neither the
 * account nor any workspace.
 */
export function assertAiAccount(config: Config, input: { tenant: string | null; account: string }): void {
  if (input.tenant !== null && aiAccountEnabledIn(config, input.account, input.tenant)) return;
  throw new CommsError('APPROVAL_VOID', 'that AI account is not enabled in this workspace', {
    details: { reason: 'AI_ACCOUNT_NOT_ENABLED', kind: 'ai-account' },
  });
}

/** Everything `after` enables that `before` did not: a word added, or `all` from anything else. */
function enablesMore(before: AiAccountReach | undefined, after: AiAccountReach): boolean {
  if (before?.in === 'all') return false;
  if (after.in === 'all') return true;
  const had = before?.in ?? [];
  return after.in.some((word) => !had.includes(word));
}

/**
 * Enabling an AI account, or enabling it somewhere more, is a loosening. Taking one out, even to unreadable, is not:
 * those apply at once (WS12). A value that could not be read counted as nowhere, so it is measured as nothing.
 */
export function classifyAiAccountsChange(before: Config, after: Config): Loosening[] {
  const was = readAiAccounts(before);
  const loosenings: Loosening[] = [];
  for (const [id, reach] of readAiAccounts(after)) {
    const then = was.get(id);
    if (enablesMore(then, reach)) {
      loosenings.push({ path: `aiAccounts.${id}`, before: then?.in ?? [], after: reach.in });
    }
  }
  return loosenings;
}

/**
 * `config` with this account's entry written, or taken out with null, and every other entry as it was, a later release's
 * included. A write, so it refuses a value that would not read back, and refuses to write over a whole `aiAccounts` it
 * cannot read.
 */
export function withAiAccount<C extends Config>(config: C, account: string, value: AiAccountReach | null): C {
  if (!isKnown(account)) throw new CommsError('USAGE', 'that is not an AI account', { details: { field: 'account' } });
  const stored = config.aiAccounts ?? {};
  if (!isRecord(stored)) {
    throw new CommsError('CONFIG', 'aiAccounts in config.json cannot be read, so nothing is written over it', {
      hint: 'Correct it, or remove it. If a later release wrote it, update agent-communications.',
    });
  }
  const { [account]: _replaced, ...others } = stored;
  if (value === null) return { ...config, aiAccounts: others };
  const reach = reachOf(value);
  if (reach === null) {
    throw new CommsError('USAGE', 'an AI account is enabled in all workspaces or in named ones', {
      details: { field: 'in' },
    });
  }
  return { ...config, aiAccounts: { ...others, [account]: reach } };
}

/**
 * `config` with this word out of every AI account's list, because the workspace it named has gone: a word left there would
 * enable those accounts again the moment someone adds that word back. It only takes out, so it allows less. It works on
 * what the file holds, so an entry this release cannot read stays unreadable and an id it does not know loses the word
 * too, and everything else in an entry, `all` included, stays as it is.
 */
export function withoutTenantInAiAccounts<C extends Config>(config: C, word: string): C {
  const stored = config.aiAccounts;
  if (!isRecord(stored)) return config;
  const accounts = Object.fromEntries(
    Object.entries(stored).map(([id, value]) => {
      const reach = isRecord(value) && Object.hasOwn(value, 'in') ? value.in : undefined;
      return [id, Array.isArray(reach) ? { ...(value as object), in: reach.filter((each) => each !== word) } : value];
    }),
  );
  return { ...config, aiAccounts: accounts };
}

/**
 * Every judge route the event service offers, by id: the hosted ones, then the person's own subscriptions' (owner
 * decision 2026-11-18), then this Mac's, a model server on this Mac (the judges design's J2). Core may not depend on the
 * event service, so it keeps this list, and `ai-accounts-domain.test.ts` holds it to the routes table: a new route fails
 * that test until it is here.
 */
export const JUDGE_ROUTE_IDS: readonly string[] = Object.freeze([
  'jev-1.13-typesafe',
  'jev-1.14-typesafe',
  'jev-1.14-openrouter',
  'jev-1.14-vercel',
  'decider-1.2-vercel',
  'decider-flash-1.2-vercel',
  'solar-decide-openrouter',
  'gpt-6-luna-openai',
  'gpt-6-luna-openrouter',
  'subscription-claude',
  'subscription-codex',
  'this-mac-ollama',
]);

/** The judge routes that run on the person's own subscription: never a default, only ever the person's own choice. */
export const SUBSCRIPTION_JUDGE_ROUTE_IDS: readonly string[] = Object.freeze([
  'subscription-claude',
  'subscription-codex',
]);

/**
 * The AI account a judging job's route runs on, or null when it is no route: a route's id ends with its account
 * (`jev-1.14-openrouter`, `subscription-claude`, `this-mac-ollama`), so the id alone says, but an id that only ends that
 * way is no route. A key's account, a subscription's on its own route (owner decision 2026-11-18), or the local model
 * server's; never Laya, which stays this machine's own kind.
 */
export function judgeRouteAccount(route: string): string | null {
  if (!JUDGE_ROUTE_IDS.includes(route)) return null;
  const account = route.slice(route.lastIndexOf('-') + 1);
  const subscription = SUBSCRIPTION_JUDGE_ROUTE_IDS.includes(route);
  return AI_ACCOUNTS.some(
    ({ id, kind, hidden }) =>
      id === account && (kind === 'key' || (kind === 'local' && !hidden) || (kind === 'subscription' && subscription)),
  )
    ? account
    : null;
}

/**
 * What each job may be: a route for judging, and one of a short closed list for the two the person asks of a model.
 * Analyse runs on the person's signed-in Claude or Codex too, as judging does (owner decision 2026-11-18): only ever their
 * own choice, never one filled in for them.
 */
const JOB_CHOICES: Readonly<Record<'describe' | 'analyse', readonly string[]>> = {
  describe: ['claude', 'openrouter', 'anthropic'],
  analyse: ['claude', 'codex', 'openrouter', 'anthropic'],
};

/** The AI account this job's value runs on, or null when it can be no value of this job. */
export function jobAccount(job: keyof TenantJobs, value: string): string | null {
  if (job === 'judging') return judgeRouteAccount(value);
  return JOB_CHOICES[job].includes(value) ? value : null;
}

/**
 * A workspace's jobs, as far as they can run (WS28): one whose account is not enabled there reads as no job, so taking an
 * account out leaves the job "Nothing available", and enabling it again brings its choice back.
 */
export function tenantJobsEnabled(config: Config, word: string): TenantJobs {
  const jobs = readTenants(config).get(word)?.jobs ?? {};
  const enabled: TenantJobs = {};
  for (const job of ['judging', 'describe', 'analyse'] as const) {
    const value = jobs[job];
    if (value === undefined) continue;
    const account = jobAccount(job, value);
    if (account !== null && aiAccountEnabledIn(config, account, word)) enabled[job] = value;
  }
  return enabled;
}

/** One sentence for each value in `aiAccounts` read as enabled nowhere, for `doctor` to show. Empty when all were read. */
export function aiAccountProblems(config: Config): readonly string[] {
  const stored = config.aiAccounts;
  if (stored === undefined) return [];
  if (!isRecord(stored)) return ['aiAccounts cannot be read, so every AI account counts as enabled nowhere'];
  const problems: string[] = [];
  for (const [id, value] of Object.entries(stored)) {
    const shown = JSON.stringify(id.slice(0, 40));
    if (reachOf(value) === null) problems.push(`AI account ${shown} cannot be read, so it counts as enabled nowhere`);
    else if (!isKnown(id))
      problems.push(`AI account ${shown} is not one this release has, so it counts as enabled nowhere`);
  }
  return problems;
}
