import { CommsError, type ConfigStore, neutralise, tenantOfAccounts } from '@agentcomms/core';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { linearChangeCreators } from '../domain/flow.ts';
import { EventDomainError } from '../domain/lifecycle.ts';
import {
  canonicalLinearOrganization,
  canonicalLinearViewer,
  type LinearConnectionOrganization,
  type LinearConnectionV1,
  type LinearConnectionViewer,
} from '../domain/linear-connections.ts';
import { isLinearId, isLinearStateType, LINEAR_STATE_TYPES, type LinearStateType } from '../domain/linear-target.ts';
import type { EventSecretStore } from '../store/event-secrets.ts';
import { providerSecretOwner } from '../store/event-secrets.ts';
import type { EventRecordCipher } from '../store/records.ts';
import type { LinearClient, LinearOutcome } from './linear-client.ts';
import type { LinearKeyMaterial, LinearTargetBinding } from './linear-connections.ts';

/*
 * Settings → Integrations → Linear (0.33.0 design §3.4): `integration show linear` says whether a Linear key is kept,
 * and with one asks Linear which workspace and teams it can see — and, for one team, the labels an issue there can
 * carry. It is the person's read, in the app or at a terminal: the CLI refuses it inside an MCP server's process, the
 * owner refuses an agent window's call, and no MCP tool reaches it. The key is read from its slot here and goes only to
 * Linear's GraphQL endpoint; nothing Linear says is kept.
 *
 * The same one question says whose key it is, `viewer { email name }` (design 2026-11-10-account-names §3): a key reads
 * its own user with no permission more, so it asks Linear nothing new. A connection keeps it, for the person's list.
 */

