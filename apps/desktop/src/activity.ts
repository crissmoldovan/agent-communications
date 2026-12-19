/**
 * The activity log, as the Activity screen reads it (design 2026-10-25-activity §4.5, S1, S2): core's `activity
 * sessions --json` and `activity show --json`, read field by field into the few shapes the screen shows, and each call
 * said in a few plain words.
 *
 * Nothing here makes markup. What a sender wrote — a subject, a sender's name or address, a file's name, a
 * conversation's name — arrives inside core's untrusted-content envelope and is kept as it came, in a part of its own
 * (`outside`), which the screen shows as plain text marked From outside. A plain address core left bare is still a
 * sender's, and goes in such a part too; the screen shows it as text with no mark, since it holds no envelope.
 */
import { productLabel } from './components/ApprovalCard.tsx';
import { splitEnvelopes } from './envelope.ts';
import { isSessionKey } from './grammar.ts';
import {
  ACTIVITY_CHANNELS,
  type ActivityChannel,
  type ActivityKind,
  type ActivityOutcome,
  type ActivitySince,
} from './ipc.ts';

// ── What the screen reads ──────────────────────────────────────────────────────────────────────────────────────

export const ACTIVITY_KINDS: readonly ActivityKind[] = ['read', 'write', 'told', 'approval'];
export const ACTIVITY_OUTCOMES: readonly ActivityOutcome[] = ['ok', 'refused', 'failed'];

/** One session, as `activity sessions` lists it and `activity show` heads its timeline. */
export interface SessionView {
  key: string;
  /** True when its processes were grouped under one agent window (S2); a claim the screen makes only then. */
  grouped: boolean;
  surfaces: string[];
  /** The folder with the home as `~`, or null when it could not be read. */
  folder: string | null;
  /**
   * The folder as core recorded it, a full path, for Open its folder alone: Rust reveals a folder only as a read gave it.
   * Null when it gave none.
   */
  path?: string | null;
  /** The client as it said it is, never proof of what it is (§4.3). */
  client: { name: string; version: string | null } | null;
  /**
   * The MCP connection its calls came through (0.35.0, single-server design D11, §7): its id, and its name when the line
   * was written. A gateway checked that connection's key, so "used by" it is exact. Absent or null through none.
   */
  connection?: ConnectionNamed | null;
  firstSeen: string;
  lastSeen: string;
  processes: number;
  channels: string[];
  accounts: string[];
  kinds: Record<ActivityKind, number>;
  outcomes: Record<ActivityOutcome, number>;
}

/** One thing a call touched, each sender-written field as it came (enveloped, or a bare plain address). */
export interface ItemView {
  id: string;
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  name: string | null;
  size: number | null;
  conversation: string | null;
}

/** One call, as `activity show` gives it. */
export interface LineView {
  at: string;
  channel: string;
  account: { id: string; alias: string };
  operation: string;
  kind: string;
  outcome: string;
  reason: string | null;
  items: ItemView[];
  count: number | null;
  counts: [string, number][];
  query: string | null;
  recipients: string[];
  approvalId: string | null;
  told: { rule: string; target: string } | null;
  /** The MCP connection this call came through (0.35.0, D11), from its session; null through none. */
  connection?: ConnectionNamed | null;
}

/** A connection as an activity line names it: by id, and by the name it had when the line was written (D11). */
export interface ConnectionNamed {
  id: string;
  name: string;
}

export interface SessionsView {
  since: string | null;
  sessions: SessionView[];
}

export interface TimelineView {
  session: SessionView;
  lines: LineView[];
  /** More calls matched than core listed. */
  more: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];
const whole = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

/** A line's or a session's connection: kept only with an id that is a connection's and a name. */
function connectionOf(value: unknown): ConnectionNamed | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const name = text(value.name);
  return id !== null && /^cn_[0-9A-HJKMNP-TV-Z]{26}$/.test(id) && name !== null && name !== '' ? { id, name } : null;
}

function countsOf<K extends string>(value: unknown, names: readonly K[]): Record<K, number> {
  const given = isRecord(value) ? value : {};
  return Object.fromEntries(names.map((name) => [name, whole(given[name]) ?? 0])) as Record<K, number>;
}

/**
 * A session, read: null for one with no key core would make, since its key is what opening it sends back, or with no
 * time it was seen.
 */
