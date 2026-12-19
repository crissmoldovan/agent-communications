/**
 * Workspaces, as the app reads them (design 2026-11-06-workspaces §12): core's `workspaces list --json` and `workspace
 * adopt --json`, read field by field. A person reads *workspace*; code says tenant (WS16). A label is made safe to show
 * by core as it reads it, and still only ever drawn as text.
 */
import { isTenantWord } from './grammar.ts';
import { AI_ACCOUNT_IDS, type AiAccountId } from './ipc.ts';

/** What the shell shows: every workspace, or one. It only looks: nothing depends on it (WS1). */
export type TenantView = { kind: 'all' } | { kind: 'one'; word: string };

export const ALL_TENANTS: TenantView = { kind: 'all' };

/** Where the person's choice is kept, as `RAIL_KEY` is: a workspace's word, or nothing for All. */
export const TENANT_VIEW_KEY = 'agent-comms.tenant-view';

/** The workspace an account with no organisation word belongs to, which always exists (core's `TENANT_PERSONAL`). */
export const TENANT_PERSONAL = 'personal';

/** One account of a workspace, as core lists it. */
export interface TenantAccountV1 {
  name: string;
  id: string;
  platform: string;
  /**
   * Nothing places it: no stamp, and no organisation word in its name (screens rework §4a). Every check reads it as
   * Personal's by default; Workspaces' Not in a workspace lists it with Move to….
   */
  unplaced?: true;
}

/** What a workspace uses for each job (core's `TenantJobs`): ids, only where one is set. */
export interface TenantJobs {
  judging?: string;
  describe?: string;
  analyse?: string;
}

/** One workspace, as core's `TenantViewV1`. */
export interface TenantViewV1 {
  word: string;
  label: string;
  /** True when no record says it exists: a word in use, or `personal`. */
  implied: boolean;
  hasProfile: boolean;
  accounts: readonly TenantAccountV1[];
  jobs: TenantJobs;
}

/** What `workspace adopt` does or would do (core's `TenantAdoptResultV1`). */
export interface TenantAdoptV1 {
  dryRun: boolean;
  records: readonly { word: string; label: string; isNew: boolean }[];
  stamps: readonly { name: string; word: string }[];
  disagreements: readonly { name: string; stamp: string; word: string }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];

function accountOf(value: unknown): TenantAccountV1 | null {
  if (!isRecord(value)) return null;
  const name = text(value.name);
  const id = text(value.id);
  if (name === null || id === null) return null;
  const account: TenantAccountV1 = { name, id, platform: text(value.platform) ?? '' };
  return value.unplaced === true ? { ...account, unplaced: true } : account;
}

function jobsOf(value: unknown): TenantJobs {
  if (!isRecord(value)) return {};
  const jobs: TenantJobs = {};
  for (const job of ['judging', 'describe', 'analyse'] as const) {
    const id = text(value[job]);
    if (id !== null && id !== '') jobs[job] = id;
  }
  return jobs;
}

/** One workspace, read; null when it has no word the app can name. */
export function readTenant(value: unknown): TenantViewV1 | null {
  if (!isRecord(value)) return null;
  const word = text(value.word);
  if (word === null || !isTenantWord(word)) return null;
  return {
    word,
    label: text(value.label) ?? word,
    implied: value.implied === true,
    hasProfile: value.hasProfile === true,
    accounts: Array.isArray(value.accounts) ? value.accounts.flatMap((each) => accountOf(each) ?? []) : [],
    jobs: jobsOf(value.jobs),
  };
}

/** `workspaces list`, read; null when the answer is no list. */
export function readTenants(value: unknown): TenantViewV1[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((each) => readTenant(each) ?? []);
}

