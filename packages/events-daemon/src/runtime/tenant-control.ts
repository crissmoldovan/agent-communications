import { realpath } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import {
  AI_ACCOUNTS,
  CommsError,
  type Config,
  type ConfigStore,
  readAiAccounts,
  readTenants,
  TENANT_PERSONAL,
  tenantOfAccountId,
  withAiAccount,
} from '@agentcomms/core';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { aiAccountsUsedBy } from '../domain/ai-accounts.ts';
import type { LinearConnectionTeam } from '../domain/linear-connections.ts';
import type { EventSecretProvider } from '../domain/providers.ts';
import { type WallRef, wallRefs } from '../domain/wall-refs.ts';
import { placeAdoptedProject, placeItem, settleWorkspaces, tenantOfItem } from '../store/tenant-items.ts';
import { isInside } from './agent-sessions.ts';
import { activeRuleDocuments } from './ai-accounts.ts';
import type { B3SecretControl } from './b3-secret-control.ts';
import {
  hasLinearConnections,
  type LinearConnections,
  linearKeySlot,
  unreadableLinearConnections,
  workspacesUsingLinear,
} from './linear-connections.ts';
import { holdersOf, readProjectHolders } from './project-holders.ts';
import { boundWallHome, type WallPreview, wallContext, wallProblems, workspaceOfLiveAccounts } from './wall.ts';

/*
 * What the event service reads for adoption's second half (design 2026-11-06-workspaces WS30 step 5). The service reads the
 * configuration and its own tables and writes neither here: the CLI asks this, checks each subscription's sign-in in the
 * person's process, and writes the configuration with the consent paths it lists.
 *
 * Its steps 3 and 4 write only this service's own tables: where each project, target and subscriber belongs, and the list of
 * what crosses, which moves nothing (WS15, WS21). They come before Linear, and Linear failing stops neither.
 *
 * Its Linear step (WS30 step 6, §13) writes only the event service's own table and key slot, so it runs here: the one key
 * in the old slot becomes one connection, re-sealed. The slot keeps it until `linear key` or the last `linear remove` retires
 * it, and from the first connection on it decides nothing (§13).
 */

/** Each AI account the active workflows use, with the workspaces they are in, and which accounts hold a key. */
export interface TenantAdoptPlanV1 {
  readonly uses: readonly { readonly id: string; readonly in: readonly string[] }[];
  readonly keys: readonly string[];
}

/**
 * A workflow counts in the workspace of each of its trigger accounts, since a run's own account decides whether its judge
 * is asked. An account this file no longer has is in none. Describe it and Analyse leave no record, so they are not here.
 */
export function tenantAdoptPlan(
  database: DatabaseSync,
  config: Config,
  keys: readonly { readonly provider: EventSecretProvider; readonly hasKey: boolean }[],
): TenantAdoptPlanV1 {
  const used = new Map<string, Set<string>>();
  for (const rule of activeRuleDocuments(database)) {
    const tenants = rule.source.accountIds.flatMap((id) => tenantOfAccountId(config, id) ?? []);
    for (const { account } of aiAccountsUsedBy(rule)) {
      const reach = used.get(account) ?? new Set<string>();
      for (const tenant of tenants) reach.add(tenant);
      used.set(account, reach);
    }
  }
  return {
    uses: AI_ACCOUNTS.flatMap(({ id }) => {
      const reach = used.get(id);
      return reach === undefined || reach.size === 0 ? [] : [{ id, in: [...reach].sort() }];
    }),
    keys: AI_ACCOUNTS.filter(({ id }) => keys.some(({ provider, hasKey }) => provider === id && hasKey)).map(
      ({ id }) => id,
    ),
  };
}

/** What belongs to a workspace on this side, as counts, and how many Linear connections on this Mac can't be read. */
export interface TenantUsesV1 {
  readonly projects: number;
  readonly targets: number;
  readonly subscribers: number;
  readonly linear: number;
  readonly workflows: number;
  readonly unreadableLinear: number;
}

