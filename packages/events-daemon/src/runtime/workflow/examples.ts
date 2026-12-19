import { CommsError, neutralise } from '@agentcomms/core';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../../domain/activation-documents.ts';
import type { EventDatabase } from '../../store/database.ts';
import { parseEventSource } from '../event-source.ts';
import { evaluateRuleProjection } from '../mapping.ts';
import type { EventProjectionStore } from '../projections.ts';
import { buildCaseEvent } from './case-run.ts';
import {
  CASE_LIMITS,
  type CaseMessageV1,
  EXAMPLES_LIMIT,
  parseCaseMessage,
  parseRealSource,
  type RealCaseSourceV1,
} from './cases.ts';

/*
 * Real examples (0.37.0 round 3, design 2026-10-29-describe-test-bench §3; plan T3): messages that might be ones a
 * workflow is for, from the person's own accounts. Two places: the event service's own record — what it saw for the
 * trigger's accounts and still holds, the fields each workflow kept of it, opened here for the person — and the hits the
 * app found with the channel's own read-only search, handed in to be classified. Each is built into an event as a case
 * is and run through the trigger's condition for real: "might start it", or "close, but wouldn't start it". Nothing is
 * sent; nothing reaches a model; the event service never talks to Gmail or Slack itself. The person's alone: the
 * candidates carry what a sender wrote, so no tool reaches them, and every text comes back neutralised.
 */

/** A real message that might be an example (§3.2). */
export interface ExampleCandidateV1 {
  readonly message: CaseMessageV1;
  readonly source: RealCaseSourceV1;
  readonly kind: 'might-start' | 'close';
}

/** A Gmail or Slack search hit the app hands in to be classified (§3.5). */
export interface ExampleHitV1 {
  readonly message: CaseMessageV1;
  readonly source: RealCaseSourceV1;
}

/** `workflow examples -`'s request (§3.5). */
export interface ExamplesRequestV1 {
  readonly document: Readonly<Record<string, unknown>>;
  readonly words: string | null;
  /** A span like `90d` or `48h`, at most 90 days. */
  readonly since: string;
  /** 1 to 20. */
  readonly limit: number;
  /** Hits from the channels' own search, to classify; null: the event service's own record. */
  readonly hits: readonly ExampleHitV1[] | null;
}

/** `workflow examples`'s answer: the ones that might start it first, newest first, at most `limit`. */
export interface ExamplesResultV1 {
  readonly candidates: readonly ExampleCandidateV1[];
  /** What was looked through, in words. */
  readonly looked: string;
}

/** The most hits one call classifies. */
export const EXAMPLE_HITS_MAX = 200;
/** How many retained messages the record is read for, newest first, before the limit is applied. */
const RECORD_SCAN = 400;
const DAY = 86_400_000;

export interface ExampleDeps {
  readonly store: EventDatabase;
  readonly now: () => number;
  /** The record's projections, opened for the person; without them only hits are classified. */
  readonly projections?: Pick<EventProjectionStore, 'row' | 'read'> | undefined;
  /** Throws when the account is no longer connected: its messages are not opened (D9). */
  readonly accountLive?:
    | ((input: {
        readonly source: CanonicalFullRuleDocument['source']['channel'];
        readonly accountId: string;
      }) => Promise<void>)
    | undefined;
  /** The name a person knows an account by, for `looked`. */
  readonly accountName?: ((accountId: string) => Promise<string | null>) | undefined;
}