export interface LinearTeamV1 {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

export interface LinearLabelV1 {
  readonly id: string;
  readonly name: string;
}

/** One of a team's workflow states: Linear's `position` orders it within its type. */
export interface LinearStateV1 {
  readonly id: string;
  readonly name: string;
  readonly type: LinearStateType;
  readonly position: number;
}

/** One of a team's projects, not archived; `state` is its status's type (`planned`, `started`, …). */
export interface LinearProjectV1 {
  readonly id: string;
  readonly name: string;
  readonly state: string;
}

/** One of a team's members, a person (never an app user), by name: never an address. */
export interface LinearMemberV1 {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
}

export interface IntegrationShowResultV1 {
  readonly integration: 'linear';
  readonly connected: boolean;
  /** The workspace's name, as Linear gives it; null without a key. */
  readonly workspace: string | null;
  readonly teams: readonly LinearTeamV1[];
  /** The labels an issue in the team asked for can carry — the team's and the workspace's — when one was asked for. */
  readonly labels?: readonly LinearLabelV1[];
  /**
   * For the team asked for (design 2026-11-22-describe-linear §4.1): its states, in the six types' order and Linear's
   * within each; its projects that are not archived; and its members who are people. Every name through `shown()`.
   */
  readonly states?: readonly LinearStateV1[];
  readonly projects?: readonly LinearProjectV1[];
  readonly members?: readonly LinearMemberV1[];
}

const WORKSPACE_QUERY =
  'query AgentCommsLinearWorkspace { viewer { email name organization { id name urlKey } } teams(first: 100) { nodes { id key name } } }';
/**
 * A team's states, projects and members (design 2026-11-22-describe-linear §4.1), for the person's team pick and for
 * activation. Checked against Linear's published schema (linear/linear, packages/sdk/src/schema.graphql at 2ca00918,
 * read 2026-11-22):
 *
 * - `team(id: String!)` gives a `Team!`. Its `states`, `projects` and `members` are connections that take `first`
 *   (1 to 250) and `includeArchived`, which defaults to false: an archived state or project is left out by Linear.
 * - `WorkflowState.position` is a `Float!`, the state's place within its type; `type` is a `String!`, one of `triage`,
 *   `backlog`, `unstarted`, `started`, `completed`, `canceled` and `duplicate`, the last left out here.
 * - `ProjectFilter` has no `archivedAt` (the design's `filter: { archivedAt: { null: true } }` would not validate), so
 *   none is sent; `Project.archivedAt` is asked and a project with one is left out as well. `Project.state` is
 *   deprecated ("Use project.status instead"), so its state is `status { type }`, a `ProjectStatusType`.
 * - `Team.members` leaves disabled and suspended accounts out unless `includeDisabled: true`; `User.app` tells an app
 *   user apart; `User.email` is never asked.
 */
const STATES_QUERY =
  'query AgentCommsLinearStates($team: String!) { team(id: $team) { states(first: 100) { nodes { id name type position } } } }';
const PROJECTS_QUERY =
  'query AgentCommsLinearProjects($team: String!) { team(id: $team) { projects(first: 100) { nodes { id name archivedAt status { type } } } } }';
const MEMBERS_QUERY =
  'query AgentCommsLinearMembers($team: String!) { team(id: $team) { members(first: 250) { nodes { id name displayName active app } } } }';
/** The most a name in a team's lists may be: what a Linear target keeps of a label, state, project or person. */
const LIST_NAME_MAX = 80;
const LABELS_QUERY =
  'query AgentCommsLinearLabels($team: String!) { team(id: $team) { labels(first: 250) { nodes { id name } } } issueLabels(first: 250, filter: { team: { null: true } }) { nodes { id name } } }';

/**
 * Discover people's two questions (design 2026-11-20 §3; plan B4), each a page at a time. Checked against Linear's
 * published schema (linear/linear, packages/sdk/src/schema.graphql, read 2026-11-20):
 *
 * - `User.email` is `String!`: a member Linear lists always comes with an address, for any key that may read users at
 *   all; there is no per-field permission, so a key that may not read them is refused whole.
 * - `User.app` is `Boolean!` — "Whether this account represents an installed application rather than a person" — and
 *   is how an app user is told apart; an issue an integration made has `creator: null`, its `botActor` aside.
 * - `users` leaves disabled and suspended accounts out unless `includeDisabled: true`; with it, they come with
 *   `active: false`, so someone seen on an old issue is known to be inactive rather than read as a stranger.
 * - `User.isMe` names the key's own user, so the viewer needs no question of its own.
 * - `IssueFilter.updatedAt` is a `DateComparator`, whose `gt` takes a `DateTimeOrDuration`.
 */
export const LINEAR_USERS_QUERY =
  'query AgentCommsLinearUsers($after: String) { users(first: 250, after: $after, includeDisabled: true) { nodes { id name displayName email active app isMe } pageInfo { hasNextPage endCursor } } }';
export const LINEAR_ISSUE_PEOPLE_QUERY =
  'query AgentCommsLinearIssuePeople($since: DateTimeOrDuration!, $after: String) { issues(first: 100, after: $after, filter: { updatedAt: { gt: $since } }) { nodes { updatedAt assignee { id } creator { id } subscribers(first: 50) { nodes { id } } } pageInfo { hasNextPage endCursor } } }';

// biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters it removes.
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

/**
 * Text Linear gave, which whoever administers that Linear workspace chose: one line, at most 200 characters, with no control,
 * line-separating or invisible character, and through core's `neutralise`, so it cannot pass for an envelope, a control token or
 * a role. An agent gets it inside an envelope as well (`mcp/server.ts`).
 */
export function shown(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = neutralise(value.replace(NOT_ONE_LINE, ' ')).text.trim();
  return text.length === 0 ? null : text.slice(0, 200);
}

/** A list's entries by name, then id: what the person reads, in one order every time. */
function byName<T extends { readonly id: string; readonly name: string }>(found: ReadonlyMap<string, T>): readonly T[] {
  return [...found.values()].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : left.id < right.id ? -1 : 1,
  );
}

export function nodes(value: unknown): readonly Record<string, unknown>[] {
  const list = (value as { nodes?: unknown } | null)?.nodes;
  return Array.isArray(list) ? list.filter((entry) => typeof entry === 'object' && entry !== null) : [];
}

export function failed(outcome: Exclude<LinearOutcome, { kind: 'data' }>): never {
  if (outcome.kind === 'refused' && (outcome.code === 'AUTHENTICATION_ERROR' || [401, 403].includes(outcome.status)))
    throw new CommsError('AUTH_REQUIRED', 'Linear refused the key: add a new one on the workspace’s Linear page', {
      details: { reason: 'LINEAR_KEY_REFUSED', code: outcome.code },
    });
  if (outcome.kind === 'refused')
    throw new CommsError('PROVIDER_UNAVAILABLE', 'Linear refused the request', {
      details: { reason: 'LINEAR_REFUSED', code: outcome.code },
    });
  throw new CommsError('TRANSIENT', 'Linear could not be reached; try again shortly', {
    details: { reason: outcome.kind === 'rate-limited' ? 'LINEAR_RATE_LIMITED' : 'LINEAR_UNAVAILABLE' },
  });
}

