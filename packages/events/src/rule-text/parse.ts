/** `parseRuleText`: the rule text back to its rule document. */
import type { JsonObject, JsonValue } from '../json.ts';
import { setOwn } from '../own-property.ts';
import { type FlowParseHelpers, type FlowSection, parseFlowSection, type StepClauses } from './flow-parse.ts';
import { Cursor, collectingRawSites, lineTree, RuleTextFailure, type TextLine } from './lines.ts';
import { parseSessionTarget, type SessionParseHelpers } from './session.ts';
import type { RuleTextError, RuleTextParseResult, RuleTextRawSite } from './types.ts';
import {
  CHANNELS,
  DEFAULT_QUEUE_RETENTION,
  DEFAULT_RETENTION,
  DURATION_UNITS,
  EVENT_PHRASES,
  formatField,
  hasQueue,
  isFieldText,
  isRecord,
  LINEAR_PRIORITY_WORDS,
  pointerTokens,
  REQUIRED_SECTIONS,
  RETENTION_LINES,
  RULE_FIELDS,
  series,
  suggestion,
} from './vocabulary.ts';

type Record_ = Record<string, JsonValue>;
/** One kind of line a block reads: its first words, how it reads the rest, and whether it has lines of its own. */
type BlockReader = readonly [
  words: readonly string[],
  read: (cursor: Cursor, child: TextLine) => void,
  takesLines?: 'takes lines',
];

/** The top-level keywords, and the document fields each one's section sets. */
const STATEMENTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['workflow', ['ruleId', 'version']],
  ['when', ['source', 'event']],
  ['match', ['condition']],
  ['ask', ['agentic']],
  ['then', ['targets']],
  ['flow', ['flow', 'targets']],
]);
const TOP_LEVEL = [
  'workflow',
  'when',
  'match',
  'ask',
  'then',
  'flow',
  'keep',
  'keep for',
  'at most',
  'cloud event type',
  'subscriber',
  'raw',
];
const TOP_LEVEL_WORDS = series(TOP_LEVEL, 'or');

interface State {
  /** Fields a section set, with the line that set them. */
  readonly natural: Map<string, { readonly value: JsonValue; readonly line: number; readonly section: string }>;
  /** Fields `raw` set (or marked absent, as undefined), with where. */
  readonly raw: Map<string, { readonly value: JsonValue | undefined; readonly line: number; readonly column: number }>;
  /** Sections seen, by keyword, with their line; a section that failed still counts, so it is not reported missing. */
  readonly seen: Map<string, number>;
  readonly subscribers: JsonValue[];
  /** Every refusal so far; a section that can report several (one per target) adds them here. */
  readonly errors: RuleTextError[];
  /** The `flow` section's targets, as its steps wrote them, and whether any step wrote one (workflows design §4.4). */
  flowTargets?: { readonly targets: JsonValue[]; readonly written: boolean; readonly line: number };
}

/**
 * Reads the rule text back to its rule document: the exact document `printRuleText` wrote, or the one a person's
 * edit says. It checks the text's grammar and nothing else; whether the accounts, lanes and targets exist, and whether
 * the event service accepts the rule, is the event service's to say when the document is submitted.
 */
export function parseRuleText(text: string): RuleTextParseResult {
  if (typeof text !== 'string')
    return { ok: false, errors: [{ line: 1, column: 1, message: "a workflow's text is a string" }] };
  const errors: RuleTextError[] = [];
  const lines = lineTree(text, errors);
  const state: State = { natural: new Map(), raw: new Map(), seen: new Map(), subscribers: [], errors };
  for (const line of lines) attempt(state, () => statement(line, state));
  const doc = assemble(state, errors, endOf(text));
  if (errors.length > 0) {
    errors.sort((left, right) => left.line - right.line || left.column - right.column);
    return { ok: false, errors };
  }
  return { ok: true, doc };
}

/**
 * Every place `text` writes JSON for itself with `raw` — a top-level `raw /field`, a condition (`match raw`, `match not
 * raw`, a member, a step's `if raw`), a target, a step or a session's context part, however it is spaced — as the
 * parser reads them, whether or not the whole text parses (security review of 0.36.0, L6).
 */
export function ruleTextRawSites(text: string): readonly RuleTextRawSite[] {
  return collectingRawSites(() => parseRuleText(text)).sites;
}

/** Runs `read`, recording a refusal instead of stopping, so one mistake does not hide the next. */
function attempt<T>(state: State, read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof RuleTextFailure)) throw error;
    state.errors.push(error.toError());
    return undefined;
  }
}

/** Where a missing section is reported: just after the text's last line. */
function endOf(text: string): number {
  return text.replace(/[ \t\r\n]+$/, '').split(/\r\n|\n|\r/).length + 1;
}

function fail(line: TextLine, message: string): never {
  throw new RuleTextFailure(line.number, line.column, message);
}

/** Refuses lines indented under a line that takes none. */
function noChildren(line: TextLine, what: string): void {
  const [child] = line.children;
  if (child !== undefined) fail(child, `unexpected indent: ${what} has no lines indented under it`);
}

/** Records that a once-only section starts on `line`, refusing a second one. */
function once(state: State, keyword: string, line: TextLine, cursor: Cursor): void {
  const first = state.seen.get(keyword);
  if (first !== undefined)
    cursor.fail(
      keyword === 'workflow'
        ? `a workflow's text names it once; this repeats the line on line ${first}`
        : `a workflow has one ${keyword} section; this repeats the one on line ${first}`,
      cursor.mark(),
    );
  state.seen.set(keyword, line.number);
}

/** A workflow says what happens to a match once: by its targets (`then`), or by its steps (`flow`), never both. */
function eitherThenOrFlow(state: State, keyword: 'then' | 'flow', cursor: Cursor): void {
  const other = keyword === 'then' ? 'flow' : 'then';
  const first = state.seen.get(other);
  if (first !== undefined)
    cursor.fail(
      `a workflow says what happens to a match once: by a then section, or by the steps of a flow section, not both; the ${other} section is on line ${first}`,
      cursor.mark(),
    );
}

function setNatural(state: State, section: string, line: TextLine, field: string, value: JsonValue): void {
  state.natural.set(field, { value, line: line.number, section });
}

