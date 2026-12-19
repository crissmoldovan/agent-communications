/**
 * Discover workflows' model (design 2026-11-22-discover-workflows §4–§7; plan Track A; board `workflows-discover.html`),
 * pure: what each source's read found, put together into the groups an AI account is asked about, one request a group,
 * and what each answer's findings become on the screen and in Describe it. Nothing here reads or writes; the pane
 * (`DiscoverWorkflows.tsx`) calls the CLIs and keeps what they found while the app runs.
 *
 * - **Groups** (§5): a Slack conversation, a mail correspondent (the address that wrote what you answered), or a
 *   conversation only Past sessions saw. Past sessions' facts join the Slack group of the same conversation by its
 *   `placeKey`. Only groups with at least 3 items and facts are asked about, the busiest first, at most 12.
 * - **Ids are never free text** (§9): every item, fact and author is sent by an id minted for this run (`i…`, `f…`,
 *   `p…`). The real ids — a Slack conversation and ts, a Gmail thread, a Slack user, an address — stay here, each
 *   turned into a SHA-256 `key` that holds across runs, so Not useful's fingerprint is the same next week.
 * - **Bounds** (§5): at most 60 items and 60 facts a group, the newest; the text answered cut to 300 characters and
 *   yours to 200, each on one line; the oldest trimmed until the request's JSON is under 60 KiB.
 * - **What a finding shows is the app's** (§5): its count, its last time, its conversation and who it came from are
 *   computed from what was sent, never from the model's words. An id the request did not send is not counted, and a
 *   finding left with fewer than 3 is dropped.
 * - **Untrusted text**: every name and text a sender wrote comes enveloped and leaves here as plain text, each on one
 *   line, for the event service to put in its own envelope; the model's `title`, `you` and `words` stay as they came,
 *   for the screen to show through `SenderWords`.
 */
import { envelope, splitEnvelopes } from '../../../envelope.ts';
import { refusedInSearchText } from '../../../grammar.ts';
import {
  ACTIVITY_WRITE_KINDS,
  type ActivityWriteKind,
  type ActivityWritesV1,
  type ActivityWriteV1,
  ANALYSE_PROVIDERS,
  type AnalyseProvider,
  type Call,
  type KeptItemRefV1,
  type MailYourThreadItemV1,
  type MailYourThreadsV1,
  type PeopleSpan,
  type SlackYourThreadsV1,
  WORKFLOW_DISCOVER_STEPS,
  type WorkflowDiscoverAuthorV1,
  type WorkflowDiscoverFactV1,
  type WorkflowDiscoverFindingV1,
  type WorkflowDiscoverItemV1,
  type WorkflowDiscoverRequestV1,
  type WorkflowDiscoverStep,
  type WorkflowDiscoverV1,
  type YourThreadItemV1,
} from '../../../ipc.ts';
import { slackParts } from '../../../messages/read.ts';
import type { ExampleHitV1 } from '../../../workflows/conversation-types.ts';
import {
  type DiscoverActV1,
  type DiscoverExampleV1,
  type DiscoverSeedV1,
  EXAMPLES_MOST,
  type WorkflowWriteupRequestV1,
  type WorkflowWriteupResultV1,
  WRITEUP_NEED_KINDS,
  WRITEUP_PARTS,
  type WriteupCountV1,
  type WriteupExampleV1,
  type WriteupLineV1,
  type WriteupNeedV1,
} from '../../../workflows/discover-writeup-types.ts';
import { CASE_BOUNDS } from '../test/model.ts';

// ── Sources ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a source is: a Slack workspace, a mailbox, or the workspace's past sessions. */
export type WorkflowSourceKind = 'slack' | 'mail' | 'sessions';

/** One source Discover workflows may read: only ever the workspace in view's (§4). */
export interface WorkflowSource {
  /** `slack:<account id>`, `mail:<account id>`, or `sessions`. */
  readonly id: string;
  readonly kind: WorkflowSourceKind;
  /** What its read names: the account's name, or the workspace's word. */
  readonly ask: string;
  /** The account's id; null for sessions. */
  readonly account: string | null;
  /** Its name in words: a Slack workspace's name, a mailbox's address, or Past sessions. */
  readonly name: string;
}

/** What is ticked at first (§12, the lead's call): Slack and Past sessions; mail is offered, unticked. */
export const TICKED_AT_FIRST: Readonly<Record<WorkflowSourceKind, boolean>> = {
  slack: true,
  mail: false,
  sessions: true,
};

/** Your Slack messages one batch reads; the threads one batch of mail reads. */
export const SLACK_BATCH = 50;
export const MAIL_BATCH = 25;
/** The fixed limits (§4): Slack 300 of your messages, mail 200 threads. The reads stop there and say so. */
export const SLACK_MOST = 300;
export const MAIL_MOST = 200;

/** The read of one batch of a source, from where the last batch left it. */
export function workflowSourceCall(source: WorkflowSource, since: PeopleSpan, cursor: string | null): Call {
  const more = cursor === null ? {} : { cursor };
  switch (source.kind) {
    case 'slack':
      return { kind: 'slackYourThreads', workspace: source.ask, since, ...more, limit: SLACK_BATCH };
    case 'mail':
      return { kind: 'mailYourThreads', inbox: source.ask, since, ...more, limit: MAIL_BATCH };
    case 'sessions':
      return { kind: 'activityWrites', workspace: source.ask, since };
  }
}

// ── Reading the answers, at the edge ───────────────────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const word = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const num = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];

const CONVERSATION_KINDS = ['channel', 'private', 'dm', 'group-dm'] as const;
const SLACK_AUTHOR = /^[UWB][A-Z0-9]{2,31}$/;
const SLACK_TS = /^[0-9]{9,10}\.[0-9]{1,6}$/;
const HEX = /^[0-9a-f]{64}$/;
/** A kept finding's id, as the event service mints one (kept findings design 2026-11-23 §4). */
export const KEPT_FINDING_ID = /^fnd_[0-9a-f]{16}$/;

/** Where a finding is kept, as the answer says: its id and whether it was found again; null for anything else. */
function keptOf(value: unknown): WorkflowDiscoverFindingV1['kept'] {
  if (!isRecord(value)) return null;
  const id = word(value.id);
  return id !== null && KEPT_FINDING_ID.test(id) && typeof value.again === 'boolean'
    ? { id, again: value.again }
    : null;
}

