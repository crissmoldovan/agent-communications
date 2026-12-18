import { canonicalJson, parseOrganisation, sha256Hex } from '@agentcomms/core';
import type { EventSecretOwner } from '../store/event-secrets.ts';
import { identityEmail } from './account-identity.ts';
import { EventDomainError } from './lifecycle.ts';
import { isLinearConnectionId, isLinearId } from './linear-target.ts';

/*
 * A Linear connection (design 2026-11-06-workspaces WS25): one Linear workspace connected in one Agent Comms workspace,
 * with a key of its own. A person reads "Linear workspace" for Linear's and "workspace" for ours, and code says
 * `organization` for Linear's, as Linear's API does, and `tenant` for ours. One record, kept in the event service.
 */

export interface LinearConnectionTeam {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

export interface LinearConnectionOrganization {
  readonly id: string;
  readonly name: string;
  readonly urlKey: string;
}

/**
 * Whose key it is: the Linear user Linear says the key belongs to (design 2026-11-10-account-names §3), read with the
 * workspace in the same question. Linear-controlled text, for the person's own screens only.
 */
export interface LinearConnectionViewer {
  readonly email: string;
  readonly name: string;
}

/**
 * How a connection was made (design 2026-11-26-linear-app-connect D4, D9): with the person's key, or approved in Linear
 * through the organisation's Linear app, which Agent Comms renews itself.
 */
export type LinearConnectionAuth = 'key' | 'app';

/** Whether an app connection's approval still holds: `needs-approval` once Linear refused a renewal. A key is `ready`. */
export type LinearConnectionAuthState = 'ready' | 'needs-approval';

/** The Linear user who is "you" on an app connection, which acts as the app: "assign to me" means them. */
export interface LinearConnectionMe {
  readonly id: string;
  readonly name: string;
}

export interface LinearConnectionV1 {
  readonly id: string;
  readonly tenant: string;
  readonly name: string;
  readonly organization: LinearConnectionOrganization;
  /** The teams workflows may use, sorted by id, each once. */
  readonly teams: readonly LinearConnectionTeam[];
  /** Whose key it is, as Linear said when it was added or its key last replaced; absent when Linear named nobody. */
  readonly viewer?: LinearConnectionViewer;
  readonly auth: LinearConnectionAuth;
  readonly authState: LinearConnectionAuthState;
  /** Who "you" are in Linear: an app connection's alone. */
  readonly me?: LinearConnectionMe;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** What `linear list` gives anyone: never a team and never a key. */
export interface LinearConnectionSummaryV1 {
  readonly id: string;
  readonly name: string;
  readonly tenant: string;
  readonly organization: string;
  /** Only ever on the person's list. */
  readonly teams?: readonly LinearConnectionTeam[];
  /** Linear's id for it, which a target names (WS26), and its URL key, which a profile's suggestion names: the person's list. */
  readonly organizationId?: string;
  readonly organizationUrlKey?: string;
  /** Whose key it is: only ever on the person's list, beside the teams. */
  readonly viewer?: LinearConnectionViewer;
  /** How it was made, and whether its approval holds: the person's list, beside the teams. */
  readonly auth?: LinearConnectionAuth;
  readonly authState?: LinearConnectionAuthState;
  /** Who "you" are in Linear, on an app connection: the person's list, beside the teams. */
  readonly me?: LinearConnectionMe;
}

const TEAM_KEY = /^[A-Za-z0-9_]{1,32}$/u;
const URL_KEY = /^[A-Za-z0-9_-]{1,64}$/u;
// Control characters and the bidirectional formatting characters.
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters it refuses.
const UNSHOWN = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/u;

export const LINEAR_CONNECTION_NAME_MAX = 80;
const TEAM_NAME_MAX = 200;

function fail(message: string): never {
  throw new EventDomainError('VERSION_DOCUMENT_INVALID', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Text a person reads: one line, with nothing that would not show. */
function shownText(value: unknown, max: number, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max || UNSHOWN.test(value))
    return fail(`${name} is one line of 1 to ${max} characters`);
  return value;
}

/**
 * A connection's key slot. A connection has no immutable document, so its owner is version 1 and its digest is the
 * digest of its canonical identity: the same value every time, and never one a judge, target or provider has.
 */
export function linearConnectionOwner(id: string): EventSecretOwner {
  if (!isLinearConnectionId(id)) fail('a Linear connection is named by its lnc_ id');
  return {
    kind: 'linear-connection',
    id,
    version: 1,
    digest: sha256Hex(canonicalJson({ kind: 'linear-connection', id, version: 1 })),
  };
}

export function canonicalLinearTeams(value: unknown): readonly LinearConnectionTeam[] {
  if (!Array.isArray(value)) return fail("a Linear connection's teams are a list");
  const teams = value.map((entry: unknown) => {
    if (!isRecord(entry)) return fail('a Linear team is { id, key, name }');
    if (!isLinearId(entry.id)) return fail("a Linear team's id is a Linear id");
    if (typeof entry.key !== 'string' || !TEAM_KEY.test(entry.key))
      return fail("a Linear team's key is 1 to 32 letters and digits");
    return { id: entry.id, key: entry.key, name: shownText(entry.name, TEAM_NAME_MAX, "a Linear team's name") };
  });
  const sorted = [...teams].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (new Set(sorted.map(({ id }) => id)).size !== sorted.length) fail('a Linear connection names each team once');
  return sorted;
}

export function canonicalLinearOrganization(value: unknown): LinearConnectionOrganization {
  if (!isRecord(value)) return fail('a Linear workspace is { id, name, urlKey }');
  if (!isLinearId(value.id)) return fail("a Linear workspace's id is a Linear id");
  if (typeof value.urlKey !== 'string' || !URL_KEY.test(value.urlKey))
    return fail("a Linear workspace's url key is letters, digits and hyphens");
  return {
    id: value.id,
    name: shownText(value.name, TEAM_NAME_MAX, "a Linear workspace's name"),
    urlKey: value.urlKey,
  };
}

/** Whose key it is, checked as a team's name is, with an email that is one. Throws on anything else. */
export function canonicalLinearViewer(value: unknown): LinearConnectionViewer {
  if (!isRecord(value)) return fail('whose Linear key it is says { email, name }');
  const email = identityEmail(value.email);
  if (email === null) return fail("a Linear key's person has an email");
  return { email, name: shownText(value.name, TEAM_NAME_MAX, "a Linear key's person's name") };
}

/** "You" in Linear, checked as a team is: a Linear id, and a name that shows. Throws on anything else. */
export function canonicalLinearMe(value: unknown): LinearConnectionMe {
  if (!isRecord(value)) return fail('who you are in Linear says { id, name }');
  if (!isLinearId(value.id)) return fail("who you are in Linear is a Linear user's id");
  return { id: value.id, name: shownText(value.name, TEAM_NAME_MAX, 'your name in Linear') };
}

/** The one shape of a connection, however it arrived. Throws on anything else; `readLinearConnection` reads a row. */
export function canonicalLinearConnection(value: unknown): LinearConnectionV1 {
  if (!isRecord(value)) return fail('a Linear connection is a record');
  if (!isLinearConnectionId(value.id)) return fail('a Linear connection is named by its lnc_ id');
  if (typeof value.tenant !== 'string' || parseOrganisation(value.tenant) === null)
    return fail('a Linear connection belongs to one workspace, by its word');
  for (const time of [value.createdAt, value.updatedAt])
    if (!Number.isSafeInteger(time)) fail("a Linear connection's times are whole milliseconds");
  // A connection made before 0.37's Linear app was made with a key, and its key needs no approving again.
  const auth = value.auth ?? 'key';
  if (auth !== 'key' && auth !== 'app') return fail('a Linear connection is made with a key or approved in Linear');
  const authState = value.authState ?? 'ready';
  if (authState !== 'ready' && authState !== 'needs-approval')
    return fail("a Linear connection's approval is ready or needs approving again");
  if (auth === 'key' && authState !== 'ready') return fail('a key connection needs no approving again');
  const me = value.me === undefined ? undefined : canonicalLinearMe(value.me);
  if (auth === 'key' && me !== undefined) return fail('only an app connection says who you are in Linear');
  return {
    id: value.id,
    tenant: value.tenant,
    name: shownText(value.name, LINEAR_CONNECTION_NAME_MAX, "a Linear connection's name"),
    organization: canonicalLinearOrganization(value.organization),
    teams: canonicalLinearTeams(value.teams),
    ...(value.viewer === undefined ? {} : { viewer: canonicalLinearViewer(value.viewer) }),
    auth,
    authState,
    ...(me === undefined ? {} : { me }),
    createdAt: value.createdAt as number,
    updatedAt: value.updatedAt as number,
  };
}
