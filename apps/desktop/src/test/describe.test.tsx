/*
 * Describe it in the designer (0.36.0, plan F5, spec §11.4, W21; 0.37 round 3 §1): the panel says what is sent before
 * anything is sent; the draft comes into the three views like any edit, each step with the person's words it came
 * from or "Added by the model, not from your words."; everything the model wrote is outside text; a provider that
 * cannot draft says so, and another can be picked and the turn sent again; and nothing is saved until Save, which
 * prepares a version and opens Approve…. Every answer is a fixture; no model is asked.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Call } from '../ipc.ts';
import { printRuleText } from '../rule-text.ts';
import { CONVERSATION_COPY, REPLY_COPY, START_COPY } from '../screens/workflows/conversation/copy.ts';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY, quotesPerson } from '../screens/workflows/Describe.tsx';
import { VIEWS_COPY } from '../screens/workflows/Views.tsx';
import type { DescribeRequestV2 } from '../workflows/conversation-types.ts';
import { failed } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import { box, DESIGNER_SLOW, openDesigner, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});
// A conversation is put away when its builder unmounts, after a test: each test starts with none.
beforeEach(forgetConversations);

beforeAll(polyfillCanvas);

const WORDS = 'When a reminder comes in, wait an hour and then tell me to look at it again.';

/** The model's draft: reminders, its notice reworded, as the text says it. */
const DRAFTED = (() => {
  const document = JSON.parse(JSON.stringify(REMINDERS)) as typeof REMINDERS & {
    flow: { steps: { tell: { text: string } } };
  };
  document.flow.steps.tell.text = 'Look at the reminder again';
  return printRuleText(document);
})();

const ANSWER = {
  ...v037,
  text: DRAFTED,
  notes: [{ step: 'wait', words: 'wait an hour' }],
  unnoted: ['tell'],
  say: 'It waits an hour, then tells you.',
  questions: [],
  highlight: ['tell'],
};

function service(answer: unknown = ANSWER) {
  return workflowService(undefined, { eventsWorkflowDescribe: answer });
}

/** The streaming calls the panel made: the default fake answers each from the fixture, with no frames. */
const describeCalls = (fake: ReturnType<typeof service>) =>
  fake.bridge.calls
    .filter((call) => call.command === 'cliStream')
    .map(
      (call) =>
        (Array.isArray(call.args) ? call.args[0] : call.args) as Extract<Call, { kind: 'eventsWorkflowDescribe' }>,
    );

async function openDescribe(editor: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
  return within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
}

function say(panel: HTMLElement, text: string): void {
  fireEvent.change(within(panel).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
    target: { value: text },
  });
  fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.send }));
}

/** Where each step came from, opened. */
async function provenance(panel: HTMLElement): Promise<HTMLElement> {
  const found = (await within(panel).findAllByRole('region', { name: DESCRIBE_COPY.steps })).at(-1) as HTMLElement;
  const toggle = within(found).getByRole('button', { name: DESCRIBE_COPY.steps });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  return found;
}