/**
 * What Linear says a key sees. `organization` is null when Linear's answer names none that can be read; `viewer`, whose
 * key it is, null when it names nobody whose email and name can be kept.
 */
export interface LinearSeen {
  readonly workspace: string;
  readonly organization: LinearConnectionOrganization | null;
  readonly teams: readonly LinearTeamV1[];
  readonly viewer: LinearConnectionViewer | null;
}

/**
 * Asks Linear what this key sees: the one question a connection is made from. Throws as Linear refuses. A `deadline` (an
 * absolute time in ms) ends the wait sooner than the client's own.
 */
export async function readLinearWorkspace(
  client: Pick<LinearClient, 'request'>,
  key: string,
  deadline?: number,
): Promise<LinearSeen> {
  const workspace = await client.request({
    key,
    query: WORKSPACE_QUERY,
    variables: {},
    ...(deadline === undefined ? {} : { deadline }),
  });
  if (workspace.kind !== 'data') failed(workspace);
  const teams = nodes(workspace.data.teams).flatMap((entry) => {
    const name = shown(entry.name);
    return isLinearId(entry.id) && typeof entry.key === 'string' && /^[A-Za-z0-9_]{1,32}$/u.test(entry.key)
      ? [{ id: entry.id, key: entry.key, name: name ?? entry.key }]
      : [];
  });
  const viewer = workspace.data.viewer as
    | { organization?: Record<string, unknown>; email?: unknown; name?: unknown }
    | null
    | undefined;
  const organization = viewer?.organization;
  const name = shown(organization?.name);
  let known: LinearConnectionOrganization | null = null;
  try {
    known = canonicalLinearOrganization({ id: organization?.id, name, urlKey: organization?.urlKey });
  } catch {
    // Linear's answer names no workspace that can be kept. `integration show` still shows its name and teams.
  }
  let person: LinearConnectionViewer | null = null;
  try {
    // An email is kept only as one, as given; the name is made safe as the workspace's is.
    person = canonicalLinearViewer({ email: viewer?.email, name: shown(viewer?.name) });
  } catch {
    // Linear named nobody that can be kept: the connection is still made, and says whose key it is nowhere.
  }
  return { workspace: name ?? 'Linear', organization: known, teams, viewer: person };
}

/** A Linear connection and team a flow step names itself: a team step's candidate, or a find's place. */
interface LinearPlaceOfStep {
  readonly step: string;
  readonly connection: { readonly id: string; readonly organization: string };
  readonly team: { readonly id: string; readonly key: string };
}

/** Every Linear connection and team a workflow's flow steps name themselves, in step order. */
function linearPlacesOf(rule: CanonicalFullRuleDocument): readonly LinearPlaceOfStep[] {
  const steps = rule.flow?.steps ?? {};
  return Object.keys(steps)
    .sort()
    .flatMap((step) => {
      const found = steps[step];
      if (found?.kind === 'team') return found.candidates.map(({ connection, team }) => ({ step, connection, team }));
      if (found?.kind === 'find-issue') return [{ step, connection: found.in.connection, team: found.in.team }];
      return [];
    });
}

/**
 * A step's own connection (§6.1, §6.2): one of this workflow's workspace's, still that Linear workspace, refused naming
 * nothing of any other when it is not (`LINEAR_NO_CONNECTION`); and its team one that connection lets workflows use
 * (`LINEAR_TEAM_NOT_ALLOWED`).
 */
function assertPlaceConnection(
  connections: LinearActivationConnections | undefined,
  place: LinearPlaceOfStep,
  tenant: string | null,
): void {
  const named = connections?.get(place.connection.id) ?? null;
  if (named === null || named.tenant !== tenant || named.organization.id !== place.connection.organization)
    throw new EventDomainError(
      'LINEAR_NO_CONNECTION',
      `the step ${place.step} names a Linear connection that is not in this workflow's workspace: connect one there`,
    );
  if (!named.teams.some(({ id }) => id === place.team.id))
    throw new EventDomainError(
      'LINEAR_TEAM_NOT_ALLOWED',
      `the step ${place.step} names team ${place.team.key}, which its Linear connection does not let workflows use`,
    );
}