function statement(line: TextLine, state: State): void {
  const cursor = new Cursor(line);
  const at = cursor.mark();
  const keyword = cursor.peekWord();
  switch (keyword) {
    case 'rule':
    case 'workflow':
      once(state, 'workflow', line, cursor);
      ruleLine(cursor, line, state);
      break;
    case 'when':
      once(state, 'when', line, cursor);
      whenLine(cursor, line, state);
      break;
    case 'match':
      once(state, 'match', line, cursor);
      cursor.take('match');
      setNatural(state, 'match', line, 'condition', condition(cursor, line));
      break;
    case 'ask':
      once(state, 'ask', line, cursor);
      setNatural(state, 'ask', line, 'agentic', ask(cursor, line));
      break;
    case 'then':
      eitherThenOrFlow(state, 'then', cursor);
      once(state, 'then', line, cursor);
      thenSection(cursor, line, state);
      break;
    case 'flow':
      eitherThenOrFlow(state, 'flow', cursor);
      once(state, 'flow', line, cursor);
      flowSection(cursor, line, state);
      break;
    case 'keep': {
      const saved = cursor.save();
      if (cursor.take('keep', 'for') && cursor.atEnd()) {
        cursor.restore(saved);
        once(state, 'keep for', line, cursor);
        setNatural(state, 'keep for', line, 'retention', retention(line));
      } else {
        cursor.restore(saved);
        once(state, 'keep', line, cursor);
        setNatural(state, 'keep', line, 'mapping', keep(cursor, line));
      }
      break;
    }
    case 'at':
      if (!cursor.isNext('at', 'most')) cursor.fail('a line that starts with at says at most <n> an hour', at);
      once(state, 'at most', line, cursor);
      cursor.take('at', 'most');
      setNatural(state, 'at most', line, 'deliveryRateCap', cursor.integer('the hourly cap'));
      cursor.expect(['an', 'hour'], '"an hour" after the cap');
      cursor.expectEnd('the hourly cap');
      noChildren(line, 'at most');
      break;
    case 'cloud':
      once(state, 'cloud event type', line, cursor);
      cursor.expect(['cloud', 'event', 'type'], '"cloud event type <type>"');
      setNatural(state, 'cloud event type', line, 'cloudEventType', cursor.string('the CloudEvent type'));
      cursor.expectEnd('the CloudEvent type');
      noChildren(line, 'cloud event type');
      break;
    case 'subscriber':
      state.subscribers.push(subscriber(cursor, line));
      state.seen.set('subscriber', state.seen.get('subscriber') ?? line.number);
      break;
    case 'raw':
      rawLine(cursor, line, state);
      break;
    default: {
      if (keyword === undefined)
        cursor.fail(`a line here starts with a keyword: ${TOP_LEVEL_WORDS}; found ${cursor.describeNext()}`, at);
      const close = suggestion(keyword as string, TOP_LEVEL);
      cursor.fail(
        `unknown keyword ${JSON.stringify(keyword)}${close === undefined ? '.' : `; did you mean ${JSON.stringify(close)}?`} A line here starts with ${TOP_LEVEL_WORDS}`,
        at,
      );
    }
  }
}

/** `workflow <id>, version <n>`; `rule <id>, version <n>`, the word before 0.36, still reads the same (W17, W22). */
function ruleLine(cursor: Cursor, line: TextLine, state: State): void {
  if (!cursor.take('workflow')) cursor.take('rule');
  const ruleId = cursor.name("the workflow's id");
  cursor.expect([',', 'version'], `", version <n>" after the workflow's id`);
  const version = cursor.integer("the workflow's version");
  cursor.expectEnd("the workflow's version");
  noChildren(line, 'the workflow line');
  setNatural(state, 'workflow', line, 'ruleId', ruleId);
  setNatural(state, 'workflow', line, 'version', version);
}

/** Names joined by `and`: `a`, `a and b`. */
function names(cursor: Cursor, what: string): string[] {
  const found = [cursor.name(what)];
  while (cursor.take('and')) found.push(cursor.name(what));
  return found;
}

const EVENT_CHOICES = `${EVENT_PHRASES.map((phrase) => phrase.words.join(' ')).join(', ')}, or event "<type>" version <n>`;

function whenLine(cursor: Cursor, line: TextLine, state: State): void {
  cursor.take('when');
  let type: string | undefined;
  let version = 1;
  for (const phrase of EVENT_PHRASES) {
    if (cursor.take(...phrase.words)) {
      type = phrase.type;
      break;
    }
  }
  if (type === undefined) {
    if (!cursor.take('event')) cursor.fail(`expected the event after when: ${EVENT_CHOICES}`, cursor.mark());
    const at = cursor.mark();
    type = cursor.string('the event type');
    if (!CHANNELS.includes(type.split('.')[0] as string))
      cursor.fail(
        `the event type starts with its channel, gmail, slack, resend or whatsapp, as in gmail.message.received; found ${JSON.stringify(type)}`,
        at,
      );
    cursor.expect(['version'], '"version <n>" after the event type');
    version = cursor.integer('the event version');
  }
  const channel = type.split('.')[0] as string;
  cursor.expect(['in'], '"in <account>" after the event');
  const accountIds = names(cursor, 'an account');
  const options = sourceOptions(cursor, channel);
  cursor.expectEnd('the source options');
  noChildren(line, 'the when line');
  setNatural(state, 'when', line, 'source', { channel, accountIds, options });
  setNatural(state, 'when', line, 'event', { type, version });
}

/** The options after the accounts, each after a comma, for the channel the event belongs to. */
function sourceOptions(cursor: Cursor, channel: string): Record_ {
  const said = new Set<string>();
  const options: Record_ = { channel };
  const one = (what: string, at: number) => {
    if (said.has(what)) cursor.fail(`the ${what} are given twice`, at);
    said.add(what);
  };
  while (cursor.comma()) {
    const at = cursor.mark();
    if (channel === 'gmail') {
      if (cursor.take('in', 'the', 'inbox')) {
        one('labels', at);
        options.labels = 'inbox';
      } else if (cursor.take('in', 'any', 'label')) {
        one('labels', at);
        options.labels = 'any';
      } else if (cursor.take('in', 'label') || cursor.take('in', 'labels')) {
        one('labels', at);
        options.labels = names(cursor, 'a label');
      } else if (cursor.take('including', 'spam', 'and', 'trash')) {
        one('spam and trash', at);
        options.includeSpamTrash = true;
      } else
        cursor.fail(
          `a Gmail workflow's options are in the inbox, in any label, in labels <label> and <label>, and including spam and trash; found ${cursor.describeNext()}`,
          at,
        );
    } else if (channel === 'slack') {
      if (!(cursor.take('in', 'conversation') || cursor.take('in', 'conversations')))
        cursor.fail(`a Slack workflow's option is in conversations <id> and <id>; found ${cursor.describeNext()}`, at);
      one('conversations', at);
      options.conversations = names(cursor, 'a conversation');
    } else if (channel === 'resend') {
      if (!(cursor.take('kind') || cursor.take('kinds')))
        cursor.fail(`a Resend workflow's option is kinds received and status; found ${cursor.describeNext()}`, at);
      one('kinds', at);
      options.kinds = names(cursor, 'a kind');
    } else if (channel === 'whatsapp') {
      if (cursor.take('in', 'all', 'allowed', 'chats')) {
        one('chats', at);
        options.chats = 'all-allowed';
      } else if (cursor.take('in', 'chat') || cursor.take('in', 'chats')) {
        one('chats', at);
        options.chats = names(cursor, 'a chat');
      } else
        cursor.fail(
          `a WhatsApp workflow's option is in all allowed chats, or in chats <id> and <id>; found ${cursor.describeNext()}`,
          at,
        );
    } else
      cursor.fail(
        `the event's channel, ${JSON.stringify(channel)}, is not one of gmail, slack, resend and whatsapp`,
        at,
      );
  }
  const required: Readonly<Record<string, readonly [string, string]>> = {
    gmail: ['labels', 'say which mail: in the inbox, in any label, or in labels <label> and <label>'],
    slack: ['conversations', 'say which conversations: in conversations <id> and <id>'],
    resend: ['kinds', 'say which emails: kinds received and status'],
    whatsapp: ['chats', 'say which chats: in all allowed chats, or in chats <id> and <id>'],
  };
  const need = required[channel];
  if (need !== undefined && !Object.hasOwn(options, need[0]))
    cursor.fail(`after the accounts, ${need[1]}`, cursor.mark());
  if (channel === 'gmail' && !Object.hasOwn(options, 'includeSpamTrash')) options.includeSpamTrash = false;
  return options;
}

