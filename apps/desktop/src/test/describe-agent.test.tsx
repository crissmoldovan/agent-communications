/*
 * Describe it as an agent at work (0.37 test round 4, design 2026-10-30 §1, §2, §3.4, §3.5): New workflow opens the
 * start page, with nothing drawn; Start makes the page the conversation, full width, with no canvas until the first
 * draft reads; then the conversation sits beside the canvas, the inspector only while a step is selected, the panes
 * resizable and their widths remembered. The agent's turn draws its stages, thinking, look-ups and words (frames v2) in
 * plain words, a look-up's result as outside text, folded once done; the request carries what it may look things up
 * in; and the test cases it proposes are kept through the workflow's own case path. The streaming call is held by the
 * test (`describe-stream.ts`); no model is asked, and nothing runs.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Call } from '../ipc.ts';
import { printRuleText } from '../rule-text.ts';
import {
  CONVERSATION_COPY,
  QUESTION_COPY,
  REPLY_COPY,
  START_COPY,
  WORK_COPY,
} from '../screens/workflows/conversation/copy.ts';
import { forgetConversations, readForget } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import { VIEWS_COPY } from '../screens/workflows/Views.tsx';
import { WORKFLOW_EDITOR_COPY } from '../screens/workflows/WorkflowEditor.tsx';
import { readPaneWidth } from '../workflows/pane-widths.ts';
import { holdStreams } from './describe-stream.ts';
import { ok } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import {
  box,
  DESIGNER_SLOW,
  nameIt,
  newWorkflow,
  openDesigner,
  openDrafts,
  openLookups,
  polyfillCanvas,
  REMINDERS,
  workflowService,
} from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
beforeEach(forgetConversations);
afterEach(() => {
  try {
    globalThis.localStorage?.clear();
  } catch {
    // A storage the test's window refuses has nothing to clear.
  }
});

const WORDS = 'When Sam asks for a release note in #reports, tell me.';
const SESSION = { id: '6f1d2c8e-0a4b-4c1e-9d7a-3b5e8f2a1c90', folder: '/example/home/state/describe' };

/** The model's draft: reminders, as `helper` would be named, its notice reworded. */
function drafted(ruleId = 'reminders'): string {
  const document = JSON.parse(JSON.stringify(REMINDERS)) as typeof REMINDERS & {
    flow: { steps: { tell: { text: string } } };
  };
  document.ruleId = ruleId;
  document.flow.steps.tell.text = 'Look at the reminder again';
  return printRuleText(document);
}

const MESSAGE = (text: string) => ({
  type: 'slack.message.posted',
  from: 'Sam',
  where: 'reports',
  subject: null,
  text,
  attachments: [],
  account: null,
});

const answer = (fields: Record<string, unknown> = {}) =>
  ok({ ...v037, text: drafted(), say: 'Drafted.', questions: [], highlight: [], session: SESSION, ...fields });

/** A look-up's result, as the CLI's envelope holds what a sender wrote. */
const envelope = (text: string) =>
  `<untrusted-content boundary="b1" field="text">\n${text}\n</untrusted-content boundary="b1">`;

/** `workflow cases run`'s answer: each case given inline ends at tell, through wait. */
const RUN = (names: readonly string[]) => ({
  results: names.map((name) => ({
    caseId: null,
    name,
    ranOn: { version: null, digest: 'a'.repeat(64) },
    started: true,
    path: ['wait', 'tell'],
    steps: [],
    passed: true,
    wentWrongAt: null,
    error: null,
    realJudgeCalls: 0,
  })),
  passed: names.length,
  failed: 0,
  realJudgeCalls: 0,
});

function service(
  run: (call: Extract<Call, { kind: 'eventsWorkflowCasesRun' }>) => unknown = (call) =>
    RUN((call.request.cases ?? []).map((each) => each.name)),
) {
  return workflowService(undefined, {
    eventsWorkflowCasesRun: (call: Call) => run(call as Extract<Call, { kind: 'eventsWorkflowCasesRun' }>),
    eventsWorkflowCaseAdd: (call: Call) => ({
      ...(call as Extract<Call, { kind: 'eventsWorkflowCaseAdd' }>).input,
      id: 'c_0123456789abcdef',
      ruleId: (call as Extract<Call, { kind: 'eventsWorkflowCaseAdd' }>).ruleId,
      createdAt: '2026-10-30T09:00:00.000Z',
      updatedAt: '2026-10-30T09:00:00.000Z',
      last: null,
    }),
  });
}

function say(panel: HTMLElement, text: string): void {
  fireEvent.change(within(panel).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
    target: { value: text },
  });
  fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.send }));
}

const stage = (editor: HTMLElement) =>
  editor.querySelector<HTMLElement>('[data-slot="workflow-editor"]')?.dataset.stage ?? editor.dataset.stage;

