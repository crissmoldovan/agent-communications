import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { type ActivityLine, sharedFolder } from '../activity.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import { homeDirectory } from '../paths.ts';
import { refusePersonOnly } from '../person-only.ts';
import { FILL_READS } from '../search/fill.ts';
import { canonicalAddress } from '../taint.ts';
import { readTenants, tenantOfAccountId } from '../tenants.ts';
import { newBoundary, wrapUntrusted } from '../untrusted.ts';
import { type ActivityReadOptions, activitySettingsReport, activitySince } from './activity.ts';

/**
 * Discover workflows' read of past sessions (design 2026-11-22 §4, §8, §9; plan R3): what agent sessions did with one
 * workspace's messages, from the activity record alone — never what the person typed to a session, which the record
 * does not keep.
 *
 * - **What counts.** Lines of an agent's session (an MCP server's, or a command run in an agent's window) that ended
 *   `ok`, on this workspace's accounts (`tenantOfAccountId`): each write — a Slack post or reply (a reply by its parent,
 *   an acknowledgement that replied), a draft, a mail send, an approval asked — and each read whole (`FILL_READS`), once
 *   for each poster it read. Reactions, edits and deletions are not among the kinds, and are left out.
 * - **Where.** A Slack line keeps the conversation by its id where it has one; its name comes from the line itself,
 *   from the approval or draft the line is tied to, or from the nearest line naming that id (a read), else none — and
 *   never a group direct message's, which is its members' handles. Mail's place is the recipients, or the address the
 *   reply answers. `placeKey` is SHA-256 (hex) of `<account id>|<conversation id>` — or of the name, with no id — and
 *   for mail of `<account id>|<correspondent's address>`: the correspondent a reply answers (by the message it replies
 *   to, which a read named), else the one recipient; none for several. Content-free: ids are hashed, never shown.
 * - **Content-free.** It reads the record through `ActivityLog.writeLines`, which copies out of each line only what is
 *   above and the ids that tie lines together: never a subject, a query, a body or a file's name. Names and addresses
 *   are someone else's words, so each comes back in the untrusted-content envelope, one boundary per answer. A
 *   project is the last part of the session's folder; a folder that tells no projects apart (`sharedFolder`) is none.
 * - **Bounded.** Newest first, at most {@link ACTIVITY_WRITES_MAX}: when there are more, the writes are kept before the
 *   reads, and `complete` is false.
 * - **The person's alone (S3; §8).** In bulk, what a workspace's sessions did: no tool answers it, and it is refused
 *   inside an MCP server's process and under an agent's marker, as `activity people` is.
 * - **Read-only.** One pass over the days in [since, until): it neither prunes a day nor writes a day's index.
 */

export interface ActivityWritesRequest {
  /** Only lines whose account is this workspace's (`tenantOfAccountId`). */
  readonly workspace: string;
  /** From when: an ISO time, or a span back from now — `30d`, `7d`. The days the record keeps, when left out. */
  readonly since?: string | undefined;
  /** Until when, not included: an ISO time, or a span back from now. Now, when left out. */
  readonly until?: string | undefined;
}

export interface ActivityWrite {
  /** ISO. */
  readonly at: string;
  readonly kind: 'read' | 'post' | 'reply' | 'draft' | 'send' | 'approval';
  readonly channel: 'gmail' | 'slack';
  /** The account's id, as the configuration and each line keep it. */
  readonly account: string;
  /** The folder's last part; null for none, or one that tells no projects apart. */
  readonly project: string | null;
  /** Enveloped: a conversation's name, or recipients' addresses for mail. */
  readonly place: string | null;
  /** SHA-256 hex of `<account>|<conversation id or name>` (mail: the correspondent's address); content-free. */
  readonly placeKey: string | null;
  /** Reads only; name enveloped. */
  readonly poster: { readonly name: string | null; readonly userId: string | null } | null;
}

export interface ActivityWritesResult {
  readonly since: string;
  readonly until: string;
  /** Whether activity is being recorded now. */
  readonly recording: boolean;
  /** How many days the record keeps. */
  readonly keptDays: number;
  /** Newest first, at most `ACTIVITY_WRITES_MAX`. */
  readonly writes: readonly ActivityWrite[];
  /** False when more than `ACTIVITY_WRITES_MAX` were found. */
  readonly complete: boolean;
}