const DOTTED = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;

/** A field: a dotted name (`from.address`), or a JSON Pointer, bare (`/from/address`) or quoted. */
export function field(cursor: Cursor, what: string): string {
  const at = cursor.mark();
  if (cursor.isString()) {
    const pointer = cursor.string(what);
    if (!isFieldText(pointer)) cursor.fail(`${what} in quotes is a JSON Pointer, which starts with /`, at);
    return pointer;
  }
  const word = cursor.word();
  if (word === undefined)
    return cursor.fail(`expected ${what}: a field such as subject or from.address; found ${cursor.describeNext()}`, at);
  if (word.startsWith('/')) return word;
  if (DOTTED.test(word)) return `/${word.split('.').join('/')}`;
  return cursor.fail(
    `${JSON.stringify(word)} is not a field: write a dotted name such as from.address, or a JSON Pointer such as /from/address`,
    at,
  );
}

/**
 * Reads `, matching case` if it comes, then the end of the line; `inline`, the condition is part of a line that goes
 * on after it (a priority rule's, design 2026-11-22-describe-linear §8.1), and a comma not followed by `matching case`
 * is left for that line.
 */
function caseSensitivity(cursor: Cursor, inline = false): boolean {
  if (inline) return cursor.take(',', 'matching', 'case');
  const sensitive = cursor.comma();
  if (sensitive) cursor.expect(['matching', 'case'], '"matching case" after the comma');
  cursor.expectEnd('the condition');
  return sensitive;
}

function textValue(cursor: Cursor, what: string): string {
  const at = cursor.mark();
  const value = cursor.value(what);
  if (typeof value !== 'string') cursor.fail(`${what} is quoted text`, at);
  return value as string;
}

/** Whether a JSON scalar comes next: quoted text, a number, true, false or null. */
function scalarNext(cursor: Cursor): boolean {
  return cursor.isString() || /^(?:true|false|null|-?[0-9])/u.test(cursor.peekWord() ?? '');
}

/**
 * One condition from the rest of `line`; `any` and `all` take their members from the lines indented under it. An
 * `inline` condition is one on a line that goes on after it — a priority rule's — so it is one line (no `any`, `all`
 * or `raw`) and leaves what follows it to that line.
 */
function condition(cursor: Cursor, line: TextLine, inline = false): JsonValue {
  const end = (what: string) => {
    if (!inline) cursor.expectEnd(what);
  };
  if (cursor.take('not')) return { not: condition(cursor, line, inline) };
  if (inline && (cursor.isNext('raw') || cursor.isNext('any') || cursor.isNext('all')))
    cursor.fail(`a condition on this line is one field's: ${cursor.describeNext()} needs a line of its own`);
  if (cursor.takeRaw()) {
    const value = cursor.json('the raw condition');
    cursor.expectEnd('the raw condition');
    noChildren(line, 'a raw condition');
    return value;
  }
  for (const group of ['any', 'all'] as const) {
    if (!cursor.take(group)) continue;
    cursor.expectEnd(group);
    if (line.children.length === 0) fail(line, `${group} needs its conditions on the lines indented under it`);
    return { [group]: line.children.map((child) => condition(new Cursor(child), child)) };
  }
  if (!inline) noChildren(line, 'a condition other than any and all');
  const path = field(cursor, 'the field');
  if (cursor.take('exists')) {
    end('exists');
    return { path, op: 'exists' };
  }
  if (cursor.take('is')) {
    if (cursor.take('not')) {
      const value = cursor.value('the value');
      return { path, op: 'notEquals', value, caseSensitive: caseSensitivity(cursor, inline) };
    }
    if (cursor.take('one', 'of')) {
      const values = [cursor.value('a value')];
      for (;;) {
        const saved = cursor.save();
        if (!cursor.comma()) break;
        // On a line that goes on, a comma before anything but a value is that line's.
        if (inline && !scalarNext(cursor)) {
          cursor.restore(saved);
          break;
        }
        values.push(cursor.value('a value'));
      }
      end('the values');
      return { path, op: 'in', values };
    }
    for (const [words, op] of [
      [['more', 'than'], 'gt'],
      [['at', 'least'], 'gte'],
      [['less', 'than'], 'lt'],
      [['at', 'most'], 'lte'],
    ] as const) {
      if (!cursor.take(...words)) continue;
      const at = cursor.mark();
      const value = cursor.value('the bound');
      if (typeof value !== 'number' && typeof value !== 'string')
        cursor.fail('the bound is a number, or quoted text such as a time', at);
      end('the bound');
      return { path, op, value };
    }
    const value = cursor.value('the value');
    return { path, op: 'equals', value, caseSensitive: caseSensitivity(cursor, inline) };
  }
  if (cursor.take('contains') || cursor.take('mentions')) {
    const value = cursor.value('the value');
    return { path, op: 'contains', value, caseSensitive: caseSensitivity(cursor, inline) };
  }
  for (const [words, op] of [
    [['starts', 'with'], 'startsWith'],
    [['ends', 'with'], 'endsWith'],
  ] as const) {
    if (!cursor.take(...words)) continue;
    const value = textValue(cursor, 'the text');
    return { path, op, value, caseSensitive: caseSensitivity(cursor, inline) };
  }
  if (cursor.take('has', 'domain')) {
    const value = textValue(cursor, 'the domain');
    const includeSubdomains = cursor.take('or', 'a', 'subdomain');
    end('the domain');
    return { path, op: 'domainIs', value, includeSubdomains };
  }
  return cursor.fail(
    `after the field comes exists, is, is not, is one of, is more than, is at least, is less than, is at most, contains, starts with, ends with or has domain; found ${cursor.describeNext()}`,
    cursor.mark(),
  );
}

/** A duration: a whole number and a unit, `7 days`, `1 hour`. */
export function duration(cursor: Cursor, what: string): number {
  const count = cursor.integer(what);
  const at = cursor.mark();
  const unit = cursor.word();
  const found = DURATION_UNITS.find(([singular, plural]) => unit === singular || unit === plural);
  if (found === undefined)
    return cursor.fail(`${what} is a duration such as 7 days: days, hours, minutes, seconds or milliseconds`, at);
  const milliseconds = count * found[2];
  if (!Number.isSafeInteger(milliseconds)) return cursor.fail(`${what} is too long`, at);
  return milliseconds;
}