/** `workspace adopt`, read; null when the answer is not that. */
export function readTenantAdopt(value: unknown): TenantAdoptV1 | null {
  if (!isRecord(value) || !Array.isArray(value.records) || !Array.isArray(value.stamps)) return null;
  return {
    dryRun: value.dryRun === true,
    records: value.records.flatMap((each) => {
      if (!isRecord(each)) return [];
      const word = text(each.word);
      return word === null ? [] : [{ word, label: text(each.label) ?? word, isNew: each.isNew === true }];
    }),
    stamps: value.stamps.flatMap((each) => {
      if (!isRecord(each)) return [];
      const name = text(each.name);
      const word = text(each.word);
      return name === null || word === null ? [] : [{ name, word }];
    }),
    disagreements: Array.isArray(value.disagreements)
      ? value.disagreements.flatMap((each) => {
          if (!isRecord(each)) return [];
          const name = text(each.name);
          const stamp = text(each.stamp);
          const word = text(each.word);
          return name === null || stamp === null || word === null ? [] : [{ name, stamp, word }];
        })
      : [],
  };
}

/** Each AI account as `ai list` gives it (WS27): never a key, and Laya is left out while it is dormant. */
export interface AiAccountView {
  id: AiAccountId;
  kind: 'subscription' | 'key' | 'local';
  /** A key's slot presence, or a program's own answer once the CLI asked; null when it has not asked. */
  hasCredential: boolean | null;
  /** Where it may be used: nowhere is an empty list, and what can't be read reads as nowhere. */
  in: 'all' | readonly string[];
  /**
   * Who a subscription is signed in as, on the person's own `ai list --check` only (design 2026-11-10-account-names §4):
   * Claude's email, organisation and plan, or how Codex is signed in. Null when it wasn't said; never kept by the app.
   */
  identity?: AiIdentity | null;
}

/** Who a subscription is signed in as, as the provider's program says it: its text, shown as untrusted. */
export type AiIdentity =
  | { email: string; organisation: string | null; plan: string | null }
  | { via: 'chatgpt' | 'api-key' | 'other' };

/** A subscription's identity, read field by field; null for anything else. */
export function readAiIdentity(value: unknown): AiIdentity | null {
  if (!isRecord(value)) return null;
  const email = text(value.email);
  if (email !== null && email.trim() !== '')
    return { email, organisation: text(value.organisation), plan: text(value.plan) };
  const { via } = value;
  return via === 'chatgpt' || via === 'api-key' || via === 'other' ? { via } : null;
}

const KNOWN_AI_ACCOUNTS: ReadonlySet<string> = new Set(AI_ACCOUNT_IDS);

/** `ai list`, read; an account this app has no row for is passed over, and an answer that is no list is null. */
export function readAiAccountList(value: unknown): AiAccountView[] | null {
  if (!isRecord(value) || !Array.isArray(value.accounts)) return null;
  return value.accounts.flatMap((each): AiAccountView[] => {
    if (!isRecord(each) || typeof each.id !== 'string' || !KNOWN_AI_ACCOUNTS.has(each.id)) return [];
    const { kind } = each;
    if (kind !== 'subscription' && kind !== 'key' && kind !== 'local') return [];
    return [
      {
        id: each.id as AiAccountId,
        kind,
        hasCredential: typeof each.hasCredential === 'boolean' ? each.hasCredential : null,
        in: each.in === 'all' ? 'all' : strings(each.in),
        identity: readAiIdentity(each.identity),
      },
    ];
  });
}

/** Whether an AI account may be used in a workspace. */
export function aiEnabledIn(account: Pick<AiAccountView, 'in'> | undefined, word: string): boolean {
  if (account === undefined) return false;
  return account.in === 'all' || account.in.includes(word);
}

/** One active workflow that stops if something is taken out, as `ai uses` and `linear uses` say it. */
export interface StoppingWorkflow {
  ruleId: string;
  /** The workspace it is in; null when its accounts span two, or one is gone. */
  tenant: string | null;
  /** What it uses this for: a judge, a session or a written part. */
  uses: readonly { via: string; step: string | null }[];
}

/** The workflows in an answer of `ai uses` or `linear uses`; null when the answer is no such list. */
export function readStopping(value: unknown): StoppingWorkflow[] | null {
  if (!isRecord(value) || !Array.isArray(value.workflows)) return null;
  return value.workflows.flatMap((each): StoppingWorkflow[] => {
    if (!isRecord(each) || typeof each.ruleId !== 'string') return [];
    return [
      {
        ruleId: each.ruleId,
        tenant: text(each.tenant),
        uses: Array.isArray(each.uses)
          ? each.uses.flatMap((use) =>
              isRecord(use) && typeof use.via === 'string' ? [{ via: use.via, step: text(use.step) }] : [],
            )
          : [],
      },
    ];
  });
}