export function tenantUses(database: DatabaseSync, config: Config, word: string): TenantUsesV1 {
  const count = (sql: string, ...values: string[]): number =>
    (database.prepare(sql).get(...values) as { readonly n: number }).n;
  return {
    projects: count('SELECT COUNT(*) AS n FROM projects WHERE tenant = ?', word),
    // Only what is still there: `workspace remove` refuses on these, and what has gone can't be taken out of a workspace.
    targets: count(
      `SELECT COUNT(*) AS n FROM tenant_items AS item
        WHERE item.kind = 'target' AND item.tenant = ?
          AND EXISTS (SELECT 1 FROM target_versions AS version WHERE version.target_id = item.id AND version.revoked_at IS NULL)`,
      word,
    ),
    subscribers: count(
      `SELECT COUNT(*) AS n FROM tenant_items AS item
        WHERE item.kind = 'subscriber' AND item.tenant = ?
          AND EXISTS (SELECT 1 FROM subscriber_versions AS version WHERE version.subscriber_id = item.id AND version.revoked_at IS NULL)`,
      word,
    ),
    linear: count('SELECT COUNT(*) AS n FROM linear_connections WHERE tenant = ?', word),
    workflows: activeRuleDocuments(database).filter(
      (rule) => workspaceOfLiveAccounts(config, rule.source.accountIds) === word,
    ).length,
    unreadableLinear: unreadableLinearConnections(database),
  };
}

/**
 * What adoption's Linear step did, or would do: where it connects and the teams workflows may use there, that the person must
 * say, or nothing to do.
 */
export type TenantAdoptLinearV1 =
  | { readonly tenant: string; readonly organization: string; readonly teams: readonly LinearConnectionTeam[] }
  | { readonly needsChoice: true }
  | null;

/** Where adoption put something, and why. `unplaced` and `disagreed` are the ones the person should look at. */
export interface TenantAdoptPlacedV1 {
  readonly kind: 'project' | 'target' | 'subscriber';
  readonly id: string;
  readonly tenant: string;
  readonly how: 'word' | 'workflows' | 'unplaced' | 'disagreed';
}

/** One thing an active workflow names past the wall: it stops, and nothing was moved to hide it (WS21). */
export interface TenantAdoptCrossingV1 {
  readonly ruleId: string;
  readonly kind: WallRef['kind'];
  readonly step: string | null;
}

/** A step that did not finish, in plain words, with what to do. What else adoption did stands, and it runs again safely. */
export interface TenantAdoptUnfinishedV1 {
  readonly step: 'linear';
  readonly message: string;
  readonly reason: string | null;
  readonly hint: string;
}

export interface TenantAdoptApplyResultV1 {
  readonly placed: readonly TenantAdoptPlacedV1[];
  readonly crossing: readonly TenantAdoptCrossingV1[];
  readonly linear: TenantAdoptLinearV1;
  readonly unfinished: readonly TenantAdoptUnfinishedV1[];
}

/** The word in use that is a whole segment of these, or null with none, or with two that disagree. */
function wordIn(texts: readonly string[], words: readonly string[]): string | null {
  const found = new Set<string>();
  for (const text of texts) {
    const lower = text.toLowerCase();
    for (const word of words) {
      const escaped = word.replace(/[-]/gu, '\\-');
      if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'u').test(lower)) found.add(word);
    }
  }
  const [only] = found;
  return found.size === 1 && only !== undefined ? only : null;
}

const decide = (
  word: string | null,
  named: ReadonlySet<string | null> | undefined,
): Pick<TenantAdoptPlacedV1, 'tenant' | 'how'> => {
  const [only] = named ?? [];
  const agreed = named?.size === 1 && only !== undefined && only !== null ? only : null;
  if (word !== null) return { tenant: word, how: (named?.size ?? 0) === 0 || agreed === word ? 'word' : 'disagreed' };
  if (agreed !== null) return { tenant: agreed, how: 'workflows' };
  return { tenant: TENANT_PERSONAL, how: 'unplaced' };
};

