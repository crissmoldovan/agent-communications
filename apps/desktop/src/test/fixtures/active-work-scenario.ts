/**
 * Made-up work for Active work and Overview (board `active-work.html`, `overview.html`): every state the boards draw —
 * a session working, a reply waiting for approval, waiting for a session, judging, failed, a workflow running; waiting
 * for you (open, nobody took it); and completed (replied, dismissed, delivered, a week ago) — as the event service,
 * core and the queue would answer, with times relative to `now`. Nobody's data: Acme Studio, Northwind, David Example,
 * Noor Hale, Priya Example, Jo Example; addresses at `.example`. The tests and the look harness both read it.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A sender's words, as core and the event service wrap them. */
const env = (field: string, text: string) =>
  `<untrusted-content boundary="aw5Tq2Xb" field="${field}">\n${text}\n</untrusted-content boundary="aw5Tq2Xb">`;

export const SCENARIO_ACCOUNTS = {
  gmail: { alias: 'acme/gmail', id: 'in_01EXAMPLEACME00000000000000', email: 'ana@acme.example' },
  slack: { alias: 'acme/slack', id: 'acc_01EXAMPLEACME000000000001', team: 'T0ACMEEXAMPLE', name: 'Acme' },
  resend: { alias: 'acme/resend', id: 'acc_01EXAMPLEACME000000000002' },
  whatsapp: { alias: 'acme/whatsapp', id: 'wa_01EXAMPLEACME000000000003' },
} as const;

/** The agent sessions: Claude Code in the site's folder, Codex in the billing tool's. */
export const SESSIONS = {
  claude: {
    key: '3f9a1c2e7b4d5a61',
    folder: '/example/home/work/acme-site',
    client: { name: 'claude-code', version: '2.1.0' },
  },
  codex: {
    key: '7c1d2e3f4a5b6c71',
    folder: '/example/home/work/billing-tool',
    client: { name: 'codex', version: '0.9.0' },
  },
} as const;

/** The work's ids: each event's, and each queue item's. */
export const WORK_IDS = {
  deploy: 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1',
  po: 'a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2',
  crew: 'a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3',
  deployDone: 'a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4',
  lead: 'a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5',
  quote: 'a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6',
  invoicePage: 'b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1',
  rider: 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2',
  sunday: 'b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3',
  siteVisit: 'b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4',
  contract: 'b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5',
  march: 'c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1',
  releaseNotes: 'c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2',
  lunch: 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3',
  receipt: 'c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4',
  stagePlot: 'c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5',
  newsletter: 'd1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1',
  items: {
    invoicePage: 'qi_01JBH7Z3K9AW00000000000001',
    rider: 'qi_01JBH7Z3K9AW00000000000002',
    sunday: 'qi_01JBH7Z3K9AW00000000000003',
    contract: 'qi_01JBH7Z3K9AW00000000000004',
    lunch: 'qi_01JBH7Z3K9AW00000000000005',
  },
} as const;

type Channel = 'gmail' | 'slack' | 'resend' | 'whatsapp';

interface Work {
  id: string;
  channel: Channel;
  ago: number;
  from: string;
  address?: string;
  text: string;
  /** A Gmail message's id, a Slack conversation and ts, Resend's email id. */
  source: Record<string, string>;
  decisions: Record<string, unknown>[];
  deliveries?: Record<string, unknown>[];
  queueItem?: Record<string, unknown> | null;
}

const SLACK_DM = 'D0ACMEDAVID1';
const SLACK_CREW = 'C0ACMECREW01';

function ts(now: number, ago: number): string {
  return `${Math.floor((now - ago) / 1000)}.000100`;
}

