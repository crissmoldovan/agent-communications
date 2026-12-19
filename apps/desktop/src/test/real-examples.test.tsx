/*
 * Find real examples (0.37 round 3, plan UB2, spec §3.1–§3.4, board 6): the Test panel looks through the trigger's
 * accounts with the channel's own read-only search first — a query the app builds from the trigger and the person's
 * words — then, as a small extra, what the event service saw itself; it says what it looked through in plain words,
 * then shows the candidates one at a time, the ones that might start it first, as outside text. Yes runs one on the
 * draft and asks whether the end is right; No keeps a case that shouldn't start; Skip passes it by. Describe it is
 * offered only the examples the person said yes to, and reads them only after their yes to the offer. The search
 * results are hand-written to the shapes of the channels' own search operations; nothing is searched, sent or asked.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Call } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { CONVERSATION_COPY } from '../screens/workflows/conversation/copy.ts';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import { EXAMPLES_COPY, TEST_COPY } from '../screens/workflows/test/copy.ts';
import { gmailHits, searchQuery, slackHits } from '../screens/workflows/test/search-hits.ts';
import type { ExampleHitV1, ExamplesRequestV1 } from '../workflows/conversation-types.ts';
import { casesService, ran, step } from './cases-bridge.ts';
import { holdStreams } from './describe-stream.ts';
import { failed, ok } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, OWNER, openDesigner, polyfillCanvas, REMINDERS } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
beforeEach(forgetConversations);

const SLACK_ACCOUNT = 'acc_01EXAMPLE000000000000001';
const GMAIL_ACCOUNT = 'in_01EXAMPLE0000000000000000';
const TELL = "Tell you 'Time to look at it again'";
const WAIT = 'Wait 1 hour, up to 1 hour';

/** reminders, on example/slack's #reports (C0123). */
const SLACK_DOC: Record<string, unknown> = {
  ...REMINDERS,
  source: { channel: 'slack', accountIds: [SLACK_ACCOUNT], options: { channel: 'slack', conversations: ['C0123'] } },
};

/** invoices-in, on example/gmail: from example.com, with an attachment. */
const GMAIL_DOC: Record<string, unknown> = {
  ...REMINDERS,
  ruleId: 'invoices-in',
  source: { channel: 'gmail', accountIds: [GMAIL_ACCOUNT], options: { channel: 'gmail', labels: ['INBOX'] } },
  event: { type: 'gmail.message.received', version: 1 },
  condition: {
    all: [
      { path: '/from/address', op: 'domainIs', value: 'example.com', includeSubdomains: true },
      { path: '/hasAttachments', op: 'equals', value: true, caseSensitive: false },
    ],
  },
};

/** One hit of Slack's `search --json` (`SearchHit`): its body inside the message's envelope, as the CLI gives it. */
function slackHit(ts: string, author: string, channel: string, body: string) {
  return {
    message: {
      ts,
      userId: 'U0EXAMPLE',
      attribution: { userId: 'U0EXAMPLE', app: false, external: false },
      enveloped: `<untrusted-content boundary="b${ts.replace('.', '')}" field="message" id="${ts}" inbox="example/slack">\n${body}\n\n--- attached by the author ---\nchart\n</untrusted-content boundary="b${ts.replace('.', '')}">`,
      truncated: false,
      tokensNeutralised: 0,
      mismatch: false,
      unrenderable: false,
      references: [],
      fallbackReferences: [],
      links: [],
      unfurls: [],
      attachments: [],
      files: [{ id: 'F0EXAMPLE', name: { text: 'report.pdf', truncated: false, tokensNeutralised: 0 } }],
    },
    author: {
      id: 'U0EXAMPLE',
      displayName: { text: author, truncated: false, tokensNeutralised: 0 },
      isBot: false,
      deleted: false,
      isStranger: false,
    },
    channelId: 'C0123',
    channelName: channel,
    permalink: 'https://example.slack.com/archives/C0123/p1',
    taken: null,
  };
}

const SLACK_SEARCH = {
  query: 'in:<#C0123>',
  hits: [
    slackHit('1792486000.000100', 'Sam', 'reports', 'Lunch on <b>Friday</b>?'),
    slackHit('1792496000.000200', 'Sam', 'reports', 'Please send the report <img src=x onerror=alert(1)>'),
  ],
  total: 2,
  complete: true,
};

