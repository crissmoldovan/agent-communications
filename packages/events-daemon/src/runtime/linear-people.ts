import { CommsError, canonicalAddress, newBoundary, SEARCH_HANDLE, wrapUntrusted } from '@agentcomms/core';
import type { LinearConnectionV1 } from '../domain/linear-connections.ts';
import { isLinearConnectionId, isLinearId } from '../domain/linear-target.ts';
import type { LinearClient } from './linear-client.ts';
import type { LinearKeyMaterial } from './linear-connections.ts';
import { failed, LINEAR_ISSUE_PEOPLE_QUERY, LINEAR_USERS_QUERY, nodes, shown } from './linear-integration.ts';

/*
 * Discover people's read of a Linear connection (design 2026-11-20 §3, §9, §10; plan B4): the members of its Linear
 * workspace, and the people on issues updated in a span — assignee, creator and subscribers — in batches the app can
 * show and stop between.
 *
 * - **The key.** Asked of `linearKey` with the connection's own workspace (`connections.key`), and sent only to Linear's
 *   pinned endpoint through the client: never in a result, a log or an error. A refusal says Linear's code and nothing
 *   Linear said (`failed`).
 * - **Who is left out.** App users (`User.app`), inactive ones (`active: false`) and the key's own user (`isMe`): each
 *   counted once, by person. What Linear's schema says of each is in `linear-integration.ts`, beside the two questions.
 * - **What it answers.** Each person's Linear id; their name and display name — the workspace's members' words, so
 *   defused, one line, inside the untrusted-content envelope, one boundary per answer; their address, canonical and
 *   fitting Search's `email:` handle, or null; whether Linear lists them as a member; how many of the issues read in
 *   this call they are on, and when the newest of those was updated. Never an issue's title or anything it says.
 * - **Batches.** At most `LINEAR_PEOPLE_PAGES` pages a call, of both questions together. Every call reads the members
 *   first, so everyone it names is named as a member is; the first call (no cursor) answers every member, later calls
 *   only the people on that call's issues. The cursor carries the span's start and where the issues go on, and answers
 *   for the `since` it began with.
 * - **The person's alone** (§9): the owner takes it only from the person's origin, never with a `caller`, and no tool
 *   reaches it.
 */

export interface LinearPeopleRequest {
  /** `lnc_…` */
  readonly connection: string;
  /** ISO, or 7d | 30d | 90d. */
  readonly since: string;
  readonly cursor?: string | undefined;
}

export interface LinearPerson {
  /** Linear's UUID. */
  readonly userId: string;
  /** Enveloped. */
  readonly name: string | null;
  /** Enveloped. */
  readonly displayName: string | null;
  /** Canonical, or null where Linear gives none. */
  readonly email: string | null;
  /** Listed in users. */
  readonly member: boolean;
  /** Issues updated in the span they are on, of those read in this call. */
  readonly issues: number;
  readonly lastAt: string | null;
}

export interface LinearPeopleResult {
  readonly connection: string;
  /** The name enveloped. */
  readonly organization: { readonly id: string; readonly name: string };
  readonly issuesRead: number;
  readonly cursor: string | null;
  readonly people: readonly LinearPerson[];
  readonly leftOut: { readonly apps: number; readonly inactive: number; readonly self: number };
}

/** The most pages one call reads, of members and issues together. */
export const LINEAR_PEOPLE_PAGES = 10;
/** Of those, the most pages of members: 1,250 people. */
export const LINEAR_PEOPLE_MEMBER_PAGES = 5;
/** How long one call may wait on Linear in all. */
export const LINEAR_PEOPLE_WAIT_MS = 90_000;

const SPANS: Readonly<Record<string, number>> = Object.freeze({ '7d': 7, '30d': 30, '90d': 90 });
const DAY_MS = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
/** A Linear page cursor, as it travels inside ours: one opaque word. */
const PAGE_CURSOR = /^[A-Za-z0-9+/=._:-]{1,512}$/;

/** What a read of a connection needs from the connections: the one, and its key, asked as its own workspace. */
export interface LinearPeopleConnections {
  get(id: string): LinearConnectionV1 | null;
  key(input: { readonly tenant: string | null; readonly connection: string }): Promise<LinearKeyMaterial | null>;
}