function sessionOf(value: unknown): SessionView | null {
  if (!isRecord(value)) return null;
  const key = text(value.key);
  const firstSeen = text(value.firstSeen);
  const lastSeen = text(value.lastSeen);
  if (key === null || !isSessionKey(key) || firstSeen === null || lastSeen === null) return null;
  const client = isRecord(value.client) && typeof value.client.name === 'string' ? value.client : null;
  const counts = isRecord(value.counts) ? value.counts : {};
  return {
    key,
    grouped: value.grouped === true,
    surfaces: strings(value.surfaces),
    folder: text(value.folderShown),
    path: text(value.folder),
    client: client === null ? null : { name: client.name as string, version: text(client.version) },
    connection: connectionOf(value.connection),
    firstSeen,
    lastSeen,
    processes: whole(value.processes) ?? 1,
    channels: strings(value.channels),
    accounts: strings(value.accounts),
    kinds: countsOf(counts.kind, ACTIVITY_KINDS),
    outcomes: countsOf(counts.outcome, ACTIVITY_OUTCOMES),
  };
}

/** `activity sessions --json`, read: null when it is not that answer at all. */
export function readSessions(value: unknown): SessionsView | null {
  if (!isRecord(value) || !Array.isArray(value.sessions)) return null;
  return {
    since: text(value.since),
    sessions: value.sessions.flatMap((each) => sessionOf(each) ?? []),
  };
}

function itemOf(value: unknown): ItemView | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null;
  const from = isRecord(value.from) ? value.from : {};
  return {
    id: value.id,
    subject: text(value.subject),
    fromName: text(from.name),
    fromAddress: text(from.address),
    name: text(value.name),
    size: whole(value.size),
    conversation: text(value.conversation),
  };
}

function lineOf(value: unknown): LineView | null {
  if (!isRecord(value)) return null;
  const at = text(value.at);
  const operation = text(value.operation);
  if (at === null || operation === null) return null;
  const account = isRecord(value.account) ? value.account : {};
  const told = isRecord(value.told) ? value.told : null;
  const counts = isRecord(value.counts) ? value.counts : {};
  return {
    at,
    channel: text(value.channel) ?? '',
    account: { id: text(account.id) ?? '', alias: text(account.alias) ?? '' },
    operation,
    kind: text(value.kind) ?? 'read',
    outcome: text(value.outcome) ?? 'ok',
    reason: text(value.reason),
    items: Array.isArray(value.items) ? value.items.flatMap((each) => itemOf(each) ?? []) : [],
    count: whole(value.count),
    counts: Object.entries(counts).flatMap(([name, count]) => {
      const n = whole(count);
      return n === null ? [] : [[name, n] as [string, number]];
    }),
    query: text(value.query),
    recipients: strings(value.recipients),
    approvalId: text(value.approvalId),
    told: told === null ? null : { rule: text(told.rule) ?? '', target: text(told.target) ?? '' },
    connection: isRecord(value.session) ? connectionOf(value.session.connection) : null,
  };
}

/** The connection a session's calls came through: its own, or the newest a line of its timeline names. */
export function connectionOfSession(session: SessionView, lines: readonly LineView[] = []): ConnectionNamed | null {
  if (session.connection) return session.connection;
  const named = [...lines].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).find((line) => line.connection);
  return named?.connection ?? null;
}

/** `activity show --json`, read: null when it is not that answer at all. */
export function readTimeline(value: unknown): TimelineView | null {
  if (!isRecord(value) || !Array.isArray(value.lines)) return null;
  const session = sessionOf(value.session);
  if (session === null) return null;
  return {
    session,
    lines: value.lines.flatMap((each) => lineOf(each) ?? []),
    more: value.more === true,
  };
}

// ── The range ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The three ranges the screen offers (§4.5), in its order. */
export type Range = 'today' | '7d' | '30d';

export const RANGES: readonly { value: Range; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
];

/** The start of the person's day, `now`'s local midnight, in whole seconds since the epoch. */
export function startOfToday(now: Date = new Date()): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor(midnight.getTime() / 1000);
}

/** A range as the call carries it: today as the start of the person's day, which Rust writes for `--since`. */
export function sinceOf(range: Range, now: Date = new Date()): ActivitySince {
  return range === 'today' ? { today: startOfToday(now) } : range;
}

// ── The filters ────────────────────────────────────────────────────────────────────────────────────────────────

export interface Filters {
  channel: ActivityChannel | null;
  account: string | null;
  kind: ActivityKind | null;
  outcome: ActivityOutcome | null;
}

export const NO_FILTERS: Filters = { channel: null, account: null, kind: null, outcome: null };