describe('the start page', () => {
  it(
    'New workflow opens it: the words, what it may look in, who drafts, and Start; nothing drawn',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      holdStreams(fake.bridge);
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await newWorkflow();
      expect(stage(editor)).toBe('start');
      expect(within(editor).getByRole('heading', { name: START_COPY.heading })).toBeTruthy();
      // No line explaining it (W2): what it is is its ⓘ.
      expect(editor.textContent).not.toContain(START_COPY.lead);
      expect(within(editor).getByRole('button', { name: 'About Describe it' })).toBeTruthy();
      // No example is drawn: no canvas at all.
      expect(editor.querySelector('.react-flow')).toBeNull();
      // Every connected Slack workspace and Gmail inbox, each a toggle in the line's popover, all on.
      const lookups = await openLookups(editor);
      expect(lookups.textContent).toContain(START_COPY.lookIn);
      const toggles = [...lookups.querySelectorAll<HTMLElement>('[data-account]')];
      expect(toggles.map((each) => each.dataset.account).sort()).toEqual(['example/gmail', 'example/slack']);
      expect(toggles.every((each) => each.getAttribute('aria-pressed') === 'true')).toBe(true);
      expect(lookups.querySelector('[data-slot="reads-line"]')?.textContent).toBe(START_COPY.reads);
      fireEvent.keyDown(lookups, { key: 'Escape' });
      // Start waits for words.
      const start = within(editor).getByRole('button', { name: START_COPY.start }) as HTMLButtonElement;
      expect(start.disabled).toBe(true);
      // A key looks nothing up in this release: the look-ups give way to one line. With no workspace to choose it in,
      // who drafts is chosen in its popover.
      const drafts = await openDrafts(editor);
      fireEvent.click(within(drafts).getByRole('button', { name: DESCRIBE_COPY.providerNames.openrouter }));
      await waitFor(() =>
        expect(editor.querySelector('[data-slot="key-no-lookups"]')?.textContent).toBe(START_COPY.keyOnly),
      );
      expect(editor.querySelector('[data-slot="lookups-button"]')).toBeNull();
    },
  );

  it('Start from scratch instead opens the empty designer', DESIGNER_SLOW, async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const editor = await newWorkflow('scratch');
    await waitFor(() => expect(editor.querySelector('[data-gate="trigger"]')).not.toBeNull());
    expect(editor.querySelector('[data-step]')).toBeNull();
    expect(within(editor).getByRole('complementary', { name: 'Steps' })).toBeTruthy();
    expect(stage(editor)).toBe('designer');
  });
});