/** A Linear team a connection may use, or its key sees. */
export interface LinearTeamView {
  id: string;
  key: string;
  name: string;
}

function linearTeamsOf(value: unknown): LinearTeamView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((team) => {
    if (!isRecord(team) || typeof team.id !== 'string' || typeof team.key !== 'string') return [];
    return [{ id: team.id, key: team.key, name: text(team.name) ?? team.key }];
  });
}

/** One Linear connection, as the person's `linear list --teams` gives it (WS25). */
export interface LinearConnectionView {
  id: string;
  name: string;
  tenant: string;
  /** The Linear workspace's name. */
  organization: string;
  /** Its id, which a target names, and its URL key, which a profile's suggestion names: only on the person's own list. */
  organizationId: string | null;
  organizationUrlKey: string | null;
  /** The teams workflows may use: only on the person's own list. */
  teams: readonly LinearTeamView[] | null;
  /** Who the key belongs to, on the person's own list (0.37, account names §4): Linear's text. Null when not said. */
  viewer: { email: string; name: string } | null;
  /** How it connects (Linear app connect D9): approved with the organisation's Linear app, or a key. */
  auth: 'key' | 'app';
  /** An app connection whose renewal Linear refused needs approving again; a key's is always ready. */
  authState: 'ready' | 'needs-approval';
  /** An app connection's You in Linear: who "assign to me" means. */
  me: { id: string; name: string } | null;
}

function meOf(value: unknown): { id: string; name: string } | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null;
  return { id: value.id, name: text(value.name) ?? '' };
}

function viewerOf(value: unknown): { email: string; name: string } | null {
  if (!isRecord(value)) return null;
  const email = text(value.email);
  return email === null || email.trim() === '' ? null : { email, name: text(value.name) ?? '' };
}

/** `linear list`, read; null when the answer is no list. */
export function readLinearConnections(value: unknown): LinearConnectionView[] | null {
  if (!isRecord(value) || !Array.isArray(value.connections)) return null;
  return value.connections.flatMap((each): LinearConnectionView[] => {
    if (!isRecord(each)) return [];
    const { id, name, tenant, organization } = each;
    if (typeof id !== 'string' || typeof name !== 'string' || typeof tenant !== 'string') return [];
    return [
      {
        id,
        name,
        tenant,
        organization: typeof organization === 'string' ? organization : '',
        organizationId: text(each.organizationId),
        organizationUrlKey: text(each.organizationUrlKey),
        teams: Array.isArray(each.teams) ? linearTeamsOf(each.teams) : null,
        viewer: viewerOf(each.viewer),
        // An event service before the Linear app says neither: a key, ready.
        auth: each.auth === 'app' ? 'app' : 'key',
        authState: each.authState === 'needs-approval' ? 'needs-approval' : 'ready',
        me: meOf(each.me),
      },
    ];
  });
}

/** What `linear add --check` says a key sees, and where that Linear workspace is connected if it is. */
export interface LinearCheckV1 {
  organization: { id: string; name: string; urlKey: string };
  teams: readonly LinearTeamView[];
  connectedIn: string | null;
}

export function readLinearCheck(value: unknown): LinearCheckV1 | null {
  if (!isRecord(value) || !isRecord(value.organization)) return null;
  const { id, name, urlKey } = value.organization;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof urlKey !== 'string') return null;
  return {
    organization: { id, name, urlKey },
    teams: linearTeamsOf(value.teams),
    connectedIn: text(value.connectedIn),
  };
}

/**
 * What `linear connect --wait` says the organisation's Linear app was approved for (Linear app connect, shared interfaces):
 * the Linear workspace and its teams, as a key's check says them, and its active people, with the one whose email is
 * one of the workspace's accounts'. Every name is Linear's text.
 */
export interface LinearAppCheckView extends LinearCheckV1 {
  flowId: string;
  people: readonly { id: string; name: string; email: string }[];
  suggestedMeId: string | null;
}