/** The channels a session can be filtered by: those it has that `--channel` takes, in the order the app lists them. */
export function filterChannels(session: SessionView): ActivityChannel[] {
  return ACTIVITY_CHANNELS.filter((channel) => session.channels.includes(channel));
}

/** What each kind is called in a filter and a count. */
export const KIND_WORDS: Readonly<Record<ActivityKind, string>> = {
  read: 'Read',
  write: 'Wrote',
  told: 'Told',
  approval: 'Approvals',
};

/** What each outcome is called. */
export const OUTCOME_WORDS: Readonly<Record<ActivityOutcome, string>> = {
  ok: 'Done',
  refused: 'Refused',
  failed: 'Failed',
};

/** A channel's name on screen: core is agent-communications. */
export function channelLabel(channel: string): string {
  if (channel === 'events') return 'Event service';
  return productLabel(channel === '' ? null : channel);
}

// ── Who ran a session ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Who ran a session, in a few words: the MCP connection it came through ("Used by Work — Claude Code", 0.35.0), exact
 * since a gateway checked its key; else its client as it said, the event service, a command, or nobody named.
 */
export function runnerOf(
  session: SessionView,
  connection: ConnectionNamed | null = session.connection ?? null,
): { said: string; asTheClientSays: boolean } {
  if (connection !== null) return { said: `Used by ${connection.name}`, asTheClientSays: false };
  if (session.client !== null) {
    const said = session.client.version ? `${session.client.name} ${session.client.version}` : session.client.name;
    return { said, asTheClientSays: true };
  }
  if (session.surfaces.includes('daemon')) return { said: 'The event service', asTheClientSays: false };
  if (session.surfaces.length > 0 && session.surfaces.every((surface) => surface === 'cli')) {
    return { said: 'A command', asTheClientSays: false };
  }
  return { said: 'No client named', asTheClientSays: false };
}

// ── A call, in words ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * A run of a line's words: the app's own `text`, a `literal` value set in mono (an id, a query, an address core left
 * bare), or what a sender wrote, `outside`, as it came. A name the screen read to stand for an id — a Slack channel's,
 * a person's — is `outside` too, and `box`ed whether or not it came in an envelope: it is still someone else's words.
 */
export type Part = { text: string } | { literal: string } | { outside: string; box?: true };

/**
 * What a line says: a refusal or a failure first (`status`, then the reason in `headline`), with what was refused or
 * failed under it (`detail`); anything else is its headline alone.
 */
export interface LineWords {
  status: 'refused' | 'failed' | null;
  headline: Part[];
  detail: Part[] | null;
}

/**
 * What each operation did, by its capability id (`capabilities.json`): the verb, and what it is said about when the
 * line names nothing itself. An operation this release does not know is said by its last word, or by its id.
 */
const OPERATIONS: Readonly<Record<string, string>> = {
  'gmail.search': 'Searched',
  'gmail.message.read': 'Read',
  'gmail.thread.read': 'Read the thread',
  'gmail.thread.timeline': 'Read the timeline of',
  'gmail.attachments.find': 'Looked for attachments',
  'gmail.attachments.download': 'Downloaded',
  'gmail.attachments.download.answer': 'Downloaded',
  'gmail.contacts.search': 'Searched contacts',
  'gmail.followups': 'Checked follow-ups',
  'gmail.export': 'Exported',
  'gmail.draft.create': 'Drafted',
  'gmail.draft.reply': 'Drafted a reply',
  'gmail.draft.list': 'Listed drafts',
  'gmail.draft.get': 'Read the draft',
  'gmail.draft.update': 'Updated the draft',
  'gmail.draft.delete': 'Deleted the draft',
  'gmail.send.prepare': 'Prepared a send',
  'gmail.send.execute': 'Sent',
  'gmail.send.list': 'Listed sends',
  'gmail.send.cancel': 'Cancelled a send',
  'gmail.send.wait': 'Waited for approval',
  'gmail.organise': 'Organised',
  'gmail.organise.undo': 'Undid organising',
  'gmail.trash': 'Moved to the bin',
  'gmail.label.create': 'Created a label',
  'gmail.labels.list': 'Listed labels',
  'gmail.sendas.list': 'Listed send-as addresses',
  'gmail.whoami': 'Checked the account',
  'resend.emails.list': 'Listed sent emails',
  'resend.emails.show': 'Read the sent email',
  'resend.received.list': 'Listed received emails',
  'resend.received.show': 'Read',
  'resend.received.download': 'Downloaded',
  'resend.metrics': 'Read the metrics',
  'resend.suppressions': 'Listed suppressions',
  'resend.domains': 'Listed domains',
  'resend.send.prepare': 'Prepared a send',
  'resend.send.execute': 'Sent',
  'resend.send.status': 'Checked a send',
  'resend.send.wait': 'Waited for approval',
  'resend.scheduled.list': 'Listed scheduled emails',
  'resend.scheduled.cancel': 'Cancelled a scheduled email',
  'slack.channels': 'Listed channels',
  'slack.read': 'Read',
  'slack.thread': 'Read a thread',
  'slack.search': 'Searched',
  'slack.files': 'Listed files',
  'slack.files.download': 'Downloaded',
  'slack.files.download.answer': 'Downloaded',
  'slack.people': 'Looked up people',
  'slack.draft.create': 'Drafted',
  'slack.draft.update': 'Updated the draft',
  'slack.draft.update.nofiles': 'Updated the draft',
  'slack.draft.list': 'Listed drafts',
  'slack.draft.get': 'Read the draft',
  'slack.draft.delete': 'Deleted the draft',
  'slack.post.prepare': 'Prepared a post',
  'slack.post.send': 'Posted',
  'slack.react': 'Prepared a reaction',
  'slack.react.send': 'Reacted to',
  'slack.ack': 'Acknowledged',
  'slack.edit.prepare': 'Prepared an edit',
  'slack.edit.send': 'Edited a message',
  'slack.delete.prepare': 'Prepared a delete',
  'slack.delete.send': 'Deleted a message',
  'slack.approval.wait': 'Waited for approval',
  'whatsapp.chats': 'Listed chats',
  'whatsapp.read': 'Read',
  'whatsapp.search': 'Searched',
  'whatsapp.draft': 'Drafted',
  'whatsapp.sync': 'Synced',
};

