import type { ActivityLine } from '../activity.ts';
import type { Config } from '../config.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import { refusePersonOnly } from '../person-only.ts';
import { handleOf, ownHandles } from '../search/capture.ts';
import { FILL_READS } from '../search/fill.ts';
import { canonicalAddress } from '../taint.ts';
import { readTenants, tenantOfAccountId } from '../tenants.ts';
import { newBoundary, wrapUntrusted } from '../untrusted.ts';
import { type ActivityReadOptions, activitySettingsReport, activitySince } from './activity.ts';

/**
 * Discover people's read of past sessions (design 2026-11-20 §3, §9, §10): who agent sessions met through one
 * workspace's accounts, from the activity record alone.
 *
 * - **What counts.** The senders of the messages an agent's session read whole (`FILL_READS`: `gmail.message.read`,
 *   `gmail.thread.read`, `slack.read`, `slack.thread`), on a line that ended `ok` — an MCP server's, or a command run in
 *   an agent's window — and the recipients of each send that went (`gmail.send.execute`, `ok`), whichever process sent
 *   it. Each message once, by its account and its id; each send once to each of its recipients.
 * - **Whose.** Only lines whose account is the workspace's (`tenantOfAccountId`). A sender is a handle, as Search keeps
 *   one: `email:<canonical address>`, or `slack:<team>/<user>` from the author's user id Slack's recorder keeps — a Slack
 *   line from before it kept one names nobody, and counts in `noHandle`. The account's own handles are left out.
 * - **Content-free.** It reads the record through `ActivityLog.peopleLines`, which copies out of each line only the
 *   session, the account's id, the channel, operation, kind and outcome, each item's id and sender, and a write's
 *   recipients: never a subject, a query, a conversation, a folder or a file's name. Names and addresses are someone
 *   else's words, so each comes back in the untrusted-content envelope, one boundary per answer.
 * - **The person's alone (S3; §9).** It lists in bulk who a workspace's accounts talk with: no tool answers it, and it
 *   is refused inside an MCP server's process and under an agent's marker, as `activity folders` is.
 * - **Read-only.** One pass over the days in [since, until): it neither prunes a day nor writes a day's index.
 */

export interface ActivityPeopleRequest {
  /** Only lines whose account is this workspace's (`tenantOfAccountId`). */
  readonly workspace: string;
  /** From when: an ISO time, or a span back from now — `30d`, `7d`. The days the record keeps, when left out. */
  readonly since?: string | undefined;
  /** Until when, not included: an ISO time, or a span back from now. Now, when left out. */
  readonly until?: string | undefined;
}

export interface ActivityPerson {
  /** `email:…` or `slack:<team>/<user>`, fitting `SEARCH_HANDLE`. */
  readonly handle: string;
  readonly channel: 'gmail' | 'slack';
  /** The newest name a line gave them, enveloped; null when none did. */
  readonly name: string | null;
  /** Enveloped; mail only. */
  readonly address: string | null;
  /** Messages read from them, and sends to them. */
  readonly messages: number;
  /** Distinct sessions that read from them or sent to them. */
  readonly sessions: number;
  readonly lastSeen: string;
  readonly accounts: readonly { readonly id: string; readonly messages: number }[];
}

/**
 * How many messages each rule left out: `own`, those from or to the account's own handle; `noHandle`, those whose
 * sender no handle fits; `otherWorkspace`, those on another workspace's accounts — counted, never read for their people.
 */
export interface ActivityPeopleLeftOut {
  readonly own: number;
  readonly noHandle: number;
  readonly otherWorkspace: number;
}

export interface ActivityPeopleResult {
  readonly since: string;
  readonly until: string;
  /** Whether activity is being recorded now. */
  readonly recording: boolean;
  /** How many days the record keeps. */
  readonly keptDays: number;
  /** Most messages first. */
  readonly people: readonly ActivityPerson[];
  readonly leftOut: ActivityPeopleLeftOut;
}

/** What only a person may do, in core's refusal: "only a person can …". */
const WHAT = 'list who a workspace’s agent sessions met';
const HINT = 'Use Discover people in the Agent Comms app, or run this at your own terminal.';

/** The send whose recipients count: one that went. */
const SEND = 'gmail.send.execute';

/** A line of an agent's read: an MCP server's, or a command that joined an agent's window. */
function agentLine(line: ActivityLine): boolean {
  return line.session.surface === 'mcp' || (line.session.surface === 'cli' && line.session.grouped);
}

/** A read whose messages an agent had whole, that ended ok. */
function wholeRead(line: ActivityLine): boolean {
  return (
    Object.hasOwn(FILL_READS, line.operation) &&
    FILL_READS[line.operation] === line.channel &&
    line.kind === 'read' &&
    line.outcome === 'ok' &&
    agentLine(line)
  );
}

/** A send that went, with its recipients. */
function sent(line: ActivityLine): boolean {
  return line.channel === 'gmail' && line.operation === SEND && line.kind === 'write' && line.outcome === 'ok';
}

/** The Slack team an account is in, for a handle; undefined for a mailbox. */
function teamOf(config: Config, accountId: string): string | undefined {
  return Object.values(config.accounts).find((account) => account.id === accountId)?.workspace;
}

interface Held {
  channel: 'gmail' | 'slack';
  name: string | null;
  nameAt: string;
  address: string | null;
  messages: Set<string>;
  sessions: Set<string>;
  lastSeen: string;
  accounts: Map<string, Set<string>>;
}

/**
 * The people agent sessions met through one workspace's accounts, from `since` until `until` — the days the record
 * keeps, up to now, when left out — most messages first (Discover people, design 2026-11-20 §3). Read-only and
 * content-free; refused inside an MCP server's process and in an agent's shell. No tool calls it.
 */