export function readLinearAppCheck(value: unknown): LinearAppCheckView | null {
  const check = readLinearCheck(value);
  if (check === null || !isRecord(value) || typeof value.flowId !== 'string') return null;
  const people = Array.isArray(value.people)
    ? value.people.flatMap((each) => {
        if (!isRecord(each) || typeof each.id !== 'string') return [];
        return [{ id: each.id, name: text(each.name) ?? '', email: text(each.email) ?? '' }];
      })
    : [];
  const suggested = text(value.suggestedMeId);
  return {
    ...check,
    flowId: value.flowId,
    people,
    suggestedMeId: suggested !== null && people.some((each) => each.id === suggested) ? suggested : null,
  };
}

/** `linear connect`'s start: the flow, Linear's approval page and when it ends. Null when the answer is something else. */
export function readLinearConnectStart(value: unknown): { flowId: string; url: string; expiresAt: number } | null {
  if (!isRecord(value)) return null;
  const { flowId, url, expiresAt } = value;
  return typeof flowId === 'string' && typeof url === 'string' && typeof expiresAt === 'number'
    ? { flowId, url, expiresAt }
    : null;
}

/** What the event service's half of adoption does or would do (its `EventsTenantAdoptResultV1`). */
export interface EventsAdoptV1 {
  dryRun: boolean;
  aiAccounts: readonly { id: string; in: readonly string[] }[];
  /** What Describe it and Analyse could run on, here and enabled nowhere: the person ticks these. */
  offers: readonly string[];
  jobs: readonly { word: string; job: string; value: string }[];
  linear: { tenant: string; organization: string; teams: readonly string[] } | { needsChoice: true } | null;
  /**
   * Where it put each project, target and subscriber it placed (WS30 step 3), and why: `unplaced` went to Personal for
   * want of a word or of workflows that agree, and `disagreed` went by its word though its workflows say another.
   */
  placed: readonly AdoptPlacedV1[];
  /** Each active workflow that reaches outside its workspace, by kind and step: it stops, and nothing was moved (step 4). */
  crossing: readonly { ruleId: string; kind: string; step: string | null }[];
  /** What did not finish, in the event service's plain words: running it again finishes it. */
  unfinished: readonly { message: string; hint: string }[];
}

/** One thing adoption placed, as the event service says it. */
export interface AdoptPlacedV1 {
  kind: 'project' | 'target' | 'subscriber';
  id: string;
  tenant: string;
  how: 'word' | 'workflows' | 'unplaced' | 'disagreed';
}

const PLACED_KINDS = ['project', 'target', 'subscriber'] as const;
const PLACED_HOWS = ['word', 'workflows', 'unplaced', 'disagreed'] as const;

function placedOf(value: unknown): AdoptPlacedV1[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each): AdoptPlacedV1[] => {
    if (!isRecord(each)) return [];
    const kind = PLACED_KINDS.find((word) => word === each.kind);
    const how = PLACED_HOWS.find((word) => word === each.how);
    const id = text(each.id);
    const tenant = text(each.tenant);
    return kind === undefined || how === undefined || id === null || tenant === null ? [] : [{ kind, id, tenant, how }];
  });
}