/** The scenario's work as `messages list` answers it, and the reads around it, all at `now`. */
export function activeWorkScenario(now: number) {
  const at = (ago: number) => now - ago;
  const iso = (ago: number) => new Date(now - ago).toISOString();
  const jev = (confidence: number, question: string) => ({
    kind: 'typesafe',
    id: 'jev',
    answer: 'yes',
    confidence,
    calibrated: true,
    question,
  });
  const matched = (ruleId: string, ruleVersion: number, ago: number, judge: unknown = null) => ({
    ruleId,
    ruleVersion,
    outcome: 'matched',
    judge,
    decidedAt: at(ago),
  });
  const delivered = (
    id: string,
    targetKind: string,
    targetId: string,
    ago: number,
    lane: string | null = null,
    state = 'delivered',
  ) => ({
    deliveryId: `dl_01EXAMPLEAW${id.padStart(14, '0')}`,
    targetKind,
    targetId,
    lane,
    state,
    deliveredAt: at(ago),
  });
  const work: Work[] = [
    {
      id: WORK_IDS.deploy,
      channel: 'slack',
      ago: 61 * MINUTE,
      from: 'David Example',
      text: 'Can you look at the deploy before 5? It fails on the second step.',
      source: { channelId: SLACK_DM, ts: ts(now, 61 * MINUTE) },
      decisions: [
        matched('david-on-slack', 2, 61 * MINUTE, jev(0.71, 'Does David need someone to act on this today?')),
      ],
      deliveries: [delivered('1', 'session', 'david-session', 60 * MINUTE, 'david')],
    },
    {
      id: WORK_IDS.po,
      channel: 'gmail',
      ago: 79 * MINUTE,
      from: 'David Example',
      address: 'david@acme.example',
      text: 'Which PO number goes on the October invoice?',
      source: { messageId: '19a0f0a1b2c3d401' },
      decisions: [matched('mail-asks', 3, 79 * MINUTE, jev(0.93, 'Does this message ask me to do something?'))],
      deliveries: [delivered('2', 'session', 'mail-session', 78 * MINUTE)],
    },
    {
      id: WORK_IDS.crew,
      channel: 'slack',
      ago: 2 * MINUTE,
      from: 'Noor Hale',
      text: 'Can you confirm the crew list for Friday?',
      source: { channelId: SLACK_CREW, ts: ts(now, 2 * MINUTE) },
      decisions: [matched('crew-questions', 1, 2 * MINUTE, jev(0.88, 'Is this a question for the crew lead?'))],
      deliveries: [delivered('3', 'session', 'crew-session', 2 * MINUTE, 'crew')],
    },
    {
      id: WORK_IDS.deployDone,
      channel: 'slack',
      ago: 30 * MINUTE,
      from: 'Noor Hale',
      text: 'Is the deploy done?',
      source: { channelId: SLACK_CREW, ts: ts(now, 30 * MINUTE) },
      decisions: [{ ruleId: 'deploys', ruleVersion: 1, outcome: 'hold', judge: null, decidedAt: at(30 * MINUTE) }],
    },
    {
      id: WORK_IDS.lead,
      channel: 'resend',
      ago: 100 * MINUTE,
      from: 'Website form',
      address: 'hello@northwind.example',
      text: 'New lead: Northwind wants a quote',
      source: { emailId: '4f3c2b1a-0000-4000-8000-00000000a5a5' },
      decisions: [matched('new-leads', 2, 100 * MINUTE)],
      deliveries: [delivered('5', 'webhook', 'leads-to-linear', 100 * MINUTE, null, 'dead-lettered')],
    },
    {
      id: WORK_IDS.quote,
      channel: 'gmail',
      ago: 110 * MINUTE,
      from: 'Alexandria Montgomery-Fitzgerald',
      address: 'alexandria@northwind.example',
      text: 'Revised quotation for the Q1 lighting rig hire',
      source: { messageId: '19a0f0a1b2c3d406' },
      decisions: [matched('quotes', 1, 110 * MINUTE)],
    },
    {
      id: WORK_IDS.invoicePage,
      channel: 'slack',
      ago: 64 * MINUTE,
      from: 'David Example',
      text: 'Is the invoice page live yet? The client wants to pay before Friday.',
      source: { channelId: SLACK_DM, ts: ts(now, 64 * MINUTE) },
      decisions: [
        matched('david-on-slack', 2, 64 * MINUTE, jev(0.81, 'Does David need someone to act on this today?')),
      ],
      deliveries: [delivered('7', 'queue', 'david-queue', 64 * MINUTE, 'david')],
      queueItem: { itemId: WORK_IDS.items.invoicePage, state: 'open', stateAt: null, lane: 'david', history: [] },
    },
    {
      id: WORK_IDS.rider,
      channel: 'slack',
      ago: 100 * MINUTE,
      from: 'Noor Hale',
      text: 'Can you look at the stage rider before Friday?',
      source: { channelId: SLACK_CREW, ts: ts(now, 100 * MINUTE) },
      decisions: [matched('asks-something', 1, 100 * MINUTE, jev(0.77, 'Does this message ask me to do something?'))],
      deliveries: [delivered('8', 'queue', 'asks-queue', 100 * MINUTE)],
      queueItem: { itemId: WORK_IDS.items.rider, state: 'open', stateAt: null, lane: null, history: [] },
    },
    {
      id: WORK_IDS.sunday,
      channel: 'whatsapp',
      ago: 20 * HOUR,
      from: 'Jo Example',
      text: 'Are you coming on Sunday?',
      source: { chatId: '447700900123@s.whatsapp.net', messageId: '3EB0EXAMPLEAW03' },
      decisions: [matched('family-chat', 1, 20 * HOUR)],
      deliveries: [delivered('9', 'queue', 'family-queue', 20 * HOUR)],
      queueItem: { itemId: WORK_IDS.items.sunday, state: 'open', stateAt: null, lane: null, history: [] },
    },
    {
      id: WORK_IDS.siteVisit,
      channel: 'gmail',
      ago: 150 * MINUTE,
      from: 'Priya Example',
      address: 'priya@northwind.example',
      text: 'Can we move the site visit to Thursday?',
      source: { messageId: '19a0f0a1b2c3d404' },
      decisions: [matched('invoices', 1, 150 * MINUTE, jev(0.88, 'Is this about an invoice or a visit?'))],
      deliveries: [delivered('10', 'session', 'billing-session', 150 * MINUTE, 'billing')],
    },
    {
      id: WORK_IDS.contract,
      channel: 'gmail',
      ago: 62 * MINUTE,
      from: 'David Example',
      address: 'david@acme.example',
      text: 'Could you resend the signed contract?',
      source: { messageId: '19a0f0a1b2c3d405' },
      decisions: [matched('mail-asks', 3, 62 * MINUTE, jev(0.9, 'Does this message ask me to do something?'))],
      deliveries: [delivered('11', 'queue', 'mail-queue', 62 * MINUTE)],
      queueItem: { itemId: WORK_IDS.items.contract, state: 'open', stateAt: null, lane: null, history: [] },
    },
    {
      id: WORK_IDS.march,
      channel: 'gmail',
      ago: 55 * MINUTE,
      from: 'David Example',
      address: 'david@acme.example',
      text: 'Can you send the March invoice?',
      source: { messageId: '19a0f0a1b2c3d4c1' },
      decisions: [matched('invoices', 1, 55 * MINUTE, jev(0.86, 'Is this about an invoice or a visit?'))],
      deliveries: [delivered('12', 'session', 'billing-session', 55 * MINUTE, 'billing')],
    },
    {
      id: WORK_IDS.releaseNotes,
      channel: 'slack',
      ago: 26 * HOUR,
      from: 'David Example',
      text: 'Could you approve the release notes?',
      source: { channelId: SLACK_DM, ts: ts(now, 26 * HOUR) },
      decisions: [matched('david-on-slack', 2, 26 * HOUR)],
      deliveries: [delivered('13', 'webhook', 'release-hook', 26 * HOUR)],
    },
    {
      id: WORK_IDS.lunch,
      channel: 'slack',
      ago: 5 * HOUR,
      from: 'Jo Example',
      text: 'Lunch on Friday?',
      source: { channelId: 'D0ACMEJO0001', ts: ts(now, 5 * HOUR) },
      decisions: [matched('mail-asks', 3, 5 * HOUR)],
      deliveries: [delivered('14', 'queue', 'mail-queue', 5 * HOUR)],
      queueItem: {
        itemId: WORK_IDS.items.lunch,
        state: 'dismissed',
        stateAt: at(4.5 * HOUR),
        lane: null,
        history: [{ at: at(4.5 * HOUR), kind: 'dismissed', actor: 'person', windowKey: null }],
      },
    },
    {
      id: WORK_IDS.receipt,
      channel: 'gmail',
      ago: 3 * HOUR,
      from: 'Receipts',
      address: 'receipts@northwind.example',
      text: 'Your receipt #1042',
      source: { messageId: '19a0f0a1b2c3d4c4' },
      decisions: [matched('receipts', 1, 3 * HOUR)],
      deliveries: [delivered('15', 'webhook', 'receipts-hook', 3 * HOUR)],
    },
    {
      id: WORK_IDS.stagePlot,
      channel: 'slack',
      ago: 4 * 24 * HOUR,
      from: 'Noor Hale',
      text: 'Can someone check the stage plot for Friday?',
      source: { channelId: SLACK_CREW, ts: ts(now, 4 * 24 * HOUR) },
      decisions: [matched('crew-questions', 1, 4 * 24 * HOUR)],
      deliveries: [delivered('16', 'webhook', 'crew-hook', 4 * 24 * HOUR)],
    },
    {
      id: WORK_IDS.newsletter,
      channel: 'gmail',
      ago: 40 * MINUTE,
      from: 'Newsletters',
      text: 'This week at Northwind',
      source: { messageId: '19a0f0a1b2c3d4d1' },
      decisions: [{ ruleId: 'mail-asks', ruleVersion: 3, outcome: 'no-match', judge: null }],
    },
  ];
  const accountOf = (channel: Channel) => SCENARIO_ACCOUNTS[channel];
  // The types of event each channel's messages arrive as.
  const TYPES: Readonly<Record<Channel, string>> = {
    gmail: 'gmail.message.received',
    slack: 'slack.message.posted',
    resend: 'resend.email.received',
    whatsapp: 'whatsapp.message.received',
  };
  const messages = work.map((each) => ({
    eventId: each.id,
    type: TYPES[each.channel],
    channel: each.channel,
    accountId: accountOf(each.channel).id,
    accountAlias: accountOf(each.channel).alias,
    occurredAt: at(each.ago),
    observedAt: at(each.ago) + 2000,
    source: { channel: each.channel, ...each.source },
    decisions: each.decisions,
    deliveries: each.deliveries ?? [],
    queueItem: each.queueItem ?? null,
    kept: {
      from: { name: env('from-name', each.from), address: each.address ?? null },
      subject: env('subject', each.text),
    },
  }));

  // Core's activity, by the message each line names: what the sessions did through Agent Comms.
  const line = (
    session: (typeof SESSIONS)[keyof typeof SESSIONS],
    operation: string,
    ago: number,
    more: Record<string, unknown> = {},
  ) => ({
    session,
    operation,
    at: iso(ago),
    outcome: 'ok',
    ...more,
  });
  const deployId = `${SLACK_DM}/${ts(now, 61 * MINUTE)}`;
  const stageId = `${SLACK_CREW}/${ts(now, 4 * 24 * HOUR)}`;
  const activityItems = {
    items: {
      [deployId]: [line(SESSIONS.claude, 'slack.read', 59 * MINUTE)],
      '19a0f0a1b2c3d401': [
        line(SESSIONS.codex, 'gmail.message.read', 77 * MINUTE),
        line(SESSIONS.codex, 'gmail.draft.reply', 73 * MINUTE, {
          replyTo: { messageId: '19a0f0a1b2c3d401', threadId: '19a0f0a1b2c3d401' },
          draftId: 'r-3000000000000000001',
        }),
        line(SESSIONS.codex, 'gmail.send.prepare', 72 * MINUTE, {
          replyTo: { messageId: '19a0f0a1b2c3d401', threadId: '19a0f0a1b2c3d401' },
          draftId: 'r-3000000000000000001',
        }),
      ],
      '19a0f0a1b2c3d4c1': [
        line(SESSIONS.claude, 'gmail.message.read', 54 * MINUTE),
        line(SESSIONS.claude, 'gmail.draft.reply', 52 * MINUTE, {
          replyTo: { messageId: '19a0f0a1b2c3d4c1', threadId: '19a0f0a1b2c3d4c1' },
          draftId: 'r-3000000000000000002',
        }),
        line(SESSIONS.claude, 'gmail.send.prepare', 51 * MINUTE, {
          replyTo: { messageId: '19a0f0a1b2c3d4c1', threadId: '19a0f0a1b2c3d4c1' },
          draftId: 'r-3000000000000000002',
        }),
      ],
      'r-3000000000000000002': [
        line(SESSIONS.claude, 'gmail.send.execute', 49 * MINUTE, { draftId: 'r-3000000000000000002' }),
      ],
      [stageId]: [
        line(SESSIONS.codex, 'slack.read', 4 * 24 * HOUR - 5 * MINUTE),
        line(SESSIONS.codex, 'slack.post', 4 * 24 * HOUR - 9 * MINUTE, { thread: stageId, channelId: SLACK_CREW }),
      ],
    },
  };

  // Who has each message: the deploy is Claude Code's now; the March invoice it finished.
  const take = (
    channel: Channel,
    id: string,
    state: string,
    session: (typeof SESSIONS)[keyof typeof SESSIONS],
    ago: number,
    done?: number,
  ) => ({
    key: `${channel}:${accountOf(channel).id}:${id}`,
    account: accountOf(channel).alias,
    v: 1,
    message: { channel, accountId: accountOf(channel).id, id, thread: null },
    state,
    holder: { key: session.key, grouped: true, folder: session.folder, client: session.client, sessionId: null },
    offer: null,
    takenAt: iso(ago),
    lastActAt: iso(done ?? ago),
    pins: [],
    history: [
      {
        at: iso(ago),
        kind: 'taken',
        by: 'window',
        windowKey: session.key,
        window: { folder: session.folder, client: session.client },
      },
      ...(done === undefined
        ? []
        : [
            {
              at: iso(done),
              kind: 'done',
              by: 'window',
              windowKey: session.key,
              window: { folder: session.folder, client: session.client },
            },
          ]),
    ],
    updatedAt: iso(done ?? ago),
    leaseUntil: null,
  });
  const takesList = {
    since: iso(30 * 24 * HOUR),
    takes: [
      take('slack', deployId, 'taken', SESSIONS.claude, 59 * MINUTE),
      take('gmail', '19a0f0a1b2c3d401', 'taken', SESSIONS.codex, 77 * MINUTE),
      take('gmail', '19a0f0a1b2c3d4c1', 'done', SESSIONS.claude, 54 * MINUTE, 48 * MINUTE),
    ],
  };
  // Gmail's messages must be taken within 15 minutes; Slack's need not be.
  const taking = {
    accounts: [
      {
        account: 'acme/gmail',
        channel: 'gmail',
        required: true,
        acknowledge: 'nothing',
        unclaimed: { afterMinutes: 15, notify: true },
        stored: true,
      },
      {
        account: 'acme/slack',
        channel: 'slack',
        required: false,
        acknowledge: 'eyes',
        unclaimed: { afterMinutes: 5, notify: false },
        stored: true,
      },
      {
        account: 'acme/resend',
        channel: 'resend',
        required: false,
        acknowledge: 'nothing',
        unclaimed: { afterMinutes: 15, notify: true },
        stored: false,
      },
    ],
    problems: [],
  };

  // The workflows' runs: the deploy's is under way, the lead's failed, the quote's waits for a step.
  const runs = {
    runs: [
      {
        runId: 'wfr_0123456789abcdefghjkmnpaw1',
        ruleId: 'david-on-slack',
        ruleVersion: 2,
        state: 'running',
        startedAt: at(60 * MINUTE),
        updatedAt: at(59 * MINUTE),
        endCode: null,
        eventId: WORK_IDS.deploy,
        parentRunId: null,
        depth: 0,
        shadow: false,
        waiting: null,
        summary: { project: 'acme-site', issue: 'ACME-142', session: 'found', turn: null },
      },
      {
        runId: 'wfr_0123456789abcdefghjkmnpaw5',
        ruleId: 'new-leads',
        ruleVersion: 2,
        state: 'failed',
        startedAt: at(100 * MINUTE),
        updatedAt: at(99 * MINUTE),
        endCode: 'LINEAR_KEY_REFUSED',
        eventId: WORK_IDS.lead,
        parentRunId: null,
        depth: 0,
        shadow: false,
        waiting: null,
        summary: { project: null, issue: null, session: null, turn: null },
      },
      {
        runId: 'wfr_0123456789abcdefghjkmnpaw6',
        ruleId: 'quotes',
        ruleVersion: 1,
        state: 'waiting',
        startedAt: at(110 * MINUTE),
        updatedAt: at(109 * MINUTE),
        endCode: null,
        eventId: WORK_IDS.quote,
        parentRunId: null,
        depth: 0,
        shadow: false,
        waiting: { stepId: 'wait', kind: 'time', since: at(109 * MINUTE), ahead: 0, needsYouInClaudeStream: false },
        summary: { project: 'acme-site', issue: null, session: null, turn: null },
      },
    ],
  };

  // The queue's open items, as `queue list` gives them.
  const item = (
    id: string,
    ago: number,
    rule: { id: string; version: number; name: string },
    channel: Channel,
    from: string,
    address: string | null,
    text: string,
    lane: string | null,
    judge: Record<string, unknown>,
    link: unknown = null,
  ) => ({
    id,
    state: 'open',
    stateAt: iso(ago),
    arrivedAt: iso(ago),
    expiresAt: iso(ago - 7 * 24 * HOUR),
    rule,
    lane,
    channel,
    account: { id: accountOf(channel).id, alias: accountOf(channel).alias },
    from: { name: env('from-name', from), address: address === null ? null : env('from-address', address) },
    subject: channel === 'gmail' ? env('subject', text) : null,
    text: env('text', text),
    link,
    judge,
  });
  const answered = (confidence: number, question: string) => ({
    state: 'answered',
    id: 'jev',
    kind: 'typesafe',
    model: 'jev-1',
    question,
    answer: 'yes',
    confidence,
  });
  const slackLink = (channel: string, ago: number) => ({
    kind: 'slack',
    url: `https://app.slack.com/client/${SCENARIO_ACCOUNTS.slack.team}/${channel}/thread/${channel}-${ts(now, ago)}`,
  });
  const open = {
    items: [
      item(
        WORK_IDS.items.contract,
        62 * MINUTE,
        { id: 'mail-asks', version: 3, name: 'Mail that asks something' },
        'gmail',
        'David Example',
        'david@acme.example',
        'Could you resend the signed contract?',
        null,
        answered(0.9, 'Does this message ask me to do something?'),
        { kind: 'gmail', url: 'https://mail.google.com/mail/?authuser=ana%40acme.example#all/19a0f0a1b2c3d405' },
      ),
      item(
        WORK_IDS.items.invoicePage,
        64 * MINUTE,
        { id: 'david-on-slack', version: 2, name: 'David on Slack' },
        'slack',
        'David Example',
        null,
        'Is the invoice page live yet? The client wants to pay before Friday.',
        'david',
        answered(0.81, 'Does David need someone to act on this today?'),
        slackLink(SLACK_DM, 64 * MINUTE),
      ),
      item(
        WORK_IDS.items.rider,
        100 * MINUTE,
        { id: 'asks-something', version: 1, name: 'Messages that ask something' },
        'slack',
        'Noor Hale',
        null,
        'Can you look at the stage rider before Friday?',
        null,
        answered(0.77, 'Does this message ask me to do something?'),
        slackLink(SLACK_CREW, 100 * MINUTE),
      ),
      item(
        WORK_IDS.items.sunday,
        20 * HOUR,
        { id: 'family-chat', version: 1, name: 'Family chat' },
        'whatsapp',
        'Jo Example',
        null,
        'Are you coming on Sunday?',
        null,
        { state: 'none' },
      ),
    ],
    more: false,
  };
  const counts = {
    open: open.items.length,
    done: 1,
    dismissed: 1,
    byRule: [
      { ruleId: 'mail-asks', name: 'Mail that asks something', open: 1 },
      { ruleId: 'david-on-slack', name: 'David on Slack', open: 1 },
      { ruleId: 'asks-something', name: 'Messages that ask something', open: 1 },
      { ruleId: 'family-chat', name: 'Family chat', open: 1 },
    ],
  };

  // A session's own log, as `activity show` gives it: newest first.
  const shown = (
    session: (typeof SESSIONS)[keyof typeof SESSIONS],
    lines: [string, string, number, Record<string, unknown>][],
  ) => ({
    session: {
      key: session.key,
      grouped: true,
      surfaces: ['mcp'],
      folder: session.folder,
      client: session.client,
      firstSeen: iso(3 * HOUR),
      lastSeen: iso(lines[0]?.[2] ?? HOUR),
      processes: 1,
      channels: ['gmail', 'slack'],
      accounts: ['acme/gmail', 'acme/slack'],
      counts: { kind: { read: 4, write: 2, told: 0, approval: 0 }, outcome: { ok: 6, refused: 0, failed: 0 } },
    },
    since: null,
    lines: lines.map(([channel, operation, ago, more]) => ({
      at: iso(ago),
      channel,
      account: { id: accountOf(channel as Channel).id, alias: accountOf(channel as Channel).alias },
      operation,
      kind: operation.includes('read') || operation.includes('search') ? 'read' : 'write',
      outcome: 'ok',
      session: {
        key: session.key,
        process: 'p1a2b3c4',
        pid: 4242,
        client: session.client,
        folder: session.folder,
        grouped: true,
        surface: 'mcp',
      },
      ms: 120,
      ...more,
    })),
    more: false,
  });
  const subject = (text: string) => ({
    items: [
      { id: 'x', subject: env('subject', text), from: { name: env('from-name', 'David Example'), address: null } },
    ],
  });
  const sessionLogs: Record<string, unknown> = {
    [SESSIONS.claude.key]: shown(SESSIONS.claude, [
      ['slack', 'slack.ack', 4 * MINUTE, {}],
      ['slack', 'slack.read', 12 * MINUTE, subject('Can you look at the deploy before 5?')],
      ['slack', 'slack.thread', 20 * MINUTE, {}],
      ['gmail', 'gmail.search', 31 * MINUTE, { query: 'deploy failed', count: 3 }],
      ['slack', 'slack.read', 59 * MINUTE, subject('Can you look at the deploy before 5?')],
      ['gmail', 'gmail.send.execute', 49 * MINUTE, { recipients: ['david@acme.example'] }],
      ['gmail', 'gmail.draft.reply', 52 * MINUTE, {}],
      ['gmail', 'gmail.message.read', 54 * MINUTE, subject('Can you send the March invoice?')],
      ['slack', 'slack.search', 70 * MINUTE, { query: 'release notes', count: 2 }],
    ]),
    [SESSIONS.codex.key]: shown(SESSIONS.codex, [
      ['gmail', 'gmail.send.prepare', 72 * MINUTE, { recipients: ['david@acme.example'] }],
      ['gmail', 'gmail.draft.reply', 73 * MINUTE, {}],
      ['gmail', 'gmail.search', 75 * MINUTE, { query: 'PO-7731', count: 2 }],
      ['gmail', 'gmail.message.read', 77 * MINUTE, subject('Which PO number goes on the October invoice?')],
    ]),
  };

  return {
    eventsMessagesList: { messages, next: null },
    activityItems,
    takesList,
    taking,
    eventsRunsList: runs,
    queueOpen: open,
    queueCounts: counts,
    sessionLogs,
  };
}