/** The display name a stored target or subscriber document has, if it has one. */
function nameIn(document: string): string | null {
  try {
    const { name } = JSON.parse(document) as { name?: unknown };
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

/**
 * Where each thing not yet placed belongs (WS30 step 3): a whole segment of its id, name or repo owner that is a word in use;
 * else the workspace of the workflows that name it, if they agree; else `personal`, listed. Where the word and the workflows
 * disagree it goes by the word, and is listed. Reads only. A project is only ever asked about while nothing has placed it, so
 * one the person has placed, wherever they put it, is never moved, and one they only edited is still asked about.
 *
 * A project that would nest with one in another workspace stays `personal`, listed: the wall reads folders by what holds them,
 * so that would let one workspace reach into the other, and `project update` refuses the same. A project at the home folder,
 * which a person placed, is the one that may hold another workspace's (discover projects design §7.4), and a workflow's
 * folder names only the nearest project that holds it.
 */
async function placementsOf(database: DatabaseSync, config: Config): Promise<readonly TenantAdoptPlacedV1[]> {
  const words = [...readTenants(config).keys()];
  const projects = database
    .prepare('SELECT id, name, repo FROM projects WHERE placed_by IS NULL ORDER BY id')
    .all() as unknown as readonly {
    readonly id: string;
    readonly name: string;
    readonly repo: string | null;
  }[];
  const folderRows = database
    .prepare(
      `SELECT folder.folder, project.id, project.tenant FROM project_folders AS folder
         JOIN projects AS project ON project.id = folder.project_id
        WHERE folder.made_by_run IS NULL`,
    )
    .all() as unknown as readonly { readonly folder: string; readonly id: string; readonly tenant: string }[];
  // A stored folder that now leads elsewhere holds nothing, as the wall reads it; one not there is taken at its words.
  const folders = (
    await Promise.all(
      folderRows.map(async (row) => ({ ...row, real: await realpath(row.folder).catch(() => row.folder) })),
    )
  ).filter(({ real, folder }) => real === folder);
  // Asked only when there is a project to place, or a folder to name one by: the owner says where the home is.
  const home = folderRows.length === 0 ? null : await boundWallHome(database);
  const holders = await readProjectHolders(database, (path) => realpath(path).catch(() => null));
  // Which workspaces' workflows name each thing, a workflow with no one workspace counting as none of them.
  const named = new Map<string, Set<string | null>>();
  const name = (key: string, tenant: string | null): void => {
    const set = named.get(key) ?? new Set<string | null>();
    set.add(tenant);
    named.set(key, set);
  };
  for (const rule of activeRuleDocuments(database)) {
    let refs: readonly WallRef[];
    try {
      refs = wallRefs(rule);
    } catch {
      continue;
    }
    const tenant = workspaceOfLiveAccounts(config, rule.source.accountIds);
    for (const ref of refs) {
      if (ref.kind === 'target') name(`target:${ref.targetId}`, tenant);
      if (ref.kind === 'subscriber') name(`subscriber:${ref.subscriberId}`, tenant);
      if (ref.kind === 'project') name(`project:${ref.projectId}`, tenant);
      if (ref.kind === 'folder') {
        const real = await realpath(ref.path).catch(() => ref.path);
        // The nearest that holds it, of every project's folders, roots and run worktrees (security review of §7, 1).
        const [nearest] = holdersOf(holders, real, home, true);
        if (nearest !== undefined) name(`project:${nearest.projectId}`, tenant);
      }
    }
  }
  const placed: TenantAdoptPlacedV1[] = [];
  const chosen = new Map<string, Pick<TenantAdoptPlacedV1, 'tenant' | 'how'>>();
  for (const { id, name: shown, repo } of projects) {
    const owner = repo?.split('/')[1];
    chosen.set(
      id,
      decide(wordIn([id, shown, ...(owner === undefined ? [] : [owner])], words), named.get(`project:${id}`)),
    );
  }
  const finalOf = (id: string, stored: string): string => chosen.get(id)?.tenant ?? stored;
  // Until nothing changes: one that drops to `personal` can leave another nesting with it, whichever was asked about first.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, where] of chosen) {
      if (where.how === 'unplaced') continue;
      const mine = folders.filter((row) => row.id === id);
      const nests = folders.some(
        (other) =>
          other.id !== id &&
          finalOf(other.id, other.tenant) !== where.tenant &&
          mine.some(
            ({ real }) =>
              real !== other.real &&
              (isInside(real, other.real) || isInside(other.real, real)) &&
              // A project at the home folder holding it is the one nesting allowed across workspaces.
              !(home !== null && other.real === home.real && isInside(real, home.real)) &&
              !(home !== null && real === home.real && isInside(other.real, real)),
          ),
      );
      if (nests) {
        chosen.set(id, { tenant: TENANT_PERSONAL, how: 'unplaced' });
        changed = true;
      }
    }
  }
  for (const [id, where] of chosen) placed.push({ kind: 'project', id, ...where });
  const unplaced = (table: string, column: string, kind: 'target' | 'subscriber') =>
    database
      .prepare(
        `SELECT version.${column} AS id, version.document FROM ${table} AS version
          WHERE version.revoked_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM tenant_items AS item WHERE item.kind = ? AND item.id = version.${column})
          ORDER BY version.${column}, version.version`,
      )
      .all(kind) as unknown as readonly { readonly id: string; readonly document: string }[];
  for (const kind of ['target', 'subscriber'] as const) {
    const rows =
      kind === 'target'
        ? unplaced('target_versions', 'target_id', kind)
        : unplaced('subscriber_versions', 'subscriber_id', kind);
    const seen = new Set<string>();
    for (const { id, document } of rows) {
      if (seen.has(id)) continue;
      seen.add(id);
      // A dry-run target touches nothing, and the wall asks nothing of it.
      if (kind === 'target' && (JSON.parse(document) as { kind?: unknown }).kind === 'dry-run') continue;
      const shown = nameIn(document);
      placed.push({
        kind,
        id,
        ...decide(wordIn([id, ...(shown === null ? [] : [shown])], words), named.get(`${kind}:${id}`)),
      });
    }
  }
  return placed;
}