describe('working, then ready', () => {
  it(
    'Start makes the page the conversation, with no canvas until the first draft reads; then it splits',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      const streams = holdStreams(fake.bridge);
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await newWorkflow({ words: WORDS });
      const turn = await streams.turn(1);
      // The conversation, full width, the person's words at the top; no canvas.
      await waitFor(() => expect(stage(editor)).toBe('working'));
      const panel = within(editor).getByRole('region', { name: DESCRIBE_COPY.title });
      expect(panel.dataset.layout).toBe('full');
      // As the page, it has no header of its own: the page's says it, and holds its menu (round 4 polish).
      expect(within(panel).queryByRole('heading', { level: 3 })).toBeNull();
      expect(within(panel).queryByRole('button', { name: CONVERSATION_COPY.menu })).toBeNull();
      expect(within(editor).getByRole('button', { name: CONVERSATION_COPY.menu })).toBeTruthy();
      expect(panel.querySelector('[data-slot="person-message"]')?.textContent).toContain(WORDS);
      expect(editor.querySelector('.react-flow')).toBeNull();
      await turn.frame({ frame: 'session', ...SESSION });
      await turn.frame({ frame: 'stage', stage: 'reading' });
      await turn.frame({
        frame: 'tool',
        id: 't1',
        name: 'mcp__agentcomms__slack_people',
        input: { workspace: 'example/slack' },
      });
      // What it is doing: the look-up under way, a line of its own with its time, said once — no foot under it
      // (board `describe.html`, Working; the audit: work in progress was said twice).
      const live = panel.querySelector<HTMLElement>('[data-tool="slack_people"]') as HTMLElement;
      expect(live.dataset.state).toBe('running');
      expect(live.querySelector('[data-slot="lookup-title"]')?.textContent).toContain(
        'Listing the people in example/slack',
      );
      expect(live.querySelector('[data-slot="lookup-result"]')?.textContent).toMatch(/^\d+:\d\d$/);
      expect(panel.querySelector('[data-slot="work-tail"]')).toBeNull();
      // The composer says it works.
      expect(
        (within(panel).getByRole('textbox', { name: CONVERSATION_COPY.message }) as HTMLTextAreaElement).placeholder,
      ).toBe(CONVERSATION_COPY.busy);
      // Stop takes Send's place while it works.
      expect(within(panel).getByRole('button', { name: CONVERSATION_COPY.stop })).toBeTruthy();
      expect(within(panel).queryByRole('button', { name: CONVERSATION_COPY.send })).toBeNull();
      await turn.answer(answer({ text: drafted('release-notes') }));
      // The draft reads: the conversation on the left, the canvas in the middle, no inspector yet.
      await waitFor(() => expect(stage(editor)).toBe('ready'));
      const pane = editor.querySelector('[data-slot="workflow-leading"]') as HTMLElement;
      expect(within(pane).getByRole('region', { name: DESCRIBE_COPY.title }).dataset.layout).toBe('pane');
      await box(editor, 'tell');
      expect(editor.querySelector('[data-slot="workflow-side"]')).toBeNull();
      expect(within(editor).queryByRole('complementary', { name: 'Steps' })).toBeNull();
      // The change, never the draft's text: its steps named in words.
      const changes = pane.querySelector('[data-slot="draft-changes"]') as HTMLElement;
      expect(changes.textContent).toContain(REPLY_COPY.drafted(2));
      expect(changes.textContent).toContain("Tell you 'Look at the reminder again'");
      expect(pane.textContent).not.toContain('workflow release-notes, version');
      // One header row over the conversation and its draft (board `describe.html`): back, the title, what it is and who
      // drafts it with the conversation's ⋯, then Done, Save draft and Review and approve…. No toolbar under it, and
      // no header of the conversation's own.
      expect(within(editor).queryByRole('toolbar')).toBeNull();
      const row = editor.querySelector('[data-slot="editor-title"]') as HTMLElement;
      expect(row.querySelector('[data-slot="describe-by"]')?.textContent).toBe(
        `${DESCRIBE_COPY.title} · ${DESCRIBE_COPY.providerNames['claude-cli']}`,
      );
      for (const name of [
        CONVERSATION_COPY.menu,
        VIEWS_COPY.done,
        WORKFLOW_EDITOR_COPY.saveDraft,
        WORKFLOW_EDITOR_COPY.review,
      ])
        expect(within(row).getByRole('button', { name }), name).toBeTruthy();
      expect(editor.querySelectorAll('[data-slot="editor-title"]')).toHaveLength(1);
      expect(within(pane).queryByRole('heading', { level: 3 })).toBeNull();
      expect(within(pane).queryByRole('button', { name: CONVERSATION_COPY.menu })).toBeNull();
      expect(within(pane).queryByRole('button', { name: 'Close' })).toBeNull();
      // Pressing a step there selects it: the inspector opens with its properties, and × closes it. No row of the
      // designer's tools heads it.
      fireEvent.click(changes.querySelector('[data-pick-step="tell"]') as HTMLElement);
      const side = await waitFor(() => {
        const found = editor.querySelector<HTMLElement>('[data-slot="workflow-side"]');
        if (found === null) throw new Error('no inspector yet');
        return found;
      });
      expect(side.querySelector('[data-settings="tell"]')).not.toBeNull();
      for (const name of [/^Properties$/, /^Test/, /^Simpler$/, /^Analyse$/])
        expect(within(side).queryByRole('button', { name }), String(name)).toBeNull();
      fireEvent.click(within(side).getByRole('button', { name: 'Close the properties' }));
      await waitFor(() => expect(editor.querySelector('[data-slot="workflow-side"]')).toBeNull());
      // Done is the way back to the designer — its palette, its toolbar — with the draft and the conversation kept.
      fireEvent.click(within(row).getByRole('button', { name: VIEWS_COPY.done }));
      await waitFor(() => expect(stage(editor)).toBe('designer'));
      expect(within(editor).getByRole('toolbar')).toBeTruthy();
      expect(within(editor).getByRole('complementary', { name: 'Steps' })).toBeTruthy();
      expect(within(editor).queryByRole('region', { name: DESCRIBE_COPY.title })).toBeNull();
      await box(editor, 'tell');
      fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
      const again = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      expect(within(again).getByRole('button', { name: CONVERSATION_COPY.carryOn })).toBeTruthy();
    },
  );

  it('Escape closes the inspector; the widths the seams are left at are remembered', DESIGNER_SLOW, async () => {
    const fake = service();
    holdStreams(fake.bridge, () => answer());
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
    const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
    // Describe it on a saved workflow: the same split, at once.
    expect(stage(editor)).toBe('ready');
    say(panel, 'Make it two hours.');
    await within(panel).findByText('Drafted.');
    fireEvent.click((await box(editor, 'wait')).closest('.react-flow__node') as HTMLElement);
    await waitFor(() => expect(editor.querySelector('[data-settings="wait"]')).not.toBeNull());
    fireEvent.keyDown(editor.querySelector('[data-slot="workflow-canvas"]') as HTMLElement, { key: 'Escape' });
    await waitFor(() => expect(editor.querySelector('[data-slot="workflow-side"]')).toBeNull());
    // The conversation's seam, moved from the keyboard: its width is kept for next time.
    const seam = within(editor).getByRole('separator', { name: 'Resize the conversation' });
    const before = Number(seam.getAttribute('aria-valuenow'));
    fireEvent.keyDown(seam, { key: 'ArrowRight' });
    await waitFor(() => expect(Number(seam.getAttribute('aria-valuenow'))).toBeGreaterThan(before));
    expect(readPaneWidth('conversation')).toBe(Math.round(Number(seam.getAttribute('aria-valuenow'))));
  });

  it(
    'a workflow not named yet is named at its first save, offered as its draft calls itself',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      holdStreams(fake.bridge, () => answer({ text: drafted('release-notes') }));
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await newWorkflow({ words: WORDS });
      await waitFor(() => expect(stage(editor)).toBe('ready'));
      const save = within(editor).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      // Cancel saves nothing.
      fireEvent.click(save);
      const dialog = await screen.findByRole('dialog', { name: 'Name this workflow' });
      expect((within(dialog).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('release-notes');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Name this workflow' })).toBeNull());
      expect(fake.calls('eventsRuleCreate')).toEqual([]);
      // Save names it, and stores it under that name.
      fireEvent.click(save);
      await nameIt('sam-notes');
      await waitFor(() => expect(fake.calls('eventsRuleCreate')).toHaveLength(1));
      const created = fake.calls('eventsRuleCreate')[0] as Extract<Call, { kind: 'eventsRuleCreate' }>;
      expect((created.document as { ruleId: string }).ruleId).toBe('sam-notes');
      expect(await screen.findByRole('region', { name: 'New workflow sam-notes' })).toBeTruthy();
    },
  );
});