/** The span's start, as an ISO time, from `7d`, `30d`, `90d` or an ISO time no later than now. */
function sinceOf(since: unknown, now: number): string {
  if (typeof since === 'string' && Object.hasOwn(SPANS, since)) {
    return new Date(now - (SPANS[since] as number) * DAY_MS).toISOString();
  }
  const at = typeof since === 'string' && ISO.test(since) ? Date.parse(since) : Number.NaN;
  if (!Number.isFinite(at) || at > now || at <= 0)
    throw new CommsError('USAGE', 'since is 7d, 30d, 90d or an ISO time no later than now', {
      hint: 'For example --since 30d, or --since 2026-10-01.',
    });
  return new Date(at).toISOString();
}

interface Cursor {
  /** The `since` the first batch was asked with. */
  readonly s: string;
  /** The span's start, as Linear is asked it. */
  readonly a: string;
  /** Linear's cursor for the next page of issues. */
  readonly c: string;
}

function cursorText(cursor: Cursor): string {
  return Buffer.from(JSON.stringify({ v: 1, ...cursor }), 'utf8').toString('base64url');
}

function cursorOf(text: unknown, since: unknown): Cursor {
  const refused = () =>
    new CommsError('USAGE', 'that cursor is not one this read gave', {
      hint: 'Pass the cursor the last answer gave, with the same --since; or leave it out to start again.',
    });
  let raw: unknown;
  try {
    raw =
      typeof text === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(text)
        ? JSON.parse(Buffer.from(text, 'base64url').toString('utf8'))
        : null;
  } catch {
    throw refused();
  }
  const value = raw as Record<string, unknown> | null;
  if (
    value === null ||
    typeof value !== 'object' ||
    value.v !== 1 ||
    typeof value.s !== 'string' ||
    typeof value.a !== 'string' ||
    !ISO.test(value.a) ||
    typeof value.c !== 'string' ||
    !PAGE_CURSOR.test(value.c)
  )
    throw refused();
  if (value.s !== since)
    throw new CommsError('USAGE', 'that cursor was made for another --since', {
      hint: 'Pass the --since it began with, or leave the cursor out to start again.',
    });
  return { s: value.s, a: value.a, c: value.c };
}

/** A member as Linear lists them, kept only with an id that is one. */
interface Member {
  readonly name: string | null;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly active: boolean;
  readonly app: boolean;
  readonly isMe: boolean;
}

function pageInfo(value: unknown): { readonly next: string | null } {
  const info = (value as { pageInfo?: { hasNextPage?: unknown; endCursor?: unknown } } | null)?.pageInfo;
  return {
    next:
      info?.hasNextPage === true && typeof info.endCursor === 'string' && PAGE_CURSOR.test(info.endCursor)
        ? info.endCursor
        : null,
  };
}

/** An address as an answer keeps it: canonical and fitting Search's `email:` handle, else none. */
function emailOf(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  const address = canonicalAddress(value);
  return SEARCH_HANDLE.test(`email:${address}`) ? address : null;
}

/** The ids of who an issue names: its assignee, its creator and its subscribers, each once. */
function peopleOnIssue(issue: Readonly<Record<string, unknown>>): readonly string[] {
  const ids = new Set<string>();
  for (const one of [issue.assignee, issue.creator]) {
    const id = (one as { id?: unknown } | null | undefined)?.id;
    if (isLinearId(id)) ids.add(id);
  }
  for (const subscriber of nodes(issue.subscribers)) if (isLinearId(subscriber.id)) ids.add(subscriber.id);
  return [...ids];
}

/**
 * One batch of the people a Linear connection's workspace holds and its issues name (Discover people, design 2026-11-20
 * §3). `args` is the wire's, checked here: `connection`, `since` and `cursor`. The owner calls it only for the person.
 */