/** Slack's `your-threads` read; null when it is not that answer. An item of another shape is left out. */
export function readSlackYourThreads(value: unknown): SlackYourThreadsV1 | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null;
  const items = value.items.flatMap((raw): YourThreadItemV1[] => {
    if (!isRecord(raw) || !isRecord(raw.conversation) || !isRecord(raw.yours)) return [];
    const conversation = raw.conversation;
    const id = word(conversation.id);
    const kind = CONVERSATION_KINDS.find((each) => each === conversation.kind);
    const yoursTs = word(raw.yours.ts);
    if (id === null || kind === undefined || yoursTs === null || !SLACK_TS.test(yoursTs)) return [];
    let answered: YourThreadItemV1['answered'] = null;
    if (isRecord(raw.answered)) {
      const author = isRecord(raw.answered.author) ? raw.answered.author : null;
      const ts = word(raw.answered.ts);
      const authorId = word(author?.id);
      if (ts !== null && SLACK_TS.test(ts) && authorId !== null && SLACK_AUTHOR.test(authorId))
        answered = {
          ts,
          author: { id: authorId, name: str(author?.name), bot: author?.bot === true },
          text: str(raw.answered.text) ?? '',
          files: strings(raw.answered.files),
        };
    }
    return [
      {
        conversation: { id, name: str(conversation.name), kind },
        thread: raw.thread === true,
        answered,
        yours: { ts: yoursTs, text: str(raw.yours.text) ?? '' },
      },
    ];
  });
  return {
    workspace: str(value.workspace) ?? '',
    teamId: str(value.teamId) ?? '',
    items,
    conversations: num(value.conversations),
    total: num(value.total),
    read: num(value.read),
    cursor: word(value.cursor),
    complete: value.complete !== false,
  };
}

/** Gmail's `your-threads` read; null when it is not that answer. */
export function readMailYourThreads(value: unknown): MailYourThreadsV1 | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null;
  const items = value.items.flatMap((raw): MailYourThreadItemV1[] => {
    if (!isRecord(raw) || !isRecord(raw.yours)) return [];
    const threadId = word(raw.threadId);
    const at = word(raw.yours.at);
    if (threadId === null || at === null) return [];
    let answered: MailYourThreadItemV1['answered'] = null;
    if (isRecord(raw.answered) && isRecord(raw.answered.from)) {
      const address = word(raw.answered.from.address);
      const when = word(raw.answered.at);
      if (address !== null && when !== null)
        answered = {
          messageId: word(raw.answered.messageId) ?? '',
          from: { address: address.toLowerCase(), name: str(raw.answered.from.name) },
          at: when,
          text: str(raw.answered.text) ?? '',
          files: strings(raw.answered.files),
        };
    }
    return [{ threadId, subject: str(raw.subject), answered, yours: { at, text: str(raw.yours.text) ?? '' } }];
  });
  return {
    inbox: str(value.inbox) ?? '',
    items,
    threads: num(value.threads),
    read: num(value.read),
    cursor: word(value.cursor),
    complete: value.complete !== false,
  };
}

/** Core's `activity writes` read; null when it is not that answer. A line of another shape is left out. */
export function readActivityWrites(value: unknown): ActivityWritesV1 | null {
  if (!isRecord(value) || !Array.isArray(value.writes)) return null;
  const writes = value.writes.flatMap((raw): ActivityWriteV1[] => {
    if (!isRecord(raw)) return [];
    const at = word(raw.at);
    const kind = ACTIVITY_WRITE_KINDS.find((each) => each === raw.kind);
    const channel = raw.channel === 'gmail' || raw.channel === 'slack' ? raw.channel : null;
    const account = word(raw.account);
    if (at === null || kind === undefined || channel === null || account === null) return [];
    const placeKey = word(raw.placeKey);
    const poster = isRecord(raw.poster) ? { name: str(raw.poster.name), userId: word(raw.poster.userId) } : null;
    return [
      {
        at,
        kind,
        channel,
        account,
        project: word(raw.project),
        place: word(raw.place),
        placeKey: placeKey !== null && HEX.test(placeKey) ? placeKey : null,
        poster,
      },
    ];
  });
  return {
    since: str(value.since) ?? '',
    until: str(value.until) ?? '',
    recording: value.recording !== false,
    keptDays: num(value.keptDays),
    writes,
    complete: value.complete !== false,
  };
}

/** `workflow discover -`'s answer; null when it is not one. A finding of another shape is left out. */
export function readWorkflowDiscover(value: unknown): WorkflowDiscoverV1 | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'no-account') return { kind: 'no-account' };
  if (value.kind === 'failed') {
    const code = ['ANSWER_REFUSED', 'TIMEOUT', 'PROVIDER', 'LIMIT'].find((each) => each === value.code);
    return { kind: 'failed', code: (code ?? 'PROVIDER') as 'ANSWER_REFUSED' | 'TIMEOUT' | 'PROVIDER' | 'LIMIT' };
  }
  if (value.kind !== 'findings' || !Array.isArray(value.findings)) return null;
  const provider = word(value.provider);
  const findings = value.findings.flatMap((raw): WorkflowDiscoverFindingV1[] => {
    if (!isRecord(raw)) return [];
    const fingerprint = word(raw.fingerprint);
    const title = word(raw.title);
    const you = word(raw.you);
    const words = word(raw.words);
    const steps = strings(raw.steps);
    if (
      fingerprint === null ||
      !HEX.test(fingerprint) ||
      title === null ||
      you === null ||
      words === null ||
      typeof raw.timed !== 'boolean' ||
      !(raw.covers === null || typeof raw.covers === 'string') ||
      steps.length === 0 ||
      !steps.every((step) => (WORKFLOW_DISCOVER_STEPS as readonly string[]).includes(step))
    )
      return [];
    return [
      {
        fingerprint,
        title,
        you,
        words,
        items: strings(raw.items),
        from: strings(raw.from),
        steps: steps as WorkflowDiscoverStep[],
        timed: raw.timed,
        covers: raw.covers,
        kept: keptOf(raw.kept),
      },
    ];
  });
  return {
    kind: 'findings',
    provider: (provider ?? 'claude') as AnalyseProvider,
    findings,
    notKept: value.notKept === 'NO_KEY' ? 'NO_KEY' : null,
  };
}

const WRITEUP_FAILURES = ['ANSWER_REFUSED', 'TIMEOUT', 'PROVIDER', 'LIMIT'] as const;
const WRITEUP_EXAMPLE_ID = /^i[0-9]{1,4}$/;