describe('the agent at work', () => {
  it(
    'its thinking, its look-ups in plain words with their results, and its words; folded once done',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      const streams = holdStreams(fake.bridge);
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
      const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      say(panel, WORDS);
      const turn = await streams.turn(1);
      await turn.frame({ frame: 'stage', stage: 'reading' });
      await turn.frame({ frame: 'thinking', text: 'Find Sam first.' });
      await turn.frame({
        frame: 'tool',
        id: 't1',
        name: 'mcp__agentcomms__slack_people',
        input: { workspace: 'example/slack' },
      });
      await turn.frame({
        frame: 'tool-result',
        id: 't1',
        ok: true,
        summary: { kind: 'counted', counts: { people: 1 }, newest: null, oldest: null, complete: null, size: 40 },
        content: `1 person\n${envelope('Sam <b>Lee</b>')}`,
      });
      await turn.frame({
        frame: 'tool',
        id: 't2',
        name: 'mcp__agentcomms__slack_search',
        input: { workspace: 'example/slack', query: 'release note from:@sam' },
      });
      await turn.frame({
        frame: 'tool-result',
        id: 't2',
        ok: true,
        summary: {
          kind: 'counted',
          counts: { messages: 14 },
          newest: new Date().toISOString(),
          oldest: null,
          complete: null,
          size: 80,
        },
        content: envelope('Release note please'),
      });
      await turn.frame({ frame: 'text', text: 'Sam asks in `#reports`.' });
      // Thinking, collapsed.
      expect(panel.querySelector('[data-slot="agent-thinking"] button')?.getAttribute('aria-expanded')).toBe('false');
      // While it works, each look-up is a line of its own as it comes, in words (board `describe.html`, Working).
      expect(panel.querySelector('[data-slot="lookups"]')).toBeNull();
      const run = panel.querySelector<HTMLElement>('[data-slot="agent-work"]') as HTMLElement;
      expect([...run.querySelectorAll<HTMLElement>('[data-slot="lookup"]')].map((each) => each.dataset.tool)).toEqual([
        'slack_people',
        'slack_search',
      ]);
      const search = run.querySelector<HTMLElement>('[data-tool="slack_search"]') as HTMLElement;
      expect(search.querySelector('[data-slot="lookup-title"]')?.textContent).toBe(
        'Searched example/slack for "release note" from @sam',
      );
      expect(search.querySelector('[data-slot="lookup-result"]')?.textContent).toBe('14 messages · newest today');
      expect(run.querySelector('[data-tool="slack_people"] [data-slot="lookup-result"]')?.textContent).toBe('1 person');
      // Opened, what came back, as outside text, never markup: one quiet label over it, no code, and the tool's id only
      // as its line's tooltip (round 4 polish).
      const people = run.querySelector<HTMLElement>('[data-tool="slack_people"]') as HTMLElement;
      const line = within(people).getByRole('button');
      expect(line.getAttribute('title')).toBe('slack_people');
      fireEvent.click(line);
      const content = people.querySelector('[data-slot="lookup-content"]') as HTMLElement;
      expect(content.querySelector('[data-slot="lookup-outside"]')?.textContent).toBe(WORK_COPY.fromOutside);
      expect(content.querySelector('[data-slot="from-outside"]')?.textContent).toContain('Sam <b>Lee</b>');
      expect(content.querySelector('b, code, [data-slot="from-outside-label"]')).toBeNull();
      expect(people.textContent).not.toContain('workspace:');
      // Its words, with inline code in mono.
      expect(panel.querySelector('[data-slot="agent-words-streaming"]')?.textContent).toContain('#reports');
      await turn.answer(answer());
      // Done: the work folds under one line, and only its final words show.
      const work = await waitFor(() => {
        const found = panel.querySelector<HTMLElement>('[data-slot="agent-work"][data-folded="true"]');
        if (found === null) throw new Error('not folded yet');
        return found;
      });
      expect(work.textContent).toMatch(/^Worked for \d+s · 2 steps$/);
      expect(panel.querySelector('[data-slot="lookups"]')).toBeNull();
      expect(panel.querySelector('[data-slot="say"]')?.textContent).toBe('Drafted.');
    },
  );

  it('a look-up that fails, or that the turn ended before, says so in words', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
    const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
    say(panel, WORDS);
    const turn = await streams.turn(1);
    await turn.frame({ frame: 'tool', id: 't1', name: 'mcp__agentcomms__gmail_search', input: { query: 'from:sam' } });
    await turn.frame({
      frame: 'tool-result',
      id: 't1',
      ok: false,
      summary: { kind: 'error', code: null, size: 7 },
      content: 'refused',
    });
    await turn.frame({
      frame: 'tool',
      id: 't2',
      name: 'mcp__agentcomms__gmail_thread_get',
      input: { inbox: 'example/gmail', threadId: 'x' },
    });
    await turn.stopped();
    fireEvent.click(
      panel.querySelector('[data-slot="agent-work"] [data-slot="work-collapse"] > button') as HTMLElement,
    );
    fireEvent.click(
      within(panel.querySelector('[data-slot="lookups"]') as HTMLElement).getAllByRole('button')[0] as HTMLElement,
    );
    expect(panel.querySelector('[data-tool="gmail_search"]')?.getAttribute('data-state')).toBe('failed');
    // Refused, it never says it searched: it says it couldn't look.
    expect(panel.querySelector('[data-tool="gmail_search"] [data-slot="lookup-title"]')?.textContent).toBe(
      WORK_COPY.couldNot,
    );
    expect(panel.querySelector('[data-tool="gmail_search"] [data-slot="lookup-result"]')?.textContent).toBe(
      WORK_COPY.failed,
    );
    expect(panel.querySelector('[data-tool="gmail_thread_get"] [data-slot="lookup-result"]')?.textContent).toBe(
      'Not answered: the turn ended first',
    );
  });
});

