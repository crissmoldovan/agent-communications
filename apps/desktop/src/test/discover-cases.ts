/**
 * Discover's examples for tests (hand-over design 2026-11-22 §6, §7): a made-up draft of a Slack workflow for Mira
 * Okafor's bugs in #support, the finding's messages, the seed, and a fake event service whose Slack and Gmail reads
 * answer from made-up words. Every person, message and id here is made up; nothing reaches Slack or Gmail.
 */
import type { Call, CliResult } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import type { CaseResultV1, WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import type { DiscoverExampleV1, DiscoverSeedV1 } from '../workflows/discover-writeup-types.ts';
import { type CasesService, casesService, ran, step } from './cases-bridge.ts';
import type { Fixture } from './fake-bridge.ts';
import { OWNER, REMINDERS } from './workflow-bridge.ts';

/** What Discover kept of each message: never a case's text. */
export const SENTINEL = 'DISCOVERS-OWN-COPY';

const LIMITS = (REMINDERS.flow as { limits: unknown }).limits;

/** The draft Describe it made: a bug from #support is judged, then an issue and a reply, or a screenshot asked for. */
export const BUGS: JsonObject = {
  ...(REMINDERS as JsonObject),
  ruleId: 'mira-bugs',
  source: {
    channel: 'slack',
    accountIds: ['acc_slack_acme'],
    options: { channel: 'slack', conversations: ['C0SUPPORT'] },
  },
  flow: {
    flowVersion: 1,
    start: 'bug',
    steps: {
      bug: {
        kind: 'judge',
        ask: { ...(OWNER.agentic as JsonObject), question: 'Is it a bug?', threshold: 0.6 },
        next: { yes: 'shot' },
      },
      shot: { kind: 'condition', when: { path: '/files', op: 'exists' }, next: { yes: 'issue', no: 'ask' } },
      issue: { kind: 'notify', text: 'Make an issue in WEB', next: { sent: 'reply' } },
      reply: { kind: 'notify', text: 'Reply with its number', next: {} },
      ask: { kind: 'notify', text: 'Ask for a screenshot', next: {} },
    },
    limits: LIMITS,
  } as JsonObject,
};

/** The empty workflow Describe it starts from: an event type already, and no step. */
export const EMPTY: JsonObject = {
  ...BUGS,
  flow: { flowVersion: 1, start: '', steps: {}, limits: LIMITS } as JsonObject,
};

/** The same draft as a Gmail one. */
export const MAIL: JsonObject = {
  ...BUGS,
  source: { channel: 'gmail', accountIds: ['acc_gmail_acme'], options: { channel: 'gmail' } },
  event: { type: 'gmail.message.received', version: 1 },
};

/** A made-up Slack message's ts, `at` minutes past 10:00 on 20 Oct 2026. */
export const ts = (at: number) => `${1792486000 + at * 60}.000100`;
export const iso = (stamp: string) => new Date(Number(stamp.split('.')[0]) * 1000).toISOString();

/** One of the finding's Slack messages in #support, from Mira by default. */
export function slackExample(at: number, fields: Partial<DiscoverExampleV1> = {}): DiscoverExampleV1 {
  return {
    id: `i${at}`,
    channel: 'slack',
    account: 'acc_slack_acme',
    accountName: 'acme/slack',
    sourceId: `C0SUPPORT/${ts(at)}`,
    at: iso(ts(at)),
    who: 'Mira Okafor',
    userId: 'U0MIRA001',
    channelId: 'C0SUPPORT',
    where: '#support',
    preview: `${SENTINEL} ${at}`,
    files: [],
    acted: true,
    did: null,
    ...fields,
  };
}

export function mailExample(id: string, fields: Partial<DiscoverExampleV1> = {}): DiscoverExampleV1 {
  return {
    id: `i-${id}`,
    channel: 'gmail',
    account: 'acc_gmail_acme',
    accountName: 'acme/gmail',
    sourceId: id,
    at: '2026-10-20T09:00:00.000Z',
    who: 'Mira Okafor',
    userId: null,
    channelId: null,
    where: 'The login page is blank',
    preview: `${SENTINEL} ${id}`,
    files: ['ipad.png'],
    acted: true,
    did: null,
    ...fields,
  };
}

export function seedOf(examples: readonly DiscoverExampleV1[]): DiscoverSeedV1 {
  return {
    title: 'Mira reports a bug in #support',
    words: 'When Mira reports a bug in #support, make a Linear issue in WEB.',
    place: '#support',
    by: 'Claude',
    count: examples.length,
    span: 30,
    last: examples[0]?.at ?? null,
    request: null,
    writeup: null,
    writeupFailed: null,
    examples,
    acts: [],
  };
}

/** What Slack's `thread` gives for a message: its row as the parent, with Slack's own section after the words. */
export function slackRow(stamp: string, words: string, name = 'Mira Okafor') {
  return {
    channelId: 'C0SUPPORT',
    parent: {
      message: {
        ts: stamp,
        threadTs: stamp,
        attribution: { app: false },
        enveloped: `<untrusted-content boundary="sl01" field="text" workspace="acme/slack">\n${words}\n\n--- Attached: screenshot.png\nimage/png, 120 KB\n</untrusted-content boundary="sl01">`,
        truncated: false,
      },
      author: { id: 'U0MIRA001', displayName: { text: name, truncated: false, tokensNeutralised: 0 } },
    },
    replies: [],
    complete: true,
  };
}

/** What Gmail's `read` gives for a message. */
export function gmailRow(id: string, words: string) {
  return {
    inbox: 'acme/gmail',
    messageId: id,
    threadId: id,
    date: '2026-10-20T09:00:00.000Z',
    from: { name: 'Mira Okafor', address: 'mira@acme.example' },
    replyTo: [],
    to: [],
    cc: [],
    subject: 'The login page is blank',
    labels: ['INBOX'],
    unread: false,
    attachments: [],
    body: {
      enveloped: `<untrusted-content boundary="gm01" field="body" inbox="acme/gmail" id="${id}">\nSubject: The login page is blank\n\n${words}\n</untrusted-content boundary="gm01">`,
      source: 'plain',
      truncated: false,
      totalChars: 80,
      quotedLinesOmitted: 0,
    },
  };
}

/**
 * How the draft runs a message, as the fake event service answers: a bug with a screenshot ends at the reply, one
 * without at Ask for a screenshot, Sam's isn't started, and one whose judge is answered no ends there.
 */
export function runOnBugs(input: WorkflowCaseInputV1): CaseResultV1 {
  const { text } = input.message;
  if (text.includes('Posting for Mira')) return ran(input.name, [], { passed: false });
  if (input.answers.bug === 'no') return ran(input.name, [step('bug', 'judge', 'no')]);
  const bug = step('bug', 'judge', 'yes');
  if (text.includes('no screenshot'))
    return ran(input.name, [bug, step('shot', 'condition', 'no'), step('ask', 'notify', 'sent')]);
  return ran(input.name, [
    bug,
    step('shot', 'condition', 'yes'),
    step('issue', 'notify', 'sent'),
    step('reply', 'notify', 'sent'),
  ]);
}

export const WORDS: Record<string, string> = {
  [ts(1)]: 'The checkout button does nothing on Safari, screenshot attached',
  [ts(2)]: 'Prices show twice on the cart page, screenshot attached',
  [ts(3)]: 'Search returns nothing for product codes, no screenshot',
  [ts(4)]: 'Same as the login one, iPad again',
  [ts(5)]: 'Posting for Mira: the cart total is off by the shipping',
};

/** The fake event service, with Slack's and Gmail's reads answered from `words`, and any read refused by `refuse`. */
export function bugsService(
  options: {
    words?: Record<string, string>;
    refuse?: (call: Call) => CliResult | null;
    run?: (input: WorkflowCaseInputV1) => CaseResultV1;
    cases?: Parameters<typeof casesService>[0];
    /** Other answers: the kept findings' calls, say. */
    fixtures?: Partial<Record<Call['kind'], Fixture>>;
    /** The workflows the event service holds, beside the rule editor's. */
    workflows?: readonly Record<string, unknown>[];
  } = {},
): CasesService & { asked: Call[] } {
  const words = options.words ?? WORDS;
  const service = casesService(options.cases ?? [], {
    run: options.run ?? runOnBugs,
    ...(options.workflows === undefined ? {} : { workflows: options.workflows }),
    fixtures: {
      ...options.fixtures,
      slackThread: (call: Call) => {
        const stamp = (call as Extract<Call, { kind: 'slackThread' }>).message.split('/')[1] ?? '';
        return slackRow(stamp, words[stamp] ?? 'Hello', stamp === ts(5) ? 'Sam Lee' : 'Mira Okafor');
      },
      gmailRead: (call: Call) => {
        const id = (call as Extract<Call, { kind: 'gmailRead' }>).message;
        return gmailRow(id, words[id] ?? 'The login page is blank on the iPad.');
      },
    },
  });
  // Every call the app made, refused or not.
  const asked: Call[] = [];
  const plain = service.bridge.cli.bind(service.bridge);
  service.bridge.cli = async (call) => {
    asked.push(call);
    return options.refuse?.(call) ?? plain(call);
  };
  return { ...service, asked };
}
