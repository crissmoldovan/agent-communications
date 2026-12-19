import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  CommsError,
  type Config,
  type ConfigStore,
  parseOrganisation,
  readTenants,
  tenantOfAccountId,
} from '@agentcomms/core';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import {
  canonicalLinearConnection,
  canonicalLinearViewer,
  LINEAR_CONNECTION_NAME_MAX,
  type LinearConnectionOrganization,
  type LinearConnectionSummaryV1,
  type LinearConnectionTeam,
  type LinearConnectionV1,
  type LinearConnectionViewer,
  linearConnectionOwner,
} from '../domain/linear-connections.ts';
import { isLinearConnectionId } from '../domain/linear-target.ts';
import { type EventSecretStore, providerSecretOwner } from '../store/event-secrets.ts';
import type { EventRecordCipher } from '../store/records.ts';
import { activeRuleDocuments } from './ai-accounts.ts';
import type { LinearClient } from './linear-client.ts';
import { readLinearWorkspace } from './linear-integration.ts';
import {
  decodeLinearBundle,
  encodeLinearBundle,
  type LinearApprovedFlow,
  type LinearTokenBundle,
  type LinearTokenTransport,
  linearBearer,
  refreshLinearTokens,
} from './linear-oauth.ts';
import { removeConnectionIssuesInTransaction } from './workflow/conversation-issues.ts';
import type { WriterQuiescer } from './writer-quiescer.ts';

/*
 * Linear connections (design 2026-11-06-workspaces WS5, WS25, WS26): a workspace holds none, one or several, each one
 * Linear workspace with a key of its own, and one Linear workspace belongs to one workspace on this Mac.
 *
 * `linearKey` is the only reader of a connection's key (WS20.4), asked with a workspace, and it answers nothing before it
 * has read a thing when the connection is another workspace's. `test/ai-keys-guard.test.ts` holds that to the slot. A key
 * here goes to Linear's one pinned endpoint, or into its sealed slot. It is never kept in memory past the call, and never
 * printed, logged or put in a result.
 *
 * A connection this release cannot read counts as none: a reader that cannot read allows less, and never throws.
 *
 * Whose key a connection holds (design 2026-11-10-account-names §3) is Linear's word, kept as Linear said it when the
 * connection was added or its key last replaced. Only the person's own list carries it, beside the teams; a stored one this
 * release cannot read is left out, and the connection is read as ever. A connection made before it was kept is asked
 * about from the person's own list, at most once a day (`fillMissingViewers`).
 */

const PURPOSE = 'linear-key';
/** An app connection's slot: its Linear app's tokens, as one bundle (design 2026-11-26-linear-app-connect D4). */
const APP_PURPOSE = 'linear-app';
/** How long before its access ends an app connection's is renewed (D5). */
export const LINEAR_RENEW_WITHIN_MS: number = 10 * 60_000;

/** The `meta` row that says this Mac has moved over to connections. Nothing takes it back: see `hasLinearConnections`. */
const MOVED_OVER = 'linear_moved_over';

/** The `meta` row, one per connection, that says when the person's list last asked Linear whose key it holds. */
const VIEWER_ASKED = 'linear_viewer_asked:';

/** How often the person's list may ask Linear whose key a connection holds, while it says nobody's: once a day. */
export const LINEAR_VIEWER_ASK_EVERY_MS: number = 24 * 60 * 60 * 1000;

/** How long the person's list waits for Linear's answer before it reads as it stands. */
export const LINEAR_VIEWER_ASK_WAIT_MS: number = 10_000;

interface ConnectionRow {
  readonly id: string;
  readonly tenant: string;
  readonly name: string;
  readonly organization_id: string;
  readonly organization_name: string;
  readonly organization_url_key: string;
  readonly teams: string;
  readonly viewer_email: string | null;
  readonly viewer_name: string | null;
  readonly auth: string;
  readonly app_client_id: string | null;
  readonly me_id: string | null;
  readonly me_name: string | null;
  readonly auth_state: string;
  readonly created_at: number;
  readonly updated_at: number;
}

/** Whose key it is, from its row: absent with none, and absent too, not the connection, when it cannot be read. */
function viewerOf(row: ConnectionRow): LinearConnectionViewer | undefined {
  if (row.viewer_email === null || row.viewer_email === undefined) return undefined;
  try {
    return canonicalLinearViewer({ email: row.viewer_email, name: row.viewer_name });
  } catch {
    return undefined;
  }
}