describe('what it may look things up in', () => {
  it('the request carries the accounts left on, with your Claude; none with a key', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge, () => answer());
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await newWorkflow();
    // One turned off for this conversation, in the line's popover.
    fireEvent.click((await openLookups(editor)).querySelector('[data-account="example/gmail"]') as HTMLElement);
    fireEvent.change(within(editor).getByRole('textbox', { name: 'What should happen' }), { target: { value: WORDS } });
    fireEvent.click(within(editor).getByRole('button', { name: START_COPY.start }));
    expect((await streams.turn(1)).request.lookups).toEqual({ accounts: ['example/slack'] });
    // No chips under the composer (the audit: no AI choice in it): what it may read is the conversation's ⋯, each
    // account a switch, the one turned off unticked.
    const page = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="conversation"]');
      if (found === null) throw new Error('no conversation yet');
      return found;
    });
    expect(page.querySelector('[data-slot="composer-chips"], [data-slot="composer-provider"]')).toBeNull();
    fireEvent.click(within(editor).getByRole('button', { name: CONVERSATION_COPY.menu }));
    const items = await screen.findAllByRole('menuitemcheckbox');
    expect(items.map((each) => [each.dataset.looksIn, each.getAttribute('aria-checked')])).toEqual([
      ['example/gmail', 'false'],
      ['example/slack', 'true'],
    ]);
  });

  it('a key provider, or every account off, sends no look-ups', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge, () => answer());
    renderApp(fake.bridge, { screen: 'workflows' });
    let editor = await newWorkflow();
    const lookups = await openLookups(editor);
    for (const each of lookups.querySelectorAll<HTMLElement>('[data-account]')) fireEvent.click(each);
    fireEvent.change(within(editor).getByRole('textbox', { name: 'What should happen' }), { target: { value: WORDS } });
    fireEvent.click(within(editor).getByRole('button', { name: START_COPY.start }));
    expect((await streams.turn(1)).request.lookups).toBeNull();
    fireEvent.click(within(editor).getByRole('button', { name: 'All workflows' }));
    editor = await newWorkflow();
    fireEvent.click(
      within(await openDrafts(editor)).getByRole('button', { name: DESCRIBE_COPY.providerNames.anthropic }),
    );
    fireEvent.change(within(editor).getByRole('textbox', { name: 'What should happen' }), { target: { value: WORDS } });
    fireEvent.click(within(editor).getByRole('button', { name: START_COPY.start }));
    const second = await streams.turn(2);
    expect(second.call.provider).toBe('anthropic');
    expect(second.request.lookups).toBeNull();
  });
});