/** Reads `, clause`s, each at most once, by its first word; then the end of the line. */
function clauses(
  cursor: Cursor,
  what: string,
  readers: Readonly<Record<string, readonly [phrase: string, read: () => void]>>,
): void {
  const said = new Set<string>();
  while (cursor.comma()) {
    const at = cursor.mark();
    const word = cursor.peekWord();
    if (word === undefined || !Object.hasOwn(readers, word)) {
      const phrases = Object.values(readers).map(([phrase]) => phrase);
      cursor.fail(`${what}'s options are ${series(phrases, 'and')}; found ${cursor.describeNext()}`, at);
    }
    const [phrase, read] = readers[word] as readonly [string, () => void];
    if (said.has(word)) cursor.fail(`${what} says ${phrase.split(' <')[0]} twice`, at);
    said.add(word);
    read();
  }
  cursor.expectEnd(what);
}

function targetHead(cursor: Cursor): Record_ {
  const targetId = cursor.name('the target id');
  cursor.expect([',', 'version'], '", version <n>" after the target id');
  return { targetId, version: cursor.integer('the target version') };
}

function representationReader(cursor: Cursor, target: Record_, word: 'plain' | 'enveloped'): () => void {
  return () => {
    const at = cursor.mark();
    if (Object.hasOwn(target, 'representation')) cursor.fail('a target is plain or enveloped, not both', at);
    cursor.take(word);
    target.representation = word;
  };
}

const TARGET_KINDS = ['dry run', 'queue', 'webhook', 'stream', 'session', 'linear issue', 'linear change', 'raw'];

/** What the session target's parser (`session.ts`) borrows from this one. */
const SESSION_HELPERS: SessionParseHelpers = { targetHead, clauses, block, field, noChildren };

function thenSection(cursor: Cursor, line: TextLine, state: State): void {
  cursor.take('then');
  cursor.expectEnd('then');
  if (line.children.length === 0) fail(line, 'then needs at least one target, each on its own line indented under it');
  const failed = state.errors.length;
  const targets = line.children.map((child) => attempt(state, () => target(child)));
  if (state.errors.length === failed) setNatural(state, 'then', line, 'targets', targets as JsonValue[]);
}

/** What the flow section's parser (`flow-parse.ts`) borrows from this one. */
const FLOW_HELPERS: FlowParseHelpers = {
  clauses,
  block,
  field,
  noChildren,
  names,
  duration,
  condition,
  ask,
  askBody,
  target,
  connection: connectionLine,
};

/** The `flow` section (workflows design §4.4): its steps, which also give the workflow's targets. */
function flowSection(cursor: Cursor, line: TextLine, state: State): void {
  const failed = state.errors.length;
  const section: FlowSection | undefined = attempt(state, () =>
    parseFlowSection(cursor, line, FLOW_HELPERS, (read) => attempt(state, read)),
  );
  if (state.errors.length !== failed || section === undefined) return;
  setNatural(state, 'flow', line, 'flow', section.flow);
  state.flowTargets = { targets: section.targets, written: section.targetsWritten, line: line.number };
}

/** One target: of the `then` section, or (with `step`) the one a workflow's deliver step writes in full. */
function target(line: TextLine, step?: StepClauses): JsonValue {
  const cursor = new Cursor(line);
  const at = cursor.mark();
  if (cursor.takeRaw()) {
    const value = cursor.json('the raw target');
    cursor.expectEnd('the raw target');
    noChildren(line, 'a raw target');
    return value;
  }
  if (cursor.take('dry', 'run')) {
    const target = { ...targetHead(cursor), kind: 'dry-run' } as Record_;
    clauses(cursor, 'a dry run', {
      keep: [
        'keep <duration>',
        () => {
          cursor.take('keep');
          target.retentionMs = duration(cursor, 'how long a dry run keeps a record');
        },
      ],
    });
    noChildren(line, 'a dry run');
    return target;
  }
  if (cursor.take('queue')) {
    const target = { ...targetHead(cursor), kind: 'queue' } as Record_;
    clauses(cursor, 'a queue', {
      in: [
        'in lane <name>',
        () => {
          cursor.expect(['in', 'lane'], '"in lane <name>"');
          target.lane = { name: cursor.name('the lane') };
        },
      ],
      keep: [
        'keep <duration>',
        () => {
          cursor.take('keep');
          target.retentionMs = duration(cursor, 'how long a queue keeps an item');
        },
      ],
      show: [
        'show <what>',
        () => {
          cursor.take('show');
          target.show = cursor.name('what an item shows');
        },
      ],
    });
    if (!Object.hasOwn(target, 'show')) target.show = 'summary';
    noChildren(line, 'a queue');
    return target;
  }
  if (cursor.take('webhook')) {
    const target = { ...targetHead(cursor), kind: 'webhook' } as Record_;
    clauses(cursor, 'a webhook', {
      plain: ['plain', representationReader(cursor, target, 'plain')],
      enveloped: ['enveloped', representationReader(cursor, target, 'enveloped')],
      retrying: [
        'retrying up to <n> times',
        () => {
          cursor.expect(['retrying', 'up', 'to'], '"retrying up to <n> times"');
          target.retryLimit = cursor.integer('the retry limit');
          if (!(cursor.take('times') || cursor.take('time')))
            cursor.fail('expected "times" after the retry limit', cursor.mark());
        },
      ],
    });
    webhookLines(line, target);
    return target;
  }
  if (cursor.take('stream')) {
    const target = { ...targetHead(cursor), kind: 'sse' } as Record_;
    clauses(cursor, 'a stream', {
      plain: ['plain', representationReader(cursor, target, 'plain')],
      enveloped: ['enveloped', representationReader(cursor, target, 'enveloped')],
      to: [
        'to subscriber <id> version <n>',
        () => {
          cursor.expect(['to', 'subscriber'], '"to subscriber <id> version <n>"');
          target.subscriberId = cursor.name('the subscriber id');
          cursor.expect(['version'], '"version <n>" after the subscriber id');
          target.subscriberVersion = cursor.integer('the subscriber version');
        },
      ],
    });
    noChildren(line, 'a stream');
    return target;
  }
  if (cursor.take('session'))
    return parseSessionTarget(cursor, line, SESSION_HELPERS, step === undefined ? undefined : step(cursor, 'session'));
  if (cursor.take('linear', 'issue')) return linearIssue(cursor, line);
  if (cursor.take('linear', 'change'))
    return linearChange(cursor, line, step === undefined ? undefined : step(cursor, 'linear-change'));
  const word = cursor.peekWord();
  const close = word === undefined ? undefined : suggestion(word, TARGET_KINDS);
  return cursor.fail(
    `a target starts with ${series(TARGET_KINDS, 'or')}; found ${cursor.describeNext()}${
      close === undefined ? '' : `. Did you mean ${JSON.stringify(close)}?`
    }`,
    at,
  );
}

/**
 * The line that says which Linear connection a target goes through (workspaces design WS26): `connection <id>, in
 * Linear workspace <id>`. Both are required, as a target's connection has both; whether they exist is the event
 * service's to say.
 */
function connectionLine(target: Record_): readonly [readonly string[], (cursor: Cursor) => void] {
  return [
    ['connection'],
    (inner) => {
      const id = inner.name('the connection id');
      inner.expect([',', 'in', 'Linear', 'workspace'], '", in Linear workspace <id>" after the connection id');
      target.connection = { id, organization: inner.name("the Linear workspace's id") };
    },
  ];
}

