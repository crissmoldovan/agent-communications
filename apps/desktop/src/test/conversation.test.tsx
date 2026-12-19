/*
 * Describe it as a conversation (0.37 round 3, plan UA2, spec §1.1–§1.3, §1.11, §1.12): the panel shows what the agent
 * is doing as the CLI's frames come — a line per stage, the one under way with a moving mark, its thinking a collapsed
 * line — and has no time limit of its own; Stop, leaving the builder and hiding the window cancel the call; the CLI's
 * idle end says the spec's words; the session a turn ran in is resumed by the next; the agent's reply is plain text;
 * and closing Describe it puts the conversation away, to be carried on. The streaming call is held by the test
 * (`describe-stream.ts`); no model is asked.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { printRuleText } from '../rule-text.ts';
import { openInClaudeCommand } from '../screens/workflows/conversation/Conversation.tsx';
import { CONVERSATION_COPY } from '../screens/workflows/conversation/copy.ts';
import { readFrame } from '../screens/workflows/conversation/frames.ts';
import { readDescribeV2, withStepsOf } from '../screens/workflows/conversation/read-describe-v2.ts';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import { VIEWS_COPY } from '../screens/workflows/Views.tsx';
import { holdStreams } from './describe-stream.ts';
import { failed, ok } from './fake-bridge.ts';
import v036 from './fixtures/workflow-describe.v036.json';
import { renderApp } from './render.tsx';
import { box, DESIGNER_SLOW, openDesigner, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
// A conversation is put away when its builder unmounts, after a test: each test starts with none.
beforeEach(forgetConversations);

const SESSION = { id: '6f1d2c8e-0a4b-4c1e-9d7a-3b5e8f2a1c90', folder: '/example/home/state/describe' };

/** The model's draft of reminders: its notice reworded. */
const DRAFTED = (() => {
  const document = JSON.parse(JSON.stringify(REMINDERS)) as typeof REMINDERS & {
    flow: { steps: { tell: { text: string } } };
  };
  document.flow.steps.tell.text = 'Look at the reminder again';
  return printRuleText(document);
})();

/** A version 2 answer, with `fields` over a plain one. */
function answer(fields: Record<string, unknown> = {}) {
  return ok({
    v: 2,
    text: DRAFTED,
    notes: [{ step: 'wait', words: 'wait an hour' }],
    unnoted: ['tell'],
    say: 'It waits an hour, then tells you to look again.',
    questions: [],
    highlight: [],
    parse: { ok: true, errors: [] },
    check: { ok: true, problems: [] },
    model: { provider: 'claude-cli', model: null },
    session: SESSION,
    repairs: 0,
    ...fields,
  });
}

const WORDS = 'When a reminder comes in, wait an hour and then tell me to look at it again.';

async function openTalk(editor: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
  return within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
}

function say(panel: HTMLElement, text: string): void {
  fireEvent.change(within(panel).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
    target: { value: text },
  });
  fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.send }));
}

/** Opens a finished turn's work, folded under its one quiet line (round 4). */
function openWork(panel: HTMLElement, at = -1): void {
  const folds = [...panel.querySelectorAll<HTMLElement>('[data-slot="agent-work"][data-folded="true"]')];
  const fold = folds.at(at);
  if (fold === undefined) throw new Error('no folded work');
  fireEvent.click(fold.querySelector('[data-slot="work-collapse"] > button') as HTMLElement);
}

const lines = (panel: HTMLElement) =>
  [...panel.querySelectorAll<HTMLElement>('[data-line]')].map((line) => ({
    stage: line.dataset.line,
    state: line.dataset.state,
    text: line.textContent ?? '',
  }));