/** `workspace adopt` from the event service, read; null when the answer is not that. */
export function readEventsAdopt(value: unknown): EventsAdoptV1 | null {
  if (!isRecord(value) || !Array.isArray(value.aiAccounts) || !Array.isArray(value.jobs)) return null;
  const { linear } = value;
  return {
    dryRun: value.dryRun === true,
    aiAccounts: value.aiAccounts.flatMap((each) =>
      isRecord(each) && typeof each.id === 'string' ? [{ id: each.id, in: strings(each.in) }] : [],
    ),
    offers: strings(value.offers),
    jobs: value.jobs.flatMap((each) => {
      if (!isRecord(each)) return [];
      const word = text(each.word);
      const job = text(each.job);
      const chosen = text(each.value);
      return word === null || job === null || chosen === null ? [] : [{ word, job, value: chosen }];
    }),
    linear: !isRecord(linear)
      ? null
      : linear.needsChoice === true
        ? { needsChoice: true }
        : typeof linear.tenant === 'string' && typeof linear.organization === 'string'
          ? {
              tenant: linear.tenant,
              organization: linear.organization,
              teams: (Array.isArray(linear.teams) ? linear.teams : []).flatMap((team) =>
                isRecord(team) && typeof team.name === 'string' ? [team.name] : [],
              ),
            }
          : null,
    placed: placedOf(value.placed),
    crossing: (Array.isArray(value.crossing) ? value.crossing : []).flatMap((each) => {
      if (!isRecord(each)) return [];
      const ruleId = text(each.ruleId);
      const kind = text(each.kind);
      return ruleId === null || kind === null ? [] : [{ ruleId, kind, step: text(each.step) }];
    }),
    unfinished: (Array.isArray(value.unfinished) ? value.unfinished : []).flatMap((each) => {
      if (!isRecord(each)) return [];
      const message = text(each.message);
      return message === null ? [] : [{ message, hint: text(each.hint) ?? '' }];
    }),
  };
}

/** Whether the event service's half of adoption has anything to show the person. */
export function eventsAdoptWaits(adopt: EventsAdoptV1): boolean {
  return (
    adopt.aiAccounts.length > 0 ||
    adopt.jobs.length > 0 ||
    adopt.offers.length > 0 ||
    adopt.linear !== null ||
    adopt.placed.length > 0 ||
    adopt.crossing.length > 0
  );
}

/**
 * The one workspace some accounts are in, by their ids (WS18); null when there are none, one has no workspace on the list,
 * or they span two. It says which workspace to name to the CLI: the wall is the event service's.
 */
export function tenantOfAccountIds(ids: readonly string[], tenants: readonly TenantViewV1[]): string | null {
  const words = new Set(
    ids.map((id) => tenants.find((tenant) => tenant.accounts.some((account) => account.id === id))?.word ?? null),
  );
  if (words.size !== 1) return null;
  return [...words][0] ?? null;
}

/** Some of This Mac's items under one workspace, or under none (`tenant` null). */
export interface WorkspaceGroup<T> {
  tenant: TenantViewV1 | null;
  items: T[];
}

/**
 * This Mac's items by the workspace each account is in, in the workspaces' order, and any in none last (S2: This Mac is
 * never filtered by the switcher, so its lists say where each is instead). A workspace with none of them is left out.
 */
export function byWorkspace<T>(
  tenants: readonly TenantViewV1[],
  items: readonly T[],
  accountOf: (item: T) => string,
): WorkspaceGroup<T>[] {
  const placed = new Set<T>();
  const groups = tenants.flatMap((tenant): WorkspaceGroup<T>[] => {
    const names = new Set(tenant.accounts.map((account) => account.name));
    const here = items.filter((item) => !placed.has(item) && names.has(accountOf(item)));
    for (const item of here) placed.add(item);
    return here.length === 0 ? [] : [{ tenant, items: here }];
  });
  const nowhere = items.filter((item) => !placed.has(item));
  return nowhere.length === 0 ? groups : [...groups, { tenant: null, items: nowhere }];
}

/** Whether adoption has anything to do: a stamp to write, or a workspace to make real. */
export function adoptionWaits(adopt: TenantAdoptV1): boolean {
  return adopt.stamps.length > 0 || adopt.records.some((record) => record.isNew);
}

/** The choice kept from last time; storage may be missing or refuse, and then it is All. */
export function readKeptView(): TenantView {
  try {
    const word = localStorage.getItem(TENANT_VIEW_KEY);
    return word !== null && isTenantWord(word) ? { kind: 'one', word } : ALL_TENANTS;
  } catch {
    return ALL_TENANTS;
  }
}

/** Keeps the choice for next time. */
export function keepView(view: TenantView): void {
  try {
    if (view.kind === 'one') localStorage.setItem(TENANT_VIEW_KEY, view.word);
    else localStorage.removeItem(TENANT_VIEW_KEY);
  } catch {
    // Not kept: the choice holds until the app quits.
  }
}

/** The letter a workspace's tile shows: its label's first, as written. */
export function tenantInitial(tenant: Pick<TenantViewV1, 'label' | 'word'>): string {
  return [...(tenant.label.trim() || tenant.word)][0] ?? '';
}