const previewOf = (placed: readonly TenantAdoptPlacedV1[]): WallPreview => ({
  items: new Map(
    placed.filter(({ kind }) => kind !== 'project').map(({ kind, id, tenant }) => [`${kind}:${id}`, tenant]),
  ),
  projects: new Map(placed.filter(({ kind }) => kind === 'project').map(({ id, tenant }) => [id, tenant])),
});

/** Every active workflow's crossings (WS30 step 4): listed, and stopped by the wall where it stands. Nothing is moved. */
async function crossingsOf(
  database: DatabaseSync,
  config: Config,
  preview: WallPreview | undefined,
): Promise<readonly TenantAdoptCrossingV1[]> {
  const context = wallContext(database, config, preview);
  const rows = database
    .prepare(
      `SELECT rule.rule_id, rule.document
         FROM active_versions AS active
         JOIN rule_versions AS rule
           ON active.kind = 'rule' AND active.object_id = rule.rule_id AND active.version = rule.version
        ORDER BY rule.rule_id`,
    )
    .all() as unknown as readonly { readonly rule_id: string; readonly document: string }[];
  const crossing: TenantAdoptCrossingV1[] = [];
  for (const { rule_id: ruleId, document } of rows) {
    let rule: CanonicalFullRuleDocument;
    try {
      rule = canonicalFullRuleDocument(JSON.parse(document));
    } catch {
      // A version this release cannot read reaches something nobody here can name, as the wall says of it.
      crossing.push({ ruleId, kind: 'trigger-accounts', step: null });
      continue;
    }
    for (const { kind, step } of await wallProblems(rule, context)) crossing.push({ ruleId, kind, step });
  }
  return crossing;
}