describe('Describe it', () => {
  it('the panel says what is sent before anything is sent', DESIGNER_SLOW, async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openDescribe(editor);
    expect(panel.textContent).toContain(DESCRIBE_COPY.lead);
    // What is sent is one line that opens the same words (round 3, the owner's second look), closed at first.
    expect(within(panel).queryByRole('region', { name: DESCRIBE_COPY.sent })).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: DESCRIBE_COPY.sent }));
    const sent = await within(panel).findByRole('region', { name: DESCRIBE_COPY.sent });
    expect(sent.textContent).toContain(DESCRIBE_COPY.sentLine);
    // With your Claude and accounts to look in (round 4 §3.5), it says it reads what it looks up, as outside words.
    expect(sent.textContent).toContain(START_COPY.sentLookups);
    expect(sent.textContent).toContain(START_COPY.neverWithLookups);
    expect(sent.textContent).toContain(CONVERSATION_COPY.kept);
    // A key looks nothing up in this release: round 3's lines, and the toggles give way to "only with your Claude".
    fireEvent.click(within(panel).getByRole('button', { name: DESCRIBE_COPY.providerNames.openrouter }));
    expect(sent.textContent).toContain(DESCRIBE_COPY.neverLine);
    expect(sent.textContent).not.toContain(START_COPY.sentLookups);
    expect(panel.textContent).toContain(START_COPY.keyOnly);
    fireEvent.click(within(panel).getByRole('button', { name: DESCRIBE_COPY.providerNames['claude-cli'] }));
    // Your Claude first, said whole on the line under the choice, and nothing asked until a message is sent.
    const who = within(panel).getByRole('group', { name: DESCRIBE_COPY.who });
    expect(
      within(who).getByRole('button', { name: DESCRIBE_COPY.providerNames['claude-cli'] }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(panel.querySelector('[data-slot="provider-line"]')?.textContent).toBe(DESCRIBE_COPY.providers['claude-cli']);
    expect((within(panel).getByRole('button', { name: CONVERSATION_COPY.send }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(describeCalls(fake)).toEqual([]);
    // Once it has answered, what was chosen is the conversation's: the choice goes.
    say(panel, WORDS);
    await within(panel).findByText('It waits an hour, then tells you.');
    expect(within(panel).queryByRole('group', { name: DESCRIBE_COPY.who })).toBeNull();
  });

  it(
    'the draft opens in the three views; each step shows its words or "Added by the model, not from your words."',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openDescribe(editor);
      say(panel, WORDS);
      await within(panel).findByText('It waits an hour, then tells you.');
      const [call] = describeCalls(fake);
      expect(call?.provider).toBe('claude-cli');
      expect(call?.request).toMatchObject({ v: 2, words: WORDS, turns: [], session: null });
      const steps = await provenance(panel);
      expect(steps.querySelector('[data-describe-step="wait"]')?.textContent).toContain('wait an hour');
      expect(steps.querySelector('[data-describe-step="tell"]')?.textContent).toContain(DESCRIBE_COPY.added);
      // Each step by its name, never its id (W1); the fold the same as the turn's "Worked for…" (board `describe.html`).
      expect(steps.querySelector('[data-describe-step="tell"] [data-slot="step-name"]')?.textContent).toBe('Notify me');
      expect(steps.querySelector('[data-describe-step="wait"] [data-slot="step-name"]')?.textContent).toBe(
        'Wait for a time',
      );
      expect(steps.querySelector('[data-slot="work-collapse"]')).not.toBeNull();
      // In the canvas, and in the text, with this workflow's name and its next version.
      await waitFor(async () => expect((await box(editor, 'tell')).textContent).toContain('Look at the reminder'));
      // Compare with saved (round 4 §1.1): round 3's split, the draft beside Now, which keeps what is saved.
      fireEvent.click(within(editor).getByRole('button', { name: 'Compare with saved' }));
      const draft = await within(editor).findByRole('region', { name: 'Draft' });
      expect((await box(draft, 'tell')).textContent).toContain('Look at the reminder');
      expect((await box(within(editor).getByRole('region', { name: 'Now' }), 'tell')).textContent).toContain(
        'Time to look at it again',
      );
      // Done goes back to the designer, whose toolbar holds the views; the draft is kept.
      fireEvent.click(within(editor).getByRole('button', { name: VIEWS_COPY.done }));
      fireEvent.click(
        within(await within(editor).findByRole('group', { name: 'View as' })).getByRole('button', { name: 'Text' }),
      );
      const text = (await within(editor).findByRole('textbox', {
        name: 'The workflow as text',
      })) as HTMLTextAreaElement;
      await waitFor(() => expect(text.value).toContain('tell me "Look at the reminder again"'));
      expect(text.value).toMatch(/^workflow reminders, version 2$/m);
    },
  );

  it(
    'a step the reply names is a button that selects it on the canvas, and makes it the topic',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openDescribe(editor);
      say(panel, WORDS);
      const named = await waitFor(() => {
        const found = panel.querySelector<HTMLElement>('[data-highlight="tell"]');
        if (found === null) throw new Error('no highlight yet');
        return found;
      });
      expect(named.textContent).toBe("Tell you 'Look at the reminder again'");
      fireEvent.click(named);
      await waitFor(() =>
        expect(panel.querySelector('[data-slot="talking-about"]')?.textContent).toContain(
          "Tell you 'Look at the reminder again'",
        ),
      );
      // A step the draft does not hold is never named.
      expect(panel.querySelector('[data-highlight="nowhere"]')).toBeNull();
    },
  );

  it(
    'a note counts as your words only when it quotes your description, a message or an answer you typed',
    DESIGNER_SLOW,
    async () => {
      // Security review of 0.36.0, L7: a two-letter quote, or the words of a choice the model itself offered, showed as
      // "From your words" in place of the warning-coloured "Added by the model".
      expect(quotesPerson('to', [WORDS])).toBe(false);
      expect(quotesPerson('wait an hour and then', [WORDS])).toBe(true);
      expect(quotesPerson('an hour and the', [WORDS])).toBe(false);
      const rounds = [
        ANSWER,
        {
          ...ANSWER,
          text: (() => {
            const document = JSON.parse(JSON.stringify(REMINDERS)) as typeof REMINDERS & {
              flow: { steps: Record<string, unknown> };
            };
            document.flow.steps.tell = { kind: 'notify', text: 'Time to look at it again', next: { sent: 'remind' } };
            document.flow.steps.remind = { kind: 'notify', text: 'Remind me', next: { sent: 'again' } };
            document.flow.steps.again = { kind: 'notify', text: 'And again', next: {} };
            return printRuleText(document);
          })(),
          notes: [
            { step: 'wait', words: 'wait an hour' },
            { step: 'tell', words: 'It waits an hour, then tells you' },
            { step: 'remind', words: 'to' },
            { step: 'again', words: 'ninety minutes, I think' },
          ],
          unnoted: [],
        },
      ];
      let round = 0;
      const fake = service(() => rounds[Math.min(round++, rounds.length - 1)]);
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openDescribe(editor);
      say(panel, WORDS);
      await within(panel).findByText('It waits an hour, then tells you.');
      say(panel, 'Remind me twice, about ninety minutes, I think');
      await waitFor(() => expect(describeCalls(fake)).toHaveLength(2));
      const said = async (step: string) => {
        const steps = await provenance(panel);
        await waitFor(() => expect(steps.querySelector(`[data-describe-step="${step}"]`)).not.toBeNull());
        return steps.querySelector(`[data-describe-step="${step}"]`)?.textContent ?? '';
      };
      await waitFor(async () => expect(await said('remind')).toContain(DESCRIBE_COPY.added));
      expect(await said('wait')).toContain(DESCRIBE_COPY.fromWords);
      // The model's own reply is not the person's words.
      expect(await said('tell')).toContain(DESCRIBE_COPY.added);
      expect(await said('again')).toContain(DESCRIBE_COPY.fromWords);
    },
  );

  it(
    'a draft that does not read is said in plain words — never its text or the parser’s line — and kept off the canvas',
    DESIGNER_SLOW,
    async () => {
      const broken = {
        ...ANSWER,
        text: 'workflow reminders, version 1\nwhen <b>something</b> happens',
        parse: { ok: false, errors: [{ line: 2, column: 1, message: 'a when section names an account' }] },
        check: null,
      };
      const fake = service(broken);
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openDescribe(editor);
      say(panel, WORDS);
      const left = await waitFor(() => {
        const found = panel.querySelector<HTMLElement>('[data-slot="unresolved"]');
        if (found === null) throw new Error('not answered yet');
        return found;
      });
      expect(left.textContent).toContain(REPLY_COPY.unreadable);
      // Neither the parser's line nor the draft's text is in the conversation (round 4 §1.2).
      expect(panel.textContent).not.toContain('Line 2');
      expect(panel.textContent).not.toContain('a when section names an account');
      expect(panel.textContent).not.toContain('<b>something</b>');
      expect(panel.querySelector('b')).toBeNull();
      expect((await provenance(panel)).querySelectorAll('[data-slot="from-outside"]').length).toBeGreaterThan(0);
      // The canvas keeps the workflow as it was, and no change is said.
      expect((await box(editor, 'tell')).textContent).toContain('Time to look at it again');
      expect(panel.querySelector('[data-slot="draft-changes"]')).toBeNull();
    },
  );

  it('nothing is saved until Save; Save prepares a version and opens Approve…', DESIGNER_SLOW, async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openDescribe(editor);
    say(panel, WORDS);
    await within(panel).findByText('It waits an hour, then tells you.');
    for (const kind of ['eventsRuleUpdate', 'eventsRuleCreate', 'eventsRuleEnable', 'eventsTargetAdd'] as const)
      expect(fake.calls(kind), kind).toEqual([]);
    const approve = within(editor).getByRole('button', { name: 'Review and approve…' }) as HTMLButtonElement;
    await waitFor(() => expect(approve.disabled).toBe(false));
    fireEvent.click(approve);
    expect(
      await screen.findByRole('region', { name: 'Approve version 2 of reminders' }, { timeout: 15_000 }),
    ).toBeTruthy();
    const saved = fake.calls('eventsRuleUpdate') as Extract<Call, { kind: 'eventsRuleUpdate' }>[];
    expect(saved).toHaveLength(1);
    expect(JSON.stringify(saved[0]?.document)).toContain('Look at the reminder again');
    expect(fake.calls('eventsRuleEnable')).toHaveLength(1);
  });

  it(
    'a Claude Code that is not found says so, and the turn can be sent again on another provider',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      const stream = fake.bridge.cliStream;
      fake.bridge.cliStream = (call, onFrame) => {
        if (call.provider !== 'claude-cli') return stream(call, onFrame);
        fake.bridge.calls.push({ command: 'cliStream', args: call });
        return {
          id: 'stream-missing',
          result: Promise.resolve(
            failed(
              'PROVIDER_UNAVAILABLE',
              'Claude Code was not found on this Mac',
              'Install and sign in to Claude Code, or describe it with a key kept for Analyse.',
              69,
            ),
          ),
        };
      };
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openDescribe(editor);
      say(panel, WORDS);
      expect(await within(panel).findByText(/Claude Code was not found on this Mac/)).toBeTruthy();
      fireEvent.click(within(panel).getByRole('button', { name: DESCRIBE_COPY.providerNames.openrouter }));
      fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.again }));
      await waitFor(() =>
        expect(describeCalls(fake).map((call) => call.provider)).toEqual(['claude-cli', 'openrouter']),
      );
      // The same words, and — with a key, each turn stateless — the draft.
      const again = describeCalls(fake)[1]?.request as DescribeRequestV2;
      expect(again.words).toBe(WORDS);
      expect(typeof again.draft).toBe('string');
      await within(panel).findByText('It waits an hour, then tells you.');
      // Who drafts it now, said on the page's one header row (board `describe.html`).
      expect(editor.querySelector('[data-slot="describe-by"]')?.textContent).toBe(
        `${DESCRIBE_COPY.title} · ${DESCRIBE_COPY.providerNames.openrouter}`,
      );
    },
  );
});