/** A line's count as the event service made it: `n` of `of`, messages or sessions; null for anything else. */
function writeupCount(value: unknown): WriteupCountV1 | null {
  if (!isRecord(value)) return null;
  const n = value.n;
  const of = value.of;
  const kind = value.kind === 'messages' || value.kind === 'sessions' ? value.kind : null;
  if (typeof n !== 'number' || typeof of !== 'number' || kind === null) return null;
  return Number.isSafeInteger(n) && Number.isSafeInteger(of) && n >= 0 && n <= of ? { n, of, kind } : null;
}

/** One part's lines: each `{ text, count }`, its text as it came (enveloped); one of another shape is left out. */
function writeupLines(value: unknown): WriteupLineV1[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): WriteupLineV1[] =>
    isRecord(raw) && typeof raw.text === 'string' && raw.text !== ''
      ? [{ text: raw.text, count: writeupCount(raw.count) }]
      : [],
  );
}

/**
 * `workflow discover writeup -`'s answer (hand-over §4); null when it is not one. A write-up's every part is a list; a
 * line, a need or an example of another shape is left out, a count that is not one is none, and `newest` is a count or
 * nothing. Its texts stay as they came, enveloped, for the screen to show through `SenderWords`.
 */
export function readWorkflowWriteup(value: unknown): WorkflowWriteupResultV1 | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'no-account') return { kind: 'no-account' };
  if (value.kind === 'failed')
    return { kind: 'failed', code: WRITEUP_FAILURES.find((each) => each === value.code) ?? 'PROVIDER' };
  if (value.kind !== 'writeup' || !isRecord(value.writeup)) return null;
  const provider = ANALYSE_PROVIDERS.find((each) => each === value.provider);
  const { parts, examples, newest } = value.writeup;
  if (provider === undefined || !isRecord(parts) || !WRITEUP_PARTS.every((part) => Array.isArray(parts[part])))
    return null;
  const needs = (parts.needs as unknown[]).flatMap((raw): WriteupNeedV1[] => {
    const need = isRecord(raw) ? WRITEUP_NEED_KINDS.find((each) => each === raw.need) : undefined;
    const [line] = writeupLines([raw]);
    return need === undefined || line === undefined ? [] : [{ ...line, need }];
  });
  return {
    kind: 'writeup',
    provider,
    writeup: {
      parts: {
        starts: writeupLines(parts.starts),
        who: writeupLines(parts.who),
        often: writeupLines(parts.often),
        did: writeupLines(parts.did),
        different: writeupLines(parts.different),
        needs,
        open: writeupLines(parts.open),
      },
      examples: (Array.isArray(examples) ? examples : []).flatMap((raw): WriteupExampleV1[] =>
        isRecord(raw) &&
        typeof raw.id === 'string' &&
        WRITEUP_EXAMPLE_ID.test(raw.id) &&
        typeof raw.acted === 'boolean' &&
        (raw.did === null || typeof raw.did === 'string')
          ? [{ id: raw.id, acted: raw.acted, did: raw.did === '' ? null : raw.did }]
          : [],
      ),
      newest: typeof newest === 'number' && Number.isSafeInteger(newest) && newest > 0 ? newest : null,
    },
  };
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a sender wrote, as text: an envelope's content without its tags. */
export function plainOf(value: string): string {
  return splitEnvelopes(value)
    .map((part) => part.text)
    .join('');
}

/** Text on one line, as the request takes it: nothing core refuses, white space as one space, at most `most`. */
export function oneLine(text: string, most: number): string {
  const clean = [...plainOf(text)]
    .map((char) => (refusedInSearchText(char) ? ' ' : char))
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
  return [...clean].slice(0, most).join('').trim();
}

/** A Slack ts as an instant, in milliseconds; NaN when it is not one. */
function slackMs(ts: string): number {
  const [seconds = '', fraction = ''] = ts.split('.');
  return Number(seconds) * 1000 + Math.floor(Number(`0.${fraction || '0'}`) * 1000);
}

/** The earliest and latest instants the allow-list takes: 2020 to 2099. */
const EARLIEST = Date.UTC(2020, 0, 1);
const LATEST = Date.UTC(2100, 0, 1);

/** An instant as `toISOString` writes it, or null where it is not one in 2020 to 2099. */
function isoOf(ms: number): string | null {
  return Number.isFinite(ms) && ms >= EARLIEST && ms < LATEST ? new Date(ms).toISOString() : null;
}

// ── Times ──────────────────────────────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