/** The configuration as it would read with what this run would enable, for its preview: the CLI writes it only on a real run. */
function withEnabling(
  config: Config,
  enabling: readonly { readonly id: string; readonly in: readonly string[] }[],
): Config {
  let after = config;
  for (const { id, in: words } of enabling) {
    const had = readAiAccounts(after).get(id)?.in ?? [];
    if (had !== 'all') after = withAiAccount(after, id, { in: [...new Set([...had, ...words])] });
  }
  return after;
}

/**
 * Every team an active workflow's Linear target names: what the person has approved. A stored target nobody approved chooses
 * nothing, and anyone's client can store one.
 */
function teamsActiveWorkflowsName(database: DatabaseSync): ReadonlySet<string> {
  const teams = new Set<string>();
  for (const rule of activeRuleDocuments(database))
    for (const target of rule.targets)
      if (target.kind === 'linear' || target.kind === 'linear-change') teams.add(target.team.id);
  return teams;
}

interface TenantAdoptDeps {
  readonly database: DatabaseSync;
  /** One write transaction, for what this places. */
  readonly immediate: <T>(work: () => T) => T;
  readonly config: Pick<ConfigStore, 'load'>;
  readonly connections: Pick<LinearConnections, 'list' | 'check' | 'addSeen'>;
  readonly slot: Pick<B3SecretControl, 'linearSlotKey' | 'withLinearSlotKey'>;
  readonly now?: (() => number) | undefined;
}

/**
 * A choice the workflows or the file refuse, said before anything else happens: that is the person's word being refused, not
 * Linear failing, and running it again with another word should find this run left nothing half done. It is only asked while a
 * key is waiting to be connected. A slot that can't be read is the Linear step's to say.
 */
async function assertLinearChoice(deps: TenantAdoptDeps, config: Config, tenant: string | undefined): Promise<void> {
  if (tenant === undefined) return;
  const key = await deps.slot.linearSlotKey().catch(() => null);
  if (key === null) return;
  if (deps.connections.list().some(({ id }) => linearKeySlot(deps.database, id)?.secretDigest === key.secretDigest))
    return;
  if (!readTenants(config).has(tenant)) throw new CommsError('NOT_FOUND', `no workspace called "${tenant}"`);
  const using = [...workspacesUsingLinear(deps.database, config)];
  const [only] = using;
  if (using.length === 1 && tenant !== only)
    throw new CommsError('USAGE', `the workflows that use this key are in ${only}, so it is connected there`, {
      details: { reason: 'LINEAR_WORKFLOWS_SAY', tenant: only },
    });
}

/**
 * The one key becomes one connection (WS30 step 6), in the workspace of the workflows that use it. If they say none, or
 * two, the person chooses, and nothing is written until they do. With the key connected already, by adoption or by hand,
 * there is nothing to do, so running it again changes nothing. A dry run asks Linear, and writes nothing.
 */
async function adoptLinear(
  deps: TenantAdoptDeps,
  config: Config,
  request: { readonly dryRun: boolean; readonly tenant?: string | undefined },
): Promise<TenantAdoptLinearV1> {
  const { database, connections, slot } = deps;
  // Once this Mac has moved over, only the person's own word connects the slot's key: a disconnect must stay one (§13).
  if (request.tenant === undefined && hasLinearConnections(database)) return null;
  const key = await slot.linearSlotKey();
  if (key === null) return null;
  const holding = connections.list().some(({ id }) => linearKeySlot(database, id)?.secretDigest === key.secretDigest);
  if (holding) return null;
  const seen = await connections.check(key.material);
  if (seen.connectedIn !== null) return null;
  const using = [...workspacesUsingLinear(database, config)];
  const [only] = using;
  const tenant = using.length === 1 ? only : request.tenant;
  if (tenant === undefined) return { needsChoice: true };
  const named = teamsActiveWorkflowsName(database);
  const teams: readonly LinearConnectionTeam[] = seen.teams.filter(({ id }) => named.has(id));
  const organization = seen.organization.name;
  if (request.dryRun) return { tenant, organization, teams };
  const added = await slot.withLinearSlotKey(key.secretDigest, (material) =>
    connections.addSeen({
      tenant,
      name: seen.organization.urlKey,
      organization: seen.organization,
      teams,
      viewer: seen.viewer,
      key: material,
    }),
  );
  if (added === null)
    throw new CommsError('TRANSIENT', 'the Linear key changed while this was running, so nothing was connected', {
      details: { reason: 'LINEAR_KEY_CHANGED' },
      hint: 'Run this again. What is already done stays done.',
    });
  return { tenant, organization, teams };
}

