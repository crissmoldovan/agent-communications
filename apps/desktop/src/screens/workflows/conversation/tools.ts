/**
 * A look-up in plain words (0.37 round 4, design 2026-10-30 §2, §3.2): each tool Describe it may call, by its name, as
 * the conversation says it — what it did ("Searched"), what it is doing ("Searching"), and what it was about, built
 * from its input: the account, the query, the channel, the workflow. "Searched rgc/slack for "deploy" from @david".
 * The tool's id is shown too, small, in the look-up's request; a tool this table does not know is "Used <its id>".
 *
 * Its result is said the same way, from the summary the CLI derived (`ToolSummaryV1`): a count of what it found and
 * the newest date among them — "14 messages · newest yesterday". What the tool returned is never in these words: it is
 * shown, when the line is opened, as outside text (`Transcript.tsx`).
 *
 * Every value here comes from the model's input to the tool, so each is cut short and shown as text, never as markup.
 * Pure: the table and its words, with the time "now" passed in.
 */
import type { ToolSummaryNoun, ToolSummaryV1 } from '../../../workflows/conversation-types.ts';

/** A tool's id as the conversation names it: its MCP name without the server's prefix (`mcp__agentcomms__slack_read`). */
export function toolId(name: string): string {
  return name.split('__').at(-1) ?? name;
}

type Input = Readonly<Record<string, unknown>>;

/** What a look-up says of itself: its verb, done and under way, and what it was about (empty when nothing). */
export interface LookupWords {
  readonly done: string;
  readonly active: string;
  readonly target: string;
}

/** The most of one input value a line shows. */
const VALUE_MAX = 60;

function cut(text: string, max: number = VALUE_MAX): string {
  const chars = [...text.replace(/\s+/gu, ' ').trim()];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
}

/** An input field as text: a string, a number, or a list of strings; anything else is not said. */
function field(input: Input, key: string): string | null {
  const value = input[key];
  if (typeof value === 'string' && value.trim() !== '') return cut(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const words = value.filter((each): each is string => typeof each === 'string' && each.trim() !== '');
    return words.length === 0 ? null : cut(words.join(', '));
  }
  return null;
}

/**
 * A search query in words: the search syntax's `from:`, `to:`, `in:`, `label:` and `subject:` as words of their own,
 * and the rest in quotes — `deploy from:@david in:#deploys` → `"deploy" from @david in #deploys`.
 */
export function queryWords(query: string): string {
  const said: string[] = [];
  const free: string[] = [];
  for (const word of query.trim().split(/\s+/u)) {
    const match = /^(from|to|in|label|subject):(.+)$/iu.exec(word);
    if (match === null) {
      if (word !== '') free.push(word);
      continue;
    }
    const [, operator = '', value = ''] = match;
    said.push(`${operator.toLowerCase() === 'label' ? 'labelled' : operator.toLowerCase()} ${value}`);
  }
  return cut([...(free.length === 0 ? [] : [`"${free.join(' ')}"`]), ...said].join(' '), 80);
}

/** The account a tool was asked about: a Slack workspace, a mailbox, or the mailboxes, by alias. */
function account(input: Input): string | null {
  return field(input, 'workspace') ?? field(input, 'inbox') ?? field(input, 'inboxes');
}

const joined = (...parts: (string | null)[]) => parts.filter((part) => part !== null && part !== '').join(' ');