/**
 * `assigned to me`, `assigned to nobody`, `assigned to user <id>`, or `assigned to "<name>", id <id>`: the person by the
 * name they approved, beside the id Linear knows them by (design 2026-11-22-describe-linear §8.1). The name is for the
 * approval and the screen; nothing is sent to Linear by it.
 */
function assignedTo(cursor: Cursor, target: Record_): void {
  cursor.expect(['assigned', 'to'], '"assigned to <who>"');
  if (cursor.take('me')) target.assignee = 'me';
  else if (cursor.take('nobody')) target.assignee = null;
  else if (cursor.take('user')) target.assignee = { id: cursor.name('the user id') };
  else if (cursor.isString()) {
    const name = cursor.string("the person's name");
    cursor.expect([',', 'id'], '", id <user id>" after the name');
    target.assignee = { id: cursor.name('the user id'), name };
  } else
    cursor.fail(
      `expected me, nobody, user <id> or "<name>", id <id> after "assigned to"; found ${cursor.describeNext()}`,
    );
}

/** A priority's word: `none`, `urgent`, `high`, `medium` or `low`, as Linear's number (§8.1). */
function priorityWord(cursor: Cursor): number {
  const at = cursor.mark();
  const word = cursor.word();
  const value = word === undefined ? -1 : LINEAR_PRIORITY_WORDS.indexOf(word);
  if (value < 0)
    cursor.fail(
      `a priority is ${series(LINEAR_PRIORITY_WORDS, 'or')}; found ${word === undefined ? cursor.describeNext() : JSON.stringify(word)}`,
      at,
    );
  return value;
}

/** Every field a condition reads: its own, or the one under its `not`. */
function conditionPaths(condition: JsonValue): string[] {
  if (!isRecord(condition)) return [];
  if (Object.hasOwn(condition, 'not')) return conditionPaths(condition.not as JsonValue);
  return typeof condition.path === 'string' ? [condition.path] : [];
}

/**
 * `priority <word>`, or `priority <word> if <condition>[, <word> if <condition>…], otherwise <word>` (§8.1): rules
 * checked in order, each a one-line condition on a field the workflow keeps (`fields.<name>`), read when the issue is
 * prepared, and the word for when none holds.
 */
function priority(cursor: Cursor, line: TextLine): Record_ {
  const rule = (value: number): Record_ => {
    const at = cursor.mark();
    const when = condition(cursor, line, true);
    const outside = conditionPaths(when).find((path) => !path.startsWith('/fields/'));
    if (outside !== undefined)
      cursor.fail(
        `a priority rule reads a field the workflow keeps, as fields.<name>; found ${formatField(outside)}`,
        at,
      );
    return { when, value };
  };
  const first = priorityWord(cursor);
  if (!cursor.take('if')) return { rules: [], otherwise: first };
  const rules = [rule(first)];
  for (;;) {
    if (!cursor.comma()) {
      if (cursor.atEnd())
        cursor.fail('a priority with rules says what it is otherwise, at the end: otherwise <priority>');
      cursor.fail(`unexpected ${cursor.describeNext()} after the condition`);
    }
    if (cursor.take('otherwise')) return { rules, otherwise: priorityWord(cursor) };
    const value = priorityWord(cursor);
    cursor.expect(['if'], '"if <condition>" after the priority, or "otherwise <priority>"');
    rules.push(rule(value));
  }
}

/**
 * The lines that say a Linear state by name, with the kind of state after it, and its id below (§8.1, §4.2): on a
 * change, the state it moves the issue to; on an issue, the state it starts in.
 */
function stateLines(state: () => Record_, kinds: string): BlockReader[] {
  return [
    [
      ['state', 'id'],
      (inner) => {
        state().id = inner.name("the state's id");
      },
    ],
    [
      ['state'],
      (inner) => {
        state().name = inner.name('the state');
        if (inner.comma()) {
          if (!inner.take('an')) inner.expect(['a'], '", a <kind> state" after the state');
          state().type = inner.name(`the kind of state: ${kinds}`);
          inner.expect(['state'], '"state" after the kind of state');
        }
      },
    ],
  ];
}

/**
 * A Linear issue target (0.33.0 design §3.4): its line says the team, the labels and who it is assigned to; its
 * indented lines give the connection, the ids Linear knows them by, the project, the state it starts in, its priority
 * and due date (design 2026-11-22-describe-linear §8.1), and the title and description. The prototype's short line,
 * with no id or version (`linear issue in team CUE, …`), parses too, and the event service refuses what it leaves out.
 */
function linearIssue(cursor: Cursor, line: TextLine): JsonValue {
  const short = cursor.isNext('in', 'team');
  const target: Record_ = short ? { kind: 'linear' } : { ...targetHead(cursor), kind: 'linear' };
  let labelNames: string[] | undefined;
  const team = (): Record_ => {
    if (!isRecord(target.team)) target.team = {};
    return target.team as Record_;
  };
  const inTeam = () => {
    cursor.expect(['in', 'team'], '"in team <key>"');
    team().key = cursor.name('the team key');
  };
  const labels = (word: 'label' | 'labels') => () => {
    const at = cursor.mark();
    if (labelNames !== undefined) cursor.fail('a Linear issue names its labels once', at);
    cursor.take(word);
    labelNames = names(cursor, 'a label name');
  };
  if (short) inTeam();
  clauses(cursor, 'a Linear issue', {
    ...(short ? {} : { in: ['in team <key>', inTeam] as const }),
    label: ['label <name>', labels('label')],
    labels: ['labels <name> and <name>', labels('labels')],
    assigned: ['assigned to me, nobody, user <id> or "<name>", id <id>', () => assignedTo(cursor, target)],
  });
  let labelIds: { readonly ids: string[]; readonly line: TextLine } | undefined;
  const ids = (child: TextLine, inner: Cursor) => {
    if (labelIds !== undefined)
      inner.fail(`a Linear issue gives its label ids once; they are on line ${labelIds.line.number}`);
    labelIds = { ids: names(inner, 'a label id'), line: child };
  };
  const template = (part: 'title' | 'description') => (inner: Cursor) => {
    if (inner.isNext('written'))
      inner.fail(
        `a model-written ${part} arrives with the session target's context; for now write the ${part} as quoted text with {{field}} slots`,
      );
    target[part] = { text: inner.string(`the ${part}`) };
  };
  const state = (): Record_ => {
    if (!isRecord(target.state)) target.state = {};
    return target.state as Record_;
  };
  block(line, 'a Linear issue', [
    connectionLine(target),
    [
      ['team', 'id'],
      (inner) => {
        team().id = inner.name('the team id');
      },
    ],
    [['label', 'id'], (inner, child) => ids(child, inner)],
    [['label', 'ids'], (inner, child) => ids(child, inner)],
    [
      ['project'],
      (inner) => {
        const project: Record_ = { name: inner.name("the project's name") };
        if (inner.comma()) {
          inner.expect(['id'], '"id <project id>" after the comma');
          project.id = inner.name("the project's id");
        }
        target.project = project;
      },
    ],
    ...stateLines(state, 'triage, backlog, unstarted, started, completed or canceled'),
    [
      ['priority'],
      (inner, child) => {
        target.priority = priority(inner, child);
      },
    ],
    [
      ['due'],
      (inner) => {
        const afterDays = inner.integer('how many days after it is made');
        if (!(inner.take('days') || inner.take('day')))
          inner.fail(`expected "days after it's made" after the number; found ${inner.describeNext()}`);
        inner.expect(['after', 'it'], `"after it's made"`);
        if (!inner.symbol("'s")) inner.fail(`expected "after it's made"; found ${inner.describeNext()}`);
        inner.expect(['made'], `"made" after "it's"`);
        target.due = { afterDays };
      },
    ],
    [['title'], template('title')],
    [['description'], template('description')],
  ]);
  if (labelIds !== undefined) {
    const given = labelIds as { readonly ids: string[]; readonly line: TextLine };
    if (labelNames === undefined)
      fail(given.line, "label ids pair with the label names on the issue's line, which names none");
    if (given.ids.length !== labelNames.length)
      fail(given.line, `the issue's line names ${labelNames.length} labels, and this line ${given.ids.length} ids`);
  }
  if (isRecord(target.state) && !Object.hasOwn(target.state, 'name'))
    fail(line, 'a Linear issue names the state it starts in: state <name>, with its id below it');
  target.labels = (labelNames ?? []).map((name, index) => {
    const id = labelIds?.ids[index];
    return id === undefined ? { name } : { id, name };
  });
  if (!Object.hasOwn(target, 'assignee')) target.assignee = null;
  return target;
}