describe('Describe it as a conversation', () => {
  it('frames appear as quiet stage rows in order, the one under way with its time', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTalk(editor);
    say(panel, WORDS);
    const turn = await streams.turn(1);
    expect(turn.call.kind).toBe('eventsWorkflowDescribe');
    expect(turn.call.provider).toBe('claude-cli');
    // Your words, right-aligned, at once.
    expect(panel.querySelector('[data-slot="person-message"]')?.textContent).toContain(WORDS);
    await turn.frame({ frame: 'session', ...SESSION });
    await turn.frame({ frame: 'stage', stage: 'reading' });
    await turn.frame({ frame: 'stage', stage: 'names' });
    await turn.frame({ frame: 'stage', stage: 'writing' });
    await turn.frame({ frame: 'writing', chars: 1240 });
    // A line this app does not know is passed over, never an error.
    await turn.frame({ frame: 'something-new', at: 1 });
    expect(lines(panel)).toEqual([
      { stage: 'reading', state: 'done', text: expect.stringContaining('Read your description') },
      {
        stage: 'names',
        state: 'done',
        text: expect.stringContaining('Looked at your accounts and projects (names only)'),
      },
      { stage: 'writing', state: 'live', text: expect.stringContaining('Writing the draft · 1,240 characters') },
    ]);
    const live = panel.querySelector<HTMLElement>('[data-line="writing"]') as HTMLElement;
    expect(live.querySelector('[data-slot="elapsed"]')?.textContent).toMatch(/^\d+ s$/);
    expect(panel.querySelectorAll('[data-line][data-state="live"]')).toHaveLength(1);
    // The transcript's foot says what it is doing, and for how long.
    expect(panel.querySelector('[data-slot="work-tail"]')?.textContent).toContain('Writing the draft');
    // Stop takes Send's place while the turn runs; there is no time limit, and no spinner says one.
    expect(within(panel).getByRole('button', { name: CONVERSATION_COPY.stop })).toBeTruthy();
    expect(panel.textContent).not.toMatch(/two minutes|120 seconds/);
    await turn.frame({ frame: 'stage', stage: 'checking' });
    await turn.frame({ frame: 'stage', stage: 'repairing', detail: '2 problems' });
    expect(lines(panel).at(-1)?.text).toContain('Fixing 2 problems it made');
    await turn.frame({ frame: 'stage', stage: 'asking' });
    await turn.answer(answer());
    // Done, its work folds under one line, and the foot says nothing more.
    await waitFor(() => expect(panel.querySelector('[data-slot="work-tail"]')).toBeNull());
    expect(lines(panel)).toEqual([]);
    openWork(panel);
    expect(lines(panel).map((line) => line.state)).toEqual(['done', 'done', 'done', 'done', 'done', 'done']);
    expect(lines(panel)[4]?.text).toContain('Fixed 2 problems it made');
    expect(lines(panel)[5]?.text).toContain('Nothing to ask you');
    expect(within(panel).queryByRole('button', { name: CONVERSATION_COPY.stop })).toBeNull();
    // The draft is in the canvas, saved nowhere.
    await waitFor(() =>
      expect(editor.querySelector('[data-step="tell"]')?.textContent).toContain('Look at the reminder'),
    );
    for (const kind of ['eventsRuleUpdate', 'eventsRuleCreate'] as const) expect(fake.calls(kind)).toEqual([]);
  });

  it('thinking is collapsed — "Thinking", then "Thought for" — and opens, as text', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTalk(editor);
    say(panel, WORDS);
    const turn = await streams.turn(1);
    await turn.frame({ frame: 'stage', stage: 'writing' });
    await turn.frame({ frame: 'thinking', text: 'They want an hour, then <b>a notice</b>.' });
    const thinking = panel.querySelector<HTMLElement>('[data-slot="agent-thinking"]') as HTMLElement;
    expect(thinking.dataset.state).toBe('live');
    const toggle = within(thinking).getByRole('button');
    expect(toggle.textContent).toContain('Thinking');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(thinking.textContent).not.toContain('They want an hour');
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'));
    expect(thinking.textContent).toContain('They want an hour, then <b>a notice</b>.');
    expect(thinking.querySelector('b')).toBeNull();
    // Once something else begins, it has thought: "Thought for".
    await turn.frame({ frame: 'stage', stage: 'checking' });
    expect(thinking.dataset.state).toBe('done');
    expect(toggle.textContent).toMatch(/Thought for \d+s/);
  });

  it('Stop cancels the call and says so; the next message resumes the session', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const panel = await openTalk(await openDesigner('reminders'));
    say(panel, WORDS);
    const turn = await streams.turn(1);
    await turn.frame({ frame: 'session', ...SESSION });
    await turn.frame({ frame: 'stage', stage: 'writing' });
    fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.stop }));
    await waitFor(() => expect(streams.cancelled).toEqual([turn.id]));
    await turn.stopped();
    expect(await within(panel).findByText(CONVERSATION_COPY.stopped)).toBeTruthy();
    expect(panel.querySelector('[data-slot="work-tail"]')).toBeNull();
    say(panel, 'Make it two hours.');
    const next = await streams.turn(2);
    expect(next.request.session).toBe(SESSION.id);
    expect(next.request.words).toBe(WORDS);
    expect(next.request.turns).toEqual([{ kind: 'message', text: 'Make it two hours.', about: null }]);
  });

  it('when Claude goes quiet, the CLI’s end says the spec’s words', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const panel = await openTalk(await openDesigner('reminders'));
    say(panel, WORDS);
    const turn = await streams.turn(1);
    await turn.frame({ frame: 'stage', stage: 'writing' });
    await turn.answer(failed('DESCRIBE_IDLE', 'Claude did not answer within 120 seconds', null, 1));
    expect(await within(panel).findByText(CONVERSATION_COPY.idle)).toBeTruthy();
    expect(CONVERSATION_COPY.idle).toBe(
      'Claude stopped answering for 2 minutes. Your conversation is kept: send a message to carry on.',
    );
    expect(panel.textContent).not.toContain('within 120 seconds');
    // Nothing went into the canvas.
    const editor = panel.closest('[data-slot="workflow-editor"]') as HTMLElement;
    expect((await box(editor, 'tell')).textContent).toContain('Time to look at it again');
  });

  it('leaving the builder, or hiding the window, cancels a turn under way', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    let editor = await openDesigner('reminders');
    let panel = await openTalk(editor);
    say(panel, WORDS);
    const first = await streams.turn(1);
    // Closing the window puts it in the tray: the turn is stopped, as Stop does.
    fake.bridge.emit('window-visibility', { visible: false });
    await waitFor(() => expect(streams.cancelled).toEqual([first.id]));
    await first.stopped();
    say(panel, 'Make it two hours.');
    const second = await streams.turn(2);
    // Back leaves the builder (board `designer.html`: no Cancel beside Save draft).
    fireEvent.click(within(editor).getByRole('button', { name: 'reminders' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Edit reminders' })).toBeNull());
    await waitFor(() => expect(streams.cancelled).toEqual([first.id, second.id]));
    // Opening it again (Cancel leaves it on the workflow's page) offers what was said: the turn left under way stopped.
    const page = await screen.findByRole('region', { name: 'Workflow reminders' });
    fireEvent.click(await within(page).findByRole('button', { name: 'Edit…' }));
    editor = await screen.findByRole('region', { name: 'Edit reminders' }, { timeout: 15_000 });
    panel = await openTalk(editor);
    fireEvent.click(await within(panel).findByRole('button', { name: CONVERSATION_COPY.carryOn }));
    expect(panel.querySelectorAll('[data-slot="person-message"]')).toHaveLength(2);
  });

  it(
    'the session a turn ran in is sent on the next, with the draft, so its placeholders come back restored',
    DESIGNER_SLOW,
    async () => {
      const fake = workflowService();
      const streams = holdStreams(fake.bridge, () => answer());
      renderApp(fake.bridge, { screen: 'workflows' });
      const panel = await openTalk(await openDesigner('reminders'));
      say(panel, WORDS);
      const first = await streams.turn(1);
      // The first turn starts a session, with the saved version as the draft to change.
      expect(first.request).toMatchObject({ v: 2, words: WORDS, turns: [], session: null });
      expect(first.request.draft).toContain('workflow reminders');
      await within(panel).findByText('It waits an hour, then tells you to look again.');
      say(panel, 'Make it two hours.');
      const second = await streams.turn(2);
      expect(second.request).toMatchObject({
        v: 2,
        words: WORDS,
        turns: [{ kind: 'message', text: 'Make it two hours.', about: null }],
        session: SESSION.id,
      });
      expect(second.request.draft).toContain('workflow reminders');
    },
  );

  it('the agent’s reply is plain text, never markup', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    holdStreams(fake.bridge, () => answer({ say: 'Done. <b>Bold</b> [a link](https://example.com) <img src=x>' }));
    renderApp(fake.bridge, { screen: 'workflows' });
    const panel = await openTalk(await openDesigner('reminders'));
    say(panel, WORDS);
    const reply = await waitFor(() => {
      const found = panel.querySelector('[data-slot="say"]');
      if (found === null) throw new Error('no reply yet');
      return found;
    });
    expect(reply.textContent).toBe('Done. <b>Bold</b> [a link](https://example.com) <img src=x>');
    expect(reply.querySelector('b, a, img')).toBeNull();
  });

  it('closing Describe it and opening it again offers to carry the conversation on', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    const streams = holdStreams(fake.bridge, () => answer());
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    let panel = await openTalk(editor);
    // Nothing to carry on yet.
    expect(within(panel).queryByRole('button', { name: CONVERSATION_COPY.carryOn })).toBeNull();
    say(panel, WORDS);
    await within(panel).findByText('It waits an hour, then tells you to look again.');
    // Done, on the page's one header row, closes it (board `describe.html`).
    fireEvent.click(within(editor).getByRole('button', { name: VIEWS_COPY.done }));
    await waitFor(() => expect(within(editor).queryByRole('region', { name: DESCRIBE_COPY.title })).toBeNull());
    panel = await openTalk(editor);
    expect(panel.querySelector('[data-slot="person-message"]')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.carryOn }));
    expect(panel.querySelector('[data-slot="person-message"]')?.textContent).toContain(WORDS);
    expect(panel.querySelector('[data-slot="say"]')?.textContent).toBe(
      'It waits an hour, then tells you to look again.',
    );
    say(panel, 'Make it two hours.');
    expect((await streams.turn(2)).request.session).toBe(SESSION.id);
  });

  it(
    'Open in Claude copies the command that opens the session in its folder as Describe it ran it: no tools, no MCP, safe mode',
    DESIGNER_SLOW,
    async () => {
      const fake = workflowService();
      holdStreams(fake.bridge, () => answer());
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openTalk(editor);
      say(panel, WORDS);
      await within(panel).findByText('It waits an hour, then tells you to look again.');
      // The conversation's ⋯ is on the page's one header row (board `describe.html`).
      fireEvent.click(within(editor).getByRole('button', { name: CONVERSATION_COPY.menu }));
      expect(await screen.findByText(CONVERSATION_COPY.session(SESSION.id))).toBeTruthy();
      const item = await screen.findByRole('menuitem', { name: CONVERSATION_COPY.openInClaude });
      // Under it, in plain words, what it opens: the conversation to read, with no tools.
      const note = document.getElementById(item.getAttribute('aria-describedby') ?? '');
      expect(note?.textContent).toBe(CONVERSATION_COPY.openInClaudeNote);
      expect(note?.textContent).toContain('to read, with no tools');
      fireEvent.click(item);
      await waitFor(() =>
        expect(fake.bridge.calls.filter((call) => call.command === 'copyText').map((call) => call.args)).toEqual([
          `cd '/example/home/state/describe' && claude --resume '6f1d2c8e-0a4b-4c1e-9d7a-3b5e8f2a1c90' --safe-mode --tools '' --strict-mcp-config --mcp-config '{"mcpServers":{}}'`,
        ]),
      );
      expect(await within(editor).findByText(CONVERSATION_COPY.copied)).toBeTruthy();
    },
  );

  it('a session whose id is not a UUID is never taken, so no command is offered', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTalk(editor);
    say(panel, WORDS);
    const turn = await streams.turn(1);
    await turn.frame({ frame: 'session', id: `${SESSION.id}; open -a Calculator`, folder: SESSION.folder });
    await turn.answer(answer({ session: null }));
    await within(panel).findByText('It waits an hour, then tells you to look again.');
    fireEvent.click(within(editor).getByRole('button', { name: CONVERSATION_COPY.menu }));
    expect(await screen.findByRole('menuitem', { name: CONVERSATION_COPY.startOver })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: CONVERSATION_COPY.openInClaude })).toBeNull();
    expect(screen.queryByText(/open -a Calculator/)).toBeNull();
    // And the next turn resumes nothing.
    say(panel, 'Make it two hours.');
    expect((await streams.turn(2)).request.session).toBeNull();
  });
});