/** Each allowed tool's words (spec §3.2), by its id. */
const TABLE: Readonly<Record<string, (input: Input) => LookupWords>> = {
  slack_workspaces_list: () => ({ done: 'Listed', active: 'Listing', target: 'your Slack workspaces' }),
  slack_workspace_show: (input) => ({
    done: 'Looked at',
    active: 'Looking at',
    target: account(input) ?? 'your Slack workspace',
  }),
  slack_channels: (input) => ({
    done: 'Listed the channels in',
    active: 'Listing the channels in',
    target: account(input) ?? 'Slack',
  }),
  slack_people: (input) => ({
    done: 'Listed the people in',
    active: 'Listing the people in',
    target: account(input) ?? 'Slack',
  }),
  slack_search: (input) => {
    const query = field(input, 'query');
    return {
      done: 'Searched',
      active: 'Searching',
      target: joined(account(input) ?? 'Slack', query === null ? null : `for ${queryWords(query)}`),
    };
  },
  slack_read: (input) => ({
    done: 'Read messages in',
    active: 'Reading messages in',
    target: joined(field(input, 'channel') ?? 'a channel', account(input) === null ? null : `in ${account(input)}`),
  }),
  slack_thread: (input) => ({
    done: 'Read a thread in',
    active: 'Reading a thread in',
    target: joined(field(input, 'channel') ?? 'a channel', account(input) === null ? null : `in ${account(input)}`),
  }),
  gmail_inboxes_list: () => ({ done: 'Listed', active: 'Listing', target: 'your Gmail inboxes' }),
  gmail_inbox_show: (input) => ({ done: 'Looked at', active: 'Looking at', target: account(input) ?? 'your inbox' }),
  gmail_labels_list: (input) => ({
    done: 'Listed the labels in',
    active: 'Listing the labels in',
    target: account(input) ?? 'Gmail',
  }),
  gmail_contacts_search: (input) => {
    const query = field(input, 'query');
    return {
      done: 'Looked up',
      active: 'Looking up',
      target: joined(query === null ? 'a contact' : `"${query}"`, `in ${account(input) ?? 'your contacts'}`),
    };
  },
  gmail_search: (input) => {
    const query = field(input, 'query');
    return {
      done: 'Searched',
      active: 'Searching',
      target: joined(account(input) ?? 'Gmail', query === null ? null : `for ${queryWords(query)}`),
    };
  },
  gmail_message_get: (input) => ({
    done: 'Read a message in',
    active: 'Reading a message in',
    target: account(input) ?? 'Gmail',
  }),
  gmail_thread_get: (input) => ({
    done: 'Read a conversation in',
    active: 'Reading a conversation in',
    target: account(input) ?? 'Gmail',
  }),
  events_catalogue_list: () => ({ done: 'Listed', active: 'Listing', target: 'the events a workflow can start from' }),
  events_catalogue_show: (input) => ({
    done: 'Looked at the event',
    active: 'Looking at the event',
    target: field(input, 'type') ?? field(input, 'eventType') ?? '',
  }),
  events_sources_list: () => ({ done: 'Listed', active: 'Listing', target: 'what the event service watches' }),
  events_source_show: (input) => ({
    done: 'Looked at what it watches in',
    active: 'Looking at what it watches in',
    target: field(input, 'source') ?? account(input) ?? field(input, 'account') ?? 'an account',
  }),
  events_rules_list: () => ({ done: 'Listed', active: 'Listing', target: 'your workflows' }),
  events_rule_show: (input) => ({
    done: 'Read the workflow',
    active: 'Reading the workflow',
    target: field(input, 'ruleId') ?? '',
  }),
  events_targets_list: () => ({ done: 'Listed', active: 'Listing', target: 'where workflows hand things to' }),
  events_judges_list: () => ({ done: 'Listed', active: 'Listing', target: 'your judges' }),
  events_judge_show: (input) => ({
    done: 'Read the judge',
    active: 'Reading the judge',
    target: field(input, 'judgeId') ?? '',
  }),
  events_judge_kinds_list: () => ({ done: 'Listed', active: 'Listing', target: 'the kinds of judge' }),
  events_workflow_events_list: () => ({ done: 'Listed', active: 'Listing', target: 'the step events' }),
  events_workflow_events_show: (input) => ({
    done: 'Looked at the step event',
    active: 'Looking at the step event',
    target: field(input, 'name') ?? field(input, 'event') ?? '',
  }),
  events_rule_check: () => ({ done: 'Checked', active: 'Checking', target: 'the draft' }),
  events_rule_test: () => ({ done: 'Tried', active: 'Trying', target: 'the draft' }),
  events_rule_simplify: () => ({ done: 'Looked for', active: 'Looking for', target: 'a simpler version' }),
  comms_channels_available: () => ({ done: 'Listed', active: 'Listing', target: 'the channels on this Mac' }),
  comms_orgs_list: () => ({ done: 'Listed', active: 'Listing', target: 'your organisations' }),
};