/**
 * A Linear change target (workflows design §4.2, §6.7), valid only on a workflow's step: it comments on, moves, labels,
 * assigns or sets the priority of the issue a create step made, or a find found (design 2026-11-22-describe-linear
 * §8.2). Its line names the team by key and who it assigns the issue to; its indented lines give the connection, the
 * team's id, the comment, the state by name (and the kind of state) with its id, the priority, and the labels it adds
 * and removes, by name with their ids, as a Linear issue's are.
 */
function linearChange(
  cursor: Cursor,
  line: TextLine,
  step: Readonly<Record<string, readonly [phrase: string, read: () => void]>> | undefined,
): JsonValue {
  const target: Record_ = { ...targetHead(cursor), kind: 'linear-change' };
  const team = (): Record_ => {
    if (!isRecord(target.team)) target.team = {};
    return target.team as Record_;
  };
  clauses(cursor, 'a Linear change', {
    ...step,
    in: [
      'in team <key>',
      () => {
        cursor.expect(['in', 'team'], '"in team <key>"');
        team().key = cursor.name('the team key');
      },
    ],
    assigned: ['assigned to me, nobody, user <id> or "<name>", id <id>', () => assignedTo(cursor, target)],
  });
  const state = (): Record_ => {
    if (!isRecord(target.state)) target.state = {};
    return target.state as Record_;
  };
  const labels = {
    add: { names: undefined as string[] | undefined, ids: undefined as { ids: string[]; line: TextLine } | undefined },
    remove: {
      names: undefined as string[] | undefined,
      ids: undefined as { ids: string[]; line: TextLine } | undefined,
    },
  };
  const labelNames = (side: 'add' | 'remove') => (inner: Cursor) => {
    labels[side].names = names(inner, 'a label name');
  };
  const labelIds = (side: 'add' | 'remove') => (inner: Cursor, child: TextLine) => {
    if (labels[side].ids !== undefined)
      inner.fail(
        `a Linear change gives the ids of the labels it ${side}s once; they are on line ${labels[side].ids?.line.number}`,
      );
    labels[side].ids = { ids: names(inner, 'a label id'), line: child };
  };
  block(line, 'a Linear change', [
    connectionLine(target),
    [
      ['team', 'id'],
      (inner) => {
        team().id = inner.name('the team id');
      },
    ],
    [
      ['comment'],
      (inner) => {
        target.comment = { text: inner.string('the comment') };
      },
    ],
    ...stateLines(state, 'started, completed or canceled'),
    [
      ['priority'],
      (inner) => {
        target.priority = priorityWord(inner);
      },
    ],
    [['add', 'label', 'id'], labelIds('add')],
    [['add', 'label', 'ids'], labelIds('add')],
    [['add', 'label'], labelNames('add')],
    [['add', 'labels'], labelNames('add')],
    [['remove', 'label', 'id'], labelIds('remove')],
    [['remove', 'label', 'ids'], labelIds('remove')],
    [['remove', 'label'], labelNames('remove')],
    [['remove', 'labels'], labelNames('remove')],
  ]);
  if (isRecord(target.state) && !Object.hasOwn(target.state, 'name'))
    fail(line, 'a Linear change names the state it moves the issue to: state <name>, with its id below it');
  const side = (which: 'add' | 'remove'): JsonValue[] => {
    const { names: given, ids } = labels[which];
    if (ids !== undefined) {
      if (given === undefined)
        fail(ids.line, `label ids pair with the names of the labels it ${which}s, which no line names`);
      if (ids.ids.length !== (given as string[]).length)
        fail(ids.line, `it ${which}s ${(given as string[]).length} labels, and this line gives ${ids.ids.length} ids`);
    }
    return (given ?? []).map((name, index) => {
      const id = ids?.ids[index];
      return id === undefined ? { name } : { id, name };
    });
  };
  const add = side('add');
  const remove = side('remove');
  if (labels.add.names !== undefined || labels.remove.names !== undefined) target.labels = { add, remove };
  return target;
}

/** A webhook's indented lines: where it sends, the addresses it may reach, and its signing and ordering. */
function webhookLines(line: TextLine, target: Record_): void {
  const said = new Set<string>();
  for (const child of line.children) {
    const cursor = new Cursor(child);
    const at = cursor.mark();
    noChildren(child, 'a webhook option');
    const word = cursor.peekWord() ?? '';
    if (said.has(word)) cursor.fail(`a webhook says ${word} once`, at);
    said.add(word);
    if (cursor.take('to', 'secret')) {
      const scheme = cursor.name('the scheme');
      cursor.expect(['URL', 'on'], '"URL on <host>" after the scheme');
      const host = cursor.name('the host');
      cursor.expect(['port'], '"port <n>" after the host');
      const port = cursor.integer('the port');
      cursor.expect([',', 'fingerprint'], '", fingerprint <sha-256>" after the port');
      target.url = { kind: 'secret', scheme, host, port, sha256: cursor.name('the fingerprint') };
    } else if (cursor.take('to')) target.url = { kind: 'plain', value: cursor.name('the URL') };
    else if (cursor.take('approved', 'address') || cursor.take('approved', 'addresses'))
      target.approvedAddressSet = names(cursor, 'an address');
    else if (cursor.take('signed')) target.signing = cursor.name('the signing');
    else if (cursor.take('ordering')) target.ordering = cursor.name('the ordering');
    else
      cursor.fail(
        `a webhook's indented lines are to, approved addresses, signed and ordering; found ${cursor.describeNext()}`,
        at,
      );
    cursor.expectEnd('the webhook option');
  }
  if (!Object.hasOwn(target, 'signing')) target.signing = 'standard-webhooks';
  if (!Object.hasOwn(target, 'ordering')) target.ordering = 'strict';
}