/** A day as a finding says it: Yesterday, a weekday this week, else "14 Nov"; the time alone today. */
export function dayWords(at: string, now: number = Date.now()): string {
  const date = new Date(at);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const ms = date.getTime();
  if (ms >= start.getTime()) return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (ms >= start.getTime() - DAY_MS) return DISCOVER_MODEL_WORDS.yesterday;
  if (ms >= start.getTime() - 6 * DAY_MS) return date.toLocaleDateString('en-GB', { weekday: 'short' });
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** A message's time: its day and its time, or the day alone when it is older than a week. */
export function whenWords(at: string, now: number = Date.now()): string {
  const day = dayWords(at, now);
  if (/^\d{1,2} [A-Z]/u.test(day) || /^\d{2}:\d{2}$/u.test(day)) return day;
  return `${day} ${new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

// ── What the reads keep ────────────────────────────────────────────────────────────────────────────────────────

/** Who wrote what you answered: their handle, kept here only, and their name, plain. */
export interface ReadAuthor {
  /** `slack:<team>/<user>` or `email:<address>`: what their key is made from. */
  readonly handle: string;
  readonly name: string | null;
  readonly bot: boolean;
}

/** One message you wrote, and what it answered, as the pane keeps it while the app runs. */
export interface ReadItem {
  readonly source: 'slack' | 'mail';
  /** The account it was read in, by its id and its name. */
  readonly account: string;
  readonly accountName: string;
  /** A Slack conversation's id, or the address of the correspondent you answered (mail). */
  readonly conversation: string;
  readonly kind: 'channel' | 'private' | 'dm' | 'group-dm' | 'mail';
  /** Where, plain: "#support", "DM with Mira Okafor", or a mail's subject. */
  readonly place: string;
  readonly author: ReadAuthor | null;
  readonly answered: { readonly at: string; readonly text: string; readonly files: readonly string[] } | null;
  readonly yours: { readonly at: string; readonly text: string };
  /**
   * The message answered, as a real example's case keys it: `channelId/ts`, or Gmail's message id — where an older read
   * gave none, the thread and the message's time.
   */
  readonly realKey: string;
}

/** One thing a session did, as the pane keeps it: content-free. */
export interface ReadFact {
  readonly at: string;
  readonly kind: ActivityWriteKind;
  readonly channel: 'gmail' | 'slack';
  readonly account: string;
  readonly project: string | null;
  readonly place: string | null;
  readonly placeKey: string | null;
  readonly poster: { readonly name: string | null; readonly userId: string | null } | null;
}

/** Where a Slack message was, in words: "#support", "DM with Mira Okafor", a group message. */
function slackPlace(item: YourThreadItemV1): string {
  const name = item.conversation.name === null ? '' : oneLine(item.conversation.name, 118);
  if (item.conversation.kind === 'channel' || item.conversation.kind === 'private')
    return name === '' ? DISCOVER_MODEL_WORDS.aConversation : name.startsWith('#') ? name : `#${name}`;
  if (name !== '') return name;
  const who = item.answered?.author.name == null ? '' : oneLine(item.answered.author.name, 100);
  if (item.conversation.kind === 'dm') return who === '' ? DISCOVER_MODEL_WORDS.aDm : DISCOVER_MODEL_WORDS.dmWith(who);
  return DISCOVER_MODEL_WORDS.aGroup;
}

/** The app's own words for a place nothing names. */
export const DISCOVER_MODEL_WORDS = {
  aConversation: 'A conversation',
  aDm: 'A direct message',
  aGroup: 'A group message',
  dmWith: (who: string) => `DM with ${who}`,
  someone: 'Someone',
  aBot: 'A bot',
  yesterday: 'Yesterday',
} as const;

/** A batch of Slack's `your-threads`, as items the pane keeps. A message whose time is not one is left out. */
export function slackItems(source: WorkflowSource, read: SlackYourThreadsV1): ReadItem[] {
  if (source.account === null) return [];
  const account = source.account;
  return read.items.flatMap((item): ReadItem[] => {
    const yoursAt = isoOf(slackMs(item.yours.ts));
    if (yoursAt === null) return [];
    const answeredAt = item.answered === null ? null : isoOf(slackMs(item.answered.ts));
    const answered =
      item.answered === null || answeredAt === null
        ? null
        : { at: answeredAt, text: plainOf(item.answered.text), files: item.answered.files.map(plainOf).slice(0, 5) };
    const author =
      item.answered === null || answered === null || read.teamId === ''
        ? null
        : {
            handle: `slack:${read.teamId}/${item.answered.author.id}`,
            name: item.answered.author.name === null ? null : oneLine(item.answered.author.name, 120) || null,
            bot: item.answered.author.bot,
          };
    return [
      {
        source: 'slack',
        account,
        accountName: source.ask,
        conversation: item.conversation.id,
        kind: item.conversation.kind,
        place: slackPlace(item),
        author,
        answered,
        yours: { at: yoursAt, text: plainOf(item.yours.text) },
        realKey: `${item.conversation.id}/${answered !== null && item.answered !== null ? item.answered.ts : item.yours.ts}`,
      },
    ];
  });
}

/** A batch of Gmail's `your-threads`, as items. One with nothing before it names no correspondent, and is left out. */
export function mailItems(source: WorkflowSource, read: MailYourThreadsV1): ReadItem[] {
  if (source.account === null) return [];
  const account = source.account;
  return read.items.flatMap((item): ReadItem[] => {
    const yoursAt = isoOf(Date.parse(item.yours.at));
    const answeredAt = item.answered === null ? null : isoOf(Date.parse(item.answered.at));
    if (yoursAt === null || item.answered === null || answeredAt === null) return [];
    const address = item.answered.from.address;
    const subject = item.subject === null ? '' : oneLine(item.subject, 120);
    return [
      {
        source: 'mail',
        account,
        accountName: source.ask,
        conversation: address,
        kind: 'mail',
        place: subject === '' ? address.slice(0, 120) : subject,
        author: {
          handle: `email:${address}`,
          name: item.answered.from.name === null ? null : oneLine(item.answered.from.name, 120) || null,
          bot: false,
        },
        answered: {
          at: answeredAt,
          text: plainOf(item.answered.text),
          files: item.answered.files.map(plainOf).slice(0, 5),
        },
        yours: { at: yoursAt, text: plainOf(item.yours.text) },
        realKey:
          item.answered.messageId === '' ? `${item.threadId}/${Date.parse(answeredAt)}` : item.answered.messageId,
      },
    ];
  });
}

/** Core's `activity writes`, as facts. A line whose time is not one is left out. */
export function readFacts(read: ActivityWritesV1): ReadFact[] {
  return read.writes.flatMap((write): ReadFact[] => {
    const at = isoOf(Date.parse(write.at));
    if (at === null) return [];
    return [
      {
        at,
        kind: write.kind,
        channel: write.channel,
        account: write.account,
        project: write.project === null ? null : oneLine(write.project, 120) || null,
        place: write.place === null ? null : oneLine(write.place, 120) || null,
        placeKey: write.placeKey,
        poster:
          write.poster === null
            ? null
            : { name: write.poster.name === null ? null : plainOf(write.poster.name), userId: write.poster.userId },
      },
    ];
  });
}

/** What an item answered, as a real example's search hit carries it (`test/search-hits.ts`); its type the draft's. */
export function hitOf(item: ReadItem): ExampleHitV1 | null {
  if (item.answered === null) return null;
  const name = item.author?.name ?? '';
  const address = item.source === 'mail' ? item.conversation : '';
  const from = item.source === 'mail' ? (name === '' ? address : `${name} <${address}>`) : name;
  const cut = (text: string, most: number) => [...text].slice(0, most).join('');
  return {
    message: {
      type: '',
      from: cut(from, CASE_BOUNDS.from),
      where: item.source === 'slack' ? cut(item.place, CASE_BOUNDS.where) : null,
      subject: item.source === 'mail' && item.place !== address ? cut(item.place, CASE_BOUNDS.subject) : null,
      text: cut(item.answered.text, CASE_BOUNDS.text),
      attachments: item.answered.files
        .map((file) => cut(file, CASE_BOUNDS.attachmentName))
        .filter((file) => file !== '')
        .slice(0, CASE_BOUNDS.attachments),
      account: item.account,
    },
    source: {
      kind: 'real',
      channel: item.source === 'mail' ? 'gmail' : 'slack',
      account: item.account,
      sourceId: item.realKey.slice(0, 256),
      at: item.answered.at,
    },
  };
}

// ── Keys ───────────────────────────────────────────────────────────────────────────────────────────────────────

const ENCODER = new TextEncoder();

/** SHA-256 of `text`, as 64 lowercase hex digits (Web Crypto). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', ENCODER.encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// ── Groups ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A repeat is at least three (§5); the busiest twelve groups are asked about. */
export const GROUP_LEAST = 3;
export const GROUPS_MOST = 12;

/** One group to ask about: what it is, its key, its name, and what was read in it, newest first. */
export interface Group {
  readonly kind: 'slack-conversation' | 'mail-correspondent' | 'sessions-conversation';
  /** SHA-256 of `<account id>|<conversation id or address>`, or the facts' own `placeKey`. Never sent to the model. */
  readonly key: string;
  /** Its name, plain: "#support", "DM with Mira Okafor", "Mira Okafor". */
  readonly name: string;
  readonly items: readonly ReadItem[];
  readonly facts: readonly ReadFact[];
}

const newestFirst = <T extends { readonly at: string }>(list: readonly T[]): T[] =>
  [...list].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
const itemsNewestFirst = (list: readonly ReadItem[]): ReadItem[] =>
  [...list].sort((a, b) => Date.parse(b.yours.at) - Date.parse(a.yours.at));
const lastOf = (group: Group): number =>
  Math.max(
    0,
    ...group.items.map((item) => Date.parse(item.yours.at)),
    ...group.facts.map((fact) => Date.parse(fact.at)),
  );

/**
 * The groups (§5): Slack by conversation, mail by the correspondent you answered, Past sessions' facts joined to the
 * Slack or mail group whose key their `placeKey` is — SHA-256 of the account's fixed id and the conversation's, as core
 * and the reads make it — and the rest by their own `placeKey`. A fact naming no place is left out. At least 3, busiest first, at most 12.
 */
export async function groupsOf(items: readonly ReadItem[], facts: readonly ReadFact[]): Promise<Group[]> {
  interface Building {
    kind: Group['kind'];
    key: string;
    name: string;
    items: ReadItem[];
    facts: ReadFact[];
  }
  const groups = new Map<string, Building>();
  // A group by its key, for the facts to join: `<account id>|<conversation id or address>`, byte for byte as core's.
  const byKey = new Map<string, Building>();
  for (const item of items) {
    if (item.source === 'mail' && item.author === null) continue;
    const raw = `${item.account}|${item.conversation}`;
    let group = groups.get(raw);
    if (group === undefined) {
      const key = await sha256Hex(raw);
      const name =
        item.source === 'mail'
          ? (item.author?.name ?? item.conversation)
          : item.place === DISCOVER_MODEL_WORDS.aDm && item.author?.name != null
            ? DISCOVER_MODEL_WORDS.dmWith(item.author.name)
            : item.place;
      group = {
        kind: item.source === 'mail' ? 'mail-correspondent' : 'slack-conversation',
        key,
        name: oneLine(name, 120) || DISCOVER_MODEL_WORDS.aConversation,
        items: [],
        facts: [],
      };
      groups.set(raw, group);
      byKey.set(key, group);
    }
    group.items.push(item);
  }
  for (const fact of facts) {
    if (fact.placeKey === null) continue;
    let group = byKey.get(fact.placeKey);
    if (group === undefined) {
      group = {
        kind: 'sessions-conversation',
        key: fact.placeKey,
        name: fact.place ?? DISCOVER_MODEL_WORDS.aConversation,
        items: [],
        facts: [],
      };
      byKey.set(fact.placeKey, group);
      groups.set(`sessions|${fact.placeKey}`, group);
    }
    group.facts.push(fact);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, items: itemsNewestFirst(group.items), facts: newestFirst(group.facts) }))
    .filter((group) => group.items.length + group.facts.length >= GROUP_LEAST)
    .sort((a, b) => b.items.length + b.facts.length - (a.items.length + a.facts.length) || lastOf(b) - lastOf(a))
    .slice(0, GROUPS_MOST);
}

