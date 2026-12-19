/*
 * The workflow builder's frame (0.37, the owner's first test round; layout design §3): the editor fills the window
 * below the app bar, full width, with the page behind it hidden; a title row and a toolbar under it hold every control
 * (round 3, the owner's second look: the workflow's name, its state and Save on the first; the tools on the second, so
 * the name never shares a row with them); the palette, the canvas
 * and the properties are three panes, each scrolling on its own. Selecting a step fills the properties, and nothing
 * selected shows the workflow's own settings. Each outcome's "Goes to" wires an arrow exactly as a drag does
 * (`applyConnect`), and says why when a drag could not draw it. The title row's problems list selects what each is
 * about. A narrower window folds the palette to icons, then opens the properties in a sheet on selection. Every answer
 * is a fixture.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '../rule-editor/model.ts';
import { applyConnect, connectRefusal } from '../workflows/canvas.ts';
import { CONNECT_COPY } from '../workflows/copy.ts';
import { renderApp } from './render.tsx';
import {
  box,
  DESIGNER_SLOW,
  openDesigner,
  polyfillCanvas,
  REMINDERS,
  select,
  workflowService,
} from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

afterEach(() => {
  vi.unstubAllGlobals();
});

const toolbar = (editor: HTMLElement) => within(editor).getByRole('toolbar', { name: 'The workflow’s tools' });
/** The row above the toolbar: back, the workflow's name and help, its version and problems, and Save. */
const titleRow = (editor: HTMLElement) =>
  editor.querySelector<HTMLElement>('[data-slot="editor-title"]') as HTMLElement;
const properties = (editor: HTMLElement) => within(editor).getByRole('complementary', { name: 'Properties' });
const scroller = () => document.querySelector<HTMLElement>('[data-slot="app-shell-scroller"]') as HTMLElement;