export async function activityPeople(
  core: Core,
  request: ActivityPeopleRequest,
  options: ActivityReadOptions = {},
): Promise<ActivityPeopleResult> {
  refusePersonOnly(options.env ?? process.env, WHAT, HINT);
  const config = await core.config.load();
  if (typeof request.workspace !== 'string' || !readTenants(config).has(request.workspace)) {
    throw new CommsError('NOT_FOUND', `there is no workspace called ${JSON.stringify(String(request.workspace))}`, {
      hint: 'Name one of your workspaces by its word, as `workspace list` shows it.',
    });
  }
  const now = (options.now ?? (() => new Date()))();
  const settings = await activitySettingsReport(core);
  const since = activitySince(request.since ?? `${settings.retentionDays}d`, now) as string;
  const until = request.until === undefined ? now.toISOString() : (activitySince(request.until, now) as string);
  if (since >= until) {
    throw new CommsError('USAGE', `--since (${since}) is not before --until (${until})`, {
      hint: 'Give a window that starts before it ends: --since 30d, or --since and --until as ISO times.',
    });
  }

  const lines = await core.activity.peopleLines({ since, until });
  const ours = new Map<string, boolean>();
  const isOurs = (accountId: string): boolean => {
    let known = ours.get(accountId);
    if (known === undefined) {
      known = accountId !== '' && tenantOfAccountId(config, accountId) === request.workspace;
      ours.set(accountId, known);
    }
    return known;
  };
  const owns = new Map<string, ReadonlySet<string>>();
  const ownOf = (accountId: string): ReadonlySet<string> => {
    let held = owns.get(accountId);
    if (held === undefined) {
      held = new Set(ownHandles(config, accountId));
      owns.set(accountId, held);
    }
    return held;
  };

  const people = new Map<string, Held>();
  const left = { own: new Set<string>(), noHandle: new Set<string>(), otherWorkspace: new Set<string>() };
  const meet = (
    handle: string,
    channel: 'gmail' | 'slack',
    message: string,
    line: ActivityLine,
    name: string | undefined,
    address: string | null,
  ): void => {
    const held: Held = people.get(handle) ?? {
      channel,
      name: null,
      nameAt: '',
      address: null,
      messages: new Set(),
      sessions: new Set(),
      lastSeen: line.at,
      accounts: new Map(),
    };
    held.messages.add(message);
    held.sessions.add(line.session.key);
    if (line.at > held.lastSeen) held.lastSeen = line.at;
    const counted = held.accounts.get(line.account.id) ?? new Set<string>();
    counted.add(message);
    held.accounts.set(line.account.id, counted);
    if (name !== undefined && name.trim() !== '' && line.at >= held.nameAt) {
      held.name = name;
      held.nameAt = line.at;
    }
    if (address !== null) held.address = address;
    people.set(handle, held);
  };

  for (const line of lines) {
    const read = wholeRead(line);
    const send = !read && sent(line);
    if (!read && !send) continue;
    const accountId = line.account.id;
    if (read) {
      for (const item of line.items ?? []) {
        const message = `${accountId} ${line.channel} ${item.id}`;
        if (!isOurs(accountId)) {
          left.otherWorkspace.add(message);
          continue;
        }
        const channel = line.channel as 'gmail' | 'slack';
        const handle =
          channel === 'gmail'
            ? handleOf('gmail', { address: item.from?.address }, undefined)
            : handleOf('slack', { userId: item.from?.userId }, teamOf(config, accountId));
        if (handle === undefined) {
          left.noHandle.add(message);
          continue;
        }
        if (ownOf(accountId).has(handle)) {
          left.own.add(message);
          continue;
        }
        const address = channel === 'gmail' ? handle.slice('email:'.length) : null;
        // Slack's recorder writes an author's id where it had no name: that is no name.
        const name = item.from?.name === item.from?.userId ? undefined : item.from?.name;
        meet(handle, channel, message, line, name, address);
      }
      continue;
    }
    for (const [index, recipient] of (line.recipients ?? []).entries()) {
      const message = `${accountId} send ${line.at} ${line.session.key} ${index}`;
      if (!isOurs(accountId)) {
        left.otherWorkspace.add(message);
        continue;
      }
      const handle = handleOf('gmail', { address: canonicalAddress(recipient) }, undefined);
      if (handle === undefined) {
        left.noHandle.add(message);
        continue;
      }
      if (ownOf(accountId).has(handle)) {
        left.own.add(message);
        continue;
      }
      meet(handle, 'gmail', message, line, undefined, handle.slice('email:'.length));
    }
  }

  const boundary = newBoundary();
  return {
    since,
    until,
    recording: settings.record === 'on',
    keptDays: settings.retentionDays,
    people: [...people]
      .map(([handle, held]) => ({
        handle,
        channel: held.channel,
        name: held.name === null ? null : wrapUntrusted(held.name, { field: 'display-name' }, boundary),
        address: held.address === null ? null : wrapUntrusted(held.address, { field: 'address' }, boundary),
        messages: held.messages.size,
        sessions: held.sessions.size,
        lastSeen: held.lastSeen,
        accounts: [...held.accounts]
          .map(([id, messages]) => ({ id, messages: messages.size }))
          .sort((a, b) => b.messages - a.messages || a.id.localeCompare(b.id)),
      }))
      .sort(
        (a, b) =>
          b.messages - a.messages ||
          (a.lastSeen === b.lastSeen ? a.handle.localeCompare(b.handle) : a.lastSeen < b.lastSeen ? 1 : -1),
      ),
    leftOut: { own: left.own.size, noHandle: left.noHandle.size, otherWorkspace: left.otherWorkspace.size },
  };
}