// ── One request a group ────────────────────────────────────────────────────────────────────────────────────────

/** A group's request's bounds (§5): today's 64 KiB, with room left for the envelopes the event service adds. */
export const REQUEST_ITEMS_MOST = 60;
export const REQUEST_FACTS_MOST = 60;
export const REQUEST_AUTHORS_MOST = 60;
export const ANSWERED_CHARS = 300;
export const YOURS_CHARS = 200;
export const NAME_CHARS = 120;
export const REQUEST_MOST_BYTES = 60 * 1024;

/** One group's ask: the request, and what each id it minted stands for, kept here only. */
export interface GroupAsk {
  readonly group: Group;
  readonly request: WorkflowDiscoverRequestV1;
  readonly items: ReadonlyMap<string, ReadItem>;
  readonly facts: ReadonlyMap<string, ReadFact>;
  readonly authors: ReadonlyMap<string, ReadAuthor>;
}

/** How big a request is, as the allow-list measures it: its compact JSON, in bytes. */
export function requestBytes(request: WorkflowDiscoverRequestV1 | WorkflowWriteupRequestV1): number {
  return ENCODER.encode(JSON.stringify(request)).length;
}

/** A ref's bounds, as the event service and the allow-list take them (kept findings design 2026-11-23 §5). */
export const REF_BOUNDS = { source: 200, files: 10, file: 200 } as const;
/** A Slack person's id, as the allow-list takes a ref's author: `U` or `W`, then 2 to 20 capitals and digits. */
const REF_USER = /^[UW][A-Z0-9]{2,20}$/;

/**
 * What the event service keeps to read an item's message again and match a trigger (kept findings design §5): the
 * message's id as a real example's case keys it (Slack `<channel>/<ts>`, a Gmail message id), the Slack author's `U…`
 * id or none, and the names of what it carried, each on one line and within the allow-list's bounds. It is never sent to
 * the model. Null for a message with no id to read it by.
 */
export function refOf(item: ReadItem): KeptItemRefV1 | null {
  const handle = item.author?.handle ?? '';
  const user = item.source === 'slack' && handle.startsWith('slack:') ? handle.slice(handle.lastIndexOf('/') + 1) : '';
  const sourceId = oneLine(item.realKey, REF_BOUNDS.source);
  if (sourceId === '') return null;
  return {
    sourceId,
    userId: item.answered !== null && REF_USER.test(user) ? user : null,
    files: (item.answered?.files ?? [])
      .map((file) => oneLine(file, REF_BOUNDS.file))
      .filter((file) => file !== '')
      .slice(0, REF_BOUNDS.files),
  };
}

/** An item's `ref`, as a request's item carries it: none where it has no id. */
function withRef(item: ReadItem): { ref?: KeptItemRefV1 } {
  const ref = refOf(item);
  return ref === null ? {} : { ref };
}

/** A Slack user's handle for a fact's poster, where the account's team is known. */
function posterHandle(fact: ReadFact, teams: ReadonlyMap<string, string>): string | null {
  const user = fact.poster?.userId ?? null;
  const team = teams.get(fact.account) ?? null;
  return fact.channel !== 'slack' || user === null || team === null || !SLACK_AUTHOR.test(user)
    ? null
    : `slack:${team}/${user}`;
}