/** Where a workspace came from, in the boards' words. */
export function originOf(tenant: Pick<TenantViewV1, 'hasProfile'>): string {
  return tenant.hasProfile ? 'From a profile' : 'Made by hand';
}

// ── Profiles (design §11, WS37) ──────────────────────────────────────────────────────────────────────────────────────

/** What `org check` says (core's `OrgCheckV1`). */
export interface OrgCheckV1 {
  organisation: string;
  state: 'up-to-date' | 'file-changed' | 'file-gone' | 'cannot-read';
  /** What couldn't be read, when that is the state. It names a path, so it is shown as a file's name is. */
  problem: string | null;
  before: readonly string[];
  after: readonly string[];
  drift: readonly { detail: string; fix: string; client: string }[];
  kept: { sha256: string } | null;
  /** Whether the private copy can stand in for the file; a copy that isn't this record's isn't trusted. */
  copy: 'none' | 'trusted' | 'not-trusted';
  sha256: string | null;
}

/** What the screens read of `org show` (core's `OrganisationView`): never a secret, and never the file's bytes. */
export interface OrgViewV1 {
  organisation: string;
  label: string;
  path: string;
  sha256: string;
  gmail: { active: string | null; mailboxes: readonly string[] } | null;
  slack: { workspaceName: string; hasRead: boolean; hasSend: boolean } | null;
  accounts: readonly string[];
  kept: { sha256: string } | null;
  suggests: readonly { urlKey: string; label: string; teams: readonly string[] }[];
  /** The Linear app the profile names (Linear app connect D1): connecting is then one approval in the browser. */
  linearApp: LinearAppView | null;
}

/** A profile's Linear app: its client id, which is no secret, and the port its approval comes back to. */
export interface LinearAppView {
  clientId: string;
  redirectPort: number;
}

function linearAppOf(value: unknown): LinearAppView | null {
  if (!isRecord(value)) return null;
  const { clientId, redirectPort } = value;
  return typeof clientId === 'string' && /^[0-9a-f]{32}$/u.test(clientId) && Number.isInteger(redirectPort)
    ? { clientId, redirectPort: redirectPort as number }
    : null;
}

export function readOrgCheck(value: unknown): OrgCheckV1 | null {
  if (!isRecord(value)) return null;
  const organisation = text(value.organisation);
  const { state } = value;
  if (
    organisation === null ||
    (state !== 'up-to-date' && state !== 'file-changed' && state !== 'file-gone' && state !== 'cannot-read')
  ) {
    return null;
  }
  return {
    organisation,
    state,
    before: strings(value.before),
    after: strings(value.after),
    drift: Array.isArray(value.drift)
      ? value.drift.flatMap((each) => {
          if (!isRecord(each)) return [];
          const detail = text(each.detail);
          return detail === null ? [] : [{ detail, fix: text(each.fix) ?? '', client: text(each.client) ?? '' }];
        })
      : [],
    kept: isRecord(value.kept) && text(value.kept.sha256) !== null ? { sha256: value.kept.sha256 as string } : null,
    // Fails closed: a copy nobody vouches for is never read as one that is.
    copy: value.copy === 'trusted' ? 'trusted' : value.copy === 'none' ? 'none' : 'not-trusted',
    problem: text(value.problem),
    sha256: text(value.sha256),
  };
}