function subscriber(cursor: Cursor, line: TextLine): JsonValue {
  cursor.take('subscriber');
  const subscriberId = cursor.name('the subscriber id');
  cursor.expect([',', 'version'], '", version <n>" after the subscriber id');
  const found: Record_ = { subscriberId, version: cursor.integer('the subscriber version'), kind: 'sse' };
  clauses(cursor, 'a subscriber', {
    on: [
      'on <host> port <n>',
      () => {
        cursor.take('on');
        const host = cursor.name('the host');
        cursor.expect(['port'], '"port <n>" after the host');
        found.authority = { host, port: cursor.integer('the port') };
      },
    ],
    keep: [
      'keep <duration>',
      () => {
        cursor.take('keep');
        found.retentionMs = duration(cursor, 'how long a subscriber can replay');
      },
    ],
  });
  for (const child of line.children) {
    const inner = new Cursor(child);
    noChildren(child, 'origins');
    if (Object.hasOwn(found, 'origins')) inner.fail('a subscriber lists its origins once', inner.mark());
    if (!(inner.take('origin') || inner.take('origins')))
      inner.fail(
        `a subscriber's indented line is origins <origin> and <origin>; found ${inner.describeNext()}`,
        inner.mark(),
      );
    found.origins = names(inner, 'an origin');
    inner.expectEnd('the origins');
  }
  return found;
}

function rawLine(cursor: Cursor, line: TextLine, state: State): void {
  cursor.takeRaw();
  const at = cursor.mark();
  const pointer = cursor.isString() ? cursor.string('the field') : cursor.word();
  if (pointer === undefined || !pointer.startsWith('/') || pointer.slice(1).includes('/') || /~[^01]|~$/.test(pointer))
    cursor.fail('raw names one top-level field as a JSON Pointer, such as /retention', at);
  const name = (pointer as string).slice(1).replaceAll('~1', '/').replaceAll('~0', '~');
  if (state.raw.has(name)) cursor.fail(`raw gives ${pointer} twice`, at);
  let value: JsonValue | undefined;
  if (!cursor.take('absent')) {
    cursor.expect(['='], '"= <JSON>" or "absent" after the field');
    value = cursor.json('the raw value');
  }
  cursor.expectEnd('the raw value');
  noChildren(line, 'a raw line');
  state.raw.set(name, { value, line: line.number, column: cursor.column(at) });
}

/** The document from what the sections and `raw` said, with the defaults for what neither did. */
function assemble(state: State, errors: RuleTextError[], end: number): JsonObject {
  // A flow's targets are the ones its steps wrote in full; when they wrote none, raw /targets may give them.
  if (state.flowTargets !== undefined) {
    const { targets, written, line } = state.flowTargets;
    if (written || !state.raw.has('targets')) state.natural.set('targets', { value: targets, line, section: 'flow' });
  }
  if (state.subscribers.length > 0)
    state.natural.set('subscribers', {
      value: state.subscribers,
      line: state.seen.get('subscriber') ?? 1,
      section: 'subscriber',
    });
  for (const [name, raw] of state.raw) {
    const natural = state.natural.get(name);
    if (natural !== undefined)
      errors.push({
        line: raw.line,
        column: raw.column,
        message: `${name} is given twice: by this raw line and by the ${natural.section} section on line ${natural.line}`,
      });
  }
  const tried = new Set([...state.seen.keys()].flatMap((keyword) => STATEMENTS.get(keyword) ?? []));
  for (const section of REQUIRED_SECTIONS) {
    const missing = section.fields.some((name) => !state.natural.has(name) && !state.raw.has(name) && !tried.has(name));
    if (missing) errors.push({ line: section.fields[0] === 'ruleId' ? 1 : end, column: 1, message: section.message });
  }
  const doc: Record_ = {};
  const has = (name: string) => state.natural.has(name) || state.raw.has(name);
  for (const name of [...RULE_FIELDS, ...state.raw.keys()]) {
    if (Object.hasOwn(doc, name)) continue;
    const natural = state.natural.get(name);
    const raw = state.raw.get(name);
    if (natural !== undefined) setOwn(doc, name, natural.value);
    else if (raw !== undefined && raw.value !== undefined) setOwn(doc, name, raw.value);
  }
  if (!has('judges')) doc.judges = [];
  if (!has('subscribers')) doc.subscribers = [];
  if (!state.raw.has('retention')) {
    const queued = hasQueue(doc.targets);
    const overrides = state.natural.get('retention')?.value as Record_ | undefined;
    const retention: Record_ = { ...DEFAULT_RETENTION };
    if (queued) retention.queueMs = DEFAULT_QUEUE_RETENTION;
    doc.retention = { ...retention, ...overrides };
  }
  return doc;
}

/** The lines indented under a section, each read once by the reader its first words choose. */
function block(line: TextLine, what: string, readers: readonly BlockReader[]): void {
  const said = new Map<string, number>();
  for (const child of line.children) {
    const cursor = new Cursor(child);
    const at = cursor.mark();
    const found = readers.find(([words]) => cursor.isNext(...words));
    if (found === undefined) {
      const choices = readers.map(([words]) => words.join(' '));
      const word = cursor.peekWord();
      const close = word === undefined ? undefined : suggestion(word, choices);
      cursor.fail(
        `${what}'s lines are ${series(choices, 'and')}; found ${cursor.describeNext()}${
          close === undefined ? '' : `. Did you mean ${JSON.stringify(close)}?`
        }`,
        at,
      );
    }
    const [words, read, takesLines] = found as (typeof readers)[number];
    const key = words.join(' ');
    const first = said.get(key);
    if (first !== undefined) cursor.fail(`${what} says ${key} once; it is already on line ${first}`, at);
    said.set(key, child.number);
    cursor.take(...words);
    if (takesLines === undefined) noChildren(child, key);
    read(cursor, child);
    cursor.expectEnd(key);
  }
}

const UNSURE: Readonly<Record<string, string>> = { drop: 'no-match', hold: 'hold' };

function unsure(cursor: Cursor): string {
  const at = cursor.mark();
  const word = cursor.word();
  if (word === undefined || !Object.hasOwn(UNSURE, word))
    return cursor.fail(
      `when the judge is unsure, the workflow can drop the message or hold it; found ${word === undefined ? cursor.describeNext() : JSON.stringify(word)}`,
      at,
    );
  return UNSURE[word] as string;
}

/** The `ask` section: the judge on its first line, the rest on the lines indented under it. */
function ask(cursor: Cursor, line: TextLine): JsonValue {
  cursor.take('ask');
  const judge: Record_ = { judgeId: cursor.name('the judge id') };
  cursor.expect([',', 'version'], '", version <n>" after the judge id');
  judge.version = cursor.integer('the judge version');
  if (cursor.comma()) {
    cursor.expect(['via'], '", via <provider>"');
    judge.provider = cursor.name('the provider');
  }
  cursor.expectEnd('the judge');
  const agentic: Record_ = { judge };
  askBody(line, agentic, judge, 'an ask');
  return agentic;
}