/** Each author's key, by its handle: SHA-256 of `slack:<team>/<user>` or `email:<address>`, as core's. */
async function authorKeys(authors: readonly (ReadAuthor | null)[]): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  for (const author of authors)
    if (author !== null && !keys.has(author.handle)) keys.set(author.handle, await sha256Hex(author.handle));
  return keys;
}

/**
 * What a request sends of `items` and `facts` (§5): every id minted here — `i1`…, `f1`…, `p1`… in the order they come —
 * each author by the key made from their handle, every place keyed by the group's, every text on one line and cut.
 * Also what each id stands for, kept here only. Discover's ask sends each item's `ref` too (`refs`), for the event
 * service to keep sealed with what it finds; a write-up's request sends none.
 */
function sendable(
  group: Group,
  items: readonly ReadItem[],
  facts: readonly ReadFact[],
  keys: ReadonlyMap<string, string>,
  posterOf: (fact: ReadFact) => ReadAuthor | null,
  refs = false,
) {
  const authorIds = new Map<string, string>();
  const authors = new Map<string, ReadAuthor>();
  const sentAuthors: WorkflowDiscoverAuthorV1[] = [];
  const authorOf = (author: ReadAuthor | null): string | null => {
    if (author === null) return null;
    const known = authorIds.get(author.handle);
    if (known !== undefined) return known;
    if (sentAuthors.length >= REQUEST_AUTHORS_MOST) return null;
    const id = `p${sentAuthors.length + 1}`;
    authorIds.set(author.handle, id);
    authors.set(id, author);
    sentAuthors.push({
      id,
      key: keys.get(author.handle) ?? '',
      name:
        (author.name === null ? '' : oneLine(author.name, NAME_CHARS)) ||
        (author.bot ? DISCOVER_MODEL_WORDS.aBot : DISCOVER_MODEL_WORDS.someone),
      bot: author.bot,
    });
    return id;
  };
  const sentItems: WorkflowDiscoverItemV1[] = [];
  const itemIds = new Map<string, ReadItem>();
  items.forEach((item, index) => {
    const id = `i${index + 1}`;
    itemIds.set(id, item);
    const author = item.answered === null ? null : authorOf(item.author);
    sentItems.push({
      id,
      source: item.source,
      account: item.account,
      place: oneLine(item.place, NAME_CHARS) || group.name,
      placeKey: group.key,
      answered:
        item.answered === null || author === null
          ? null
          : { author, at: item.answered.at, text: oneLine(item.answered.text, ANSWERED_CHARS) },
      yours: { at: item.yours.at, text: oneLine(item.yours.text, YOURS_CHARS) },
      ...(refs ? withRef(item) : {}),
    });
  });
  const sentFacts: WorkflowDiscoverFactV1[] = [];
  const factIds = new Map<string, ReadFact>();
  facts.forEach((fact, index) => {
    const id = `f${index + 1}`;
    factIds.set(id, fact);
    sentFacts.push({
      id,
      at: fact.at,
      kind: fact.kind,
      project: fact.project,
      place: fact.place,
      placeKey: fact.placeKey,
      author: authorOf(posterOf(fact)),
    });
  });
  return {
    group: {
      kind: group.kind,
      key: group.key,
      name: oneLine(group.name, NAME_CHARS) || DISCOVER_MODEL_WORDS.aConversation,
    },
    sent: { authors: sentAuthors, items: sentItems, facts: sentFacts },
    ids: { authors, items: itemIds, facts: factIds },
  };
}

/** Leaves out the oldest of `items` and `facts`: the last item or the last fact, whichever is older. */
function withoutOldest(
  items: readonly ReadItem[],
  facts: readonly ReadFact[],
): { items: readonly ReadItem[]; facts: readonly ReadFact[] } {
  const lastItem = items.at(-1);
  const lastFact = facts.at(-1);
  return lastFact === undefined || (lastItem !== undefined && Date.parse(lastItem.yours.at) <= Date.parse(lastFact.at))
    ? { items: items.slice(0, -1), facts }
    : { items, facts: facts.slice(0, -1) };
}

/**
 * The request for `group` (§5): the newest items and facts, at most `most` of each, every id minted here — `i1`…,
 * `f1`…, `p1`… in the order they come — each author's and the group's key made from the real ids, every text on one
 * line and cut, then the oldest left out, one at a time, until the request's JSON is under 60 KiB. Null when fewer
 * than 3 would be left.
 */
export async function groupAsk(input: {
  workspace: string;
  provider: AnalyseProvider | null;
  group: Group;
  /** Each Slack account's team, by the account's id: a fact's poster is a Slack user only where it is known. */
  teams: ReadonlyMap<string, string>;
  most?: { items: number; facts: number };
}): Promise<GroupAsk | null> {
  const { group } = input;
  let items: readonly ReadItem[] = group.items.slice(0, input.most?.items ?? REQUEST_ITEMS_MOST);
  let facts: readonly ReadFact[] = group.facts.slice(0, input.most?.facts ?? REQUEST_FACTS_MOST);
  const posterOf = (fact: ReadFact): ReadAuthor | null => {
    const handle = posterHandle(fact, input.teams);
    return handle === null ? null : { handle, name: fact.poster?.name ?? null, bot: false };
  };
  const keys = await authorKeys([...items.map((item) => item.author), ...facts.map(posterOf)]);
  for (;;) {
    if (items.length + facts.length < GROUP_LEAST) return null;
    const built = sendable(group, items, facts, keys, posterOf, true);
    const request: WorkflowDiscoverRequestV1 = {
      workspace: input.workspace,
      ...(input.provider === null ? {} : { provider: input.provider }),
      group: built.group,
      ...built.sent,
    };
    if (requestBytes(request) <= REQUEST_MOST_BYTES)
      return { group, request, items: built.ids.items, facts: built.ids.facts, authors: built.ids.authors };
    ({ items, facts } = withoutOldest(items, facts));
  }
}

// ── Findings ───────────────────────────────────────────────────────────────────────────────────────────────────

/** A finding's message, as its "N messages ▾" lists it: someone's and yours, or a session's act. */
export interface FindingMessage {
  readonly kind: 'item' | 'fact';
  /** Who wrote what you answered, plain; null for a session's act. */
  readonly who: string | null;
  readonly where: string;
  readonly at: string;
  /** What they wrote, plain: the sender's words. */
  readonly text: string | null;
  /** What you wrote, plain. */
  readonly yours: string | null;
  /** A session's act: what it did and in which project. */
  readonly act: ActivityWriteKind | null;
  readonly project: string | null;
}