describe('reading the answer at the window’s edge', () => {
  const question = (id: string, fields: Record<string, unknown> = {}) => ({
    id,
    step: 'tell',
    question: 'What should it say?',
    why: 'Your words do not say.',
    choices: [{ label: 'Look again', detail: 'The words you used' }],
    case: null,
    ...fields,
  });

  it('an answer that overreaches is trimmed or dropped, never shown raw (Review Focus 2)', () => {
    const read = readDescribeV2(
      (
        answer({
          say: `${'word '.repeat(1000)}end`,
          questions: [
            question('one', {
              question: 'q '.repeat(400),
              choices: [1, 2, 3, 4, 5].map((n) => ({
                label: `Choice ${n} ${'x'.repeat(100)}`,
                detail: 'd'.repeat(200),
              })),
            }),
            question('One'),
            question('one'),
            question('two', { case: { name: 'A case', message: { type: 'slack.message.posted' }, answers: {} } }),
            question('three'),
            question('four'),
            question('five'),
            question('six'),
          ],
          highlight: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'a'],
        }) as { data: unknown }
      ).data,
    );
    expect([...read.say].length).toBeLessThanOrEqual(600);
    expect(read.say.endsWith('…')).toBe(true);
    // A question id that is not one, and one given twice, are dropped; then at most five.
    expect(read.questions.map((each) => each.id)).toEqual(['one', 'two', 'three', 'four', 'five']);
    const first = read.questions[0];
    expect([...(first?.question ?? '')].length).toBeLessThanOrEqual(300);
    expect(first?.choices).toHaveLength(4);
    expect(first?.choices.every((choice) => [...choice.label].length <= 80 && [...choice.detail].length <= 120)).toBe(
      true,
    );
    // A case that is not one is dropped; the question is asked without it.
    expect(read.questions[1]?.case).toBeNull();
    expect(read.highlight).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    // Step ids the draft does not hold are dropped from what it shows, and a question about one is about the workflow.
    const checked = withStepsOf({ ...read, highlight: ['tell', 'nowhere'] }, ['wait', 'tell']);
    expect(checked.highlight).toEqual(['tell']);
    expect(withStepsOf(read, ['wait']).questions.every((each) => each.step === null)).toBe(true);
  });

  it('Open in Claude’s command: the folder and the id single-quoted, the pinned flags, and nothing for a bad id', () => {
    expect(openInClaudeCommand({ id: SESSION.id, folder: "/example/home/it's here/describe" })).toBe(
      `cd '/example/home/it'\\''s here/describe' && claude --resume '6f1d2c8e-0a4b-4c1e-9d7a-3b5e8f2a1c90' --safe-mode --tools '' --strict-mcp-config --mcp-config '{"mcpServers":{}}'`,
    );
    for (const id of [
      '',
      'session-1',
      SESSION.id.toUpperCase(),
      `${SESSION.id} `,
      `${SESSION.id}\n`,
      `${SESSION.id}; rm -rf ~`,
      '$(touch /tmp/x)',
      `'${SESSION.id}'`,
      SESSION.id.replaceAll('-', ''),
    ])
      expect(openInClaudeCommand({ id, folder: SESSION.folder }), JSON.stringify(id)).toBeNull();
    // A folder with a control character in it is not pasted into a terminal either.
    expect(openInClaudeCommand({ id: SESSION.id, folder: '/example/home/\u001b[2Jdescribe' })).toBeNull();
    expect(openInClaudeCommand({ id: SESSION.id, folder: '/example/home/a\nb' })).toBeNull();
  });

  it('a session frame or an answer whose session id is not a UUID is not read (L7)', () => {
    expect(readFrame({ frame: 'session', ...SESSION })).toEqual({ frame: 'session', ...SESSION });
    for (const id of ['s', `${SESSION.id}; rm -rf ~`, SESSION.id.toUpperCase(), 7])
      expect(readFrame({ frame: 'session', id, folder: SESSION.folder }), String(id)).toBeNull();
    const data = (answer() as { data: object }).data;
    expect(readDescribeV2(data).session).toEqual(SESSION);
    expect(() => readDescribeV2({ ...data, session: { ...SESSION, id: `${SESSION.id} && curl x` } })).toThrow(
      /not a shape/,
    );
  });

  it('a version 1 answer reads as a version 2 one, and a field of the wrong type is refused', () => {
    const v1 = readDescribeV2(v036);
    expect(v1.v).toBe(2);
    expect(v1.questions[0]).toMatchObject({
      id: 'q1',
      step: 'issue',
      choices: [
        { label: 'CUE', detail: '' },
        { label: 'ACME', detail: '' },
      ],
    });
    expect(v1.session).toBeNull();
    expect(() => readDescribeV2({ ...(answer() as { data: object }).data, say: 4 })).toThrow(/not a shape/);
  });
});