export function readOrgView(value: unknown): OrgViewV1 | null {
  if (!isRecord(value)) return null;
  const organisation = text(value.organisation);
  const source = isRecord(value.source) ? value.source : {};
  const path = text(source.path);
  const sha256 = text(value.sha256);
  if (organisation === null || path === null || sha256 === null) return null;
  const { gmail, slack } = value;
  return {
    organisation,
    label: text(value.label) ?? organisation,
    path,
    sha256,
    gmail: isRecord(gmail)
      ? {
          active: text(gmail.active),
          mailboxes: Array.isArray(gmail.generations)
            ? gmail.generations.flatMap((each) => (isRecord(each) ? strings(each.mailboxes) : []))
            : [],
        }
      : null,
    slack: isRecord(slack)
      ? {
          workspaceName: text(slack.workspaceName) ?? '',
          hasRead: isRecord(slack.apps) && isRecord(slack.apps.read),
          hasSend: isRecord(slack.apps) && isRecord(slack.apps.send),
        }
      : null,
    accounts: strings(value.accounts),
    kept: isRecord(value.kept) && text(value.kept.sha256) !== null ? { sha256: value.kept.sha256 as string } : null,
    suggests: Array.isArray(value.suggests)
      ? value.suggests.flatMap((each) => {
          if (!isRecord(each)) return [];
          const urlKey = text(each.urlKey);
          return urlKey === null ? [] : [{ urlKey, label: text(each.label) ?? urlKey, teams: strings(each.teams) }];
        })
      : [],
    linearApp: linearAppOf(value.linearApp),
  };
}

/** A fingerprint a person compares by eye: a SHA-256's first twelve digits, in threes of four. */
export function fingerprintOf(sha256: string): string {
  return (sha256.slice(0, 12).match(/.{1,4}/gu) ?? []).join(' ');
}

/**
 * What a profile brings, as core says it with its pending change (core's `bringsOf`, held to its shape in Rust): facts,
 * each string the file's own words, drawn as text from outside. No secret and no id.
 */
export interface ProfileBringsV1 {
  google: { serves: 'any' | readonly string[] } | null;
  slack: { team: string; apps: readonly ('read' | 'send')[]; agent: boolean } | null;
  linear: readonly { label: string; teams: readonly string[] }[];
  updates: { max: 'every-14-days' | 'never' | null; background: false | null } | null;
}

/** Which profile a prepared change read: its word, its label and its file's SHA-256, and what it brings when said. */
export interface PendingProfileV1 {
  organisation: string;
  label: string;
  sha256: string;
  brings: ProfileBringsV1 | null;
}

/** What a profile brings, read field by field; null when it is not that shape. */
export function readProfileBrings(value: unknown): ProfileBringsV1 | null {
  if (!isRecord(value) || !Array.isArray(value.linear)) return null;
  const { google, slack, updates } = value;
  const serves = isRecord(google) ? (google.serves === 'any' ? 'any' : strings(google.serves)) : null;
  const apps = isRecord(slack) ? strings(slack.apps).filter((app) => app === 'read' || app === 'send') : [];
  const team = isRecord(slack) ? text(slack.team) : null;
  const max = isRecord(updates) && (updates.max === 'every-14-days' || updates.max === 'never') ? updates.max : null;
  return {
    google: serves === null || (serves !== 'any' && serves.length === 0) ? null : { serves },
    slack:
      isRecord(slack) && team !== null
        ? { team, apps: apps as ('read' | 'send')[], agent: slack.agent === true }
        : null,
    linear: value.linear.flatMap((each) => {
      if (!isRecord(each)) return [];
      const label = text(each.label);
      return label === null ? [] : [{ label, teams: strings(each.teams) }];
    }),
    updates: isRecord(updates) ? { max, background: updates.background === false ? false : null } : null,
  };
}

/**
 * The fields core gives with a profile's pending change, or null: the step that needs them then refuses to go on. They are
 * never read from the preview, whose lines quote the file's path and are cut to fit.
 */
export function readPendingProfile(value: unknown): PendingProfileV1 | null {
  if (!isRecord(value)) return null;
  const organisation = text(value.organisation);
  const label = text(value.label);
  const sha256 = text(value.sha256);
  return organisation === null || label === null || sha256 === null || !/^[0-9a-f]{64}$/u.test(sha256)
    ? null
    : { organisation, label, sha256, brings: readProfileBrings(value.brings) };
}

/** A path's last part, and the folder it is in, with the person's home as `~`. */
export function fileAndFolder(path: string, home: string | null): { file: string; folder: string } {
  const at = path.lastIndexOf('/');
  const folder = at <= 0 ? '/' : path.slice(0, at);
  const shown =
    home !== null && (folder === home || folder.startsWith(`${home}/`)) ? `~${folder.slice(home.length)}` : folder;
  return { file: path.slice(at + 1), folder: shown };
}