/** One finding as the screen shows it: the model's words as they came, and everything else the app's own. */
export interface FindingView {
  readonly fingerprint: string;
  /** The model's, enveloped: shown through `SenderWords`, never as markup. */
  readonly title: string;
  readonly you: string;
  readonly words: string;
  readonly steps: readonly WorkflowDiscoverStep[];
  readonly timed: boolean;
  readonly covers: string | null;
  /** The group's name and kind. */
  readonly place: string;
  readonly source: 'slack' | 'mail' | 'sessions';
  /** Its items and facts the request sent, and the newest of their times. */
  readonly count: number;
  readonly last: string | null;
  /** Who it came from, plain, by the authors the request sent. */
  readonly from: readonly string[];
  readonly messages: readonly FindingMessage[];
  /**
   * What it was found from, kept while the app runs for its write-up (hand-over design §4, T2): the group, its own items
   * and facts as they were read, with their real keys, and the authors the ask sent, by the ids it minted.
   */
  readonly basis: {
    readonly group: Group;
    readonly items: readonly ReadItem[];
    readonly facts: readonly ReadFact[];
    readonly authors: ReadonlyMap<string, ReadAuthor>;
  };
  /** The AI account that found it, which writes it up; null where the answer named none. */
  readonly provider: AnalyseProvider | null;
  /** Where the event service keeps it (kept findings design §5): its id, and whether found again; null when not kept. */
  readonly kept: { readonly id: string; readonly again: boolean } | null;
}

/** The most findings the screen shows (§5), most items first. */
export const FINDINGS_SHOWN_MOST = 10;

/**
 * What `ask`'s findings are on the screen (§5): each counted from the ids the request sent — one it did not send is not
 * counted, and a finding left with fewer than 3 is dropped — with its last time, who it came from and its messages,
 * newest first. A `covers` the answer gave stays as it came: the event service checked it against this workspace.
 * `provider` is the account the answer came from: the Discover result's.
 */