/** The most lines an answer gives. */
export const ACTIVITY_WRITES_MAX = 400;

/** What only a person may do, in core's refusal: "only a person can …". */
const WHAT = 'list what a workspace’s agent sessions did';
const HINT = 'Use Discover workflows in the Agent Comms app, or run this at your own terminal.';

/** A Slack conversation's id, and a direct message's (`D…`). */
const SLACK_CONVERSATION = /^[CDG][A-Z0-9]{1,40}$/;
/** A group direct message's name, as Slack gives it: its members' handles, so never shown. */
const GROUP_DM_NAME = /^#?mpdm-/;
/** A Slack ts, as a reply's parent is kept. */
const SLACK_TS = /^\d{1,12}\.\d{1,8}$/;

type Kind = ActivityWrite['kind'];

/** A line of an agent's session: an MCP server's, or a command run in an agent's window. */
function agentLine(line: ActivityLine): boolean {
  return line.session.surface === 'mcp' || (line.session.surface === 'cli' && line.session.grouped);
}

/** What a line did, among the kinds this read lists; undefined for anything else. */
function kindOf(line: ActivityLine): Kind | undefined {
  if (
    Object.hasOwn(FILL_READS, line.operation) &&
    FILL_READS[line.operation] === line.channel &&
    line.kind === 'read'
  ) {
    return 'read';
  }
  if (line.channel === 'slack') {
    if (line.operation === 'slack.post.send' && line.kind === 'write') {
      return typeof line.thread === 'string' && SLACK_TS.test(line.thread) ? 'reply' : 'post';
    }
    if (line.operation === 'slack.ack' && line.kind === 'write') return line.act === 'reply' ? 'reply' : undefined;
    if (
      (line.operation === 'slack.draft.create' || line.operation === 'slack.draft.update') &&
      line.kind === 'approval'
    )
      return 'draft';
    if (line.operation === 'slack.post.prepare' && line.kind === 'approval') return 'approval';
    return undefined;
  }
  if (line.channel === 'gmail') {
    if (line.operation === 'gmail.send.execute' && line.kind === 'write') return 'send';
    if (
      (line.operation === 'gmail.draft.create' ||
        line.operation === 'gmail.draft.reply' ||
        line.operation === 'gmail.draft.update') &&
      line.kind === 'write'
    )
      return 'draft';
    if (line.operation === 'gmail.send.prepare' && line.kind === 'approval') return 'approval';
  }
  return undefined;
}

/** SHA-256, hex. */
function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** A conversation's name as a place shows it: without Slack's `#`, never a group direct message's, never an id. */
function shownName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const trimmed = name.trim();
  if (trimmed === '' || SLACK_CONVERSATION.test(trimmed) || GROUP_DM_NAME.test(trimmed)) return undefined;
  return trimmed.replace(/^#/, '') || undefined;
}

/** The conversation a Slack line names by id: its own, or the one its items are in. */
function slackIdOf(line: ActivityLine): string | undefined {
  if (line.channelId !== undefined && SLACK_CONVERSATION.test(line.channelId)) return line.channelId;
  return (line.items ?? []).find(
    (item) => item.conversation !== undefined && SLACK_CONVERSATION.test(item.conversation),
  )?.conversation;
}

/** The conversation a Slack line names by name, if any. */
function slackNameOf(line: ActivityLine): string | undefined {
  for (const item of line.items ?? []) {
    const name = shownName(item.conversation);
    if (name !== undefined) return name;
  }
  return undefined;
}

/** The draft a line made, prepared or sent, by its id. */
function draftOf(line: ActivityLine): string | undefined {
  if (line.draftId !== undefined) return line.draftId;
  const drafting =
    line.operation === 'slack.draft.create' ||
    line.operation === 'slack.draft.update' ||
    line.operation === 'slack.post.prepare' ||
    line.operation === 'gmail.draft.create' ||
    line.operation === 'gmail.draft.update';
  return drafting ? line.items?.[0]?.id : undefined;
}

/** The folder's last part, as a project is named; null for none, or a folder that tells no projects apart. */
function projectOf(folder: string | null, home: string, platform: NodeJS.Platform): string | null {
  if (folder === null || folder === '' || sharedFolder(folder, home, platform)) return null;
  const name = (platform === 'win32' ? win32 : posix).basename(folder);
  return name === '' ? null : name;
}