/**
 * The lines of an ask, indented under `line`, into `agentic` and its `judge`: under the `ask` section, a judge step and
 * a route's `asking`.
 */
function askBody(line: TextLine, agentic: Record_, judge: Record_, what: string): void {
  block(line, what, [
    [
      ['question'],
      (inner) => {
        agentic.question = inner.string('the question');
      },
    ],
    [
      ['looking', 'at'],
      (inner) => {
        if (inner.take('nothing')) agentic.inputs = [];
        else {
          const inputs = [field(inner, 'a field the judge looks at')];
          while (inner.comma()) inputs.push(field(inner, 'a field the judge looks at'));
          agentic.inputs = inputs;
        }
      },
    ],
    [
      ['yes', 'at'],
      (inner) => {
        const at = inner.mark();
        const threshold = inner.value('the bar');
        if (typeof threshold !== 'number') inner.fail('the bar is a number from 0 to 1, such as 0.7', at);
        agentic.threshold = threshold;
        if (inner.comma()) {
          inner.expect(['if', 'unsure'], '", if unsure drop" or ", if unsure hold"');
          if (Object.hasOwn(agentic, 'onUncertain'))
            inner.fail('the ask says what happens when the judge is unsure once', inner.mark());
          agentic.onUncertain = unsure(inner);
        }
      },
    ],
    [
      ['if', 'unsure'],
      (inner) => {
        if (Object.hasOwn(agentic, 'onUncertain'))
          inner.fail('the ask says what happens when the judge is unsure once', inner.mark());
        agentic.onUncertain = unsure(inner);
      },
    ],
    [
      ['at', 'most'],
      (inner) => {
        const said = new Set<string>();
        do {
          const at = inner.mark();
          const count = inner.integer('the limit');
          let field: string;
          if (inner.take('call', 'an', 'hour') || inner.take('calls', 'an', 'hour')) field = 'callsPerRollingHour';
          else if (
            inner.take('input', 'token', 'in', '30', 'days') ||
            inner.take('input', 'tokens', 'in', '30', 'days')
          )
            field = 'inputTokensPerRolling30Days';
          else if (inner.take('at', 'a', 'time')) field = 'concurrency';
          else
            return inner.fail(
              `a judge's limits are <n> calls an hour, <n> input tokens in 30 days and <n> at a time; found ${inner.describeNext()}`,
              inner.mark(),
            );
          if (said.has(field)) inner.fail('each limit is given once', at);
          said.add(field);
          agentic[field] = count;
        } while (inner.comma());
      },
    ],
    [
      ['each', 'call', 'up', 'to'],
      (inner) => {
        const said = new Set<string>();
        do {
          const at = inner.mark();
          const count = inner.integer('the token cap');
          if (!(inner.take('token') || inner.take('tokens')))
            inner.fail('expected "tokens in" or "tokens out"', inner.mark());
          const field = inner.take('in') ? 'maxInputTokens' : inner.take('out') ? 'maxOutputTokens' : undefined;
          if (field === undefined) return inner.fail('expected "in" or "out" after tokens', inner.mark());
          if (said.has(field)) inner.fail('each call gives its tokens in and out once each', at);
          said.add(field);
          agentic[field] = count;
        } while (inner.take('and'));
      },
    ],
    [
      ['judge'],
      (inner, child) => {
        if (!inner.atEnd() && !inner.nextIs(',')) judge.kind = inner.name('the judge kind');
        if (inner.comma()) {
          inner.expect(['model'], '", model <name>"');
          judge.model = inner.name('the model');
        }
        block(child, 'a judge', [
          [
            ['endpoint'],
            (deeper) => {
              judge.endpoint = deeper.name('the endpoint');
            },
          ],
          [
            ['approved'],
            (deeper) => {
              if (!(deeper.take('address') || deeper.take('addresses')))
                deeper.fail('expected "approved addresses <address> and <address>"', deeper.mark());
              judge.approvedAddressSet = names(deeper, 'an address');
            },
          ],
          [
            ['prompt', 'template'],
            (deeper) => {
              judge.promptTemplate = deeper.name('the prompt template');
            },
          ],
          [
            ['protocol'],
            (deeper) => {
              judge.protocol = deeper.name('the protocol');
            },
          ],
          [
            ['score', 'at'],
            (deeper) => {
              judge.scorePointer = field(deeper, 'the score');
            },
          ],
        ]);
      },
      'takes lines',
    ],
  ]);
}

/** The `keep for` block: one retention per line, each a duration. */
function retention(line: TextLine): JsonValue {
  const overrides: Record_ = {};
  if (line.children.length === 0)
    fail(line, 'keep for needs its retentions on the lines indented under it, such as  events 7 days');
  block(
    line,
    'keep for',
    RETENTION_LINES.map(([words, field]) => [
      words,
      (cursor: Cursor) => {
        overrides[field] = duration(cursor, `how long it keeps ${words.join(' ')}`);
      },
    ]),
  );
  return overrides;
}

/** Sets `value` at `path` in a mapping under construction, through objects this parse made, never over a value. */
function place(
  root: Record_,
  path: readonly string[],
  value: JsonValue,
  made: Set<object>,
  cursor: Cursor,
  at: number,
): void {
  let node = root;
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(node, key)) {
      const child: Record_ = {};
      setOwn<JsonValue>(node, key, child);
      made.add(child);
      node = child;
      continue;
    }
    const existing = node[key];
    if (typeof existing !== 'object' || existing === null || !made.has(existing))
      cursor.fail(`${path.join('.')} is kept inside a value that is already kept`, at);
    node = existing as Record_;
  }
  const last = path.at(-1) as string;
  if (Object.hasOwn(node, last)) cursor.fail(`${path.join('.')} is kept twice`, at);
  setOwn(node, last, value);
}

/** The `keep` line: the mapping, as fields, fields kept elsewhere (`as`), and fixed values (`name = JSON`). */
function keep(cursor: Cursor, line: TextLine): JsonValue {
  cursor.take('keep');
  noChildren(line, 'keep');
  const saved = cursor.save();
  if (cursor.take('nothing') && cursor.atEnd()) return {};
  cursor.restore(saved);
  const root: Record_ = {};
  const made = new Set<object>();
  do {
    const at = cursor.mark();
    const start = cursor.save();
    const named = cursor.segments('a kept name');
    if (named !== undefined && cursor.take('=')) {
      place(root, named, cursor.json('the fixed value'), made, cursor, at);
      continue;
    }
    cursor.restore(start);
    const pointer = field(cursor, 'a field to keep');
    let path = pointerTokens(pointer);
    if (cursor.take('as')) {
      const as = cursor.segments('where the field is kept');
      if (as === undefined) cursor.fail(`expected a name after as; found ${cursor.describeNext()}`, cursor.mark());
      path = as as readonly string[];
    }
    if (path.length === 0) cursor.fail('the whole event is kept under a name: "" as <name>', at);
    const reference: Record_ = { $path: pointer };
    if (cursor.take('if', 'missing')) reference.missing = cursor.name('what happens when the field is missing');
    place(root, path, reference, made, cursor, at);
  } while (cursor.comma());
  cursor.expectEnd('the kept fields');
  return root;
}