/** What an activation asks of a workspace's Linear connections (workspaces design WS26). */
export interface LinearActivationConnections {
  any(): boolean;
  get(id: string): LinearConnectionV1 | null;
  forTarget(target: LinearTargetBinding, tenant: string | null): LinearConnectionV1 | null;
  key(input: { readonly tenant: string | null; readonly connection: string }): Promise<LinearKeyMaterial | null>;
}

type LinearTargetOfRule = Extract<CanonicalFullRuleDocument['targets'][number], { kind: 'linear' | 'linear-change' }>;

export class LinearIntegration {
  readonly #secrets: Pick<EventSecretStore, 'readLiveGenerations'>;
  readonly #cipher: EventRecordCipher;
  readonly #client: Pick<LinearClient, 'request'>;
  readonly #connections: LinearActivationConnections | undefined;
  readonly #config: Pick<ConfigStore, 'load'> | undefined;

  constructor(input: {
    readonly secrets: Pick<EventSecretStore, 'readLiveGenerations'>;
    readonly cipher: EventRecordCipher;
    readonly client: Pick<LinearClient, 'request'>;
    readonly connections?: LinearActivationConnections | undefined;
    readonly config?: Pick<ConfigStore, 'load'> | undefined;
  }) {
    this.#secrets = input.secrets;
    this.#cipher = input.cipher;
    this.#client = input.client;
    this.#connections = input.connections;
    this.#config = input.config;
  }