/** The accounts' lists, as each channel's `accounts` answers them. */
export const SCENARIO_ACCOUNT_LISTS = {
  gmail: [
    {
      alias: SCENARIO_ACCOUNTS.gmail.alias,
      id: SCENARIO_ACCOUNTS.gmail.id,
      email: SCENARIO_ACCOUNTS.gmail.email,
      tier: 'send',
      health: 'ok',
      sendPolicy: 'chat',
      sendPolicyInherited: true,
      changePolicy: 'chat',
      changePolicyInherited: true,
    },
  ],
  slack: [
    {
      alias: SCENARIO_ACCOUNTS.slack.alias,
      accountId: SCENARIO_ACCOUNTS.slack.id,
      workspaceId: SCENARIO_ACCOUNTS.slack.team,
      workspaceName: SCENARIO_ACCOUNTS.slack.name,
      userId: 'U0ACMEANA01',
      mode: 'send',
    },
  ],
  resend: { accounts: [{ name: SCENARIO_ACCOUNTS.resend.alias, id: SCENARIO_ACCOUNTS.resend.id, mode: 'read' }] },
} as const;

/** One workspace, Acme Studio, holding the accounts; made by hand, with nothing chosen for its jobs yet. */
export const SCENARIO_TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: SCENARIO_ACCOUNTS.gmail.alias, id: SCENARIO_ACCOUNTS.gmail.id, platform: 'gmail' },
      { name: SCENARIO_ACCOUNTS.slack.alias, id: SCENARIO_ACCOUNTS.slack.id, platform: 'slack' },
      { name: SCENARIO_ACCOUNTS.resend.alias, id: SCENARIO_ACCOUNTS.resend.id, platform: 'resend' },
      { name: SCENARIO_ACCOUNTS.whatsapp.alias, id: SCENARIO_ACCOUNTS.whatsapp.id, platform: 'whatsapp' },
    ],
    jobs: {},
  },
];

/** What `tenant adopt` answers when nothing waits to be adopted. */
export const NOTHING_TO_ADOPT = { dryRun: true, records: [], stamps: [], disagreements: [], next: null };