/** An operation's last word, when the table has not got it: enough to say what kind of thing it did. */
const LAST_WORDS: Readonly<Record<string, string>> = {
  search: 'Searched',
  read: 'Read',
  get: 'Read',
  show: 'Looked at',
  list: 'Listed',
  find: 'Looked for',
  download: 'Downloaded',
  export: 'Exported',
  create: 'Created',
  update: 'Updated',
  delete: 'Deleted',
  prepare: 'Prepared',
  execute: 'Sent',
  send: 'Sent',
  wait: 'Waited for approval',
  cancel: 'Cancelled',
  approve: 'Approved',
};

/** The verb a line starts with, or null when nothing names one: the screen then shows the operation's id. */
function verbOf(operation: string): string | null {
  const known = OPERATIONS[operation];
  if (known !== undefined) return known;
  const last = operation.split('.').at(-1) ?? '';
  return LAST_WORDS[last] ?? null;
}

const plural = (count: number, one: string, many: string = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** A file's size, as a person reads one: bytes, KB or MB. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return plural(bytes, 'byte');
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** `a, b and 3 more`: the first two of what a sender wrote, each a part of its own, and how many past them. */
function firstFew(values: string[], total: number): Part[] {
  const shown = values.slice(0, 2);
  const parts: Part[] = [];
  shown.forEach((value, index) => {
    if (index > 0) parts.push({ text: index === shown.length - 1 && total <= shown.length ? ' and ' : ', ' });
    parts.push({ outside: value });
  });
  const rest = total - shown.length;
  if (rest > 0) parts.push({ text: ` and ${rest} more` });
  return parts;
}

/** Who sent an item: their name, else their address, as they wrote it. */
function senderOf(item: ItemView): string | null {
  return item.fromName ?? item.fromAddress;
}

/** The one value every item shares, or null. */
function shared(values: (string | null)[]): string | null {
  const first = values[0];
  if (first === undefined || first === null) return null;
  return values.every((value) => value === first) ? first : null;
}

/** What a sender wrote, out of its envelope: what an id is told by. */
function bare(text: string): string {
  return splitEnvelopes(text)
    .map((part) => part.text)
    .join('')
    .trim();
}

// ── Names for ids (owner, 2026-11-17) ──────────────────────────────────────────────────────────────────────────

/**
 * A Slack conversation, as Slack's own read of it by id names it (`channels --ids`): its name as Slack gave it (a name
 * anyone in the workspace can set, so still in its envelope), and whether it is a direct message, and with whom.
 */
export interface SlackPlace {
  readonly name: string | null;
  readonly isIm: boolean;
  readonly isMpim: boolean;
  readonly withUserId: string | null;
}

/**
 * What the screen read to name what a line holds only by id: a Slack conversation, by the account that read it and its
 * id; a Slack person, by their id — the People list's name for them, else Slack's. Null for one nothing named.
 */
export interface LineNames {
  slackPlace(account: string, id: string): SlackPlace | null;
  slackPerson(id: string): string | null;
}

/** Nothing read: every id is said by what it is, never shown. */
export const NO_NAMES: LineNames = { slackPlace: () => null, slackPerson: () => null };

/**
 * A Slack conversation's id, as Slack writes one and `channels --ids` takes one: `C`, `D` or `G`, then capitals and
 * digits, at least one a digit. A channel's name is lower case, so it never reads as one.
 */
const SLACK_PLACE_ID = /^[CDG](?=[A-Z]*[0-9])[A-Z0-9]{8,20}$/u;
/** A Slack person's id: `U` or `W`, as `people --ids` takes one. */
const SLACK_PERSON_ID = /^[UW](?=[A-Z]*[0-9])[A-Z0-9]{8,20}$/u;
/** A Slack app's (a bot's) id. */
const SLACK_APP_ID = /^B(?=[A-Z]*[0-9])[A-Z0-9]{8,20}$/u;

/** The Slack conversation ids a line names, as `channels --ids` takes them: what the screen asks Slack to name. */
export function slackPlaceIds(line: LineView): string[] {
  if (line.channel !== 'slack') return [];
  const ids = line.items.flatMap((item) => {
    if (item.conversation === null) return [];
    const said = bare(item.conversation).replace(/^#/u, '');
    return SLACK_PLACE_ID.test(said) ? [said] : [];
  });
  return [...new Set(ids)];
}

/** The Slack people a line names by id — a sender with no name, a direct message by its person — for the names read. */
export function slackPersonIds(line: LineView, names: LineNames = NO_NAMES): string[] {
  if (line.channel !== 'slack') return [];
  const ids = line.items.flatMap((item) => {
    const found: string[] = [];
    const from = senderOf(item);
    if (from !== null && SLACK_PERSON_ID.test(bare(from))) found.push(bare(from));
    const said = item.conversation === null ? '' : bare(item.conversation).replace(/^#/u, '');
    if (SLACK_PERSON_ID.test(said)) found.push(said);
    const place = SLACK_PLACE_ID.test(said) ? names.slackPlace(line.account.alias, said) : null;
    if (place?.isIm && place.withUserId !== null && SLACK_PERSON_ID.test(place.withUserId))
      found.push(place.withUserId);
    return found;
  });
  return [...new Set(ids)];
}

/** The operations whose preview names a direct message by its person, and a channel as `#name`. */
const PREVIEWED: ReadonlySet<string> = new Set(['slack.post.prepare', 'slack.edit.prepare', 'slack.delete.prepare']);

/** A direct message, by its person when the names read gives one. */
function dmWith(person: string | null): Part[] {
  return person === null ? [{ text: 'a Slack DM' }] : [{ text: 'DM with ' }, { outside: person, box: true }];
}

/**
 * A Slack conversation or person named only by its id, in words, for the account that knows it: a channel as `#name`, a
 * direct message as `DM with <person>`, a group DM as such; one nothing could name is `a Slack channel` or `a Slack DM`,
 * never its id. Null where `id` is no Slack id. Activity's lines and How agents sign's Goes as you say it so.
 */
export function slackIdPlace(account: string, id: string, names: LineNames): Part[] | null {
  if (SLACK_PERSON_ID.test(id)) return dmWith(names.slackPerson(id));
  if (!SLACK_PLACE_ID.test(id)) return null;
  const place = names.slackPlace(account, id);
  if (place?.isIm || (place === null && id.startsWith('D')))
    return dmWith(place?.withUserId == null ? null : names.slackPerson(place.withUserId));
  if (place?.isMpim) return [{ text: 'a group DM' }];
  if (place?.name != null && bare(place.name) !== '') return [{ text: '#' }, { outside: place.name, box: true }];
  return [{ text: 'a Slack channel' }];
}

/** Whether `id` is a Slack conversation's id, as `channels --ids` takes one. */
export function isSlackPlaceId(id: string): boolean {
  return SLACK_PLACE_ID.test(id);
}

/** Whether `id` is a Slack person's id, as `people --ids` takes one. */
export function isSlackPersonId(id: string): boolean {
  return SLACK_PERSON_ID.test(id);
}

/**
 * Where a call was, in words: a Slack channel as `#name`, a direct message as `DM with <person>`; one the screen could
 * not name is `a Slack channel` or `a Slack DM`, never its id. Anything else as it came.
 */
function placeOf(line: LineView, conversation: string, names: LineNames): Part[] {
  if (line.channel !== 'slack') return [{ outside: conversation }];
  const said = bare(conversation);
  const hashed = said.startsWith('#');
  const id = hashed ? said.slice(1) : said;
  const named = slackIdPlace(line.account.alias, id, names);
  if (named !== null) return named;
  // A preview's own words: `#name` for a channel, `a direct message`, or the person a direct message is with.
  if (hashed) return [{ outside: conversation }];
  if (said === 'a direct message') return [{ text: 'a Slack DM' }];
  if (said.startsWith('mpdm-')) return [{ text: 'a group DM' }];
  if (PREVIEWED.has(line.operation)) return [{ text: 'DM with ' }, { outside: conversation }];
  return [{ text: '#' }, { outside: conversation }];
}

/** Who sent a message, in words: their name as they wrote it, or, for a Slack id, the names read's — never the id. */
function senderParts(line: LineView, sender: string, names: LineNames): Part[] {
  if (line.channel !== 'slack') return [{ outside: sender }];
  const said = bare(sender);
  if (SLACK_PERSON_ID.test(said)) {
    const name = names.slackPerson(said);
    return name === null ? [{ text: 'a Slack user' }] : [{ outside: name, box: true }];
  }
  if (SLACK_APP_ID.test(said)) return [{ text: 'a Slack app' }];
  return [{ outside: sender }];
}

// ── The sentence ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether a verb takes what it did as its object — `Read 3 messages`, `Reacted to a message` — rather than naming it
 * already (`Listed channels`, `Edited a message`), when a count follows after a dash.
 */
function takesObject(verb: string): boolean {
  return !verb.includes(' ') || /\s(?:to|of|at|for)$/u.test(verb);
}

/** `a message`, or `3 messages`. */
const messages = (count: number): string => (count === 1 ? 'a message' : plural(count, 'message'));

/** A named count, as core keeps one (`chats`, `messages`): `3 chats`, `1 chat`. */
const counted = (name: string, count: number): string =>
  `${count} ${count === 1 && name.endsWith('s') ? name.slice(0, -1) : name}`;

/** Reads of a thread: a thread's messages, said as one. */
const THREADS: ReadonlySet<string> = new Set(['gmail.thread.read', 'slack.thread']);

/** Listings whose items are what was listed — channels, drafts, people — not messages in a place. */
const LISTINGS: ReadonlySet<string> = new Set(['slack.channels', 'slack.draft.list', 'slack.people']);

/** What a call did, in a few words: the verb, what it touched, where, and how many. */
function actionOf(line: LineView, names: LineNames): Part[] {
  const verb = verbOf(line.operation);
  const channel = channelLabel(line.channel);
  const alias = line.account.alias || line.account.id;
  const total = line.count ?? line.items.length;
  if (line.kind === 'approval' || (line.approvalId !== null && line.recipients.length === 0 && verb === null)) {
    return [{ text: `${verb ?? 'Approval'} ` }, ...(line.approvalId === null ? [] : [{ literal: line.approvalId }])];
  }
  if (verb === null) return [{ text: `${channel}: ` }, { literal: line.operation }];
  // A search: what it looked for, where, and what it found.
  if (line.query !== null) {
    // An agent wrote the query, not a sender: it is the app's to show as it is.
    return [
      { text: `${verb} ${channel}${alias ? ` (${alias})` : ''} for ‘${line.query}’` },
      ...(line.count === null ? [] : [{ text: ` — ${plural(line.count, 'result')}` }]),
    ];
  }
  // A send, a draft, a post: who it is to, and what it is about.
  if (line.recipients.length > 0) {
    const subject = shared(line.items.map((item) => item.subject));
    const to: Part[] = [];
    line.recipients.slice(0, 3).forEach((recipient, index) => {
      if (index > 0) to.push({ text: ', ' });
      to.push({ outside: recipient });
    });
    if (line.recipients.length > 3) to.push({ text: ` and ${line.recipients.length - 3} more` });
    return [{ text: `${verb} to ` }, ...to, ...(subject === null ? [] : [{ text: ' — ' }, { outside: subject }])];
  }
  const takes = takesObject(verb);
  // Where: the one conversation the items that name one share.
  const conversation = shared(line.items.flatMap((item) => (item.conversation === null ? [] : [item.conversation])));
  const inWhere: Part[] =
    conversation === null || LISTINGS.has(line.operation)
      ? []
      : [{ text: ' in ' }, ...placeOf(line, conversation, names)];
  const files = line.items.filter((item) => item.name !== null);
  if (files.length > 0) {
    // A count is the files' only when every item is one: a draft's or a post's message is not a file.
    const many = files.length === line.items.length ? Math.max(total, files.length) : files.length;
    if (files.length === 1 && many <= 1) {
      const file = files[0] as ItemView;
      return [
        { text: takes ? `${verb} ` : `${verb}: ` },
        { outside: file.name as string },
        ...(file.size === null ? [] : [{ text: ` (${sizeWords(file.size)})` }]),
        ...inWhere,
      ];
    }
    return [
      { text: takes ? `${verb} ${plural(many, 'file')}: ` : `${verb}: ` },
      ...firstFew(
        files.map((file) => file.name as string),
        many,
      ),
      ...inWhere,
    ];
  }
  const subjects = line.items.filter((item) => item.subject !== null);
  if (subjects.length > 0) {
    const first = subjects[0] as ItemView;
    const one = shared(subjects.map((item) => item.subject));
    if (one !== null) {
      // One subject: a message, or a thread's messages. Who sent it only when it is the one message.
      const from = verb === 'Read' && total <= 1 ? senderOf(first) : null;
      return [
        { text: `${verb} ` },
        { outside: one },
        ...(from === null ? [] : [{ text: ' from ' }, ...senderParts(line, from, names)]),
        ...inWhere,
        ...(total > 1 ? [{ text: ` — ${plural(total, 'message')}` }] : []),
      ];
    }
    return [
      { text: verb === 'Read' ? `Read ${plural(total, 'message')}: ` : `${verb} (${plural(total, 'message')}): ` },
      ...firstFew(
        subjects.map((item) => item.subject as string),
        total,
      ),
    ];
  }
  if (
    line.items.length > 0 &&
    !LISTINGS.has(line.operation) &&
    (conversation !== null || line.items.some((item) => senderOf(item) !== null))
  ) {
    // Messages without a subject — a chat's: how many, and where; from whom only when every one is listed and has
    // one sender, since a call that read more lists only some.
    const sender = total <= line.items.length ? shared(line.items.map(senderOf)) : null;
    const from: Part[] = sender === null ? [] : [{ text: ' from ' }, ...senderParts(line, sender, names)];
    const thread = THREADS.has(line.operation);
    // One message read, a thread's or not: whose, and where.
    if ((verb === 'Read' || thread) && total <= 1) {
      return sender === null
        ? [{ text: 'Read a message' }, ...inWhere]
        : [{ text: 'Read ' }, ...senderParts(line, sender, names), { text: '’s message' }, ...inWhere];
    }
    if (thread) return [{ text: 'Read a thread' }, ...from, ...inWhere, { text: ` — ${plural(total, 'message')}` }];
    if (takes) return [{ text: `${verb} ${messages(total)}` }, ...from, ...inWhere];
    return [{ text: verb }, ...from, ...inWhere, ...(total > 1 ? [{ text: ` — ${plural(total, 'message')}` }] : [])];
  }
  const named = new Map(line.counts);
  const chats = named.get('chats');
  const inChats = named.get('messages');
  if (inChats !== undefined && chats !== undefined) {
    const what = `${plural(inChats, 'message')} in ${plural(chats, 'chat')}`;
    return [{ text: takes ? `${verb} ${what}` : `${verb} — ${what}` }];
  }
  if (line.counts.length > 0) {
    return [{ text: `${verb} — ${line.counts.map(([name, count]) => counted(name, count)).join(', ')}` }];
  }
  if (line.count !== null) return [{ text: `${verb} (${line.count})` }];
  return [{ text: verb }];
}

/** A delivery the event service made (S1): how many events, from which rule, to which target. */
function toldOf(line: LineView): Part[] {
  const told = line.told ?? { rule: '', target: '' };
  const events = line.count === null ? 'events' : plural(line.count, 'event');
  return [
    {
      text: `${line.outcome === 'ok' ? 'Delivered' : 'Could not deliver'} ${events} from ‘${told.rule}’ to ${told.target}`,
    },
  ];
}

/**
 * A line in words (§4.5): "Searched Gmail (personal) for ‘invoice’ — 12 results", "Read [Invoice March] from [David]",
 * "Sent to jo@example.com", "Read a thread in DM with [Mira] — 3 messages", "Delivered 3 events from ‘David on Slack’ to
 * webhook" — each [part] a sender's, which the screen boxes and marks, so it is told from the app's words without
 * quotes. A Slack id is never shown: `names` names it where the screen read a name, and words say what it is where it
 * did not. A refusal or a failure leads with that and its reason, and says what was refused or failed under it.
 */
export function lineWords(line: LineView, names: LineNames = NO_NAMES): LineWords {
  const action = line.kind === 'told' ? toldOf(line) : actionOf(line, names);
  if (line.outcome === 'ok') return { status: null, headline: action, detail: null };
  const status = line.outcome === 'refused' ? 'refused' : 'failed';
  // A delivery that failed says so itself; its reason goes under it.
  if (line.kind === 'told') {
    return { status, headline: action, detail: line.reason === null ? null : [{ text: line.reason }] };
  }
  return { status, headline: line.reason === null ? [] : [{ text: line.reason }], detail: action };
}

/** What a refusal or a failure is called at the head of its line. */
export const STATUS_WORDS: Readonly<Record<'refused' | 'failed', string>> = {
  refused: 'Refused',
  failed: 'Failed',
};

/** Whether any part of a line's words is a sender's. */
export function hasOutside(words: LineWords): boolean {
  return [...words.headline, ...(words.detail ?? [])].some((part) => 'outside' in part);
}

// ── The timeline, by minute ────────────────────────────────────────────────────────────────────────────────────

export interface Minute {
  /** The minute's start, as an ISO time. */
  at: string;
  lines: LineView[];
}

/** The start of the minute a moment falls in, as an ISO time; the moment as it came when it cannot be read. */
function minuteOf(at: string): string {
  const time = new Date(at);
  return Number.isNaN(time.getTime()) ? at : new Date(Math.floor(time.getTime() / 60_000) * 60_000).toISOString();
}

/** Lines, newest first, grouped by the minute they fall in — in this machine's time — newest minute first. */
export function byMinute(lines: readonly LineView[]): Minute[] {
  return foldsByMinute(lines.map((line) => ({ lines: [line] }))).map((minute) => ({
    at: minute.at,
    lines: minute.folds.flatMap((fold) => fold.lines),
  }));
}

// ── Repeats, folded (owner, 2026-11-17) ────────────────────────────────────────────────────────────────────────

/**
 * Lines that say the same thing one after another — an agent polling a conversation — as one: the newest first. A
 * fold of one line is that line.
 */
export interface Fold {
  lines: LineView[];
}

export interface FoldMinute {
  /** The minute its newest line falls in, as an ISO time. */
  at: string;
  folds: Fold[];
}

/** The values the items hold, out of their envelopes, each once, in order: what a line is about, not how many. */
function each(values: (string | null)[]): string[] {
  return [...new Set(values.flatMap((value) => (value === null ? [] : [bare(value)])))].sort();
}

/**
 * What a line says, for telling a repeat: the call — its channel, account, operation, kind and how it ended — and what
 * it was about — the conversation, the sender, the subject, the file, the search, the approval, the delivery. Not how
 * many it read, nor which messages: a thread read again with one more reply says the same thing.
 */
function thingOf(line: LineView): string {
  return JSON.stringify([
    line.channel,
    line.account.id,
    line.account.alias,
    line.operation,
    line.kind,
    line.outcome,
    line.reason,
    line.query,
    line.recipients.map(bare),
    line.approvalId,
    line.told,
    each(line.items.map((item) => item.conversation)),
    each(line.items.map(senderOf)),
    each(line.items.map((item) => item.subject)),
    each(line.items.map((item) => item.name)),
  ]);
}

/** Lines, newest first, with each run of lines that say the same thing folded into one. */
export function foldRepeats(lines: readonly LineView[]): Fold[] {
  const folds: { thing: string; lines: LineView[] }[] = [];
  for (const line of lines) {
    const thing = thingOf(line);
    const last = folds.at(-1);
    if (last !== undefined && last.thing === thing) last.lines.push(line);
    else folds.push({ thing, lines: [line] });
  }
  return folds.map(({ lines: run }) => ({ lines: run }));
}

/** Folds, newest first, under the minute each one's newest line falls in, newest minute first. */
export function foldsByMinute(folds: readonly Fold[]): FoldMinute[] {
  const minutes: FoldMinute[] = [];
  for (const fold of folds) {
    const newest = fold.lines[0];
    if (newest === undefined) continue;
    const start = minuteOf(newest.at);
    const last = minutes.at(-1);
    if (last !== undefined && last.at === start) last.folds.push(fold);
    else minutes.push({ at: start, folds: [fold] });
  }
  return minutes;
}