function usage(message: string): never {
  throw new CommsError('USAGE', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A span: `<days>d` up to 90 days, or `<hours>h` up to 2,160 hours. */
export function sinceMs(value: string): number {
  const match = /^([1-9][0-9]{0,3})([dh])$/u.exec(value);
  if (match === null) return usage('since is a number of days or hours, like 90d or 48h');
  const span = Number(match[1]) * (match[2] === 'd' ? DAY : 3_600_000);
  if (span > 90 * DAY) usage('since is at most 90 days');
  return span;
}

/** `ExamplesRequestV1` (§3.5), every part bounded. */
export function parseExamplesRequest(value: unknown): ExamplesRequestV1 {
  if (!isRecord(value)) return usage('an examples request is { document, words, since, limit, hits }');
  for (const key of Object.keys(value))
    if (!['document', 'words', 'since', 'limit', 'hits'].includes(key)) usage(`an examples request takes no ${key}`);
  if (!isRecord(value.document)) return usage("an examples request names the workflow's document");
  if (value.words !== null && (typeof value.words !== 'string' || value.words.length > 200))
    usage('the words to look for are at most 200 characters');
  if (typeof value.since !== 'string') return usage('since is a number of days or hours, like 90d');
  sinceMs(value.since);
  if (!Number.isSafeInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > EXAMPLES_LIMIT)
    usage(`limit is 1 to ${EXAMPLES_LIMIT}`);
  let hits: ExampleHitV1[] | null = null;
  if (value.hits !== null) {
    if (!Array.isArray(value.hits)) return usage('hits are a list of messages and where they came from');
    if (value.hits.length > EXAMPLE_HITS_MAX) usage(`one call classifies at most ${EXAMPLE_HITS_MAX} hits`);
    hits = value.hits.map((hit) => {
      if (!isRecord(hit) || Object.keys(hit).some((key) => key !== 'message' && key !== 'source'))
        return usage('a hit is { message, source }');
      return { message: parseCaseMessage(hit.message, "a hit's message"), source: parseRealSource(hit.source) };
    });
  }
  return {
    document: value.document,
    words: (value.words as string | null) ?? null,
    since: value.since,
    limit: value.limit as number,
    hits,
  };
}

function clip(text: string, most: number): string {
  return text.length > most ? text.slice(0, most) : text;
}

/** A message's every text neutralised as a sender's is (§2.1, §3.3): what a sender wrote is data, never instructions. */
function neutralised(message: CaseMessageV1): CaseMessageV1 {
  const clean = (text: string) => neutralise(text).text;
  return {
    ...message,
    from: clip(clean(message.from), CASE_LIMITS.from),
    where: message.where === null ? null : clip(clean(message.where), CASE_LIMITS.where),
    subject: message.subject === null ? null : clip(clean(message.subject), CASE_LIMITS.subject),
    text: clip(clean(message.text), CASE_LIMITS.text),
    attachments: message.attachments
      .slice(0, CASE_LIMITS.attachments)
      .map((name) => clip(clean(name), CASE_LIMITS.attachmentName)),
  };
}

/** Objects merged key by key: one event's fields, as each workflow that kept some of them kept them. */
function merged(into: Record<string, unknown>, from: Record<string, unknown>): Record<string, unknown> {
  for (const [key, entry] of Object.entries(from)) {
    const present = into[key];
    into[key] = isRecord(present) && isRecord(entry) ? merged({ ...present }, entry) : entry;
  }
  return into;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A case's message from what the record kept of an event: only the fields some workflow kept, the rest empty. */
function messageOf(event: Record<string, unknown>, accountId: string): CaseMessageV1 | null {
  const type = text(event.type);
  if (type === null) return null;
  const names = (list: unknown, key: string) =>
    Array.isArray(list)
      ? list.flatMap((entry) => (isRecord(entry) && text(entry[key]) !== null ? [entry[key] as string] : []))
      : [];
  if (type.startsWith('gmail.')) {
    const from = isRecord(event.from) ? event.from : null;
    const sender =
      from === null
        ? ''
        : text(from.name) === null
          ? (text(from.address) ?? '')
          : `${from.name as string} <${text(from.address) ?? ''}>`;
    return {
      type,
      from: sender,
      where: null,
      subject: text(event.subject),
      text: text(event.body) ?? text(event.snippet) ?? '',
      attachments: names(event.attachments, 'name'),
      account: accountId,
    };
  }
  if (type === 'slack.message.posted') {
    const author = isRecord(event.author) ? event.author : {};
    const channel = isRecord(event.channel) ? event.channel : {};
    return {
      type,
      from: text(author.name) ?? '',
      where: text(channel.name),
      subject: null,
      text: text(event.text) ?? '',
      attachments: names(event.files, 'name'),
      account: accountId,
    };
  }
  return null;
}

/** The person's words, lowercased: what ranks a close candidate. */
function wordsOf(words: string | null): readonly string[] {
  if (words === null) return [];
  return [...new Set(words.toLowerCase().split(/[^\p{L}\p{N}@.]+/u))].filter((word) => word.length >= 2);
}

function score(message: CaseMessageV1, words: readonly string[]): number {
  const haystack = [message.from, message.where ?? '', message.subject ?? '', message.text, ...message.attachments]
    .join(' ')
    .toLowerCase();
  return words.filter((word) => haystack.includes(word)).length;
}

/** Whether the trigger would start on this message (§3.2): the case's own event, the trigger's condition for real. */
function mightStart(rule: CanonicalFullRuleDocument, message: CaseMessageV1, now: number): boolean {
  try {
    const evaluated = evaluateRuleProjection(rule, buildCaseEvent(rule, message, now));
    return evaluated !== null && !('rejected' in evaluated);
  } catch {
    return false;
  }
}

/** What the event service still holds of the trigger's accounts' messages within the span, opened for the person. */
async function fromRecord(
  deps: ExampleDeps,
  rule: CanonicalFullRuleDocument,
  span: number,
): Promise<readonly { readonly message: CaseMessageV1; readonly source: RealCaseSourceV1; readonly at: number }[]> {
  const channel = rule.source.channel;
  if ((channel !== 'gmail' && channel !== 'slack') || deps.projections === undefined) return [];
  const now = deps.now();
  const accounts = rule.source.accountIds;
  if (accounts.length === 0) return [];
  const rows = deps.store.database
    .prepare(
      `SELECT projection.event_id, projection.rule_id, projection.rule_version, ingest.account_id, ingest.type,
              ingest.dedupe_key, ingest.observed_at
         FROM ingest_rules AS projection
         JOIN ingest ON ingest.event_id = projection.event_id
         JOIN rule_versions AS stored ON stored.rule_id = projection.rule_id AND stored.version = projection.rule_version
        WHERE ingest.type = ? AND ingest.observed_at >= ? AND projection.decision_deadline > ?
          AND stored.state IN ('active', 'superseded') AND stored.revoked_at IS NULL
          AND ingest.account_id IN (${accounts.map(() => '?').join(', ')})
        ORDER BY ingest.observed_at DESC, projection.event_id
        LIMIT ${RECORD_SCAN}`,
    )
    .all(rule.event.type, now - span, now, ...accounts) as {
    event_id: string;
    rule_id: string;
    rule_version: number;
    account_id: string;
    type: string;
    dedupe_key: string;
    observed_at: number;
  }[];
  const live = new Map<string, boolean>();
  const events = new Map<string, { row: (typeof rows)[number]; event: Record<string, unknown> }>();
  for (const row of rows) {
    if (!live.has(row.account_id)) {
      try {
        await deps.accountLive?.({ source: channel, accountId: row.account_id });
        live.set(row.account_id, true);
      } catch {
        live.set(row.account_id, false);
      }
    }
    if (live.get(row.account_id) !== true) continue;
    const reference = deps.projections.row(row.event_id, row.rule_id, row.rule_version);
    if (reference === null) continue;
    let opened: Record<string, unknown>;
    try {
      opened = (await deps.projections.read(reference)).event;
    } catch {
      continue;
    }
    const known = events.get(row.event_id);
    events.set(row.event_id, { row: known?.row ?? row, event: merged(known?.event ?? {}, opened) });
  }
  return [...events.values()].flatMap(({ row, event }) => {
    const message = messageOf(event, row.account_id);
    const source = parseEventSource(row.type, row.dedupe_key);
    if (message === null || source === null) return [];
    const sourceId =
      source.channel === 'gmail'
        ? source.messageId
        : source.channel === 'slack'
          ? `${source.channelId}/${source.ts}`
          : null;
    if (sourceId === null) return [];
    return [
      {
        message,
        source: {
          kind: 'real' as const,
          channel,
          account: row.account_id,
          sourceId,
          at: new Date(row.observed_at).toISOString(),
        },
        at: row.observed_at,
      },
    ];
  });
}

/** The accounts a workflow watches, by the names a person knows them by. */
async function accountWords(deps: ExampleDeps, rule: CanonicalFullRuleDocument): Promise<string> {
  const names: string[] = [];
  for (const accountId of rule.source.accountIds) names.push((await deps.accountName?.(accountId)) ?? accountId);
  if (names.length <= 1) return names[0] ?? 'no account';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) as string}`;
}

/**
 * `workflow examples -` (§3.1–§3.3, §3.5): candidates from the record (`hits: null`) or the hits handed in, each run
 * through the trigger: "might start it" first, newest first; then "close", ranked by the person's words and, with
 * words given, only those that have some. At most `limit`, every text neutralised.
 */
export async function findExamples(deps: ExampleDeps, request: ExamplesRequestV1): Promise<ExamplesResultV1> {
  let rule: CanonicalFullRuleDocument;
  try {
    rule = canonicalFullRuleDocument(request.document);
  } catch (error) {
    // The caller's document that does not read is bad data, as rule create's is (65), not a misuse of the command.
    throw new CommsError('BAD_DATA', `the workflow doesn't read: ${(error as Error).message}`, {
      details: { reason: 'VERSION_DOCUMENT_INVALID' },
      hint: 'Check it with workflow check first.',
    });
  }
  const now = deps.now();
  const span = sinceMs(request.since);
  const words = wordsOf(request.words);
  const found =
    request.hits === null
      ? await fromRecord(deps, rule, span)
      : request.hits
          // The trigger's own type and accounts only (§3.1): a hit from elsewhere is no example of this workflow's.
          .filter(
            (hit) =>
              hit.message.type === rule.event.type &&
              (hit.message.account === null || rule.source.accountIds.includes(hit.message.account)),
          )
          .map((hit) => ({ ...hit, at: Date.parse(hit.source.at) }));
  const classified = found.map((entry) => {
    const message = neutralised(entry.message);
    return {
      message,
      source: entry.source,
      at: entry.at,
      kind: mightStart(rule, message, now) ? ('might-start' as const) : ('close' as const),
      score: score(message, words),
    };
  });
  const starting = classified.filter((entry) => entry.kind === 'might-start').sort((left, right) => right.at - left.at);
  const close = classified
    .filter((entry) => entry.kind === 'close' && (words.length === 0 || entry.score > 0))
    .sort((left, right) => right.score - left.score || right.at - left.at);
  const candidates = [...starting, ...close]
    .slice(0, request.limit)
    .map(({ message, source, kind }) => ({ message, source, kind }));
  const days = Math.round(span / DAY);
  const within = span % DAY === 0 ? `${days} day${days === 1 ? '' : 's'}` : `${Math.round(span / 3_600_000)} hours`;
  const looked =
    request.hits === null
      ? rule.source.channel === 'gmail' || rule.source.channel === 'slack'
        ? `the messages the event service saw for ${await accountWords(deps, rule)} in the last ${within}`
        : 'nothing: real examples come from Gmail and Slack'
      : `the ${found.length} message${found.length === 1 ? '' : 's'} your search found`;
  return { candidates, looked };
}