  /** The person's current Linear key, or null when none is kept. */
  async key(): Promise<string | null> {
    const generations = await this.#secrets.readLiveGenerations({
      owner: providerSecretOwner('linear'),
      purpose: 'provider-key',
      cipher: this.#cipher,
    });
    return generations.find((generation) => generation.lifecycle === 'current')?.material ?? null;
  }

  /** The workspace's name and the teams the key sees, as `integration show` gives them; throws as Linear refuses. */
  async #workspace(key: string): Promise<{ readonly workspace: string; readonly teams: readonly LinearTeamV1[] }> {
    const { workspace, teams } = await readLinearWorkspace(this.#client, key);
    return { workspace, teams };
  }

  /** The labels an issue in the team can carry — the team's and the workspace's — each once, by name. */
  async #labels(key: string, teamId: string): Promise<readonly LinearLabelV1[]> {
    const labels = await this.#client.request({ key, query: LABELS_QUERY, variables: { team: teamId } });
    if (labels.kind !== 'data') failed(labels);
    const found = new Map<string, LinearLabelV1>();
    for (const entry of [
      ...nodes((labels.data.team as { labels?: unknown } | null)?.labels),
      ...nodes(labels.data.issueLabels),
    ]) {
      const name = shown(entry.name);
      if (isLinearId(entry.id) && name !== null && !found.has(entry.id))
        found.set(entry.id, { id: entry.id, name: name.slice(0, 80) });
    }
    return [...found.values()].sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : left.id < right.id ? -1 : 1,
    );
  }

  /**
   * A team's workflow states of the six types (§4.1), each once, in the types' order and Linear's position within each:
   * the ones an issue may be made in, and a Linear change may move one to.
   */
  async #states(key: string, teamId: string): Promise<readonly LinearStateV1[]> {
    const states = await this.#client.request({ key, query: STATES_QUERY, variables: { team: teamId } });
    if (states.kind !== 'data') failed(states);
    const found = new Map<string, LinearStateV1>();
    for (const entry of nodes((states.data.team as { states?: unknown } | null)?.states)) {
      const name = shown(entry.name);
      const position = typeof entry.position === 'number' && Number.isFinite(entry.position) ? entry.position : 0;
      if (isLinearId(entry.id) && name !== null && isLinearStateType(entry.type) && !found.has(entry.id))
        found.set(entry.id, { id: entry.id, name: name.slice(0, LIST_NAME_MAX), type: entry.type, position });
    }
    const order = (state: LinearStateV1) => LINEAR_STATE_TYPES.indexOf(state.type);
    return [...found.values()].sort(
      (left, right) => order(left) - order(right) || left.position - right.position || (left.id < right.id ? -1 : 1),
    );
  }

  /** A team's projects that are not archived (§4.1), each once, by name; `state` is its status's type. */
  async #projects(key: string, teamId: string): Promise<readonly LinearProjectV1[]> {
    const projects = await this.#client.request({ key, query: PROJECTS_QUERY, variables: { team: teamId } });
    if (projects.kind !== 'data') failed(projects);
    const found = new Map<string, LinearProjectV1>();
    for (const entry of nodes((projects.data.team as { projects?: unknown } | null)?.projects)) {
      const name = shown(entry.name);
      if (!isLinearId(entry.id) || name === null || found.has(entry.id)) continue;
      // Linear leaves an archived one out unless asked; one that comes anyway is left out too.
      if (entry.archivedAt !== null && entry.archivedAt !== undefined) continue;
      const type = (entry.status as { type?: unknown } | null | undefined)?.type;
      const state = typeof type === 'string' && /^[a-z][a-z_-]{0,31}$/u.test(type) ? type : 'unknown';
      found.set(entry.id, { id: entry.id, name: name.slice(0, LIST_NAME_MAX), state });
    }
    return byName(found);
  }

  /**
   * A team's members who are people (§4.1), each once, by name — their full name, else their display name — and
   * whether they are active. An app user is left out; no address is asked for.
   */
  async #members(key: string, teamId: string): Promise<readonly LinearMemberV1[]> {
    const members = await this.#client.request({ key, query: MEMBERS_QUERY, variables: { team: teamId } });
    if (members.kind !== 'data') failed(members);
    const found = new Map<string, LinearMemberV1>();
    for (const entry of nodes((members.data.team as { members?: unknown } | null)?.members)) {
      const name = shown(entry.name) ?? shown(entry.displayName);
      if (!isLinearId(entry.id) || name === null || entry.app !== false || found.has(entry.id)) continue;
      found.set(entry.id, { id: entry.id, name: name.slice(0, LIST_NAME_MAX), active: entry.active === true });
    }
    return byName(found);
  }

  async show(args: Readonly<Record<string, unknown>>): Promise<IntegrationShowResultV1> {
    if (args.integration !== 'linear') throw new CommsError('USAGE', 'the integration is linear');
    const team = args.team;
    if (team !== undefined && (typeof team !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(team)))
      throw new CommsError('USAGE', 'a team is named by its key, such as CUE, or its id');
    const key = args.connection === undefined ? await this.key() : await this.#keyOfConnection(args.connection);
    if (key === null) return { integration: 'linear', connected: false, workspace: null, teams: [] };
    const { workspace, teams } = await this.#workspace(key);
    const result = { integration: 'linear' as const, connected: true, workspace, teams };
    if (team === undefined) return result;
    const chosen = teams.find((entry) => entry.id === team || entry.key.toLowerCase() === team.toLowerCase());
    if (chosen === undefined)
      throw new CommsError('NOT_FOUND', 'the Linear key sees no such team', { details: { reason: 'LINEAR_TEAM' } });
    // Asked together: the team's four lists, each its own question.
    const [labels, states, projects, members] = await Promise.all([
      this.#labels(key, chosen.id),
      this.#states(key, chosen.id),
      this.#projects(key, chosen.id),
      this.#members(key, chosen.id),
    ]);
    return { ...result, labels, states, projects, members };
  }

  /** One connection's key, for the person's own read of what it sees: asked as that connection's workspace. */
  async #keyOfConnection(id: unknown): Promise<string | null> {
    const connection = typeof id === 'string' ? (this.#connections?.get(id) ?? null) : null;
    if (connection === null) throw new CommsError('NOT_FOUND', 'there is no such Linear connection');
    return (await this.#connections?.key({ tenant: connection.tenant, connection: connection.id }))?.material ?? null;
  }

  /**
   * At activation (second look of 0.33.0): each Linear target's team key names its team id, and each label name its id,
   * as Linear says through `integration show linear --team`, so the approval cannot name one team or label and send to
   * another. With no Linear key kept the check is skipped — nothing is sent until one is, and the approval says so —
   * and its result says which. A target Linear refuses is refused with `LINEAR_TEAM_MISMATCH` or
   * `LINEAR_LABEL_MISMATCH`; Linear refusing the key or not answering refuses the activation, as `integration show`
   * does, rather than skip the check.
   *
   * With Linear connections (workspaces design WS26) each target is checked against its own connection's key, and its team
   * against that connection's `teams`. A connection that is not this workflow's workspace's is refused like one that is not
   * there, naming nothing of it. Until the old slot goes (Task 4.7), on a Mac that has never had a connection and with none
   * named, the path above stands, so a Mac that has not moved over keeps working. One that has had a connection has moved
   * over for good: the slot decides nothing, even with none left (§13).
   */
  async assertActivation(rule: CanonicalFullRuleDocument): Promise<'none' | 'checked' | 'skipped'> {
    // A Linear change (workflows design §4.2) is checked as a Linear target is, and its state against the team's.
    const targets = rule.targets.flatMap((target) =>
      target.kind === 'linear' || target.kind === 'linear-change' ? [target] : [],
    );
    // A Which team? step's teams and a Find the thread's issue step's (design 2026-11-22-describe-linear §6): each
    // names its connection itself, which must be one of this workflow's workspace's that may use the team.
    const places = linearPlacesOf(rule);
    if (targets.length === 0 && places.length === 0) return 'none';
    const connections = this.#connections;
    if (
      places.length === 0 &&
      (connections === undefined || (!connections.any() && targets.every((each) => each.connection === undefined)))
    ) {
      const key = await this.key();
      if (key === null) return 'skipped';
      await this.#assertAgainstKey(key, targets);
      return 'checked';
    }
    const config = this.#config;
    const tenant = config === undefined ? null : tenantOfAccounts(await config.load(), rule.source.accountIds);
    for (const place of places) assertPlaceConnection(connections, place, tenant);
    if (connections === undefined) return 'checked';
    const ofConnection = new Map<string, LinearTargetOfRule[]>();
    const resolved = new Map<LinearTargetOfRule, string>();
    for (const target of targets) {
      const { id } = this.#connectionOf(connections, target, tenant);
      resolved.set(target, id);
      ofConnection.set(id, [...(ofConnection.get(id) ?? []), target]);
    }
    for (const { change, create } of linearChangeCreators(rule.flow, targets))
      if (resolved.get(change as LinearTargetOfRule) !== resolved.get(create as LinearTargetOfRule))
        throw new EventDomainError(
          'LINEAR_CONNECTION_MISMATCH',
          `Linear change ${change.targetId} changes an issue another Linear connection made`,
        );
    for (const [connection, group] of ofConnection) {
      const key = await connections.key({ tenant, connection });
      if (key === null)
        throw new EventDomainError(
          'LINEAR_NO_CONNECTION',
          `Linear target ${group[0]?.targetId} goes through a Linear connection that holds no key: add one in this workspace's Linear page`,
        );
      await this.#assertAgainstKey(key.material, group);
    }
    return 'checked';
  }

  /** The connection a target goes through in this workspace, or a refusal that says nothing of any other. */
  #connectionOf(
    connections: LinearActivationConnections,
    target: LinearTargetOfRule,
    tenant: string | null,
  ): LinearConnectionV1 {
    const none = () =>
      new EventDomainError(
        'LINEAR_NO_CONNECTION',
        `Linear target ${target.targetId} has no Linear connection in this workflow's workspace: connect one there`,
      );
    if (target.connection === undefined) {
      const holding = connections.forTarget(target, tenant);
      if (holding === null) throw none();
      return holding;
    }
    const named = connections.get(target.connection.id);
    if (named === null || named.tenant !== tenant || named.organization.id !== target.connection.organization)
      throw none();
    if (!named.teams.some(({ id }) => id === target.team.id))
      throw new EventDomainError(
        'LINEAR_TEAM_NOT_ALLOWED',
        `Linear target ${target.targetId} names team ${target.team.key}, which its Linear connection does not let workflows use`,
      );
    return named;
  }

  /** Each target's team, state and labels, against what this one key sees. */
  async #assertAgainstKey(key: string, targets: readonly LinearTargetOfRule[]): Promise<void> {
    const { teams } = await this.#workspace(key);
    const labelsByTeam = new Map<string, readonly LinearLabelV1[]>();
    // Each of a team's lists is asked for once, and only when a target names something in it.
    const asked = new Map<string, Promise<readonly unknown[]>>();
    const once = <T>(list: string, teamId: string, read: () => Promise<readonly T[]>): Promise<readonly T[]> => {
      const at = `${list}:${teamId}`;
      let found = asked.get(at);
      if (found === undefined) {
        found = read();
        asked.set(at, found);
      }
      return found as Promise<readonly T[]>;
    };
    for (const target of targets) {
      const team = teams.find((entry) => entry.id === target.team.id);
      if (team === undefined)
        throw new EventDomainError(
          'LINEAR_TEAM_MISMATCH',
          `Linear target ${target.targetId} names team ${target.team.key} by an id the Linear key cannot see; choose the team again in the workflow’s Linear step`,
        );
      if (team.key !== target.team.key)
        throw new EventDomainError(
          'LINEAR_TEAM_MISMATCH',
          `Linear target ${target.targetId} names team ${target.team.key}, but its team id is Linear's team ${team.key}`,
        );
      // A change's state, and an issue's starting state (design 2026-11-22-describe-linear §8.3): one of the team's, by
      // id, with the name and type the approval shows.
      if (target.state !== undefined) {
        const wanted = target.state;
        const what = target.kind === 'linear' ? 'Linear target' : 'Linear change';
        const state = (await once('states', team.id, () => this.#states(key, team.id))).find(
          (entry) => entry.id === wanted.id,
        );
        if (state === undefined)
          throw new EventDomainError(
            'LINEAR_STATE_MISMATCH',
            `${what} ${target.targetId} names state ${JSON.stringify(wanted.name)} by an id team ${team.key} has no state for`,
          );
        if (state.name !== wanted.name || state.type !== wanted.type)
          throw new EventDomainError(
            'LINEAR_STATE_MISMATCH',
            `${what} ${target.targetId} names state ${JSON.stringify(wanted.name)} (${wanted.type}), but Linear calls that id something else`,
          );
      }
      // An issue's project (§8.3): one of the team's projects that is not archived, by id, with the approved name.
      if (target.kind === 'linear' && target.project !== undefined) {
        const wanted = target.project;
        const project = (await once('projects', team.id, () => this.#projects(key, team.id))).find(
          (entry) => entry.id === wanted.id,
        );
        if (project === undefined)
          throw new EventDomainError(
            'LINEAR_PROJECT_MISMATCH',
            `Linear target ${target.targetId} names project ${JSON.stringify(wanted.name)} by an id team ${team.key} has no open project for`,
          );
        if (project.name !== wanted.name)
          throw new EventDomainError(
            'LINEAR_PROJECT_MISMATCH',
            `Linear target ${target.targetId} names project ${JSON.stringify(wanted.name)}, but Linear calls that id something else`,
          );
      }
      // A user assignee (§8.3): one of the team's members who is a person, by id. The approved name is the person's copy.
      const assignee = target.assignee;
      if (assignee !== undefined && assignee !== null && assignee !== 'me') {
        const member = (await once('members', team.id, () => this.#members(key, team.id))).find(
          (entry) => entry.id === assignee.id,
        );
        if (member === undefined)
          throw new EventDomainError(
            'LINEAR_ASSIGNEE_MISMATCH',
            `Linear target ${target.targetId} assigns the Linear user ${assignee.id}, who is not a member of team ${team.key}`,
          );
      }
      const named =
        target.kind === 'linear' ? target.labels : [...(target.labels?.add ?? []), ...(target.labels?.remove ?? [])];
      if (named.length === 0) continue;
      let labels = labelsByTeam.get(team.id);
      if (labels === undefined) {
        labels = await this.#labels(key, team.id);
        labelsByTeam.set(team.id, labels);
      }
      for (const label of named) {
        const found = labels.find((entry) => entry.id === label.id);
        if (found === undefined)
          throw new EventDomainError(
            'LINEAR_LABEL_MISMATCH',
            `Linear target ${target.targetId} names label ${JSON.stringify(label.name)} by an id team ${team.key} has no label for`,
          );
        if (found.name !== label.name)
          throw new EventDomainError(
            'LINEAR_LABEL_MISMATCH',
            `Linear target ${target.targetId} names label ${JSON.stringify(label.name)}, but Linear calls that id something else`,
          );
      }
    }
  }
}