describe('the test cases it proposes', () => {
  const CASES = [
    { name: 'Sam asks', message: MESSAGE('Release note please'), answers: {} },
    { name: 'Sam says <b>thanks</b>', message: MESSAGE('Thanks'), answers: {} },
    // A Slack sender and place as the agent writes them, by id (owner feedback 2026-11-04), said by name (2026-11-06).
    {
      name: 'Someone else asks',
      message: { ...MESSAGE('Release note?'), from: 'Alex <U0EXAMPLE3>', where: '<D0EXAMPLE3>' },
      answers: {},
    },
  ];

  it(
    '"It suggests 3 test cases": each shown first — its name, what it should do, its sender — all ticked; Keep 3 adds them',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      holdStreams(fake.bridge, () => answer({ cases: CASES }));
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
      const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      say(panel, WORDS);
      const offer = await within(panel).findByRole('region', { name: REPLY_COPY.proposed(3) });
      // Nothing is kept unseen (security review L6): every case is shown, ticked, before Keep.
      const shown = [...offer.querySelectorAll<HTMLElement>('[data-proposed-case]')];
      expect(shown).toHaveLength(3);
      expect(
        within(offer)
          .getAllByRole('checkbox')
          .every((box) => box.getAttribute('aria-checked') === 'true'),
      ).toBe(true);
      // A case that doesn't say what it should do is played out on the draft, kept nowhere, and says what the draft
      // does with it — never as if that were what it should do (owner feedback 2026-11-04).
      await waitFor(() =>
        expect(shown[0]?.querySelector('[data-slot="proposed-outcome"]')?.textContent).toBe(
          "On this draft it ends at Tell you 'Look at the reminder again'",
        ),
      );
      expect(shown[0]?.querySelector('[data-slot="proposed-message"]')?.textContent).toBe('From Sam in reports');
      expect(shown[2]?.querySelector('[data-slot="proposed-message"]')?.textContent).toBe(
        'From Alex in a direct message',
      );
      // The model's and the sender's words are outside text.
      expect(shown[1]?.textContent).toContain('Sam says <b>thanks</b>');
      expect(offer.querySelector('b')).toBeNull();
      expect(fake.calls('eventsWorkflowCaseAdd')).toEqual([]);
      fireEvent.click(within(offer).getByRole('button', { name: REPLY_COPY.keepSome(3) }));
      expect(await within(panel).findByText(REPLY_COPY.keptProposed(3))).toBeTruthy();
      const added = fake.calls('eventsWorkflowCaseAdd') as Extract<Call, { kind: 'eventsWorkflowCaseAdd' }>[];
      expect(added.map((call) => call.input.name)).toEqual(CASES.map((each) => each.name));
      expect(added[0]).toMatchObject({
        ruleId: 'reminders',
        input: {
          message: CASES[0]?.message,
          realJudges: false,
          source: { kind: 'conversation' },
          expect: { kind: 'ends-at', step: 'tell', through: [] },
        },
      });
      // Each run inline on the draft, kept nowhere, all three cases in one call — one events CLI, not three.
      const runs = fake.calls('eventsWorkflowCasesRun') as Extract<Call, { kind: 'eventsWorkflowCasesRun' }>[];
      expect(
        runs.every((call) => call.ruleId === null && call.request.keep === false && !call.request.realJudges),
      ).toBe(true);
      expect(runs.map((call) => call.request.cases?.length)).toEqual([3, 3]);
    },
  );

  it(
    'come last (owner feedback 2026-11-03): held while it asks, one quiet line saying so; offered once it is finished',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      const asks = {
        id: 'tell-how',
        step: 'tell',
        question: 'What should it say?',
        why: 'Your words do not say.',
        choices: [{ label: 'Look again', detail: 'The words you used' }],
        case: null,
      };
      holdStreams(fake.bridge, (n) => (n === 1 ? answer({ cases: CASES, questions: [asks] }) : answer()));
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
      const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      say(panel, WORDS);
      // While it asks, its question is the one thing to do: the cases wait, unplayed, and one line says they will come.
      expect(await within(panel).findByText(REPLY_COPY.proposedLater(3))).toBeTruthy();
      expect(within(panel).queryByRole('region', { name: REPLY_COPY.proposed(3) })).toBeNull();
      expect(fake.calls('eventsWorkflowCasesRun')).toEqual([]);
      // Answered, the next turn asks nothing and its draft checks: the cases the first suggested come, under it.
      fireEvent.click(await within(panel).findByRole('button', { name: QUESTION_COPY.skip }));
      fireEvent.click(await within(panel).findByRole('button', { name: QUESTION_COPY.send }));
      const offer = await within(panel).findByRole('region', { name: REPLY_COPY.proposed(3) });
      expect(offer.querySelectorAll('[data-proposed-case]')).toHaveLength(3);
      expect(within(panel).queryByText(REPLY_COPY.proposedLater(3))).toBeNull();
      const turns = panel.querySelectorAll('[data-slot="agent-turn"]');
      expect(turns).toHaveLength(2);
      expect(turns[1]?.contains(offer)).toBe(true);
      await waitFor(() => expect(fake.calls('eventsWorkflowCasesRun')).toHaveLength(1));
      // No box round any of the agent's parts (owner feedback 2026-11-04): they sit in the turn's flow, as its words do.
      const boxed = /(^|\s)(border|rounded-(control|surface|overlay)|bg-(bg|sunken|surface-\d))(\s|$)/u;
      const parts = [
        ...(turns[1]?.querySelectorAll(
          '[data-slot="draft-changes"], [data-slot="proposed-cases"], [data-slot="agent-work"], [data-slot="lookup"]',
        ) ?? []),
      ];
      expect(parts.length).toBeGreaterThan(0);
      for (const part of parts) expect(part.className).not.toMatch(boxed);
    },
  );

  it(
    'each says what it should do and whether the draft does it now; one that did not start says what the trigger looks for (owner feedback 2026-11-04)',
    DESIGNER_SLOW,
    async () => {
      const unmet = [{ path: '/author/userId', op: 'equals', value: 'U0DAVID01', caseSensitive: false }];
      const SAID = [
        {
          name: 'David asks for an upload',
          message: { ...MESSAGE('Upload please'), from: 'David' },
          answers: {},
          expect: { kind: 'ends-at', step: 'tell', through: [] },
        },
        { name: 'Someone else writes', message: MESSAGE('Hello'), answers: {}, expect: { kind: 'not-started' } },
      ];
      // Neither starts the draft: the first should, the second shouldn't.
      const fake = service((call) => {
        const results = (call.request.cases ?? []).map((each) => ({
          caseId: null,
          name: each.name,
          ranOn: { version: null, digest: 'a'.repeat(64) },
          started: false,
          path: [],
          steps: [],
          passed: each.expect.kind === 'not-started',
          wentWrongAt: each.expect.kind === 'not-started' ? null : 'trigger',
          error: null,
          realJudgeCalls: 0,
          unmet,
        }));
        return { results, passed: 1, failed: 1, realJudgeCalls: 0 };
      });
      holdStreams(fake.bridge, () => answer({ cases: SAID }));
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
      const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      say(panel, WORDS);
      const offer = await within(panel).findByRole('region', { name: REPLY_COPY.proposed(2) });
      const [should, shouldNot] = [...offer.querySelectorAll<HTMLElement>('[data-proposed-case]')];
      const slot = (row: HTMLElement | undefined, name: string) =>
        row?.querySelector(`[data-slot="${name}"]`)?.textContent ?? null;
      // What it should do is the agent's word, said first.
      expect(slot(should, 'proposed-outcome')).toBe("Should end at Tell you 'Look at the reminder again'");
      expect(slot(shouldNot, 'proposed-outcome')).toBe(REPLY_COPY.notStarted);
      // Then whether the draft does it now, and for one that didn't start, what the trigger looks for.
      await waitFor(() =>
        expect(slot(should, 'proposed-now')).toBe(`${REPLY_COPY.notYet} ${REPLY_COPY.itDoesNotStart}`),
      );
      expect(slot(should, 'proposed-unmet')).toMatch(new RegExp(`^${REPLY_COPY.triggerLooksFor} .*U0DAVID01`, 'u'));
      expect(slot(shouldNot, 'proposed-now')).toBe(REPLY_COPY.doesNow);
      expect(slot(shouldNot, 'proposed-unmet')).toBeNull();
      // The run carries what each should do, so the event service says whether it passes.
      const runs = fake.calls('eventsWorkflowCasesRun') as Extract<Call, { kind: 'eventsWorkflowCasesRun' }>[];
      expect(runs[0]?.request.cases?.map((each) => each.expect)).toEqual(SAID.map((each) => each.expect));
      // Kept as the agent said, not as the draft happens to do it: the first is kept failing, and says so.
      fireEvent.click(within(offer).getByRole('button', { name: REPLY_COPY.keepSome(2) }));
      expect(await within(panel).findByText(REPLY_COPY.keptProposed(2))).toBeTruthy();
      const added = fake.calls('eventsWorkflowCaseAdd') as Extract<Call, { kind: 'eventsWorkflowCaseAdd' }>[];
      expect(added.map((call) => call.input.expect)).toEqual(SAID.map((each) => each.expect));
    },
  );

  it('keeps only the ones left ticked', DESIGNER_SLOW, async () => {
    const fake = service();
    holdStreams(fake.bridge, () => answer({ cases: CASES }));
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
    const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
    say(panel, WORDS);
    const offer = await within(panel).findByRole('region', { name: REPLY_COPY.proposed(3) });
    fireEvent.click(within(offer.querySelector('[data-proposed-case="1"]') as HTMLElement).getByRole('checkbox'));
    fireEvent.click(within(offer).getByRole('button', { name: REPLY_COPY.keepSome(2) }));
    expect(await within(panel).findByText(REPLY_COPY.keptProposed(2))).toBeTruthy();
    expect(
      (fake.calls('eventsWorkflowCaseAdd') as Extract<Call, { kind: 'eventsWorkflowCaseAdd' }>[]).map(
        (call) => call.input.name,
      ),
    ).toEqual(['Sam asks', 'Someone else asks']);
  });
});