/** What a Linear step that stopped says, whatever stopped it: nothing here can be a key, as no error from Linear's client holds one. */
function linearUnfinished(error: unknown): TenantAdoptUnfinishedV1 {
  const known = error instanceof CommsError;
  const reason = known && typeof error.details?.reason === 'string' ? error.details.reason : null;
  return {
    step: 'linear',
    message: `The Linear key was not connected: ${known ? error.message : 'something went wrong while it was tried'}`,
    reason,
    hint: known && error.hint !== undefined ? error.hint : 'Run this again. What is already done stays done.',
  };
}

/** What an audit line says didn't finish, in closed words and never a key; null when it all did. */
export function adoptionLeft(result: Pick<TenantAdoptApplyResultV1, 'unfinished'>): string | null {
  const [first] = result.unfinished;
  return first === undefined ? null : `${first.step} did not finish${first.reason === null ? '' : `: ${first.reason}`}`;
}

/**
 * Adoption's event service half: place (step 3), then Linear (step 6), then list what crosses (step 4), so the list says what is
 * true once Linear is done. Linear can only ever add to what didn't finish: a revoked old key fails every run, and must not stop
 * the rest of them. A dry run writes nothing, and reads as if it had. `enabling` is what the CLI would enable, for that read.
 */
export async function tenantAdoptApply(
  deps: TenantAdoptDeps,
  request: {
    readonly dryRun: boolean;
    readonly tenant?: string | undefined;
    readonly enabling?: readonly { readonly id: string; readonly in: readonly string[] }[] | undefined;
  },
): Promise<TenantAdoptApplyResultV1> {
  const { database } = deps;
  const config = await deps.config.load();
  await assertLinearChoice(deps, config, request.tenant);
  const planned = await placementsOf(database, config);
  let placed = planned;
  if (!request.dryRun) {
    const now = (deps.now ?? Date.now)();
    // Worked out again under the lock's one rule: what is no longer there to place, because a person just placed it, is left.
    placed = deps.immediate(() => {
      const done = planned.filter(({ kind, id, tenant }) => {
        if (kind === 'project') return placeAdoptedProject(database, id, tenant, now);
        if (tenantOfItem(database, kind, id) !== null) return false;
        placeItem(database, kind, id, tenant, now);
        return true;
      });
      // From here the wall's stops are stops: what was waiting for this is asked again, and goes out or ends.
      settleWorkspaces(database, now);
      return done;
    });
  }
  const unfinished: TenantAdoptUnfinishedV1[] = [];
  let linear: TenantAdoptLinearV1 = null;
  try {
    linear = await adoptLinear(deps, config, request);
  } catch (error) {
    unfinished.push(linearUnfinished(error));
  }
  const connects =
    linear !== null && 'tenant' in linear
      ? { tenant: linear.tenant, teams: linear.teams.map(({ id }) => id) }
      : undefined;
  const crossing = await crossingsOf(
    database,
    request.dryRun ? withEnabling(config, request.enabling ?? []) : config,
    request.dryRun ? { ...previewOf(planned), linear: connects } : undefined,
  );
  return { placed, crossing, linear, unfinished };
}
