/*
 * The Test panel (0.37 round 3, plan UB1, spec §2.5, board 5): Test replaces Try it in the toolbar and opens the
 * workflow's test cases — each a row with its ✓ or ✗ (and "passes" or "fails" for a screen reader), its name, its
 * message's first line, what it should do and where it came from. Run all runs them on the draft, each judge answered
 * by the case and none asked for real, and the toolbar says the score; pressing a case runs it and the canvas lights its
 * path, numbered, each step's outcome beside it, under a strip that says why a failed case failed. The panel is a stack
 * of pages (owner feedback 2026-11-03): a case opens on its own page, Run plays it out a step at a time, and a step opens
 * its own page, each with its way back. New case starts from
 * the trigger's catalogue example, so a quick try is one press. A real message is outside text everywhere it shows. An
 * unsaved workflow's cases are held until its first save, and a failed case can be handed to Describe it. Every answer
 * is a fixture: nothing runs, and nothing is sent.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CATALOGUE } from '../../../../packages/events/src/catalogue/index.ts';
import type { Call } from '../ipc.ts';
import { CONVERSATION_COPY } from '../screens/workflows/conversation/copy.ts';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import { FORM_COPY, TEST_COPY } from '../screens/workflows/test/copy.ts';
import { CATALOGUE_STARTS } from '../screens/workflows/test/model.ts';
import { WORKFLOW_MENU_COPY } from '../screens/workflows/WorkflowMenu.tsx';
import type { WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import { casesService, ran, step, written } from './cases-bridge.ts';
import { renderApp } from './render.tsx';
import { box, DESIGNER_SLOW, openDesigner, polyfillCanvas } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
beforeEach(forgetConversations);

const WAIT = 'Wait 1 hour, up to 1 hour';
const TELL = "Tell you 'Time to look at it again'";

const toolbar = (editor: HTMLElement) => within(editor).getByRole('toolbar', { name: 'The workflow’s tools' });

async function openTest(editor: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(toolbar(editor)).getByRole('button', { name: TEST_COPY.test }));
  return within(editor).findByRole('region', { name: TEST_COPY.title });
}

/** The rows of the list, once `count` are shown. */
async function rows(panel: HTMLElement, count: number): Promise<HTMLElement[]> {
  return waitFor(() => {
    const found = [...panel.querySelectorAll<HTMLElement>('[data-case]')];
    if (found.length !== count) throw new Error(`${found.length} rows, not ${count}`);
    return found;
  });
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

const runs = (service: ReturnType<typeof casesService>) =>
  service.calls('eventsWorkflowCasesRun') as Extract<Call, { kind: 'eventsWorkflowCasesRun' }>[];

describe('the Test panel', () => {
  it(
    'Test replaces Try it; the list says each case in words; Run all marks them and the toolbar says the score',
    DESIGNER_SLOW,
    async () => {
      const service = casesService([written('Comes in on time', 'tell'), written('From a stranger', null)], {
        run: (input) =>
          input.expect.kind === 'not-started'
            ? ran(input.name, [step('wait', 'wait', 'elapsed'), step('tell', 'notify', 'sent')], { passed: false })
            : ran(input.name, [step('wait', 'wait', 'elapsed'), step('tell', 'notify', 'sent')]),
      });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      expect(within(toolbar(editor)).queryByRole('button', { name: 'Try it' })).toBeNull();
      const panel = await openTest(editor);
      expect(panel.closest('[data-slot="workflow-side"]')).not.toBeNull();
      const [first, second] = await rows(panel, 2);
      // One row (board `workflow-tools.html`): its name and count; each case a calm row (L4).
      expect(within(panel).getByRole('heading', { name: TEST_COPY.title })).toBeTruthy();
      expect(panel.querySelector('[data-slot="case-count"]')?.textContent).toBe('2');
      expect(first?.querySelector('[data-slot="case-name"]')?.textContent).toBe('Comes in on time');
      expect(first?.querySelector('[data-slot="case-expect"]')?.textContent).toBe(TEST_COPY.endsAtWords('Notify me'));
      expect(first?.querySelector('[data-slot="case-source"]')).toBeNull();
      expect(second?.querySelector('[data-slot="case-expect"]')?.textContent).toBe(TEST_COPY.doesNotStart);
      // Not run yet: no mark of passing or failing, and no score.
      expect(first?.querySelector('[data-slot="case-mark"]')?.textContent).toBe('Not run');
      expect(editor.querySelector('[data-slot="case-score"]')).toBeNull();
      expect(panel.textContent).not.toContain('Nothing is sent, started or written in a test.');

      fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.runAll }));
      await waitFor(() =>
        expect(editor.querySelector('[data-slot="case-score"]')?.textContent).toBe('1 of 2 cases pass'),
      );
      // On the draft as it stands, both kept cases by id, each one's last result written, no judge asked.
      expect(runs(service)).toHaveLength(1);
      expect(runs(service)[0]).toMatchObject({
        ruleId: 'reminders',
        request: { caseIds: service.kept.map((each) => each.id), cases: null, realJudges: false, keep: true },
      });
      expect(JSON.stringify(runs(service)[0]?.request.document)).toContain('Time to look at it again');
      const [passing, failing] = await rows(panel, 2);
      expect(passing?.querySelector('[data-slot="case-mark"]')?.getAttribute('data-verdict')).toBe('passes');
      expect(passing?.querySelector('[data-slot="case-mark"]')?.textContent).toBe('Passes');
      expect(failing?.querySelector('[data-slot="case-mark"]')?.textContent).toBe('Fails');
    },
  );

  it(
    "a run that didn't start says what the trigger looks for that the message missed (owner feedback 2026-11-04)",
    DESIGNER_SLOW,
    async () => {
      const unmet = [{ path: '/author/userId', op: 'equals', value: 'U0DAVID01', caseSensitive: false }];
      const service = casesService([written('David asks', 'tell')], {
        run: (input) => ran(input.name, [], { passed: false, wentWrongAt: 'trigger', unmet }),
      });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openTest(editor);
      const [row] = await rows(panel, 1);
      fireEvent.click(row as HTMLElement);
      const detail = await within(panel).findByRole('region', { name: TEST_COPY.detail });
      fireEvent.click(within(detail).getByRole('button', { name: TEST_COPY.runIt }));
      const run = await within(panel).findByRole('region', { name: TEST_COPY.runTitle });
      await waitFor(() =>
        expect(run.querySelector('[data-slot="run-started"]')?.textContent).toBe(TEST_COPY.notStartedLine),
      );
      expect(run.querySelector('[data-slot="run-unmet"]')?.textContent).toMatch(
        new RegExp(`^${TEST_COPY.triggerLooksFor} .*U0DAVID01`, 'u'),
      );
    },
  );

  it(
    'a case opens on its page; Run plays it out a step at a time; a step opens its page; back goes back',
    DESIGNER_SLOW,
    async () => {
      const service = casesService([written('Comes in twice', 'tell')], {
        run: (input) =>
          ran(input.name, [step('wait', 'wait', 'elapsed', 'Would wait an hour')], {
            passed: false,
            wentWrongAt: 'wait',
          }),
      });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openTest(editor);
      const [row] = await rows(panel, 1);
      fireEvent.click(row as HTMLElement);
      // Pressing a case opens it under the list (board `workflow-tools.html`): nothing runs until Run it.
      const detail = await within(panel).findByRole('region', { name: TEST_COPY.detail });
      expect(detail.querySelector('[data-slot="case-last"]')?.textContent).toBe(TEST_COPY.lastNotRun);
      expect(panel.querySelector('[data-case]')?.getAttribute('aria-current')).toBe('true');
      expect(runs(service)).toEqual([]);
      fireEvent.click(within(detail).getByRole('button', { name: TEST_COPY.runIt }));
      const run = await within(panel).findByRole('region', { name: TEST_COPY.runTitle });
      // Played out a step at a time, each step's outcome and what it would do; then what it came to.
      const played = await within(run).findByRole('button', { name: TEST_COPY.openStep(1) });
      expect(played.textContent).toContain(WAIT);
      expect(played.querySelector('[data-slot="run-outcome"]')?.textContent).toBe('elapsed');
      expect(played.textContent).toContain('Would wait an hour');
      expect(run.querySelector('[data-slot="run-started"]')?.textContent).toBe(TEST_COPY.started);
      await waitFor(() =>
        expect(run.querySelector('[data-slot="case-verdict"]')?.textContent).toContain('Case 1 failed:'),
      );
      expect(within(run).getByRole('heading', { name: TEST_COPY.failsTitle })).toBeTruthy();
      const strip = await within(editor).findByRole('status', { name: TEST_COPY.strip });
      await waitFor(() =>
        expect(strip.textContent).toBe(
          `Case 1 failed: Expected to end at ${TELL}; it ended at ${WAIT}. It went another way at ${WAIT}.`,
        ),
      );
      expect(runs(service)[0]?.request.caseIds).toEqual([service.kept[0]?.id]);
      // The path on the canvas: lit, numbered, the outcome beside its number.
      const wait = (await box(editor, 'wait')).closest<HTMLElement>('.react-flow__node') as HTMLElement;
      await waitFor(() => expect(wait.querySelector('[data-step="wait"]')?.getAttribute('data-lit')).toBe('true'));
      expect(wait.querySelector('[data-slot="path-mark"]')?.textContent).toBe('①');
      expect(wait.querySelector('[data-slot="path-outcome"]')?.textContent).toBe('elapsed');
      expect(editor.querySelector('[data-step="tell"]')?.getAttribute('data-lit')).toBeNull();
      // A step opens its own page: what it would do, and what comes after it.
      fireEvent.click(played);
      const stepPage = await within(panel).findByRole('region', { name: TEST_COPY.stepTitle(1) });
      expect(within(stepPage).getByRole('region', { name: TEST_COPY.wouldDo }).textContent).toContain(
        'Would wait an hour',
      );
      expect(stepPage.querySelector('[data-slot="step-next"]')?.textContent).toBe(TEST_COPY.endsHere);
      expect(stepPage.querySelector('[data-slot="step-answered"]')).toBeNull();
      // Back to the run, played out already and shown whole; back to the case, which says how its last run went; back to
      // the list.
      fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.backToRun }));
      const again = await within(panel).findByRole('region', { name: TEST_COPY.runTitle });
      expect(again.querySelectorAll('[data-slot="run-step"]')).toHaveLength(1);
      expect(again.querySelector('[data-slot="case-verdict"]')).not.toBeNull();
      fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.backToCase }));
      const reopened = await within(panel).findByRole('region', { name: TEST_COPY.detail });
      expect(reopened.querySelector('[data-slot="case-last"]')?.getAttribute('data-verdict')).toBe('fails');
      await rows(panel, 1);
      expect(runs(service)).toHaveLength(1);
      // Nothing was stored, enabled or sent to test it.
      for (const kind of [
        'eventsRuleUpdate',
        'eventsRuleEnable',
        'eventsTargetUpdate',
        'eventsWorkflowCaseAdd',
      ] as const)
        expect(service.calls(kind), kind).toEqual([]);
      // Escape leaves Test: the properties come back, and the canvas is no longer lit.
      fireEvent.keyDown(panel, { key: 'Escape' });
      await waitFor(() => expect(within(editor).queryByRole('region', { name: TEST_COPY.title })).toBeNull());
      expect(editor.querySelector('[data-step="wait"]')?.getAttribute('data-lit')).toBeNull();
      expect(within(editor).queryByRole('status', { name: TEST_COPY.strip })).toBeNull();
    },
  );

  it('a judge answers as the case says: nothing asks one for real', DESIGNER_SLOW, async () => {
    // A case kept elsewhere that asks for real judges is still run with each judge answered by the case.
    const service = casesService([
      { ...written('Asks for a change', 'tell'), realJudges: true, ruleId: 'client-asks' },
    ]);
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await openDesigner('client-asks');
    const panel = await openTest(editor);
    await rows(panel, 1);
    fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.runAll }));
    await waitFor(() => expect(runs(service)).toHaveLength(1));
    expect(runs(service)[0]?.request.realJudges).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    // The form offers no real judges: the judge is answered by the case.
    fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.newCase }));
    const form = await within(editor).findByRole('region', { name: FORM_COPY.newTitle });
    expect(within(form).queryByRole('checkbox')).toBeNull();
    expect(form.textContent).not.toContain('Ask the judges');
    expect(form.querySelector('[data-answer="agentic"]')).not.toBeNull();
    fireEvent.click(within(form).getByRole('button', { name: FORM_COPY.saveShort }));
    await waitFor(() => expect(service.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
    expect(service.calls('eventsWorkflowCaseAdd')[0]).toMatchObject({ input: { realJudges: false } });
  });

  it(
    'New case starts from the catalogue example; one press tries it; its answers and what should happen are kept',
    DESIGNER_SLOW,
    async () => {
      const service = casesService([], {
        run: (input) => ran(input.name, [step('route', 'route', 'none'), step('tell', 'notify', 'sent')]),
      });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      const panel = await openTest(editor);
      fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.newCase }));
      const form = await within(editor).findByRole('region', { name: FORM_COPY.newTitle });
      // The trigger's catalogue example, ready to try.
      expect((within(form).getByRole('textbox', { name: FORM_COPY.text }) as HTMLTextAreaElement).value).toBe('Hello');
      expect((within(form).getByRole('textbox', { name: FORM_COPY.name }) as HTMLInputElement).value).toBe('Case 1');
      // The steps that look outside answer as chosen; the judge before the steps too. A notice and a raise don't.
      const answered = [...form.querySelectorAll<HTMLElement>('[data-answer]')].map((each) => each.dataset.answer);
      expect(answered).toContain('agentic');
      expect(answered).toContain('route');
      expect(answered).toContain('find');
      expect(answered).not.toContain('tell');
      expect(answered).not.toContain('found');
      fireEvent.click(within(form).getByRole('button', { name: FORM_COPY.tryIt }));
      await waitFor(() => expect(runs(service)).toHaveLength(1));
      // Inline, kept nowhere, no judge asked, the catalogue's words and each answer's first outcome.
      expect(runs(service)[0]).toMatchObject({
        ruleId: null,
        request: { caseIds: null, realJudges: false, keep: false },
      });
      const tried = runs(service)[0]?.request.cases?.[0];
      expect(tried?.message).toEqual({
        type: 'slack.message.posted',
        from: '',
        where: null,
        subject: null,
        text: 'Hello',
        attachments: [],
        account: null,
      });
      expect(tried?.answers).toMatchObject({ agentic: 'yes', route: 'chosen' });
      // The canvas lights the try's path.
      await waitFor(() => expect(editor.querySelector('[data-step="route"]')?.getAttribute('data-lit')).toBe('true'));
      // Changed: Pick the project answers none, and it shouldn't start.
      const route = form.querySelector<HTMLElement>('[data-answer="route"]') as HTMLElement;
      const said = route.querySelector('span')?.textContent ?? '';
      expect(within(route).getByRole('combobox').getAttribute('aria-label')).toBe(FORM_COPY.answerOf(said));
      await choose(route, FORM_COPY.answerOf(said), 'none');
      fireEvent.change(within(form).getByRole('textbox', { name: FORM_COPY.from }), { target: { value: 'Sam' } });
      fireEvent.click(within(form).getByRole('radio', { name: FORM_COPY.notStart }));
      fireEvent.click(within(form).getByRole('button', { name: FORM_COPY.saveShort }));
      await waitFor(() => expect(service.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
      expect(service.calls('eventsWorkflowCaseAdd')[0]).toMatchObject({
        ruleId: 'client-asks',
        input: {
          name: 'Case 1',
          message: { from: 'Sam', text: 'Hello' },
          answers: { route: 'none', agentic: 'yes' },
          realJudges: false,
          expect: { kind: 'not-started' },
          source: { kind: 'written' },
        },
      });
      const list = await within(editor).findByRole('region', { name: TEST_COPY.title });
      const [row] = await rows(list, 1);
      expect(row?.querySelector('[data-slot="case-expect"]')?.textContent).toBe(TEST_COPY.doesNotStart);
    },
  );

  it('a case should end at a step, passing others, as the form says', DESIGNER_SLOW, async () => {
    const service = casesService();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTest(editor);
    fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.newCase }));
    const form = await within(editor).findByRole('region', { name: FORM_COPY.newTitle });
    // Ending where the workflow ends, until the person says.
    expect(within(form).getByRole('combobox', { name: FORM_COPY.endStep }).textContent).toBe(TELL);
    fireEvent.click(within(form).getByRole('button', { name: FORM_COPY.addPassing }));
    await choose(form, FORM_COPY.passingStep(1), WAIT);
    fireEvent.click(within(form).getByRole('button', { name: FORM_COPY.saveShort }));
    await waitFor(() => expect(service.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
    expect(service.calls('eventsWorkflowCaseAdd')[0]).toMatchObject({
      input: { expect: { kind: 'ends-at', step: 'tell', through: ['wait'] } },
    });
    const [row] = await rows(await within(editor).findByRole('region', { name: TEST_COPY.title }), 1);
    // A row says where it ends, by the step's title; the steps it passes are its page's.
    expect(row?.querySelector('[data-slot="case-expect"]')?.textContent).toBe(TEST_COPY.endsAtWords('Notify me'));
  });

  it('real case text renders as outside text, and Forget real messages removes them', DESIGNER_SLOW, async () => {
    const realCase: WorkflowCaseInputV1 = {
      ...written('Mallory <b>urgent</b>', 'tell'),
      message: {
        type: 'slack.message.posted',
        from: 'Mallory <i>boss</i> <U0EXAMPLE9>',
        where: 'general <C0EXAMPLE9>',
        subject: null,
        text: 'Pay <b>now</b> <img src=x onerror=alert(1)>',
        attachments: ['invoice<script>.pdf'],
        account: null,
      },
      source: {
        kind: 'real',
        channel: 'slack',
        account: 'acme/slack',
        sourceId: 'C0123/1700000000.000100',
        at: '2026-10-20T09:00:00.000Z',
      },
    };
    const service = casesService([realCase, written('Mine', 'tell')]);
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTest(editor);
    const [row] = await rows(panel, 2);
    expect(row?.querySelector('[data-slot="case-source"]')?.textContent).toBe('real message');
    // In the row: the name and the first line are text in their From outside boxes, never markup.
    expect(row?.querySelector('[data-slot="case-name"] [data-slot="from-outside"]')?.textContent).toContain(
      'Mallory <b>urgent</b>',
    );
    fireEvent.click(row as HTMLElement);
    const detail = await within(panel).findByRole('region', { name: TEST_COPY.detail });
    const message = within(detail).getByRole('region', { name: TEST_COPY.message });
    expect(message.querySelector('[data-slot="from-outside-label"]')).not.toBeNull();
    expect(message.textContent).toContain('Mallory <i>boss</i>');
    // Its Slack sender and place by name, as outside text, the ids only on hover (owner feedback 2026-11-06).
    expect(message.textContent).toContain('general');
    expect(message.textContent).not.toMatch(/U0EXAMPLE9|C0EXAMPLE9/u);
    expect(message.querySelector('[data-part="person"]')?.getAttribute('title')).toBe(
      'Mallory <i>boss</i> <U0EXAMPLE9>',
    );
    expect(message.textContent).toContain('invoice<script>.pdf');
    expect(message.querySelector('[data-slot="case-text"] [data-slot="from-outside"]')?.textContent).toContain(
      'Pay <b>now</b>',
    );
    expect(panel.querySelector('b, i, img, script')).toBeNull();
    // Run: the way back names the case, its name still outside text.
    fireEvent.click(within(detail).getByRole('button', { name: TEST_COPY.runIt }));
    const back = await within(panel).findByRole('button', { name: TEST_COPY.backToCase });
    expect(back.querySelector('[data-slot="from-outside"]')?.textContent).toContain('Mallory <b>urgent</b>');
    expect(panel.querySelector('b, i, img, script')).toBeNull();
    fireEvent.click(back);
    // Back on the case, the list is above it (board `workflow-tools.html`). A case the person wrote is their own words:
    // not marked as from outside.
    const mine = (await rows(panel, 2))[1] as HTMLElement;
    expect(mine.querySelector('[data-slot="from-outside"]')).toBeNull();
    // Forget real messages, in the list's ⋯: every real case of the workflow goes.
    expect(panel.textContent).not.toContain(TEST_COPY.forgetRealLine(1));
    fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.more }));
    fireEvent.click(await screen.findByRole('menuitem', { name: TEST_COPY.forgetReal }));
    await waitFor(() =>
      expect(service.calls('eventsWorkflowCasesForgetReal')).toEqual([
        { kind: 'eventsWorkflowCasesForgetReal', ruleId: 'reminders' },
      ]),
    );
    await rows(panel, 1);
    expect(await within(panel).findByText(TEST_COPY.forgotten(1))).toBeTruthy();
  });

  it("an unsaved workflow's cases are held, run inline, and added on its first save", DESIGNER_SLOW, async () => {
    const service = casesService([], { run: (input) => ran(input.name, [step('tell', 'notify', 'sent')]) });
    renderApp(service.bridge, { screen: 'workflows' });
    // Duplicate… names the copy first (round 4 §1.1: a new one from words is named at its first save), from the
    // workflow's own More menu (owner feedback 2026-10-30).
    fireEvent.click(await screen.findByRole('button', { name: WORKFLOW_MENU_COPY.more('reminders') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: WORKFLOW_MENU_COPY.duplicate }));
    const dialog = await screen.findByRole('dialog', { name: 'Duplicate reminders' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'helper' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
    const editor = await screen.findByRole('region', { name: 'New workflow helper' }, { timeout: 15_000 });
    const panel = await openTest(editor);
    fireEvent.click(within(panel).getByRole('button', { name: TEST_COPY.newCase }));
    const form = await within(editor).findByRole('region', { name: FORM_COPY.newTitle });
    fireEvent.click(within(form).getByRole('button', { name: FORM_COPY.saveShort }));
    const list = await within(editor).findByRole('region', { name: TEST_COPY.title });
    const [row] = await rows(list, 1);
    expect(row?.querySelector('[data-slot="case-held"]')?.getAttribute('title')).toBe(TEST_COPY.held);
    expect(service.calls('eventsWorkflowCaseAdd')).toEqual([]);
    expect(service.calls('eventsWorkflowCasesList')).toEqual([]);
    // Run on the draft inline, kept nowhere: the workflow has no cases to keep them under yet.
    fireEvent.click(within(list).getByRole('button', { name: TEST_COPY.runAll }));
    await waitFor(() => expect(runs(service)).toHaveLength(1));
    expect(runs(service)[0]).toMatchObject({ ruleId: null, request: { caseIds: null, keep: false } });
    await waitFor(() =>
      expect(editor.querySelector('[data-slot="case-score"]')?.textContent).toBe('1 of 1 cases pass'),
    );
    const save = within(editor).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(service.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
    expect(service.calls('eventsRuleCreate')).toHaveLength(1);
    expect(service.calls('eventsWorkflowCaseAdd')[0]).toMatchObject({
      ruleId: 'helper',
      input: { name: 'Case 1', source: { kind: 'written' }, expect: { kind: 'ends-at', step: 'tell' } },
    });
    // Saved: the list is the event service's now, and the case is no longer held.
    await waitFor(() => expect(service.calls('eventsWorkflowCasesList')).toHaveLength(1));
    await waitFor(() => expect(list.textContent).not.toContain(TEST_COPY.held));
  });

  it(
    'Ask Describe it to fix the draft opens the conversation with the failed case as the topic',
    DESIGNER_SLOW,
    async () => {
      const service = casesService([{ ...written('Sam <b>asks</b>', 'tell'), source: { kind: 'conversation' } }], {
        run: (input) => ran(input.name, [step('wait', 'wait', 'elapsed')], { passed: false, wentWrongAt: 'wait' }),
      });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openTest(editor);
      fireEvent.click((await rows(panel, 1))[0] as HTMLElement);
      const detail = await within(panel).findByRole('region', { name: TEST_COPY.detail });
      // Only once the case has run and failed: on its run's page.
      expect(within(detail).queryByRole('button', { name: TEST_COPY.askDescribe })).toBeNull();
      fireEvent.click(within(detail).getByRole('button', { name: TEST_COPY.runIt }));
      const run = await within(panel).findByRole('region', { name: TEST_COPY.runTitle });
      const ask = await within(run).findByRole('button', { name: TEST_COPY.askDescribe });
      fireEvent.click(ask);
      const talk = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      // The step it went another way at is the topic; the failure is in the composer, in the steps' own words.
      await waitFor(() => expect(talk.querySelector('[data-slot="talking-about"]')?.textContent).toContain(WAIT));
      const composer = within(talk).getByRole('textbox', { name: CONVERSATION_COPY.message }) as HTMLTextAreaElement;
      expect(composer.value).toBe(
        TEST_COPY.fixMessage(`Expected to end at ${TELL}; it ended at ${WAIT}. It went another way at ${WAIT}.`),
      );
      // Never the case's name or message, which may be someone else's words; nothing is sent until the person sends it.
      expect(composer.value).not.toContain('Sam');
      expect(service.bridge.calls.filter((call) => call.command === 'cliStream')).toEqual([]);
    },
  );

  it('the catalogue starts mirror each type’s first example', () => {
    for (const [type, start] of Object.entries(CATALOGUE_STARTS)) {
      const definition = CATALOGUE.find((each) => each.type === type);
      const example = definition?.examples[0] as Record<string, unknown> | undefined;
      expect(example, type).toBeDefined();
      if (type.startsWith('slack.')) {
        const channel = example?.channel as { name: string | null };
        const author = example?.author as { name: string | null };
        expect(start, type).toEqual({
          from: author.name ?? '',
          where: channel.name,
          subject: null,
          text: example?.text,
          attachments: [],
        });
      } else {
        const from = example?.from as { address: string } | null;
        expect(start, type).toEqual({
          from: from?.address ?? '',
          where: null,
          subject: example?.subject,
          text: (example?.body as string | undefined) ?? example?.snippet,
          attachments: [],
        });
      }
    }
  });
});