/** The ids of the tools the table knows: the allow-list of spec §3.2. */
export const KNOWN_TOOLS: readonly string[] = Object.keys(TABLE);

/** A look-up's words, by its tool's name and input. */
export function lookupWords(name: string, input: Input): LookupWords {
  const id = toolId(name);
  const words = Object.hasOwn(TABLE, id) ? TABLE[id] : undefined;
  return words === undefined ? { done: 'Used', active: 'Using', target: cut(id) } : words(input);
}

/** A look-up as one line: "Searched rgc/slack for "deploy"". */
export function lookupTitle(name: string, input: Input, live = false): string {
  const words = lookupWords(name, input);
  return joined(live ? words.active : words.done, words.target);
}

/** The account a look-up was about, by alias, or null. */
export function lookupAccount(input: Input): string | null {
  return lookupAccounts(input)[0] ?? null;
}

/** Every account a look-up was about: its workspace, its mailbox, or its mailboxes, by alias. */
export function lookupAccounts(input: Input): string[] {
  const given = [input.workspace, input.inbox, ...(Array.isArray(input.inboxes) ? input.inboxes : [input.inboxes])];
  return [
    ...new Set(given.flatMap((value) => (typeof value === 'string' && value.trim() !== '' ? [value.trim()] : []))),
  ];
}

/** Each counted thing, one and many. */
const NOUNS: Readonly<Record<ToolSummaryNoun, readonly [string, string]>> = {
  messages: ['message', 'messages'],
  threads: ['thread', 'threads'],
  people: ['person', 'people'],
  channels: ['channel', 'channels'],
  workspaces: ['workspace', 'workspaces'],
  inboxes: ['inbox', 'inboxes'],
  labels: ['label', 'labels'],
  events: ['event', 'events'],
  sources: ['source', 'sources'],
  workflows: ['workflow', 'workflows'],
  versions: ['version', 'versions'],
  targets: ['target', 'targets'],
  judges: ['judge', 'judges'],
  kinds: ['kind', 'kinds'],
  schemas: ['schema', 'schemas'],
  problems: ['problem', 'problems'],
  steps: ['step', 'steps'],
  proposals: ['proposal', 'proposals'],
  organisations: ['organisation', 'organisations'],
};

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

/** A date as how long ago it was: today, yesterday, 3 days ago, or the date; null for one that does not read. */
export function whenWords(iso: string, now: number): string | null {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const startOf = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((startOf(now) - startOf(at)) / DAY_MS);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return DATE.format(at);
}

/**
 * A look-up's result in words, from its summary: "14 messages · newest yesterday", "Nothing found", "No problems",
 * "More not shown" when the tool said more remain; a refusal "It couldn’t look this up"; any other result "Done".
 */
export function summaryWords(summary: ToolSummaryV1, now: number): string {
  if (summary.kind === 'error') return 'It couldn’t look this up';
  if (summary.kind !== 'counted') return 'Done';
  const counts = (Object.entries(summary.counts) as [ToolSummaryNoun, number | undefined][]).flatMap(([what, count]) =>
    count === undefined ? [] : [[what, count] as const],
  );
  if (counts.length === 0) return 'Done';
  if (counts.every(([what, count]) => count === 0 && what !== 'problems')) return 'Nothing found';
  const said = counts
    .filter(([what, count]) => count > 0 || what === 'problems')
    .map(([what, count]) =>
      what === 'problems' && count === 0 ? 'no problems' : `${count} ${count === 1 ? NOUNS[what][0] : NOUNS[what][1]}`,
    );
  const newest = summary.newest === null ? null : whenWords(summary.newest, now);
  if (newest !== null) said.push(`newest ${newest}`);
  if (summary.complete === false) said.push('more not shown');
  const sentence = said.join(' · ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}