function fromRow(row: ConnectionRow): LinearConnectionV1 | null {
  const viewer = viewerOf(row);
  if (row.auth === 'app' && (row.app_client_id === null || row.app_client_id === undefined)) return null;
  try {
    return canonicalLinearConnection({
      id: row.id,
      tenant: row.tenant,
      name: row.name,
      organization: { id: row.organization_id, name: row.organization_name, urlKey: row.organization_url_key },
      teams: JSON.parse(row.teams),
      ...(viewer === undefined ? {} : { viewer }),
      auth: row.auth,
      authState: row.auth_state,
      // An app connection with no app client id, or none that says who you are, is one this release cannot read.
      ...(row.auth === 'app' ? { me: { id: row.me_id, name: row.me_name } } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  } catch {
    return null;
  }
}

/** One connection, or null when there is none or it cannot be read. */
export function readLinearConnection(database: DatabaseSync, id: string): LinearConnectionV1 | null {
  if (!isLinearConnectionId(id)) return null;
  const row = database.prepare('SELECT * FROM linear_connections WHERE id = ?').get(id) as unknown as
    | ConnectionRow
    | undefined;
  return row === undefined ? null : fromRow(row);
}

/** Every connection this release can read, by workspace and then by name. */
export function readLinearConnections(database: DatabaseSync): readonly LinearConnectionV1[] {
  const rows = database
    .prepare('SELECT * FROM linear_connections ORDER BY tenant, name')
    .all() as unknown as readonly ConnectionRow[];
  return rows.flatMap((row) => fromRow(row) ?? []);
}

/** How many connections' rows this release cannot read: each counts as none, and `doctor` says so. */
export function unreadableLinearConnections(database: DatabaseSync): number {
  const rows = database.prepare('SELECT * FROM linear_connections').all() as unknown as readonly ConnectionRow[];
  return rows.filter((row) => fromRow(row) === null).length;
}

/**
 * Whether this Mac has moved over to connections: it holds one, a readable one or not, or it ever has. From then on the old
 * slot decides nothing (§13). "No connection" must not read as "not moved over yet", or disconnecting the last one would
 * reopen Linear, through the key the person was told had gone.
 */
export function hasLinearConnections(database: DatabaseSync): boolean {
  return (
    database.prepare('SELECT 1 AS present FROM meta WHERE key = ?').get(MOVED_OVER) !== undefined ||
    database.prepare('SELECT 1 AS present FROM linear_connections LIMIT 1').get() !== undefined
  );
}

/** Says this Mac has moved over, for good. Written when a connection's key is sealed, and again before one is removed. */
export function markLinearMovedOver(database: DatabaseSync): void {
  database.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, '1')").run(MOVED_OVER);
}

/** The workspaces of the active workflows that add or change a Linear issue: on a Mac not moved over, all use the one key. */
export function workspacesUsingLinear(database: DatabaseSync, config: Config): ReadonlySet<string> {
  const tenants = new Set<string>();
  for (const rule of activeRuleDocuments(database)) {
    if (!rule.targets.some(({ kind }) => kind === 'linear' || kind === 'linear-change')) continue;
    for (const id of rule.source.accountIds) {
      const tenant = tenantOfAccountId(config, id);
      if (tenant !== null) tenants.add(tenant);
    }
  }
  return tenants;
}

/** The digest of the key the old slot holds, or null. Never the key. */
function slotDigest(database: DatabaseSync): string | null {
  const owner = providerSecretOwner('linear');
  const row = database
    .prepare(
      `SELECT secret_digest FROM event_secret_generations
        WHERE owner_kind = ? AND owner_id = ? AND owner_version = ? AND purpose = 'provider-key' AND lifecycle = 'current'`,
    )
    .get(owner.kind, owner.id, owner.version) as { secret_digest: string } | undefined;
  return row?.secret_digest ?? null;
}

/** The part of a Linear target that says which connection it goes through. */
export interface LinearTargetBinding {
  readonly team: { readonly id: string };
  readonly connection?: { readonly id: string; readonly organization: string } | undefined;
}

/**
 * The connection a target goes through in this workspace (WS26), or null: stopped. A target that names one has that one,
 * if it is in this workspace, is still that Linear workspace and still holds the team. A stored target that names none
 * has the workspace's connection whose teams hold its team id: Linear's team ids are unique, and each Linear workspace has
 * one connection, so there is at most one.
 */
export function connectionForTarget(
  database: DatabaseSync,
  target: LinearTargetBinding,
  tenant: string | null,
): LinearConnectionV1 | null {
  if (tenant === null) return null;
  const holds = (connection: LinearConnectionV1) => connection.teams.some(({ id }) => id === target.team.id);
  if (target.connection !== undefined) {
    const named = readLinearConnection(database, target.connection.id);
    return named !== null &&
      named.tenant === tenant &&
      named.organization.id === target.connection.organization &&
      holds(named)
      ? named
      : null;
  }
  return readLinearConnections(database).find((each) => each.tenant === tenant && holds(each)) ?? null;
}

export interface LinearKeyMaterial {
  readonly generation: number;
  readonly secretDigest: string;
  /** The `Authorization` header's value, sent as it is: the key, or `Bearer <access>` for an app connection. */
  readonly material: string;
}

/**
 * How an app connection's access is renewed: Linear's token endpoint, and the clock that says when. With no transport it
 * is never renewed, and an access that has ended reads as none.
 */
export interface LinearKeyRenewal {
  readonly transport?: LinearTokenTransport | undefined;
  readonly now?: (() => number) | undefined;
}

/** The refusal of a connection whose Linear app must be approved again: a delivery waits, as for a missing key. */
export function linearNeedsApproval(): CommsError {
  return new CommsError('AUTH_REQUIRED', 'that Linear connection needs approving again in Linear', {
    details: { reason: 'LINEAR_NEEDS_APPROVAL' },
    hint: 'Approve it again on the workspace’s Linear page: its teams, name and workflows stay.',
  });
}

function linearUnavailable(): CommsError {
  return new CommsError('TRANSIENT', 'Linear could not be reached to renew the connection; try again shortly', {
    details: { reason: 'LINEAR_UNAVAILABLE' },
  });
}

/**
 * The only reader of a connection's key, or of its Linear app's tokens. Null, with nothing read, when the workspace asking
 * is not the connection's, is none, or the connection is gone. Null too when it holds no key.
 *
 * An app connection's answer is `Bearer <access>`. Within ten minutes of the access ending it is renewed first, given a
 * `renewal`, one renewal per connection at a time; a reader that waited reads the new tokens. Linear refusing the
 * renewal marks the connection as needing approval, and this throws `LINEAR_NEEDS_APPROVAL` from then on until it is
 * approved again; no answer keeps the state, and the access still unexpired is given as it is.
 */
export async function linearKey(
  deps: {
    readonly database: DatabaseSync;
    readonly secrets: Pick<EventSecretStore, 'readLiveGenerations'> &
      Partial<Pick<EventSecretStore, 'storeGeneration' | 'reconcileRetiredGenerations'>>;
    readonly cipher: EventRecordCipher;
    readonly renewal?: LinearKeyRenewal | undefined;
  },
  input: { readonly tenant: string | null; readonly connection: string },
): Promise<LinearKeyMaterial | null> {
  const connection = readLinearConnection(deps.database, input.connection);
  if (connection === null || connection.tenant !== input.tenant) return null;
  const owner = linearConnectionOwner(connection.id);
  if (connection.auth === 'key') {
    const generations = await deps.secrets.readLiveGenerations({
      owner,
      // A word here, not a name: the guard reads this call's purpose from the syntax tree.
      purpose: 'linear-key',
      cipher: deps.cipher,
    });
    const current = generations.find((generation) => generation.lifecycle === 'current');
    return current === undefined
      ? null
      : { generation: current.generation, secretDigest: current.secretDigest, material: current.material };
  }
  if (connection.authState === 'needs-approval') throw linearNeedsApproval();
  const now = deps.renewal?.now ?? Date.now;
  // A renewal another reader made meanwhile is read again: at most once more each, since each renews only once.
  for (let round = 0; round < 3; round += 1) {
    const generations = await deps.secrets.readLiveGenerations({ owner, purpose: 'linear-app', cipher: deps.cipher });
    const current = generations.find((generation) => generation.lifecycle === 'current');
    const bundle = current === undefined ? null : decodeLinearBundle(current.material);
    if (current === undefined || bundle === null) return null;
    const read = { generation: current.generation, secretDigest: current.secretDigest, material: linearBearer(bundle) };
    if (bundle.expiresAt - now() > LINEAR_RENEW_WITHIN_MS) return read;
    if (deps.renewal?.transport === undefined) return bundle.expiresAt > now() ? read : null;
    const renewed = await renewLinearApp(deps, connection.id, current.generation, bundle);
    if (renewed.kind === 'renewed') return renewed.key;
    if (renewed.kind === 'refused') throw linearNeedsApproval();
    if (renewed.kind === 'unavailable') {
      if (bundle.expiresAt > now()) return read;
      throw linearUnavailable();
    }
  }
  throw linearUnavailable();
}

/** One renewal at a time for each app connection, in this process: the only one that reads them (D5). */
const renewals = new Map<string, Promise<unknown>>();

type Renewed =
  | { readonly kind: 'renewed'; readonly key: LinearKeyMaterial }
  /** Another reader renewed it first: read the slot again. */
  | { readonly kind: 'changed' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'unavailable' };

/** The current generation of an app connection's tokens, by its row alone: never the tokens. */
function appGeneration(database: DatabaseSync, id: string): number | null {
  const owner = linearConnectionOwner(id);
  const row = database
    .prepare(
      `SELECT generation FROM event_secret_generations
        WHERE owner_kind = ? AND owner_id = ? AND owner_version = ? AND purpose = ? AND lifecycle = 'current'`,
    )
    .get(owner.kind, owner.id, owner.version, APP_PURPOSE) as { generation: number } | undefined;
  return row?.generation ?? null;
}

/**
 * Renews an app connection's tokens once, under its lock: only while its slot still holds the generation that was read,
 * so a reader that waited never spends a refresh token another already used. The new pair is a new generation, and the
 * old one goes. `invalid_grant`, or any 400 or 401, marks the connection as needing approval.
 */
async function renewLinearApp(
  deps: {
    readonly database: DatabaseSync;
    readonly secrets: Partial<Pick<EventSecretStore, 'storeGeneration' | 'reconcileRetiredGenerations'>>;
    readonly cipher: EventRecordCipher;
    readonly renewal?: LinearKeyRenewal | undefined;
  },
  id: string,
  generation: number,
  bundle: LinearTokenBundle,
): Promise<Renewed> {
  const transport = deps.renewal?.transport;
  const store = deps.secrets.storeGeneration?.bind(deps.secrets);
  if (transport === undefined || store === undefined) return { kind: 'unavailable' };
  const work = async (): Promise<Renewed> => {
    if (appGeneration(deps.database, id) !== generation) return { kind: 'changed' };
    const row = deps.database
      .prepare("SELECT app_client_id, auth_state FROM linear_connections WHERE id = ? AND auth = 'app'")
      .get(id) as { app_client_id: string | null; auth_state: string } | undefined;
    if (row === undefined || row.app_client_id === null) return { kind: 'unavailable' };
    if (row.auth_state !== 'ready') return { kind: 'refused' };
    // The app's secret, when its approval had one: Linear asks for it at every refresh (design 2026-11-26 D5, as amended).
    const outcome = await refreshLinearTokens(
      transport,
      { refresh: bundle.refresh, clientId: row.app_client_id, clientSecret: bundle.clientSecret },
      deps.renewal?.now ?? Date.now,
    );
    if (outcome.kind === 'refused') {
      deps.database
        .prepare("UPDATE linear_connections SET auth_state = 'needs-approval' WHERE id = ? AND auth = 'app'")
        .run(id);
      return { kind: 'refused' };
    }
    if (outcome.kind === 'retry') return { kind: 'unavailable' };
    // The new pair, and the secret kept with it for the next renewal.
    const renewed =
      bundle.clientSecret === undefined ? outcome.bundle : { ...outcome.bundle, clientSecret: bundle.clientSecret };
    const stored = await store({
      owner: linearConnectionOwner(id),
      purpose: APP_PURPOSE,
      material: encodeLinearBundle(renewed),
      expectedPriorGeneration: generation,
      retirePrevious: true,
      cipher: deps.cipher,
    });
    // The spent pair goes from the store; one left behind goes with the next sweep.
    await deps.secrets.reconcileRetiredGenerations?.(deps.cipher).catch(() => undefined);
    return {
      kind: 'renewed',
      key: {
        generation: stored.generation,
        secretDigest: stored.secretDigest,
        material: linearBearer(outcome.bundle),
      },
    };
  };
  const before = renewals.get(id) ?? Promise.resolve();
  const run = before.catch(() => undefined).then(work);
  const tail = run.catch(() => undefined);
  renewals.set(id, tail);
  try {
    return await run;
  } finally {
    if (renewals.get(id) === tail) renewals.delete(id);
  }
}

/**
 * A connection's key as the event service keeps a record of it: which generation, and its digest. Never the key. An app
 * connection's is its tokens' slot.
 */
export function linearKeySlot(
  database: DatabaseSync,
  id: string,
): { readonly generation: number; readonly secretDigest: string } | null {
  const owner = linearConnectionOwner(id);
  const auth = database.prepare('SELECT auth FROM linear_connections WHERE id = ?').get(id) as
    | { auth: string }
    | undefined;
  const row = database
    .prepare(
      `SELECT generation, secret_digest FROM event_secret_generations
        WHERE owner_kind = ? AND owner_id = ? AND owner_version = ? AND purpose = ? AND lifecycle = 'current'`,
    )
    .get(owner.kind, owner.id, owner.version, auth?.auth === 'app' ? APP_PURPOSE : PURPOSE) as
    | { generation: number; secret_digest: string }
    | undefined;
  return row === undefined ? null : { generation: row.generation, secretDigest: row.secret_digest };
}

/**
 * What `target add` stores for a workspace (WS26): with one connection there, it is written in. With several the person
 * chooses and with none the step offers to connect one, so each is refused, saying only what the workspace asked about
 * holds. Any other document, and one that names its connection, is as it came.
 */
export function targetWithConnection(database: DatabaseSync, document: unknown, tenant: unknown): unknown {
  if (tenant === undefined) return document;
  if (typeof tenant !== 'string' || parseOrganisation(tenant) === null)
    throw new CommsError('USAGE', 'a workspace is named by its word');
  if (typeof document !== 'object' || document === null) return document;
  const draft = document as Readonly<Record<string, unknown>>;
  if ((draft.kind !== 'linear' && draft.kind !== 'linear-change') || draft.connection !== undefined) return document;
  // On a Mac that has not moved over the old slot still decides, as at activation, until it goes (§13, Task 4.7).
  if (!hasLinearConnections(database)) return document;
  const here = readLinearConnections(database).filter((connection) => connection.tenant === tenant);
  if (here.length === 0)
    throw new CommsError('USAGE', `${tenant} has no Linear connection yet`, {
      details: { reason: 'LINEAR_NO_CONNECTION' },
      hint: `Connect one in ${tenant} first: the person does that, in the app or at their terminal.`,
    });
  if (here.length > 1)
    throw new CommsError('USAGE', `${tenant} has several Linear connections: say which this target goes through`, {
      details: { reason: 'LINEAR_CONNECTION_CHOICE' },
      hint: 'Name one in the document, as connection: { id, organization }.',
    });
  const [only] = here as [LinearConnectionV1];
  return { ...draft, connection: { id: only.id, organization: only.organization.id } };
}

/**
 * A connection in the words anyone may read. Only the person's own list carries its teams, whose key it is, how it was
 * made, whether its approval holds and who "you" are in Linear.
 */
export function linearConnectionSummary(
  connection: LinearConnectionV1,
  options: { readonly teams: boolean },
): LinearConnectionSummaryV1 {
  return {
    id: connection.id,
    name: connection.name,
    tenant: connection.tenant,
    organization: connection.organization.name,
    ...(options.teams
      ? {
          teams: connection.teams,
          organizationId: connection.organization.id,
          organizationUrlKey: connection.organization.urlKey,
          ...(connection.viewer === undefined ? {} : { viewer: connection.viewer }),
          auth: connection.auth,
          authState: connection.authState,
          ...(connection.me === undefined ? {} : { me: connection.me }),
        }
      : {}),
  };
}

export interface LinearConnectionCheckV1 {
  readonly organization: LinearConnectionOrganization;
  readonly teams: readonly LinearConnectionTeam[];
  /** The workspace it is already connected in, for the person's "Go to acme"; null when it is free. */
  readonly connectedIn: string | null;
  /** Whose key it is, as Linear says; absent when Linear named nobody that can be kept. */
  readonly viewer?: LinearConnectionViewer;
}

function notFound(): CommsError {
  return new CommsError('NOT_FOUND', 'there is no such Linear connection');
}

/**
 * Connecting a Linear workspace a second time. The person hears where it is, so they can go there. Anyone else hears only
 * that it is taken (0.36.0's M3): what is in another workspace is not theirs to learn from a refusal.
 */
function alreadyConnected(connection: LinearConnectionV1 | null, person: boolean): CommsError {
  if (person && connection !== null)
    return new CommsError(
      'USAGE',
      `The Linear workspace ${connection.organization.name} is already connected in ${connection.tenant}. A Linear workspace belongs to one workspace.`,
      {
        details: {
          reason: 'LINEAR_WORKSPACE_CONNECTED',
          tenant: connection.tenant,
          organization: connection.organization.name,
        },
      },
    );
  return new CommsError(
    'USAGE',
    'That Linear workspace is already connected. A Linear workspace belongs to one workspace.',
    {
      details: { reason: 'LINEAR_WORKSPACE_CONNECTED', kind: 'linear' },
    },
  );
}

function connectionName(name: unknown): string {
  // Control characters and the bidirectional formatting characters, as a Linear team's name refuses them.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters it refuses.
  const unshown = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/u;
  if (
    typeof name !== 'string' ||
    name.trim().length === 0 ||
    name.length > LINEAR_CONNECTION_NAME_MAX ||
    unshown.test(name)
  )
    throw new CommsError(
      'USAGE',
      `a Linear connection's name is one line of 1 to ${LINEAR_CONNECTION_NAME_MAX} characters`,
    );
  return name;
}

/** Each team asked for, from what the key sees, or a refusal naming nothing else it sees. */
function teamsOf(teamIds: readonly string[], seen: readonly LinearConnectionTeam[]): readonly LinearConnectionTeam[] {
  const wanted = [...new Set(teamIds)];
  const teams = wanted.flatMap((id) => seen.filter((team) => team.id === id));
  if (teams.length !== wanted.length)
    throw new CommsError('USAGE', 'that key does not see one of those teams', {
      details: { reason: 'LINEAR_TEAM_UNSEEN' },
    });
  return [...teams].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

/** The stores a connection is written through. */
type ConnectionSecrets = Pick<
  EventSecretStore,
  | 'readLiveGenerations'
  | 'storeGeneration'
  | 'retireCurrentGeneration'
  | 'reconcileRetiredGenerations'
  | 'currentMaster'
  | 'destroyRetiredMaster'
>;

/**
 * Whether an active workflow uses a Linear connection, for the person's confirmation before they disconnect it or take a
 * team out: a target that names it, or that names none and has a team it holds; a Which team? step's candidate, or a
 * Find the thread's issue step, that names it (design 2026-11-22-describe-linear §6.3). With `teamIds`, only through one
 * of those teams: what taking them out would stop.
 */
export function usesLinearConnection(
  rule: Pick<CanonicalFullRuleDocument, 'targets' | 'flow'>,
  connection: { readonly id: string; readonly teams: readonly { readonly id: string }[] },
  teamIds?: readonly string[],
): boolean {
  const ofTeam = (team: string) => teamIds === undefined || teamIds.includes(team);
  for (const target of rule.targets) {
    if (target.kind !== 'linear' && target.kind !== 'linear-change') continue;
    if (!ofTeam(target.team.id)) continue;
    const named = target.connection?.id === connection.id;
    const held = target.connection === undefined && connection.teams.some(({ id: team }) => team === target.team.id);
    if (named || held) return true;
  }
  for (const step of Object.values(rule.flow?.steps ?? {})) {
    const places = step.kind === 'team' ? step.candidates : step.kind === 'find-issue' ? [step.in] : ([] as const);
    if (places.some((place) => place.connection.id === connection.id && ofTeam(place.team.id))) return true;
  }
  return false;
}

export class LinearConnections {
  readonly #database: DatabaseSync;
  readonly #secrets: ConnectionSecrets;
  readonly #cipher: EventRecordCipher;
  readonly #client: Pick<LinearClient, 'request'>;
  readonly #quiescer: WriterQuiescer;
  readonly #config: Pick<ConfigStore, 'load'>;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #tokens: LinearTokenTransport | undefined;

  constructor(input: {
    readonly database: DatabaseSync;
    readonly secrets: ConnectionSecrets;
    readonly cipher: EventRecordCipher;
    readonly client: Pick<LinearClient, 'request'>;
    readonly quiescer: WriterQuiescer;
    readonly config: Pick<ConfigStore, 'load'>;
    readonly now?: (() => number) | undefined;
    readonly newId?: (() => string) | undefined;
    /** Linear's token endpoint, through which an app connection's access is renewed (design 2026-11-26 D5). */
    readonly tokens?: LinearTokenTransport | undefined;
  }) {
    this.#database = input.database;
    this.#secrets = input.secrets;
    this.#cipher = input.cipher;
    this.#client = input.client;
    this.#quiescer = input.quiescer;
    this.#config = input.config;
    this.#now = input.now ?? Date.now;
    this.#newId = input.newId ?? (() => `lnc_${randomBytes(12).toString('base64url')}`);
    this.#tokens = input.tokens;
  }

  /** How an app connection's access is renewed here, as the dispatcher's reads renew it too. */
  get renewal(): LinearKeyRenewal | undefined {
    return this.#tokens === undefined ? undefined : { transport: this.#tokens, now: this.#now };
  }

  list(): readonly LinearConnectionV1[] {
    return readLinearConnections(this.#database);
  }

  get(id: string): LinearConnectionV1 | null {
    return readLinearConnection(this.#database, id);
  }

  any(): boolean {
    return hasLinearConnections(this.#database);
  }

  forTarget(target: LinearTargetBinding, tenant: string | null): LinearConnectionV1 | null {
    return connectionForTarget(this.#database, target, tenant);
  }

  key(input: { readonly tenant: string | null; readonly connection: string }): Promise<LinearKeyMaterial | null> {
    return linearKey(
      { database: this.#database, secrets: this.#secrets, cipher: this.#cipher, renewal: this.renewal },
      input,
    );
  }

  #existing(id: string): LinearConnectionV1 {
    const connection = this.get(id);
    if (connection === null) throw notFound();
    return connection;
  }

  /** Asks Linear what this key sees, and whose it is. Stores nothing, and throws as Linear refuses. */
  async #see(
    key: string,
    deadline?: number,
  ): Promise<{
    readonly organization: LinearConnectionOrganization;
    readonly teams: readonly LinearConnectionTeam[];
    readonly viewer: LinearConnectionViewer | null;
  }> {
    const { organization, teams, viewer } = await readLinearWorkspace(this.#client, key, deadline);
    if (organization === null)
      throw new CommsError('PROVIDER_UNAVAILABLE', 'Linear did not say which Linear workspace that key sees', {
        details: { reason: 'LINEAR_ANSWER_INVALID' },
      });
    return { organization, teams, viewer };
  }

  async check(key: string): Promise<LinearConnectionCheckV1> {
    const { organization, teams, viewer } = await this.#see(key);
    const connected = this.#database
      .prepare('SELECT tenant FROM linear_connections WHERE organization_id = ?')
      .get(organization.id) as { tenant: string } | undefined;
    return { organization, teams, connectedIn: connected?.tenant ?? null, ...(viewer === null ? {} : { viewer }) };
  }

  /**
   * Whose key each connection holds, for one made before it was kept (design 2026-11-10-account-names §1, A5: every account
   * says who it is without being added again). Called for the person's own list alone, never anyone else's: a connection
   * whose row says nobody's is asked about with its own key, in the one question add asks, and keeps what Linear says
   * through the same checks, when Linear names someone and the key still sees the connection's Linear workspace.
   *
   * At most once a day for each, recorded before asking, so a list read again, or two read at once, asks nothing more.
   * Linear refusing, not answering within `LINEAR_VIEWER_ASK_WAIT_MS` or naming nobody keeps nothing and says nothing: the
   * list reads as it stands, and the next day's list asks again. A connection with whose key it is kept is never asked.
   */
  async fillMissingViewers(): Promise<void> {
    const now = this.#now();
    const rows = this.#database
      // An app connection is never asked: its `viewer` is the app's own user, and who "you" are is kept as `me` (D6).
      .prepare("SELECT id FROM linear_connections WHERE viewer_email IS NULL AND auth = 'key' ORDER BY id")
      .all() as unknown as readonly { readonly id: string }[];
    const asking = rows.flatMap(({ id }) => {
      const connection = this.get(id);
      return connection !== null && this.#mayAskViewer(id, now) ? [connection] : [];
    });
    if (asking.length === 0) return;
    // Each is recorded before any is asked, in this same turn: a list that starts while these wait finds them asked.
    const record = this.#database.prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    for (const { id } of asking) record.run(`${VIEWER_ASKED}${id}`, String(now));
    const deadline = Date.now() + LINEAR_VIEWER_ASK_WAIT_MS;
    await Promise.all(asking.map((connection) => this.#fillViewer(connection, deadline)));
  }

  /** Whether the person's list may ask about this connection now: never asked, or last asked a day ago or more. */
  #mayAskViewer(id: string, now: number): boolean {
    const row = this.#database.prepare('SELECT value FROM meta WHERE key = ?').get(`${VIEWER_ASKED}${id}`) as
      | { readonly value: string }
      | undefined;
    if (row === undefined) return true;
    const asked = Number(row.value);
    // A time this cannot read, or one after now (a clock set back), asks again rather than never.
    return !Number.isSafeInteger(asked) || asked > now || now - asked >= LINEAR_VIEWER_ASK_EVERY_MS;
  }

  async #fillViewer(connection: LinearConnectionV1, deadline: number): Promise<void> {
    try {
      const key = await this.key({ tenant: connection.tenant, connection: connection.id });
      if (key === null) return;
      const { organization, viewer } = await this.#see(key.material, deadline);
      // A key that now sees another Linear workspace says nothing about this one: it is the person's to replace.
      if (viewer === null || organization.id !== connection.organization.id) return;
      // Only while the row still says nobody's, and is still that Linear workspace: a key replaced meanwhile says its own.
      this.#database
        .prepare(
          `UPDATE linear_connections SET viewer_email = ?, viewer_name = ?
             WHERE id = ? AND organization_id = ? AND viewer_email IS NULL`,
        )
        .run(viewer.email, viewer.name, connection.id, organization.id);
    } catch {
      // Linear refused the key or did not answer in time, or the key could not be read: nothing is kept, nothing is said.
    }
  }

  /**
   * Connects a Linear workspace in a workspace, with the teams workflows may use. Refused if it is connected anywhere on
   * this Mac. The row goes first, so its slot has a live owner, and comes out again if the key cannot be sealed.
   */
  async add(input: {
    readonly tenant: string;
    readonly name: string;
    readonly key: string;
    readonly teamIds: readonly string[];
    /** Whether this is the person, who may hear where it is already connected. Anyone else hears only that it is. */
    readonly person?: boolean | undefined;
  }): Promise<LinearConnectionV1> {
    const name = connectionName(input.name);
    if (!readTenants(await this.#config.load()).has(input.tenant))
      throw new CommsError('NOT_FOUND', `no workspace called "${input.tenant}"`);
    const { organization, teams: seen, viewer } = await this.#see(input.key);
    const person = input.person === true;
    this.#assertFree(organization.id, person);
    const teams = teamsOf(input.teamIds, seen);
    return this.#insert({ tenant: input.tenant, name, organization, teams, viewer, key: input.key, person });
  }

  /**
   * Connects the Linear workspace an approval saw (design 2026-11-26-linear-app-connect D3): the app's tokens go in the
   * connection's slot, with the client id its renewals use, and who "you" are in Linear, one of the people it read. The
   * caller drops the flow once this is stored.
   */
  async addApproved(input: {
    readonly tenant: string;
    readonly name: string;
    readonly teamIds: readonly string[];
    readonly meId: string;
    readonly flow: LinearApprovedFlow;
    readonly person?: boolean | undefined;
  }): Promise<LinearConnectionV1> {
    const name = connectionName(input.name);
    if (!readTenants(await this.#config.load()).has(input.tenant))
      throw new CommsError('NOT_FOUND', `no workspace called "${input.tenant}"`);
    if (input.flow.tenant !== input.tenant)
      throw new CommsError('USAGE', 'that Linear approval was started for another workspace');
    const { organization, teams: seen, people } = input.flow.check;
    const person = input.person === true;
    this.#assertFree(organization.id, person);
    const teams = teamsOf(input.teamIds, seen);
    const me = people.find((each) => each.id === input.meId);
    if (me === undefined)
      throw new CommsError('USAGE', 'that is not one of the people of the Linear workspace you approved', {
        details: { reason: 'LINEAR_ME_UNSEEN' },
      });
    return this.#insert({
      tenant: input.tenant,
      name,
      organization,
      teams,
      viewer: null,
      person,
      app: { bundle: input.flow.bundle, clientId: input.flow.clientId, me: { id: me.id, name: me.name } },
    });
  }

  /**
   * Approves an app connection again (D3): its tokens replaced by the approval's, its approval ready again, and its
   * teams, name, "you" and workflows as they were. Refused when the approval saw another Linear workspace.
   */
  async approve(id: string, flow: LinearApprovedFlow): Promise<LinearConnectionV1> {
    const connection = this.#existing(id);
    if (connection.auth !== 'app')
      throw new CommsError('USAGE', 'that Linear connection was made with a key: replace its key instead', {
        details: { reason: 'LINEAR_KEY_CONNECTION' },
      });
    if (flow.tenant !== connection.tenant)
      throw new CommsError('USAGE', 'that Linear approval was started for another workspace');
    const { organization } = flow.check;
    const other = () =>
      new CommsError('USAGE', 'that approval is for another Linear workspace, so it cannot approve this one again', {
        details: { reason: 'LINEAR_OTHER_WORKSPACE' },
        hint: 'Approve it again in the Linear workspace this connection is, or connect that one as a connection of its own.',
      });
    if (organization.id !== connection.organization.id) throw other();
    return this.#quiescer.withExclusive(async () => {
      if (this.#existing(id).organization.id !== organization.id) throw other();
      await this.#secrets.storeGeneration({
        owner: linearConnectionOwner(id),
        purpose: APP_PURPOSE,
        material: encodeLinearBundle(flow.bundle),
        expectedPriorGeneration: linearKeySlot(this.#database, id)?.generation ?? null,
        retirePrevious: true,
        cipher: this.#cipher,
      });
      this.#database
        .prepare(
          `UPDATE linear_connections SET organization_name = ?, organization_url_key = ?, app_client_id = ?,
             auth_state = 'ready', updated_at = ? WHERE id = ? AND auth = 'app'`,
        )
        .run(organization.name, organization.urlKey, flow.clientId, this.#now(), id);
      await this.#secrets.reconcileRetiredGenerations(this.#cipher);
      return this.#existing(id);
    });
  }

  /** Refuses a Linear workspace already connected on this Mac: a row this release cannot read holds it too. */
  #assertFree(organization: string, person: boolean): void {
    const row = this.#database
      .prepare('SELECT id FROM linear_connections WHERE organization_id = ?')
      .get(organization) as { id: string } | undefined;
    if (row !== undefined) throw alreadyConnected(this.get(row.id), person);
  }

  /** Adoption has already asked Linear, outside the lease, what its key sees, and whose it is. */
  async addSeen(input: {
    readonly tenant: string;
    readonly name: string;
    readonly organization: LinearConnectionOrganization;
    readonly teams: readonly LinearConnectionTeam[];
    readonly viewer?: LinearConnectionViewer | undefined;
    readonly key: string;
  }): Promise<LinearConnectionV1> {
    return this.#insert({ ...input, viewer: input.viewer ?? null, person: true });
  }

  /** A connection's row, then its slot: a key, or — approved in Linear — the app's tokens, client id and "you". */
  async #insert(
    input: {
      readonly tenant: string;
      readonly name: string;
      readonly organization: LinearConnectionOrganization;
      readonly teams: readonly LinearConnectionTeam[];
      readonly viewer: LinearConnectionViewer | null;
      readonly person: boolean;
    } & (
      | { readonly key: string; readonly app?: undefined }
      | {
          readonly key?: undefined;
          readonly app: {
            readonly bundle: LinearTokenBundle;
            readonly clientId: string;
            readonly me: { readonly id: string; readonly name: string };
          };
        }
    ),
  ): Promise<LinearConnectionV1> {
    const id = this.#newId();
    const now = this.#now();
    return this.#quiescer.withExclusive(async () => {
      this.#assertFree(input.organization.id, input.person);
      const named = this.#database
        .prepare('SELECT 1 AS present FROM linear_connections WHERE tenant = ? AND name = ?')
        .get(input.tenant, input.name);
      if (named !== undefined)
        throw new CommsError('USAGE', `${input.tenant} already has a Linear connection called ${input.name}`, {
          details: { reason: 'LINEAR_NAME_TAKEN' },
        });
      const app = input.app;
      this.#database
        .prepare(
          `INSERT INTO linear_connections
             (id, tenant, name, organization_id, organization_name, organization_url_key, teams, viewer_email,
              viewer_name, auth, app_client_id, me_id, me_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.tenant,
          input.name,
          input.organization.id,
          input.organization.name,
          input.organization.urlKey,
          JSON.stringify(input.teams),
          input.viewer?.email ?? null,
          input.viewer?.name ?? null,
          app === undefined ? 'key' : 'app',
          app?.clientId ?? null,
          app?.me.id ?? null,
          app?.me.name ?? null,
          now,
          now,
        );
      try {
        await this.#secrets.storeGeneration({
          owner: linearConnectionOwner(id),
          purpose: app === undefined ? PURPOSE : APP_PURPOSE,
          material: app === undefined ? (input.key as string) : encodeLinearBundle(app.bundle),
          expectedPriorGeneration: null,
          requireEmpty: true,
          retirePrevious: true,
          cipher: this.#cipher,
        });
      } catch (error) {
        this.#database.prepare('DELETE FROM linear_connections WHERE id = ?').run(id);
        throw error;
      }
      markLinearMovedOver(this.#database);
      return this.#existing(id);
    });
  }

  /**
   * A new key for the same Linear workspace. One that sees another is refused with the slot as it was (WS25): a connection
   * is one Linear workspace, or an approval could start writing somewhere else. It takes effect at once: a delivery's
   * next phase finds the generation changed, and waits for its next try. The old slot's key goes too: a person replaces a
   * key because they no longer trust it, and no copy of it stays behind (§13). Whose key it is follows the new one: a
   * colleague's key in the same Linear workspace says theirs, and one Linear names nobody for says nobody's.
   */
  async replaceKey(id: string, key: string): Promise<LinearConnectionV1> {
    if (this.#existing(id).auth === 'app')
      throw new CommsError('USAGE', 'that Linear connection was approved in Linear: approve it again instead', {
        details: { reason: 'LINEAR_APP_CONNECTION' },
      });
    const { organization, viewer } = await this.#see(key);
    return this.#quiescer.withExclusive(async () => {
      this.assertSameOrganization(id, organization.id);
      await this.#rotating(async () => {
        await this.sealKey(id, key);
        await this.#retireSlot();
      });
      this.#database
        .prepare(
          `UPDATE linear_connections SET organization_name = ?, organization_url_key = ?, viewer_email = ?, viewer_name = ?,
             updated_at = ? WHERE id = ?`,
        )
        .run(organization.name, organization.urlKey, viewer?.email ?? null, viewer?.name ?? null, this.#now(), id);
      return this.#existing(id);
    });
  }

  /**
   * What `provider key set linear` also replaces, until the old slot goes (§13): null with no connection, and with no
   * question put to Linear, as it always was. With several it cannot say which, and refuses before asking anything. With
   * one, a key that sees another Linear workspace is refused here, before the slot moves. Whose key it is comes back too,
   * for `sealKey` to keep with it.
   */
  async slotMirror(
    key: string,
  ): Promise<{ readonly id: string; readonly viewer: LinearConnectionViewer | null } | null> {
    const rows = this.#database.prepare('SELECT id FROM linear_connections').all() as unknown as readonly {
      readonly id: string;
    }[];
    if (rows.length === 0) return null;
    if (rows.length > 1)
      throw new CommsError('USAGE', 'this Mac has several Linear connections, so that key could be any of theirs', {
        details: { reason: 'LINEAR_SEVERAL_CONNECTIONS' },
        hint: 'Replace the key of the one you mean, on its workspace’s Linear page. Nothing was changed.',
      });
    const [only] = rows as [{ readonly id: string }];
    const { organization, viewer } = await this.#see(key);
    this.assertSameOrganization(only.id, organization.id);
    return { id: only.id, viewer };
  }

  /** That this connection is still there, and is still the Linear workspace `organization` names. */
  assertSameOrganization(id: string, organization: string): void {
    if (this.#existing(id).organization.id !== organization)
      throw new CommsError('USAGE', 'that key sees another Linear workspace, so it cannot replace this one’s', {
        details: { reason: 'LINEAR_KEY_OTHER_WORKSPACE' },
        hint: 'Add it as a Linear connection of its own.',
      });
  }

  /**
   * Puts `key` in the connection's slot, retiring what it held. The caller holds the exclusive lease. Given whose key it
   * is, as `slotMirror` read it, that is kept with it, so the person's list never names the person of a key gone.
   */
  async sealKey(id: string, key: string, viewer?: LinearConnectionViewer | null): Promise<void> {
    await this.#secrets.storeGeneration({
      owner: linearConnectionOwner(id),
      purpose: PURPOSE,
      material: key,
      expectedPriorGeneration: linearKeySlot(this.#database, id)?.generation ?? null,
      retirePrevious: true,
      cipher: this.#cipher,
    });
    if (viewer !== undefined)
      this.#database
        .prepare('UPDATE linear_connections SET viewer_email = ?, viewer_name = ? WHERE id = ?')
        .run(viewer?.email ?? null, viewer?.name ?? null, id);
  }

  /** Retires the key in the old slot, if it holds one. The caller holds the exclusive lease, and reconciles after. */
  async #retireSlot(): Promise<void> {
    await this.#secrets.retireCurrentGeneration({ owner: providerSecretOwner('linear'), purpose: 'provider-key' });
  }

  /**
   * A replaced key's master goes with it, as a provider key's does: nothing live is sealed under the old one, which goes
   * once no kept backup was taken under it (design 2026-11-20-backups-before-updates §2) — until then it is kept,
   * retired, so that backup's sealed rows still open, and it never seals again.
   */
  async #rotating(work: () => Promise<void>): Promise<void> {
    const retired = await this.#secrets.currentMaster();
    await this.#cipher.rotateAndReencrypt();
    await work();
    await this.#secrets.reconcileRetiredGenerations(this.#cipher);
    await this.#secrets.destroyRetiredMaster({ keyId: retired.keyId, cipher: this.#cipher, quiescer: this.#quiescer });
  }

  /**
   * The teams workflows may use, at once. Taking teams out asks nothing of Linear, so an outage cannot hold up a tightening.
   * Adding one reads the connection's own key, to check the key sees it.
   */
  async setTeams(id: string, teamIds: readonly string[]): Promise<LinearConnectionV1> {
    const connection = this.#existing(id);
    const wanted = [...new Set(teamIds)];
    const onlyTakesOut = wanted.every((team) => connection.teams.some((each) => each.id === team));
    let teams: readonly LinearConnectionTeam[];
    if (onlyTakesOut) teams = teamsOf(wanted, connection.teams);
    else {
      const key = await this.key({ tenant: connection.tenant, connection: id });
      if (key === null)
        throw new CommsError('AUTH_REQUIRED', 'that Linear connection holds no key: add a new one first', {
          details: { reason: 'LINEAR_KEY_MISSING' },
        });
      teams = teamsOf(wanted, (await this.#see(key.material)).teams);
    }
    return this.#quiescer.withExclusive(async () => {
      this.#existing(id);
      this.#database
        .prepare('UPDATE linear_connections SET teams = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(teams), this.#now(), id);
      return this.#existing(id);
    });
  }

  /**
   * Disconnects, at once. The key is retired before the row goes: stopped part way, that allows less. A delivery's next
   * phase finds no connection and ends, and its workflow stops until one is connected again (WS22).
   *
   * "Its key goes" has to be true of the old slot too (§13). With the last connection gone, or with the slot holding this
   * very key, the slot's key goes as well. This Mac stays moved over, so nothing falls back to the slot.
   */
  async remove(id: string): Promise<void> {
    await this.#quiescer.withExclusive(async () => {
      this.#existing(id);
      markLinearMovedOver(this.#database);
      const own = linearKeySlot(this.#database, id)?.secretDigest ?? null;
      const others = this.#database
        .prepare('SELECT 1 AS present FROM linear_connections WHERE id <> ? LIMIT 1')
        .get(id);
      const slotHoldsIt = own !== null && slotDigest(this.#database) === own;
      await this.#secrets.retireCurrentGeneration({ owner: linearConnectionOwner(id), purpose: PURPOSE });
      await this.#secrets.retireCurrentGeneration({ owner: linearConnectionOwner(id), purpose: APP_PURPOSE });
      if (others === undefined || slotHoldsIt) await this.#retireSlot();
      this.#database.prepare('DELETE FROM linear_connections WHERE id = ?').run(id);
      this.#database.prepare('DELETE FROM meta WHERE key = ?').run(`${VIEWER_ASKED}${id}`);
      // The issues made through it, for later messages to find (design 2026-11-22-describe-linear §7.2), go with it.
      removeConnectionIssuesInTransaction(this.#database, id);
      await this.#secrets.reconcileRetiredGenerations(this.#cipher);
    });
  }

  /**
   * The active workflows that use this connection, for the person's confirmation: a target that names it, or that names
   * none and has a team it holds. With `teamIds`, only those that use one of them: what taking those teams out would stop.
   */
  uses(id: string, teamIds?: readonly string[]): readonly { readonly ruleId: string }[] {
    const connection = this.#existing(id);
    const ruleIds = new Set<string>();
    for (const rule of activeRuleDocuments(this.#database))
      if (usesLinearConnection(rule, connection, teamIds)) ruleIds.add(rule.ruleId);
    return [...ruleIds].sort().map((ruleId) => ({ ruleId }));
  }
}