describe('forgetting a conversation', () => {
  it(
    'asks first, in one line, then removes its Claude session with what it read, and starts afresh',
    DESIGNER_SLOW,
    async () => {
      const fake = workflowService(undefined, {
        eventsWorkflowDescribeForget: { session: SESSION.id, forgotten: true, removed: [`${SESSION.id}.jsonl`] },
      });
      holdStreams(fake.bridge, () => answer());
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
      const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      say(panel, WORDS);
      await within(panel).findByText('Drafted.');
      fireEvent.click(within(editor).getByRole('button', { name: CONVERSATION_COPY.menu }));
      fireEvent.click(await screen.findByRole('menuitem', { name: CONVERSATION_COPY.forget }));
      const confirm = await screen.findByRole('alertdialog', { name: CONVERSATION_COPY.forgetTitle });
      expect(confirm.textContent).toContain(CONVERSATION_COPY.forgetBody);
      // Keep it forgets nothing.
      fireEvent.click(within(confirm).getByRole('button', { name: CONVERSATION_COPY.keepIt }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(fake.calls('eventsWorkflowDescribeForget')).toEqual([]);
      fireEvent.click(within(editor).getByRole('button', { name: CONVERSATION_COPY.menu }));
      fireEvent.click(await screen.findByRole('menuitem', { name: CONVERSATION_COPY.forget }));
      const again = await screen.findByRole('alertdialog', { name: CONVERSATION_COPY.forgetTitle });
      fireEvent.click(within(again).getByRole('button', { name: CONVERSATION_COPY.forgetConfirm }));
      await waitFor(() =>
        expect(fake.calls('eventsWorkflowDescribeForget')).toEqual([
          { kind: 'eventsWorkflowDescribeForget', session: SESSION.id },
        ]),
      );
      // What it did is said beside its ⋯, on the page's header row.
      expect(await within(editor).findByText(CONVERSATION_COPY.forgotten)).toBeTruthy();
      expect(panel.querySelector('[data-slot="person-message"]')).toBeNull();
    },
  );
});

describe('what Forget says', () => {
  it('reads the CLI’s answer: forgotten, nothing to forget, or one it can’t read', () => {
    expect(
      readForget({ session: SESSION.id, forgotten: true, removed: [`${SESSION.id}.jsonl`, `${SESSION.id}/`] }),
    ).toEqual({ forgotten: true, removed: [`${SESSION.id}.jsonl`, `${SESSION.id}/`] });
    expect(readForget({ session: SESSION.id, forgotten: false, removed: [] })).toEqual({
      forgotten: false,
      removed: [],
    });
    for (const bad of [
      null,
      [],
      { forgotten: 'yes', removed: [] },
      { forgotten: true },
      { forgotten: false, removed: ['x'] },
    ])
      expect(readForget(bad), JSON.stringify(bad)).toBeNull();
  });

  it('says there was nothing to forget when the CLI found none', DESIGNER_SLOW, async () => {
    const fake = workflowService(undefined, {
      eventsWorkflowDescribeForget: { session: SESSION.id, forgotten: false, removed: [] },
    });
    holdStreams(fake.bridge, () => answer());
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
    const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
    say(panel, WORDS);
    await within(panel).findByText('Drafted.');
    fireEvent.click(within(editor).getByRole('button', { name: CONVERSATION_COPY.menu }));
    fireEvent.click(await screen.findByRole('menuitem', { name: CONVERSATION_COPY.forget }));
    const confirm = await screen.findByRole('alertdialog', { name: CONVERSATION_COPY.forgetTitle });
    fireEvent.click(within(confirm).getByRole('button', { name: CONVERSATION_COPY.forgetConfirm }));
    expect(await within(editor).findByText(CONVERSATION_COPY.nothingToForget)).toBeTruthy();
    expect(within(editor).queryByText(CONVERSATION_COPY.forgotten)).toBeNull();
  });
});

describe('a look-up that was refused', () => {
  it('says it couldn’t look, and why, never that it looked things up (security review L3)', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await newWorkflow();
    // One account turned off: the agent asks for it anyway, and the gateway refuses.
    fireEvent.click((await openLookups(editor)).querySelector('[data-account="example/gmail"]') as HTMLElement);
    fireEvent.change(within(editor).getByRole('textbox', { name: 'What should happen' }), { target: { value: WORDS } });
    fireEvent.click(within(editor).getByRole('button', { name: START_COPY.start }));
    const turn = await streams.turn(1);
    const refusal = { kind: 'error', code: 'USAGE', size: 90 };
    await turn.frame({
      frame: 'tool',
      id: 't1',
      name: 'gmail_search',
      input: { inboxes: ['example/gmail'], query: 'x' },
    });
    await turn.frame({
      frame: 'tool-result',
      id: 't1',
      ok: false,
      summary: refusal,
      content: '{"error":{"code":"USAGE"}}',
    });
    await turn.frame({
      frame: 'tool',
      id: 't2',
      name: 'gmail_message_get',
      input: { inbox: 'example/gmail', messageId: 'm' },
    });
    await turn.frame({ frame: 'tool-result', id: 't2', ok: false, summary: refusal, content: null });
    const panel = within(editor).getByRole('region', { name: DESCRIBE_COPY.title });
    // While it works, each look-up is its own line: none of them says it looked things up.
    const run = panel.querySelector<HTMLElement>('[data-slot="agent-work"]') as HTMLElement;
    expect(run.textContent).not.toContain(WORK_COPY.lookedUp);
    expect(run.textContent).not.toContain('Searched');
    const first = run.querySelector<HTMLElement>('[data-tool="gmail_search"]') as HTMLElement;
    expect(first.dataset.state).toBe('failed');
    expect(first.querySelector('[data-slot="lookup-title"]')?.textContent).toBe('Couldn’t look in example/gmail');
    expect(first.querySelector('[data-slot="lookup-result"]')?.textContent).toBe(WORK_COPY.notChosen);
  });
});