export async function readLinearPeople(input: {
  readonly client: Pick<LinearClient, 'request'>;
  readonly connections: LinearPeopleConnections;
  readonly args: Readonly<Record<string, unknown>>;
  readonly now?: (() => number) | undefined;
}): Promise<LinearPeopleResult> {
  const { client, connections, args } = input;
  const now = (input.now ?? Date.now)();
  if (!isLinearConnectionId(args.connection))
    throw new CommsError('USAGE', 'a Linear connection is named by its id, lnc_ and 16 more');
  const cursor = args.cursor === undefined ? undefined : cursorOf(args.cursor, args.since);
  const since = cursor?.a ?? sinceOf(args.since, now);
  const connection = connections.get(args.connection);
  if (connection === null) throw new CommsError('NOT_FOUND', 'there is no such Linear connection');
  const key = await connections.key({ tenant: connection.tenant, connection: connection.id });
  if (key === null)
    throw new CommsError(
      'AUTH_REQUIRED',
      'this Linear connection holds no key: add one on the workspace’s Linear page',
      {
        details: { reason: 'LINEAR_NO_KEY' },
      },
    );
  const deadline = Date.now() + LINEAR_PEOPLE_WAIT_MS;
  const ask = async (query: string, variables: Readonly<Record<string, unknown>>) => {
    const outcome = await client.request({ key: key.material, query, variables, deadline });
    if (outcome.kind !== 'data') failed(outcome);
    return outcome.data;
  };

  let pages = 0;
  // The members, every call: what names everyone it answers, and says who is an app, inactive or the key's own.
  const members = new Map<string, Member>();
  let after: string | null = null;
  do {
    const data = await ask(LINEAR_USERS_QUERY, { after });
    pages += 1;
    for (const node of nodes(data.users)) {
      if (!isLinearId(node.id)) continue;
      members.set(node.id, {
        name: shown(node.name),
        displayName: shown(node.displayName),
        email: emailOf(node.email),
        active: node.active !== false,
        app: node.app === true,
        isMe: node.isMe === true,
      });
    }
    after = pageInfo(data.users).next;
  } while (after !== null && pages < LINEAR_PEOPLE_MEMBER_PAGES);

  // Then the issues updated in the span, from where the last batch stopped, with the pages left.
  const onIssues = new Map<string, { issues: number; lastAt: string | null }>();
  let issuesRead = 0;
  let next: string | null = cursor?.c ?? null;
  let more = true;
  while (more && pages < LINEAR_PEOPLE_PAGES) {
    const data = await ask(LINEAR_ISSUE_PEOPLE_QUERY, { since, after: next });
    pages += 1;
    for (const issue of nodes(data.issues)) {
      issuesRead += 1;
      const updated = typeof issue.updatedAt === 'string' && ISO.test(issue.updatedAt) ? issue.updatedAt : null;
      for (const id of peopleOnIssue(issue)) {
        const held = onIssues.get(id) ?? { issues: 0, lastAt: null };
        held.issues += 1;
        if (updated !== null && (held.lastAt === null || updated > held.lastAt)) held.lastAt = updated;
        onIssues.set(id, held);
      }
    }
    next = pageInfo(data.issues).next;
    more = next !== null;
  }

  const boundary = newBoundary();
  const enveloped = (text: string | null, field: string): string | null =>
    text === null ? null : wrapUntrusted(text, { field }, boundary);
  const candidates = new Set<string>([...(cursor === undefined ? members.keys() : []), ...onIssues.keys()]);
  const left = { apps: 0, inactive: 0, self: 0 };
  const people: LinearPerson[] = [];
  for (const id of candidates) {
    const member = members.get(id);
    if (member?.isMe === true) left.self += 1;
    else if (member?.app === true) left.apps += 1;
    else if (member !== undefined && !member.active) left.inactive += 1;
    else {
      const seen = onIssues.get(id);
      people.push({
        userId: id,
        name: enveloped(member?.name ?? null, 'linear-name'),
        displayName: enveloped(member?.displayName ?? null, 'linear-display-name'),
        email: member?.email ?? null,
        member: member !== undefined,
        issues: seen?.issues ?? 0,
        lastAt: seen?.lastAt ?? null,
      });
    }
  }
  people.sort(
    (a, b) =>
      b.issues - a.issues ||
      (a.lastAt === b.lastAt ? (a.userId < b.userId ? -1 : 1) : (a.lastAt ?? '') < (b.lastAt ?? '') ? 1 : -1),
  );
  return {
    connection: connection.id,
    organization: {
      id: connection.organization.id,
      name: wrapUntrusted(connection.organization.name, { field: 'linear-workspace' }, boundary),
    },
    issuesRead,
    cursor: more && next !== null ? cursorText({ s: String(args.since), a: since, c: next }) : null,
    people,
    leftOut: left,
  };
}