/** Chooses `option` in the select named `name` inside `where`, as a pointer does. */
async function choose(where: HTMLElement, name: string, option: string): Promise<void> {
  fireEvent.click(within(where).getByRole('combobox', { name }));
  const item = await screen.findByRole('option', { name: option });
  fireEvent.pointerMove(item);
  fireEvent.mouseMove(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
}

/** The document the last `rule update` stored. */
function lastSaved(service: ReturnType<typeof workflowService>): JsonObject {
  return service.stored.filter((each) => each.kind === 'eventsRuleUpdate').at(-1)?.document as JsonObject;
}

/** A ResizeObserver that says the editor's panes are `rem` wide, as a window that size lays them out. */
function windowOf(rem: number): void {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly told: ResizeObserverCallback;
      constructor(told: ResizeObserverCallback) {
        this.told = told;
      }
      observe(element: Element): void {
        if ((element as HTMLElement).dataset.slot !== 'workflow-panes') return;
        this.told(
          [{ target: element, contentRect: { width: rem * 16 } } as unknown as ResizeObserverEntry],
          this as never,
        );
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
}

describe("the workflow builder's frame", () => {
  it(
    'the builder fills the window below the app bar: a title row and a toolbar, then the steps, the canvas and the properties',
    DESIGNER_SLOW,
    async () => {
      const service = workflowService();
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      // The window's own: in the shell's workspace, with the page that scrolls hidden behind it.
      expect(editor.closest('[data-slot="workspace"]')).not.toBeNull();
      expect(scroller().hidden).toBe(true);
      // Two rows over the panes: the title row first, then the toolbar, one after the other and neither inside the other.
      const [title, tools] = [titleRow(editor), toolbar(editor)];
      expect(title).not.toBeNull();
      expect(title.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(title.contains(tools) || tools.contains(title)).toBe(false);
      // The title row (board `designer.html`): back, the name and its help, the version in one quiet line, the problems
      // only when there are some, and Save draft and Review; no Cancel beside them, back leaves.
      for (const name of ['client-asks', 'About this page', 'Save draft', 'Review and approve…'])
        expect(within(title).getByRole('button', { name }), name).toBeTruthy();
      expect(within(title).queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(within(title).getByRole('heading', { level: 2, name: 'Edit client-asks' })).toBeTruthy();
      expect(title.querySelector('[data-slot="editor-version"]')?.textContent).toMatch(
        /^Version \d+, (a draft|saved) · version \d+ is on$/,
      );
      expect(title.querySelector('[data-slot="no-problems"]')).toBeNull();
      // The toolbar: the tools alone, in the ARIA toolbar pattern; the name never shares its row.
      for (const name of ['Describe it…', 'Test', 'Suggest…', 'Undo', 'Redo'])
        expect(within(tools).getByRole('button', { name }), name).toBeTruthy();
      // One tool for suggestions (board `designer.html`): Analyse and a simpler version in one pane, not pressed.
      const group = within(tools).getByRole('group', { name: 'Describe it, Test, Suggestions' });
      const suggest = within(group).getByRole('button', { name: 'Suggest…' });
      expect(suggest.getAttribute('aria-pressed')).toBe('false');
      expect(within(tools).queryByRole('button', { name: 'Simplify…' })).toBeNull();
      expect(within(tools).queryByRole('button', { name: 'Analyse…' })).toBeNull();
      expect(within(tools).getByRole('group', { name: 'View as' })).toBeTruthy();
      expect(within(tools).queryByRole('heading')).toBeNull();
      for (const name of ['client-asks', 'Save draft', 'Review and approve…'])
        expect(within(tools).queryByRole('button', { name }), name).toBeNull();
      // Three panes: the steps on the left, the canvas filling the rest, and the properties on the right.
      const panes = editor.querySelector<HTMLElement>('[data-slot="workflow-panes"]') as HTMLElement;
      const [steps, canvas, side] = [
        within(panes).getByRole('complementary', { name: 'Steps' }),
        within(panes).getByRole('region', { name: 'The workflow, drawn' }),
        properties(editor),
      ];
      expect([...panes.children].filter((child) => [steps, canvas, side].includes(child as HTMLElement))).toEqual([
        steps,
        canvas,
        side,
      ]);
      // Each scrolls on its own, and the canvas grows to the height it is given rather than a fixed one.
      expect(steps.className).toContain('overflow-y-auto');
      expect(side.className).toContain('overflow-y-auto');
      const drawn = editor.querySelector<HTMLElement>('[data-slot="workflow-canvas"]') as HTMLElement;
      expect(drawn.className).toContain('flex-1');
      expect(drawn.className).not.toContain('h-144');
      // The seams resize the side panes, each said by what it resizes.
      expect(within(panes).getByRole('separator', { name: 'Resize the steps' })).toBeTruthy();
      expect(within(panes).getByRole('separator', { name: 'Resize the properties' })).toBeTruthy();
      // Leaving it shows the page again.
      fireEvent.click(within(title).getByRole('button', { name: 'client-asks' }));
      await screen.findByRole('region', { name: 'Workflow client-asks' });
      expect(scroller().hidden).toBe(false);
    },
  );

  it(
    "selecting a step fills the properties; with nothing selected they are the workflow's own",
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      await box(editor, 'find');
      // Nothing selected: what starts it, which messages and what is kept, then its limits, events, chain and dry run.
      const side = properties(editor);
      const workflow = side.querySelector<HTMLElement>('[data-settings="workflow"]') as HTMLElement;
      expect(workflow).not.toBeNull();
      for (const name of ['When', 'Which messages', "What's kept, and the limit"])
        expect(within(workflow).getByRole('region', { name }), name).toBeTruthy();
      expect(workflow.querySelector('[aria-label="Workflow settings"]')?.textContent).toContain('Limits');
      // A step selected: its own settings, in the same pane.
      const settings = await select(editor, 'find');
      expect(properties(editor).contains(settings)).toBe(true);
      expect(properties(editor).querySelector('[data-settings="workflow"]')).toBeNull();
      // A press on the canvas's ground selects nothing again.
      fireEvent.click(editor.querySelector('.react-flow__pane') as HTMLElement);
      await waitFor(() => expect(properties(editor).querySelector('[data-settings="workflow"]')).not.toBeNull());
    },
  );

  it('"Goes to" wires an arrow exactly as a drag does, through applyConnect', DESIGNER_SLOW, async () => {
    const service = workflowService();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const settings = await select(editor, 'wait');
    const goesTo = within(settings).getByRole('group', { name: 'Goes on to' });
    // Its timed out stops: nothing is drawn from it.
    expect(within(goesTo).getByRole('combobox', { name: 'timed out goes to' }).textContent).toContain('Stops here');
    // Each step is offered by its title, never its id (W1).
    await choose(goesTo, 'timed out goes to', 'Notify me');
    // On the canvas, the arrow is drawn: timed out no longer stops.
    await waitFor(() =>
      expect(editor.querySelector('[data-step="wait"] [data-outcome="timed-out"] [data-slot="stops"]')).toBeNull(),
    );
    const save = within(titleRow(editor)).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await within(editor).findByText(/^Saved as version 2\./);
    // The very arrow a drag from timed out to tell makes.
    const dragged = applyConnect(REMINDERS as JsonObject, 'wait', 'timed-out', 'tell') as JsonObject;
    const steps = (document: JsonObject) => (document.flow as { steps: Record<string, JsonObject> }).steps;
    expect(steps(lastSaved(service)).wait?.next).toEqual(steps(dragged).wait?.next);
    expect(steps(lastSaved(service)).wait?.next).toEqual({ elapsed: 'tell', 'timed-out': 'tell' });
  });

  it('"Goes to" refuses an arrow a drag could not draw, and says why', DESIGNER_SLOW, async () => {
    renderApp(workflowService().bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const settings = await select(editor, 'tell');
    // tell → wait would go round in a circle: wait already leads to tell.
    expect(connectRefusal(REMINDERS as JsonObject, 'tell', 'sent', 'wait')).toBe('cycle');
    await choose(within(settings).getByRole('group', { name: 'Goes on to' }), 'sent goes to', 'Wait for a time');
    expect((await within(settings).findByRole('alert')).textContent).toBe(CONNECT_COPY.cycle);
    // Nothing changed: no arrow, and nothing to save.
    expect(editor.querySelector('[data-step="tell"] [data-outcome="sent"] [data-slot="stops"]')).not.toBeNull();
    expect((within(titleRow(editor)).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it(
    "the title row's problems list selects the step each is about, or the workflow's settings",
    DESIGNER_SLOW,
    async () => {
      const orphan = {
        ...REMINDERS,
        ruleId: 'orphan',
        source: { ...(REMINDERS.source as JsonObject), accountIds: [] },
      };
      renderApp(workflowService([orphan, REMINDERS]).bridge, { screen: 'workflows' });
      const editor = await openDesigner('orphan');
      await box(editor, 'wait');
      // A step dropped with nothing set is a thing to fix of its own.
      fireEvent.click(within(editor).getByRole('button', { name: 'Add Notify me' }));
      await box(editor, 'notify-1');
      await select(editor, 'wait');
      const count = within(titleRow(editor)).getByRole('button', { name: /to fix$/ });
      fireEvent.click(count);
      const list = await screen.findByRole('dialog');
      expect(list.textContent).toMatch(/things to fix before it can be saved/);
      expect(list.textContent).toContain('Name the account it watches.');
      fireEvent.click(list.querySelector('[data-problem="notify-1"]') as HTMLElement);
      await waitFor(() => expect(properties(editor).querySelector('[data-settings="notify-1"]')).not.toBeNull());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // One about the workflow itself opens the workflow's settings.
      fireEvent.click(count);
      fireEvent.click((await screen.findByRole('dialog')).querySelector('[data-problem="workflow"]') as HTMLElement);
      await waitFor(() => expect(properties(editor).querySelector('[data-settings="workflow"]')).not.toBeNull());
    },
  );

  it(
    'a narrower window folds the steps to icons; narrower still, the properties open in a sheet on selection',
    DESIGNER_SLOW,
    async () => {
      windowOf(52);
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      await box(editor, 'find');
      const steps = within(editor).getByRole('complementary', { name: 'Steps' });
      await waitFor(() => expect(steps.dataset.folded).toBe('true'));
      // Folded, each step is its icon, named by what it adds; it can be unfolded, and folded again.
      const condition = within(steps).getByRole('button', { name: 'Add Condition' });
      expect(condition.textContent).toBe('');
      fireEvent.click(within(steps).getByRole('button', { name: 'Show the steps with their names' }));
      await waitFor(() => expect(steps.dataset.folded).toBeUndefined());
      expect(within(steps).getByRole('button', { name: 'Add Condition' }).textContent).toBe('Condition');
      // The properties are still beside the canvas at this width.
      expect(properties(editor)).toBeTruthy();
    },
  );

  it(
    'in the narrowest window the properties are a sheet that opens when a step is selected',
    DESIGNER_SLOW,
    async () => {
      windowOf(40);
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      await box(editor, 'find');
      await waitFor(() => expect(within(editor).queryByRole('complementary', { name: 'Properties' })).toBeNull());
      expect(screen.queryByRole('dialog', { name: 'Properties' })).toBeNull();
      fireEvent.click(editor.querySelector('.react-flow__node[data-id="find"]') as HTMLElement);
      const sheet = await screen.findByRole('dialog', { name: 'Properties' });
      await waitFor(() => expect(sheet.querySelector('[data-settings="find"]')).not.toBeNull());
    },
  );
});