interface Tie {
  id?: string | undefined;
  name?: string | undefined;
  recipients?: readonly string[] | undefined;
  answers?: string | undefined;
}

/** Fills in a tie: what is already known stays. */
function tie(map: Map<string, Tie>, key: string | undefined, found: Tie): void {
  if (key === undefined) return;
  const held = map.get(key) ?? {};
  map.set(key, {
    id: held.id ?? found.id,
    name: held.name ?? found.name,
    recipients: held.recipients !== undefined && held.recipients.length > 0 ? held.recipients : found.recipients,
    answers: held.answers ?? found.answers,
  });
}

/**
 * What agent sessions did with one workspace's messages, from `since` until `until` — the days the record keeps, up to
 * now, when left out — newest first (Discover workflows, design 2026-11-22 §4). Read-only and content-free; refused
 * inside an MCP server's process and in an agent's shell. No tool calls it.
 */
export async function activityWrites(
  core: Core,
  request: ActivityWritesRequest,
  options: ActivityReadOptions = {},
): Promise<ActivityWritesResult> {
  const env = options.env ?? process.env;
  refusePersonOnly(env, WHAT, HINT);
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
  const platform = options.platform ?? process.platform;
  const home = homeDirectory(env);

  const ours = new Map<string, boolean>();
  const isOurs = (accountId: string): boolean => {
    let known = ours.get(accountId);
    if (known === undefined) {
      known = accountId !== '' && tenantOfAccountId(config, accountId) === request.workspace;
      ours.set(accountId, known);
    }
    return known;
  };
  const lines = (await core.activity.writeLines({ since, until })).filter(
    (line) =>
      line.outcome === 'ok' && (line.channel === 'gmail' || line.channel === 'slack') && isOurs(line.account.id),
  );

  // What ties one line to another, from every line of this workspace's that ended ok: an approval, a draft, a message.
  const byApproval = new Map<string, Tie>();
  const byDraft = new Map<string, Tie>();
  const senders = new Map<string, string>();
  const named = new Map<string, { at: string; name: string }[]>();
  for (const line of lines) {
    const account = line.account.id;
    const draft = draftOf(line);
    if (line.channel === 'slack') {
      const found = { id: slackIdOf(line), name: slackNameOf(line) };
      tie(byApproval, line.approvalId === undefined ? undefined : `${account}|${line.approvalId}`, found);
      tie(byDraft, draft === undefined ? undefined : `${account}|${draft}`, found);
      if (found.id !== undefined && found.name !== undefined) {
        const list = named.get(`${account}|${found.id}`) ?? [];
        list.push({ at: line.at, name: found.name });
        named.set(`${account}|${found.id}`, list);
      }
      continue;
    }
    if (kindOf(line) === 'read') {
      for (const item of line.items ?? []) {
        const address = item.from?.address;
        if (address?.includes('@')) senders.set(`${account}|${item.id}`, canonicalAddress(address));
      }
    }
    const found = { recipients: line.recipients, answers: line.replyTo?.messageId };
    tie(byApproval, line.approvalId === undefined ? undefined : `${account}|${line.approvalId}`, found);
    tie(byDraft, draft === undefined ? undefined : `${account}|${draft}`, found);
  }
  /** The name the nearest line gave a conversation: the latest at or before `at`, else the earliest after it. */
  const nearestName = (account: string, id: string, at: string): string | undefined => {
    const list = named.get(`${account}|${id}`) ?? [];
    let before: { at: string; name: string } | undefined;
    let after: { at: string; name: string } | undefined;
    for (const each of list) {
      if (each.at <= at) {
        if (before === undefined || each.at >= before.at) before = each;
      } else if (after === undefined || each.at < after.at) after = each;
    }
    return (before ?? after)?.name;
  };

  const boundary = newBoundary();
  const kept: ActivityWrite[] = [];
  for (const line of lines) {
    const kind = kindOf(line);
    if (kind === undefined || !agentLine(line)) continue;
    const account = line.account.id;
    const channel = line.channel as 'gmail' | 'slack';
    const project = projectOf(line.session.folder, home, platform);
    const draft = draftOf(line);
    const tied = [
      line.approvalId === undefined ? undefined : byApproval.get(`${account}|${line.approvalId}`),
      draft === undefined ? undefined : byDraft.get(`${account}|${draft}`),
    ];

    if (channel === 'slack') {
      const id = slackIdOf(line) ?? tied.find((each) => each?.id !== undefined)?.id;
      const name =
        slackNameOf(line) ??
        tied.find((each) => each?.name !== undefined)?.name ??
        (id === undefined ? undefined : nearestName(account, id, line.at));
      const place = name === undefined ? null : wrapUntrusted(name, { field: 'conversation' }, boundary);
      const placeKey =
        id !== undefined ? sha256(`${account}|${id}`) : name !== undefined ? sha256(`${account}|${name}`) : null;
      if (kind !== 'read') {
        kept.push({ at: line.at, kind, channel, account, project, place, placeKey, poster: null });
        continue;
      }
      // A read once for each poster it read: who they are is what a repeat starts from.
      const posters = new Map<string, { name: string | null; userId: string | null }>();
      for (const item of line.items ?? []) {
        const userId = item.from?.userId ?? null;
        const said = item.from?.name;
        const posterName = said === undefined || said.trim() === '' || said === userId ? null : said;
        const key = userId ?? (posterName === null ? '' : `name:${posterName}`);
        if (!posters.has(key) || (posters.get(key)?.name === null && posterName !== null))
          posters.set(key, { name: posterName, userId });
      }
      if (posters.size === 0) posters.set('', { name: null, userId: null });
      for (const poster of posters.values()) {
        kept.push({
          at: line.at,
          kind,
          channel,
          account,
          project,
          place,
          placeKey,
          poster: {
            name: poster.name === null ? null : wrapUntrusted(poster.name, { field: 'display-name' }, boundary),
            userId: poster.userId,
          },
        });
      }
      continue;
    }

    if (kind === 'read') {
      // A mail read once for each sender: the correspondent is the place, and its key the mail group's.
      const posters = new Map<string, string | null>();
      for (const item of line.items ?? []) {
        const address = item.from?.address;
        if (address === undefined || !address.includes('@')) continue;
        const canonical = canonicalAddress(address);
        const said = item.from?.name;
        if (!posters.has(canonical) || (posters.get(canonical) === null && said !== undefined && said.trim() !== ''))
          posters.set(canonical, said === undefined || said.trim() === '' ? null : said);
      }
      for (const [address, posterName] of posters) {
        kept.push({
          at: line.at,
          kind,
          channel,
          account,
          project,
          place: wrapUntrusted(address, { field: 'address' }, boundary),
          placeKey: sha256(`${account}|${address}`),
          poster: {
            name: posterName === null ? null : wrapUntrusted(posterName, { field: 'display-name' }, boundary),
            userId: null,
          },
        });
      }
      continue;
    }
    const recipients = (
      line.recipients !== undefined && line.recipients.length > 0
        ? line.recipients
        : (tied.find((each) => each?.recipients !== undefined && each.recipients.length > 0)?.recipients ?? [])
    )
      .filter((address) => address.includes('@'))
      .map(canonicalAddress);
    const answers = line.replyTo?.messageId ?? tied.find((each) => each?.answers !== undefined)?.answers;
    const correspondent =
      (answers === undefined ? undefined : senders.get(`${account}|${answers}`)) ??
      (recipients.length === 1 ? recipients[0] : undefined);
    const shown = recipients.length > 0 ? recipients.join(', ') : correspondent;
    kept.push({
      at: line.at,
      kind,
      channel,
      account,
      project,
      place: shown === undefined ? null : wrapUntrusted(shown, { field: 'address' }, boundary),
      placeKey: correspondent === undefined ? null : sha256(`${account}|${correspondent}`),
      poster: null,
    });
  }

  const newest = (a: ActivityWrite, b: ActivityWrite) => (a.at === b.at ? 0 : a.at < b.at ? 1 : -1);
  const writes = kept.filter((each) => each.kind !== 'read').sort(newest);
  const reads = kept.filter((each) => each.kind === 'read').sort(newest);
  // Past the bound, the writes first: what a session did each time is what a repeat is made of.
  const listed = [
    ...writes.slice(0, ACTIVITY_WRITES_MAX),
    ...reads.slice(0, Math.max(0, ACTIVITY_WRITES_MAX - writes.length)),
  ].sort(newest);
  return {
    since,
    until,
    recording: settings.record === 'on',
    keptDays: settings.retentionDays,
    writes: listed,
    complete: kept.length <= ACTIVITY_WRITES_MAX,
  };
}