export function findingViews(
  ask: GroupAsk,
  findings: readonly WorkflowDiscoverFindingV1[],
  provider: AnalyseProvider | null = ask.request.provider ?? null,
): FindingView[] {
  const source =
    ask.group.kind === 'slack-conversation' ? 'slack' : ask.group.kind === 'mail-correspondent' ? 'mail' : 'sessions';
  return findings.flatMap((finding): FindingView[] => {
    const ids = [...new Set(finding.items)];
    const items = ids.flatMap((id) => {
      const item = ask.items.get(id);
      return item === undefined ? [] : [item];
    });
    const facts = ids.flatMap((id) => {
      const fact = ask.facts.get(id);
      return fact === undefined ? [] : [fact];
    });
    if (items.length + facts.length < GROUP_LEAST) return [];
    const messages: FindingMessage[] = [
      ...items.map(
        (item): FindingMessage => ({
          kind: 'item',
          who: item.author?.name ?? null,
          where: item.place,
          at: item.answered?.at ?? item.yours.at,
          text: item.answered === null ? null : oneLine(item.answered.text, 200),
          yours: oneLine(item.yours.text, 200) || null,
          act: null,
          project: null,
        }),
      ),
      ...facts.map(
        (fact): FindingMessage => ({
          kind: 'fact',
          who: null,
          where: fact.place ?? ask.group.name,
          at: fact.at,
          text: null,
          yours: null,
          act: fact.kind,
          project: fact.project,
        }),
      ),
    ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const from = [...new Set(finding.from)].flatMap((id) => {
      const author = ask.authors.get(id);
      return author === undefined
        ? []
        : [author.name ?? (author.bot ? DISCOVER_MODEL_WORDS.aBot : DISCOVER_MODEL_WORDS.someone)];
    });
    return [
      {
        fingerprint: finding.fingerprint,
        title: finding.title,
        you: finding.you,
        words: finding.words,
        steps: finding.steps,
        timed: finding.timed,
        covers: finding.covers,
        place: ask.group.name,
        source,
        count: items.length + facts.length,
        last: messages[0]?.at ?? null,
        from,
        messages,
        basis: { group: ask.group, items, facts, authors: ask.authors },
        provider,
        kept: finding.kept,
      },
    ];
  });
}

/** The findings to show (§6): at most 10, most items first, once each; then the three groups, without those gone. */
export function shownFindings(
  all: readonly FindingView[],
  gone: ReadonlySet<string>,
): { found: FindingView[]; covered: FindingView[]; later: FindingView[] } {
  const seen = new Set<string>();
  const top = [...all]
    .sort((a, b) => b.count - a.count || Date.parse(b.last ?? '') - Date.parse(a.last ?? ''))
    .filter((each) => {
      if (seen.has(each.fingerprint)) return false;
      seen.add(each.fingerprint);
      return true;
    })
    .slice(0, FINDINGS_SHOWN_MOST)
    .filter((each) => !gone.has(each.fingerprint));
  return {
    found: top.filter((each) => !each.timed && each.covers === null),
    covered: top.filter((each) => !each.timed && each.covers !== null),
    later: top.filter((each) => each.timed),
  };
}

// ── Make it a workflow… ────────────────────────────────────────────────────────────────────────────────────────

/** The words a finding gives Describe it, at most: what the event service takes for a finding's `words`. */
export const SEED_WORDS_MOST = 400;

/** Discover's copy as What was seen shows it: plain, at most this many characters, and never kept as a case's text. */
const PREVIEW_MOST = 200;
/** An example's file names, at most. */
const EXAMPLE_FILES_MOST = 10;
/**
 * The finding's own words, as the write-up request sends them: plain and on one line, as every text the app sends, for
 * the event service to put in its one envelope; at most what Discover's answer may say.
 */
export const WRITEUP_FINDING_CHARS = { title: 80, you: 160, words: 400 } as const;

/** A Gmail message's id, which `gmail read` reads again; a key made of a thread and a time is not one. */
const GMAIL_ID = /^[0-9A-Za-z_-]{1,128}$/;
/** A Slack person's id (`U…`, `W…`), as a case's sender is matched by; a bot's is not one. */
const SLACK_USER = /^[UW][A-Z0-9]{2,31}$/;

/**
 * One of the finding's items as an example to keep as a test case (§6), or null: only one that answered something —
 * never the person's own message — whose answered message can be read again by its key: a Gmail message id, or a Slack
 * `<channel>/<ts>`. The Slack ids are kept for the case's sender and place; Discover's copy is only its preview.
 */
function exampleOf(item: ReadItem, id: string): DiscoverExampleV1 | null {
  if (item.answered === null) return null;
  const channel = item.source === 'mail' ? 'gmail' : 'slack';
  const slack = channel === 'slack' ? slackParts(item.realKey) : null;
  if (channel === 'slack' ? slack === null : !GMAIL_ID.test(item.realKey)) return null;
  const handle = item.author?.handle ?? '';
  const user = channel === 'slack' && handle.startsWith('slack:') ? handle.slice(handle.lastIndexOf('/') + 1) : '';
  const name = item.author?.name ?? null;
  return {
    id,
    channel,
    account: item.account,
    accountName: item.accountName,
    sourceId: item.realKey,
    at: item.answered.at,
    who: channel === 'gmail' ? (name ?? item.conversation) : name,
    userId: SLACK_USER.test(user) ? user : null,
    channelId: slack?.channelId ?? null,
    where: item.place,
    preview: oneLine(item.answered.text, PREVIEW_MOST),
    files: item.answered.files.slice(0, EXAMPLE_FILES_MOST),
    acted: null,
    did: null,
  };
}

/** The finding's past-session acts (§6): what a session did, and where, never what it said. */
function actsOf(facts: readonly ReadFact[], group: Group): DiscoverActV1[] {
  return facts.map((fact) => ({
    at: fact.at,
    kind: fact.kind,
    project: fact.project,
    where: fact.place ?? group.name,
  }));
}

/** What a write-up is asked with: its request, the examples it may say were acted on, and the past sessions' acts. */
export interface WriteupBuilt {
  readonly request: WorkflowWriteupRequestV1;
  readonly examples: DiscoverExampleV1[];
  readonly acts: DiscoverActV1[];
}

/**
 * The write-up's request for `view` (hand-over §4): that finding's own items, newest first, at most 50, and facts, at
 * most 60, every id minted afresh — `i1`…, `f1`…, `p1`… — the keys made as `groupAsk` makes them, texts cut to 300 and
 * 200 on one line, then the oldest left out until its JSON is under 60 KiB; null when fewer than 3 would be left.
 * Its examples (§6) are the newest 50's that can be kept, each by the id the request minted it (those the size left
 * out keep theirs, unsent); its acts, the facts'. Nothing real leaves: no Slack or Gmail id, no ts, no handle.
 */
export async function writeupRequest(input: {
  workspace: string;
  provider: AnalyseProvider | null;
  view: FindingView;
}): Promise<WriteupBuilt | null> {
  const { group, authors: known } = input.view.basis;
  const newest = itemsNewestFirst(input.view.basis.items).slice(0, EXAMPLES_MOST);
  const allFacts = newestFirst(input.view.basis.facts).slice(0, REQUEST_FACTS_MOST);
  // A session's poster is an author only where Discover's ask sent them as one: the Slack user it named.
  const posters = [...known.values()].filter((author) => author.handle.startsWith('slack:'));
  const posterOf = (fact: ReadFact): ReadAuthor | null => {
    const user = fact.poster?.userId ?? null;
    if (fact.channel !== 'slack' || user === null) return null;
    return posters.find((author) => author.handle.endsWith(`/${user}`)) ?? null;
  };
  const keys = await authorKeys([...newest.map((item) => item.author), ...allFacts.map(posterOf)]);
  const finding = {
    title: oneLine(input.view.title, WRITEUP_FINDING_CHARS.title),
    you: oneLine(input.view.you, WRITEUP_FINDING_CHARS.you),
    words: oneLine(input.view.words, WRITEUP_FINDING_CHARS.words),
  };
  const examples = newest.flatMap((item, index) => {
    const example = exampleOf(item, `i${index + 1}`);
    return example === null ? [] : [example];
  });
  let items: readonly ReadItem[] = newest;
  let facts: readonly ReadFact[] = allFacts;
  for (;;) {
    if (items.length + facts.length < GROUP_LEAST) return null;
    const built = sendable(group, items, facts, keys, posterOf);
    const request: WorkflowWriteupRequestV1 = {
      workspace: input.workspace,
      ...(input.provider === null ? {} : { provider: input.provider }),
      finding,
      group: built.group,
      ...built.sent,
    };
    if (requestBytes(request) <= REQUEST_MOST_BYTES) return { request, examples, acts: actsOf(allFacts, group) };
    ({ items, facts } = withoutOldest(items, facts));
  }
}

/**
 * A finding as Describe it opens with it (hand-over design §5, §6): its words, its place, the write-up's request (kept
 * for Try again), its examples and acts. `built` null: no request could be made, which is too much to send, and there
 * is nothing to ask again. `result` null: the write-up was not asked; else what it came to (`withWriteup`).
 */
export function seedOf(
  view: FindingView,
  by: string,
  span: number,
  built: WriteupBuilt | null,
  result: WorkflowWriteupResultV1 | null,
): DiscoverSeedV1 {
  const seed: DiscoverSeedV1 = {
    title: view.title,
    words: view.words,
    place: envelope(view.place, 'place'),
    by,
    count: view.count,
    span,
    last: view.last,
    request: built?.request ?? null,
    writeup: null,
    writeupFailed: built === null ? 'LIMIT' : null,
    examples: built?.examples ?? [],
    acts: built?.acts ?? actsOf(newestFirst(view.basis.facts), view.basis.group),
    // Its first save marks the kept finding made (kept findings design §9); one that wasn't kept has none.
    findingId: view.kept?.id ?? null,
  };
  return result === null ? seed : withWriteup(seed, result);
}

/**
 * The seed with what its write-up came to (pure): the write-up, its examples' `acted` and `did` merged by their ids —
 * an example it did not name keeps its own — and no failure; or why it couldn't be made, and no write-up.
 */
export function withWriteup(seed: DiscoverSeedV1, result: WorkflowWriteupResultV1): DiscoverSeedV1 {
  if (result.kind !== 'writeup')
    return { ...seed, writeup: null, writeupFailed: result.kind === 'no-account' ? 'no-account' : result.code };
  const said = new Map(result.writeup.examples.map((each) => [each.id, each]));
  return {
    ...seed,
    writeup: result.writeup,
    writeupFailed: null,
    examples: seed.examples.map((example) => {
      const one = said.get(example.id);
      return one === undefined ? example : { ...example, acted: one.acted, did: one.did };
    }),
  };
}

/** The seed's words as the start page shows them: plain, at most 400 characters. */
export function seedWords(seed: DiscoverSeedV1): string {
  return [...plainOf(seed.words)].slice(0, SEED_WORDS_MOST).join('').trim();
}