/** `workflow examples`, as the event service classifies: a message about a report might start it; the rest are close. */
function examples(record: readonly ExampleHitV1[] = []) {
  return (call: Call) => {
    const { request } = call as Extract<Call, { kind: 'eventsWorkflowExamples' }>;
    const hits = (request as ExamplesRequestV1).hits ?? record;
    return {
      candidates: hits.map((hit) => ({ ...hit, kind: hit.message.text.includes('report') ? 'might-start' : 'close' })),
      looked:
        request.hits === null
          ? 'the messages the event service saw for example/slack in the last 90 days'
          : 'the search',
    };
  };
}

const RECORDED: ExampleHitV1 = {
  message: {
    type: 'slack.message.posted',
    from: 'Ash',
    where: null,
    subject: null,
    text: 'An older note',
    attachments: [],
    account: SLACK_ACCOUNT,
  },
  source: {
    kind: 'real',
    channel: 'slack',
    account: SLACK_ACCOUNT,
    sourceId: 'D0EXAMPLE/1760000000.000100',
    at: '2026-10-09T08:00:00.000Z',
  },
};

function service(fixtures: Partial<Record<Call['kind'], unknown>> = {}) {
  return casesService([], {
    workflows: [OWNER, SLACK_DOC],
    run: (input) => ran(input.name, [step('wait', 'wait', 'elapsed'), step('tell', 'notify', 'sent')]),
    fixtures: { slackSearch: SLACK_SEARCH, eventsWorkflowExamples: examples([RECORDED]), ...fixtures },
  });
}

const toolbar = (editor: HTMLElement) => within(editor).getByRole('toolbar', { name: 'The workflow’s tools' });

async function openExamples(editor: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(toolbar(editor)).getByRole('button', { name: TEST_COPY.test }));
  const panel = await within(editor).findByRole('region', { name: TEST_COPY.title });
  fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.findReal }));
  return within(editor).findByRole('region', { name: EXAMPLES_COPY.title });
}

const card = (panel: HTMLElement) => within(panel).findByRole('region', { name: EXAMPLES_COPY.card });

/** Sends `text` from the conversation's composer. */
function say(talk: HTMLElement, text: string): void {
  fireEvent.change(within(talk).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
    target: { value: text },
  });
  fireEvent.click(within(talk).getByRole('button', { name: CONVERSATION_COPY.send }));
}

/** Chooses `option` in the select named `name` inside `where`, as a pointer does. */
async function choose(where: HTMLElement, name: string, option: string): Promise<void> {
  fireEvent.click(within(where).getByRole('combobox', { name }));
  const item = await screen.findByRole('option', { name: option });
  fireEvent.pointerMove(item);
  fireEvent.mouseMove(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
}

describe('the query and the hits', () => {
  it('a query is built from the trigger and the person’s words, never a model’s', () => {
    const now = Date.parse('2026-10-29T12:00:00.000Z');
    expect(searchQuery(GMAIL_DOC as JsonObject, 'invoice\nnumber', now)).toBe(
      'newer_than:90d from:example.com has:attachment invoice number',
    );
    expect(searchQuery(SLACK_DOC as JsonObject, '', now)).toBe('after:2026-07-30 in:<#C0123>');
    expect([...searchQuery(SLACK_DOC as JsonObject, 'x'.repeat(900), now)].length).toBeLessThanOrEqual(500);
  });

  it('Gmail’s rows and Slack’s hits become messages of the trigger’s type, from its account', () => {
    const gmail = gmailHits(
      {
        rows: [
          {
            inbox: 'example/gmail',
            threadId: 't-1',
            messageId: 'm-1',
            date: '2026-10-20T09:00:00.000Z',
            from: { name: 'Sam', address: 'sam@example.com' },
            toCount: 1,
            subject: 'Invoice 42',
            snippet: 'Please find attached',
            labels: ['INBOX'],
            attachmentCount: 2,
            unread: true,
            webLink: 'https://mail.google.com/mail/u/0/#all/m-1',
          },
        ],
      },
      GMAIL_ACCOUNT,
      'gmail.message.received',
    );
    expect(gmail).toEqual([
      {
        message: {
          type: 'gmail.message.received',
          from: 'Sam <sam@example.com>',
          where: null,
          subject: 'Invoice 42',
          text: 'Please find attached',
          attachments: ['attachment 1', 'attachment 2'],
          account: GMAIL_ACCOUNT,
        },
        source: {
          kind: 'real',
          channel: 'gmail',
          account: GMAIL_ACCOUNT,
          sourceId: 'm-1',
          at: '2026-10-20T09:00:00.000Z',
        },
      },
    ]);
    const [slack] = slackHits(SLACK_SEARCH, SLACK_ACCOUNT, 'slack.message.posted');
    // The author's words, unwrapped from the envelope; what Slack attached after them is not the message.
    expect(slack?.message).toEqual({
      type: 'slack.message.posted',
      from: 'Sam',
      where: 'reports',
      subject: null,
      text: 'Lunch on <b>Friday</b>?',
      attachments: ['report.pdf'],
      account: SLACK_ACCOUNT,
    });
    expect(slack?.source).toEqual({
      kind: 'real',
      channel: 'slack',
      account: SLACK_ACCOUNT,
      sourceId: 'C0123/1792486000.000100',
      at: '2026-10-20T08:46:40.000Z',
    });
  });
});

describe('Find real examples', () => {
  it(
    'it searches the trigger’s accounts first, says what it looked through, and shows one at a time',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openExamples(editor);
      expect(panel.textContent).toContain(EXAMPLES_COPY.where('example/slack', 90));
      expect(panel.querySelector('[data-slot="examples-stay"]')?.textContent).toBe(
        'These messages stay on this Mac. Your Claude reads only the ones you say yes to, when you let it.',
      );
      const looked = await within(panel).findByRole('region', { name: EXAMPLES_COPY.looked });
      expect([...looked.querySelectorAll('li')].map((line) => line.textContent)).toEqual([
        'Searched example/slack, the last 90 days: 2 messages found',
        'Looked at what the event service saw itself: 1 more message.',
      ]);
      // Slack's own search, read-only, on the workflow's workspace and conversation; then the hits classified, then
      // the record.
      const searches = fake.calls('slackSearch') as Extract<Call, { kind: 'slackSearch' }>[];
      expect(searches).toHaveLength(1);
      expect(searches[0]).toMatchObject({ workspace: 'example/slack', limit: 50 });
      expect(searches[0]?.query).toMatch(/^after:\d{4}-\d{2}-\d{2} in:<#C0123>$/);
      const asked = fake.calls('eventsWorkflowExamples') as Extract<Call, { kind: 'eventsWorkflowExamples' }>[];
      expect(asked.map((each) => each.request.hits?.length ?? null)).toEqual([2, null]);
      expect(asked[0]?.request).toMatchObject({ since: '90d', limit: 20, words: null });
      expect(asked[0]?.request.hits?.[0]?.message.account).toBe(SLACK_ACCOUNT);
      // One at a time, the one that might start it first.
      const first = await card(panel);
      expect(first.textContent).toContain(EXAMPLES_COPY.counter(1, 3));
      expect(first.querySelector('[data-slot="example-kind"]')?.textContent).toBe(EXAMPLES_COPY.mightStart);
      expect(first.textContent).toContain(EXAMPLES_COPY.question);
      // A sender's words standing on their own: plain, marked From outside, never markup (screen text design, T5).
      const text = first.querySelector('[data-slot="example-text"] [data-slot="sender-words"]');
      expect(text?.textContent).toContain('Please send the report <img src=x onerror=alert(1)>');
      expect(first.querySelector('[data-slot="example-text"] [data-slot="from-outside"]')).toBeNull();
      expect(first.querySelector('[data-slot="from-outside-label"]')).not.toBeNull();
      expect(panel.querySelector('img, b')).toBeNull();
      fireEvent.click(within(first).getByRole('button', { name: EXAMPLES_COPY.skip }));
      await waitFor(() => expect(panel.textContent).toContain(EXAMPLES_COPY.counter(2, 3)));
      expect((await card(panel)).querySelector('[data-slot="example-kind"]')?.textContent).toBe(EXAMPLES_COPY.close);
      // Skipped: nothing kept.
      expect(fake.calls('eventsWorkflowCaseAdd')).toEqual([]);
      expect(panel.querySelector('[data-slot="examples-added"]')?.textContent).toBe('Added so far: 0');
    },
  );

  it(
    'in StrictMode, as a dev build mounts it, a look still finishes and shows its first message',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      renderApp(fake.bridge, { screen: 'workflows', strict: true });
      const editor = await openDesigner('reminders');
      const panel = await openExamples(editor);
      const first = await card(panel);
      expect(first.textContent).toContain(EXAMPLES_COPY.counter(1, 3));
    },
  );

  it(
    'a draft that doesn’t read is said once, plainly, and not asked about again (the owner, 2026-11-22)',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      // The event service's own refusal, word for word, of a draft whose `if` step reads a message field.
      const refused = failed(
        'BAD_DATA',
        "the workflow doesn't read: the workflow's flow: a condition's path is under /fields, /steps/<step>/<output> or /trigger",
        'Check it with workflow check first.',
        65,
      );
      const asked: unknown[] = [];
      const answer = fake.bridge.cli.bind(fake.bridge);
      fake.bridge.cli = async (call) => {
        if (call.kind !== 'eventsWorkflowExamples') return answer(call);
        asked.push(call);
        return refused;
      };
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openExamples(editor);
      const plain = await waitFor(() => {
        const found = panel.querySelector('[data-slot="draft-unreadable"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      expect(plain.textContent).toBe(EXAMPLES_COPY.draftUnreadable);
      // What was searched still says so; the refusal's own words and "nothing found" do not show.
      const looked = within(panel).getByRole('region', { name: EXAMPLES_COPY.looked });
      expect([...looked.querySelectorAll('li')].map((line) => line.textContent)).toEqual([
        'Searched example/slack, the last 90 days: 2 messages found',
      ]);
      expect(panel.textContent).not.toContain('doesn');
      expect(panel.textContent).not.toContain('workflow check');
      expect(panel.textContent).not.toContain(EXAMPLES_COPY.none);
      // Asked once, for the search's messages; the record is not asked the same question again.
      expect(asked).toHaveLength(1);
    },
  );

  it('Yes runs it and asks whether the end is right; No keeps a case that shouldn’t start', DESIGNER_SLOW, async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openExamples(editor);
    fireEvent.click(within(await card(panel)).getByRole('button', { name: EXAMPLES_COPY.yes }));
    // Run on the draft, inline and kept nowhere, and the canvas lights its path.
    await waitFor(() => expect(fake.runs).toHaveLength(1));
    expect(fake.runs[0]).toMatchObject({ ruleId: null, request: { keep: false, realJudges: false, caseIds: null } });
    await waitFor(() => expect(panel.querySelector('[data-slot="example-end"]')?.textContent).toContain(TELL));
    expect(panel.querySelector('[data-slot="example-end"]')?.textContent).toContain(EXAMPLES_COPY.right);
    await waitFor(() => expect(editor.querySelector('[data-step="tell"]')?.getAttribute('data-lit')).toBe('true'));
    fireEvent.click(within(panel).getByRole('button', { name: EXAMPLES_COPY.rightYes }));
    await waitFor(() => expect(fake.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
    expect(fake.calls('eventsWorkflowCaseAdd')[0]).toMatchObject({
      ruleId: 'reminders',
      input: {
        name: 'Sam in reports, 20 Oct',
        message: { from: 'Sam', where: 'reports', text: 'Please send the report <img src=x onerror=alert(1)>' },
        realJudges: false,
        expect: { kind: 'ends-at', step: 'tell', through: [] },
        source: { kind: 'real', channel: 'slack', account: SLACK_ACCOUNT, sourceId: 'C0123/1792496000.000200' },
      },
    });
    // The second: Yes, but it should end elsewhere.
    await waitFor(() => expect(panel.textContent).toContain(EXAMPLES_COPY.counter(2, 3)));
    fireEvent.click(within(await card(panel)).getByRole('button', { name: EXAMPLES_COPY.yes }));
    const end = await waitFor(() => {
      const found = panel.querySelector<HTMLElement>('[data-slot="example-end"]');
      if (found === null) throw new Error('not asked yet');
      return found;
    });
    await choose(end, EXAMPLES_COPY.endStep, WAIT);
    fireEvent.click(within(end).getByRole('button', { name: EXAMPLES_COPY.add }));
    await waitFor(() => expect(fake.calls('eventsWorkflowCaseAdd')).toHaveLength(2));
    expect(fake.calls('eventsWorkflowCaseAdd')[1]).toMatchObject({
      input: { expect: { kind: 'ends-at', step: 'wait', through: [] } },
    });
    // The third: No, it shouldn't start it.
    await waitFor(() => expect(panel.textContent).toContain(EXAMPLES_COPY.counter(3, 3)));
    fireEvent.click(within(await card(panel)).getByRole('button', { name: EXAMPLES_COPY.no }));
    await waitFor(() => expect(fake.calls('eventsWorkflowCaseAdd')).toHaveLength(3));
    expect(fake.calls('eventsWorkflowCaseAdd')[2]).toMatchObject({
      input: { expect: { kind: 'not-started' }, source: { sourceId: 'D0EXAMPLE/1760000000.000100' } },
    });
    expect(await within(panel).findByText(EXAMPLES_COPY.allSeen)).toBeTruthy();
    expect(panel.querySelector('[data-slot="examples-added"]')?.textContent).toBe('Added so far: 3');
    // Leaving keeps what was added: the list has them, marked as real messages.
    fireEvent.click(within(panel).getByRole('button', { name: EXAMPLES_COPY.done }));
    const list = await within(editor).findByRole('region', { name: TEST_COPY.title });
    await waitFor(() => expect(list.querySelectorAll('[data-case]')).toHaveLength(3));
    expect(list.querySelectorAll('[data-slot="case-source"]')[0]?.textContent).toBe('real message');
  });

  it('a search that fails says why, and the rest still look', DESIGNER_SLOW, async () => {
    const fake = casesService([], {
      workflows: [OWNER, GMAIL_DOC],
      fixtures: { eventsWorkflowExamples: examples() },
    });
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('invoices-in');
    const panel = await openExamples(editor);
    const looked = await within(panel).findByRole('region', { name: EXAMPLES_COPY.looked });
    const lines = [...looked.querySelectorAll('li')];
    expect(lines[0]?.getAttribute('data-looked')).toBe('failed');
    expect(lines[0]?.textContent).toContain('Couldn’t search example/gmail:');
    expect(lines[0]?.textContent).toContain('no fixture answers gmailSearch');
    expect(lines[1]?.textContent).toBe('Looked at what the event service saw itself: nothing more there.');
    expect((fake.calls('gmailSearch') as Extract<Call, { kind: 'gmailSearch' }>[])[0]).toMatchObject({
      inbox: 'example/gmail',
      limit: 50,
      query: 'newer_than:90d from:example.com has:attachment',
    });
    expect(panel.textContent).toContain(EXAMPLES_COPY.none);
    // The person's words go into the next look.
    fireEvent.change(within(panel).getByRole('textbox', { name: EXAMPLES_COPY.words }), {
      target: { value: 'invoice' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: EXAMPLES_COPY.look }));
    await waitFor(() => expect(fake.calls('gmailSearch')).toHaveLength(2));
    expect((fake.calls('gmailSearch')[1] as Extract<Call, { kind: 'gmailSearch' }>).query).toBe(
      'newer_than:90d from:example.com has:attachment invoice',
    );
  });

  it(
    'the conversation offers only the examples said yes to, and sends them only after the person’s yes',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      const streams = holdStreams(fake.bridge, () => ok({ ...v037, say: 'Drafted.', questions: [], highlight: [] }));
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openExamples(editor);
      // Yes to the first; No to the second; the third never seen.
      fireEvent.click(within(await card(panel)).getByRole('button', { name: EXAMPLES_COPY.yes }));
      fireEvent.click(await within(panel).findByRole('button', { name: EXAMPLES_COPY.rightYes }));
      await waitFor(() => expect(panel.textContent).toContain(EXAMPLES_COPY.counter(2, 3)));
      fireEvent.click(within(await card(panel)).getByRole('button', { name: EXAMPLES_COPY.no }));
      await waitFor(() => expect(fake.calls('eventsWorkflowCaseAdd')).toHaveLength(2));
      // Describe it: no offer until there is a conversation to carry them.
      fireEvent.click(within(toolbar(editor)).getByRole('button', { name: DESCRIBE_COPY.open }));
      const talk = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      expect(talk.querySelector('[data-slot="examples-offer"]')).toBeNull();
      fireEvent.change(within(talk).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
        target: { value: 'Remind me about reports.' },
      });
      fireEvent.click(within(talk).getByRole('button', { name: CONVERSATION_COPY.send }));
      const first = await streams.turn(1);
      // Nothing of the examples reached the first turn.
      expect(JSON.stringify(first.request)).not.toContain('Please send the report');
      const offer = await within(talk).findByRole('region', { name: EXAMPLES_COPY.offerRegion });
      // Who reads them, and that a copy stays in Claude's session, where Forget real messages does not reach (L1, L2).
      expect(offer.textContent).toContain(
        'Let your Claude on this Mac read the 1 example you picked? It goes marked as someone else’s words. A copy stays in this conversation’s Claude session, so Forget real messages doesn’t remove it there.',
      );
      fireEvent.click(within(offer).getByRole('button', { name: EXAMPLES_COPY.offerYes }));
      const second = await streams.turn(2);
      expect(second.request.turns.at(-1)).toEqual({
        kind: 'examples',
        examples: [
          {
            type: 'slack.message.posted',
            from: 'Sam',
            where: 'reports',
            subject: null,
            text: 'Please send the report <img src=x onerror=alert(1)>',
            attachments: ['report.pdf'],
            account: SLACK_ACCOUNT,
          },
        ],
      });
      // Neither the one said no to nor the one never seen.
      expect(JSON.stringify(second.request)).not.toContain('Lunch on');
      expect(JSON.stringify(second.request)).not.toContain('An older note');
      // Sent once: the conversation says how many, and the offer is gone.
      await waitFor(() =>
        expect(talk.querySelector('[data-slot="person-examples"]')?.textContent).toContain(
          CONVERSATION_COPY.examples(1),
        ),
      );
      expect(talk.querySelector('[data-slot="examples-offer"]')).toBeNull();
    },
  );

  it(
    'with a key, the offer names the provider and says they go again with every later turn (L1, L2)',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      const streams = holdStreams(fake.bridge, () => ok({ ...v037, say: 'Drafted.', questions: [], highlight: [] }));
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openExamples(editor);
      fireEvent.click(within(await card(panel)).getByRole('button', { name: EXAMPLES_COPY.yes }));
      fireEvent.click(await within(panel).findByRole('button', { name: EXAMPLES_COPY.rightYes }));
      await waitFor(() => expect(fake.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
      fireEvent.click(within(toolbar(editor)).getByRole('button', { name: DESCRIBE_COPY.open }));
      const talk = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      fireEvent.click(within(talk).getByRole('button', { name: DESCRIBE_COPY.providerNames.openrouter }));
      say(talk, 'Remind me about reports.');
      expect((await streams.turn(1)).call.provider).toBe('openrouter');
      const offer = await within(talk).findByRole('region', { name: EXAMPLES_COPY.offerRegion });
      expect(offer.textContent).toBe(
        [
          'Let OpenRouter read the 1 example you picked? It goes marked as someone else’s words, and goes again with every later turn of this conversation. A copy is in each request sent to OpenRouter, so Forget real messages doesn’t remove it there.',
          EXAMPLES_COPY.offerYes,
          EXAMPLES_COPY.offerNo,
        ].join(''),
      );
      expect(EXAMPLES_COPY.offer(3, 'anthropic')).toBe(
        'Let Anthropic read the 3 examples you picked? They go marked as someone else’s words, and go again with every later turn of this conversation. A copy is in each request sent to Anthropic, so Forget real messages doesn’t remove it there.',
      );
      expect(EXAMPLES_COPY.offer(3, 'claude-cli')).toBe(
        'Let your Claude on this Mac read the 3 examples you picked? They go marked as someone else’s words. A copy stays in this conversation’s Claude session, so Forget real messages doesn’t remove it there.',
      );
    },
  );

  it(
    'switching provider after the yes asks again before the examples go to the new one (L1)',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      const streams = holdStreams(fake.bridge);
      const missing = failed(
        'PROVIDER_UNAVAILABLE',
        'Claude Code was not found on this Mac',
        'Install and sign in to Claude Code, or describe it with a key kept for Analyse.',
        69,
      );
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openExamples(editor);
      fireEvent.click(within(await card(panel)).getByRole('button', { name: EXAMPLES_COPY.yes }));
      fireEvent.click(await within(panel).findByRole('button', { name: EXAMPLES_COPY.rightYes }));
      await waitFor(() => expect(fake.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
      fireEvent.click(within(toolbar(editor)).getByRole('button', { name: DESCRIBE_COPY.open }));
      const talk = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      // Your Claude is not found before it says anything: the provider can still be chosen.
      say(talk, 'Remind me about reports.');
      await (await streams.turn(1)).answer(missing);
      const offer = await within(talk).findByRole('region', { name: EXAMPLES_COPY.offerRegion });
      expect(offer.textContent).toContain('Let your Claude on this Mac read the 1 example you picked?');
      fireEvent.click(within(offer).getByRole('button', { name: EXAMPLES_COPY.offerYes }));
      const second = await streams.turn(2);
      expect(second.call.provider).toBe('claude-cli');
      expect(second.request.turns.at(-1)?.kind).toBe('examples');
      await second.answer(missing);
      await waitFor(() => expect(within(talk).getByRole('button', { name: CONVERSATION_COPY.again })).toBeTruthy());
      // OpenRouter: the yes was for your Claude, so it is asked again, and nothing goes until it is answered.
      fireEvent.click(within(talk).getByRole('button', { name: DESCRIBE_COPY.providerNames.openrouter }));
      const again = await within(talk).findByRole('region', { name: EXAMPLES_COPY.offerRegion });
      expect(again.textContent).toContain('Let OpenRouter read the 1 example you picked?');
      expect((within(talk).getByRole('button', { name: CONVERSATION_COPY.again }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      fireEvent.click(within(talk).getByRole('button', { name: CONVERSATION_COPY.again }));
      expect(
        (within(talk).getByRole('textbox', { name: CONVERSATION_COPY.message }) as HTMLTextAreaElement).disabled,
      ).toBe(true);
      expect(streams.turns).toHaveLength(2);
      // Yes: Send it again sends them to OpenRouter.
      fireEvent.click(within(again).getByRole('button', { name: EXAMPLES_COPY.offerYes }));
      await waitFor(() => expect(talk.querySelector('[data-slot="examples-offer"]')).toBeNull());
      fireEvent.click(within(talk).getByRole('button', { name: CONVERSATION_COPY.again }));
      const third = await streams.turn(3);
      expect(third.call.provider).toBe('openrouter');
      expect(third.request.turns.at(-1)?.kind).toBe('examples');
      await third.answer(missing);
      // Anthropic, and No: they are taken out of the conversation, and the turn goes without them.
      fireEvent.click(within(talk).getByRole('button', { name: DESCRIBE_COPY.providerNames.anthropic }));
      const once = await within(talk).findByRole('region', { name: EXAMPLES_COPY.offerRegion });
      expect(once.textContent).toContain('Let Anthropic read the 1 example you picked?');
      fireEvent.click(within(once).getByRole('button', { name: EXAMPLES_COPY.offerNo }));
      await waitFor(() => expect(talk.querySelector('[data-slot="examples-offer"]')).toBeNull());
      fireEvent.click(within(talk).getByRole('button', { name: CONVERSATION_COPY.again }));
      const fourth = await streams.turn(4);
      expect(fourth.call.provider).toBe('anthropic');
      expect(fourth.request.turns.some((turn) => turn.kind === 'examples')).toBe(false);
      expect(JSON.stringify(fourth.request)).not.toContain('Please send the report');
      await fourth.answer(ok({ ...v037, say: 'Drafted.', questions: [], highlight: [] }));
      say(talk, 'Make it weekly.');
      const fifth = await streams.turn(5);
      expect(JSON.stringify(fifth.request)).not.toContain('Please send the report');
    },
  );

  it('No to the offer keeps them as test cases only', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge, () => ok({ ...v037, say: 'Drafted.', questions: [], highlight: [] }));
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openExamples(editor);
    fireEvent.click(within(await card(panel)).getByRole('button', { name: EXAMPLES_COPY.yes }));
    fireEvent.click(await within(panel).findByRole('button', { name: EXAMPLES_COPY.rightYes }));
    await waitFor(() => expect(fake.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
    fireEvent.click(within(toolbar(editor)).getByRole('button', { name: DESCRIBE_COPY.open }));
    const talk = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
    fireEvent.change(within(talk).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
      target: { value: 'Remind me about reports.' },
    });
    fireEvent.click(within(talk).getByRole('button', { name: CONVERSATION_COPY.send }));
    await streams.turn(1);
    const offer = await within(talk).findByRole('region', { name: EXAMPLES_COPY.offerRegion });
    fireEvent.click(within(offer).getByRole('button', { name: EXAMPLES_COPY.offerNo }));
    await waitFor(() => expect(talk.querySelector('[data-slot="examples-offer"]')).toBeNull());
    expect(streams.turns).toHaveLength(1);
    expect(fake.kept).toHaveLength(1);
  });
});
