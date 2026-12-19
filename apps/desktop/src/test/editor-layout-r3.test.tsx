/*
 * The workflow editor's layout after the owner's second look at 0.37 round 3 ("things overlapping badly", "split into
 * two equally wide parts", boxes too small to read): the title row and the toolbar as two rows; a label beside its
 * controls only where its own container is wide; boxes in the app's sans that wrap,
 * and a canvas that opens at a size they can be read at; and a new workflow with no steps saying how to add one rather
 * than the checks' own lines. Then the lead's second pass: the app's sidebar folded to icons while the editor is open,
 * Describe it with Now hidden in a narrower window and its providers a compact choice, and the gate's first step named
 * as the canvas names it. Then the owner's third look: in a test build the rail keeps to its icons, the test profile at
 * its foot a flask; each section a centred square in a rail as narrow as the squares allow, its badge over the corner. Toggles at rest, drawn as buttons, and the thin seams are `soft-theme.test.ts`'s. Every answer is a
 * fixture.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_BUILD_COPY } from '../app-build.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { RAIL_COPY, RAIL_WIDTH } from '../Shell.tsx';
import { Line } from '../screens/events/RuleVisual.tsx';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import { openingView } from '../screens/workflows/Designer.tsx';
import { SPLIT_COPY } from '../screens/workflows/SplitCanvas.tsx';
import { WorkflowSettings } from '../screens/workflows/WorkflowSettings.tsx';
import { EDITOR_LAYOUT_COPY } from '../workflows/copy.ts';
import { boxHeight, NODE_HEIGHT, titleLines } from '../workflows/layout.ts';
import { renderApp } from './render.tsx';
import { box, DESIGNER_SLOW, newWorkflow, openDesigner, polyfillCanvas, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

afterEach(() => {
  vi.restoreAllMocks();
});

/** Starts a new workflow from an empty canvas — New workflow…, then Start from scratch — and gives its region. */
async function newEmpty(): Promise<HTMLElement> {
  return newWorkflow('scratch');
}

describe('a label and its controls', () => {
  it('stack unless their own container is wide: no viewport breakpoint, a container query', () => {
    render(
      <Line label="Keep">
        <button type="button">Sender</button>
      </Line>,
    );
    const label = screen.getByText('Keep');
    const grid = label.parentElement as HTMLElement;
    // One column by default, so the label sits above its controls in a narrow pane at any window size.
    expect(grid.className).toContain('grid-cols-1');
    expect(grid.className).not.toMatch(/(^|\s)(sm|md|lg|xl):/);
    // Beside them only from 36rem of the line's own container, the label's column as wide as its words, at most 9rem.
    expect(grid.className).toContain('@xl:grid-cols-[fit-content(9rem)_minmax(0,1fr)]');
    expect(grid.parentElement?.className).toContain('@container');
  });
});

describe('the canvas', () => {
  it('opens a small flow whole and centred, never larger than full size', () => {
    const view = openingView({ x: 0, y: 0, width: 400, height: 100 }, 1000, 600);
    expect(view.zoom).toBe(1);
    expect(view.x).toBe(300);
    expect(view.y).toBe(250);
  });

  it('opens a large flow at the least readable size, from its start at the left', () => {
    const view = openingView({ x: 0, y: 0, width: 1584, height: 116 }, 360, 500);
    expect(view.zoom).toBe(0.75);
    // The trigger is at the left, a margin in; the flow is centred down the canvas, where it fits.
    expect(view.x).toBe(24);
    expect(view.y).toBeCloseTo((500 - 116 * 0.75) / 2);
  });

  it('as an overview, shows the whole flow however small, never larger than full size', () => {
    expect(openingView({ x: 0, y: 0, width: 1584, height: 116 }, 1000, 600, 0.2).zoom).toBeCloseTo(952 / 1584);
    expect(openingView({ x: 0, y: 0, width: 300, height: 100 }, 1000, 600, 0.2).zoom).toBe(1);
  });

  it('gives a box room for up to three lines of what its step does', () => {
    expect(titleLines('Wait 1 hour')).toBe(1);
    expect(titleLines('Tell you ‘Time to look at the client’s question again’')).toBe(2);
    expect(titleLines('x'.repeat(400))).toBe(3);
    expect(boxHeight(3)).toBe(NODE_HEIGHT);
    expect(boxHeight(3, 3)).toBeGreaterThan(boxHeight(3, 2));
    expect(boxHeight(3, 9)).toBe(boxHeight(3, 3));
  });

  it(
    "draws a step's box in the app's sans: what it is, then its sentence in two lines at most, never its id",
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const drawn = await box(editor, 'wait');
      expect(drawn.className).toContain('font-sans');
      expect(drawn.className).toContain('text-(length:--cue-text-body)');
      expect(drawn.querySelector('[data-slot="step-title"]')?.textContent).toBe('Wait for a time');
      const words = drawn.querySelector<HTMLElement>('[data-slot="step-sentence"]')?.parentElement as HTMLElement;
      expect(words.className).toContain('line-clamp-2');
      expect(drawn.querySelector('[data-slot="step-id"]')).toBeNull();
      // The paragraph that was under the canvas is in the editor's help now.
      expect(editor.textContent).not.toContain('Orange steps act outside Agent Comms');
    },
  );
});

describe("the editor's title row", () => {
  it(
    'holds the name apart from the tools; cut short, the name can be focused and its whole text shows',
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const title = editor.querySelector<HTMLElement>('[data-slot="editor-title"]') as HTMLElement;
      const name = within(title).getByRole('heading', { level: 2, name: 'Edit reminders' });
      const tools = within(editor).getByRole('toolbar', { name: 'The workflow’s tools' });
      expect(tools.contains(name)).toBe(false);
      // Room enough: the name is whole, and not a stop on the way through the page.
      expect(name.getAttribute('tabindex')).toBeNull();
      // Back is its arrow alone, so the name is not said twice beside the title; where it goes is its name.
      const back = within(title).getByRole('button', { name: 'reminders' });
      expect(back.textContent).toBe('');
      // The page's help holds what the canvas once said under it.
      fireEvent.click(within(title).getByRole('button', { name: 'About this page' }));
      const help = await screen.findByRole('dialog', { name: 'Drawing a workflow' });
      expect(help.textContent).toContain('Orange steps act outside Agent Comms, and each is listed when you approve.');
      expect(help.textContent).toContain('Drag from an outcome to a step to connect them');
      expect(help.textContent).toContain('Drawn with React Flow.');
    },
  );

  it('a name cut short is focusable, with its whole text on focus', DESIGNER_SLOW, async () => {
    // A row too narrow for the name: wider than the room it is given.
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.slot === 'editor-name' ? 400 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.slot === 'editor-name' ? 120 : 0;
    });
    renderApp(workflowService().bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const name = within(editor).getByRole('heading', { level: 2, name: 'Edit reminders' });
    await waitFor(() => expect(name.getAttribute('tabindex')).toBe('0'));
    expect(name.dataset.cut).toBe('true');
    fireEvent.focus(name);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Edit reminders');
  });
});

describe('a new workflow with no steps', () => {
  it(
    "says how to add one on its canvas and in its settings, instead of the checks' lines, and the count stays",
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await newEmpty();
      await waitFor(() => expect(editor.querySelector('[data-gate="trigger"]')).not.toBeNull());
      const canvas = editor.querySelector<HTMLElement>('[data-slot="workflow-canvas"]') as HTMLElement;
      expect(canvas.querySelector('[data-slot="no-steps"]')?.textContent).toBe(EDITOR_LAYOUT_COPY.noSteps);
      expect(EDITOR_LAYOUT_COPY.noSteps).toBe(
        'No steps yet. Add one from the steps on the left, or press Describe it.',
      );
      const settings = editor.querySelector<HTMLElement>('[aria-label="Workflow settings"]') as HTMLElement;
      expect(settings.querySelector('[data-slot="no-steps"]')?.textContent).toBe(EDITOR_LAYOUT_COPY.noSteps);
      expect(settings.textContent).not.toContain('a flow has at least one step');
      expect(settings.textContent).not.toContain('which is not one of its steps');
      // The title row still counts what is left to fix, and its list still names it.
      const title = editor.querySelector<HTMLElement>('[data-slot="editor-title"]') as HTMLElement;
      expect(within(title).getByRole('button', { name: /to fix$/ })).toBeTruthy();

      // With a step, the empty state goes from the canvas and the settings.
      fireEvent.click(within(editor).getByRole('button', { name: 'Add Notify me' }));
      await box(editor, 'notify-1');
      fireEvent.click(editor.querySelector('.react-flow__pane') as HTMLElement);
      await waitFor(() => expect(editor.querySelector('[data-slot="no-steps"]')).toBeNull());
    },
  );

  it("leaves out only the checks' lines while there is no step; the designer's own, and every line once there is one, show", () => {
    const flow = (steps: Record<string, unknown>) => ({
      ruleId: 'helper',
      flow: { flowVersion: 1, start: '', steps, limits: {} },
    });
    const problems = [
      { stepId: null, message: 'a flow has at least one step', checker: true as const },
      { stepId: null, message: 'Name the account it watches.' },
    ];
    const shown = (document: Record<string, unknown>) => {
      const { container, unmount } = render(
        <WorkflowSettings
          document={document as JsonObject}
          problems={problems}
          onChange={() => undefined}
          names={new Map()}
          onNames={() => undefined}
        />,
      );
      const said = {
        empty: container.querySelector('[data-slot="no-steps"]')?.textContent ?? null,
        fix: container.querySelector('[aria-label="To fix"]')?.textContent ?? '',
      };
      unmount();
      return said;
    };
    const none = shown(flow({}));
    expect(none.empty).toBe(EDITOR_LAYOUT_COPY.noSteps);
    expect(none.fix).not.toContain('a flow has at least one step');
    expect(none.fix).toContain('Name the account it watches.');
    const some = shown(flow({ 'notify-1': { kind: 'notify', text: '', next: {} } }));
    expect(some.empty).toBeNull();
    expect(some.fix).toContain('a flow has at least one step');
    expect(some.fix).toContain('Name the account it watches.');
  });
});

describe('the sidebar while the editor is open', () => {
  const sections = () => screen.getByRole('navigation', { name: 'Sections' });
  const folded = () => sections().closest('[data-collapsed]') !== null || sections().hasAttribute('data-collapsed');
  const shell = () => document.querySelector('[data-slot="app-shell"]') as HTMLElement;

  it(
    'folds to icons, shows its names again on the person’s word, keeps that choice, and comes back on leaving',
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      await screen.findByRole('navigation', { name: 'Sections' });
      expect(folded()).toBe(false);
      // Outside the editor the names show, with the control that folds them (the owner, 2026-11-13).
      expect(screen.queryByRole('button', { name: RAIL_COPY.expand })).toBeNull();
      expect(screen.getByRole('button', { name: RAIL_COPY.collapse })).toBeTruthy();
      let editor = await openDesigner('reminders');
      await waitFor(() => expect(folded()).toBe(true));
      // Each section keeps its name, for a screen reader, while its words are folded away.
      expect(within(sections()).getByRole('button', { name: /^Workflows/ })).toBeTruthy();
      const unfold = screen.getByRole('button', { name: RAIL_COPY.expand });
      expect(unfold.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(unfold);
      await waitFor(() => expect(folded()).toBe(false));
      expect(window.localStorage.getItem('agent-comms.editor-rail')).toBe('names');
      // Leaving the editor gives the sidebar back as it was; its own choice is apart from the editor's.
      fireEvent.click(within(editor).getByRole('button', { name: 'reminders' }));
      await screen.findByRole('region', { name: 'Workflow reminders' });
      expect(folded()).toBe(false);
      expect(window.localStorage.getItem('agent-comms.nav-rail')).toBeNull();
      // Opened again, the editor keeps the names the person chose; folding them is kept too.
      fireEvent.click(await screen.findByRole('button', { name: 'Edit…' }));
      editor = await screen.findByRole('region', { name: 'Edit reminders' }, { timeout: 15_000 });
      expect(folded()).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: RAIL_COPY.collapse }));
      await waitFor(() => expect(folded()).toBe(true));
      expect(window.localStorage.getItem('agent-comms.editor-rail')).toBe('icons');
      expect(editor).toBeTruthy();
    },
  );

  it(
    'in a test build keeps to its icons: the test profile at its foot a flask that names itself',
    DESIGNER_SLOW,
    async () => {
      // The owner's third look: the words "Test profile" wrapped down the rail's foot read as what kept it wide.
      const service = workflowService();
      service.bridge.appBuild = async () => ({
        identifier: 'com.cueplusplus.agentcomms.test',
        isTest: true,
        isDev: false,
        commit: 'a1b2c3d feat/0.37',
        builtAt: null,
      });
      renderApp(service.bridge, { screen: 'workflows' });
      // With the sections' names, the foot says the profile and its folder in words.
      const navigation = await screen.findByRole('navigation', { name: 'Sections' });
      expect(await within(navigation).findByText(TEST_BUILD_COPY.profile)).toBeTruthy();
      await openDesigner('reminders');
      await waitFor(() => expect(folded()).toBe(true));
      // In the rail: no words, a flask named for a screen reader.
      expect(within(sections()).queryByText(TEST_BUILD_COPY.profile)).toBeNull();
      const flask = within(sections()).getByRole('button', { name: TEST_BUILD_COPY.profile });
      expect(flask.textContent).toBe('');
      expect(flask.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      // On focus it says what it is and where, as a folded section says its name.
      fireEvent.focus(flask);
      expect((await screen.findByRole('tooltip')).textContent).toBe(
        `${TEST_BUILD_COPY.profile}~/.config/agent-communications`,
      );
      // A square, as each section is in the rail, so it stands on their axis (`styles.css` makes the sections square).
      expect(flask.className).toContain('size-control-md');
      expect(flask.className).toContain('justify-center');
      // The rail is that square with even space either side, in tokens, not cue-ui's 3.5rem.
      expect(shell().style.getPropertyValue('--cue-nav-width')).toBe(RAIL_WIDTH);
      // The names shown again: the words are back, and the column as wide as outside.
      fireEvent.click(screen.getByRole('button', { name: RAIL_COPY.expand }));
      await waitFor(() => expect(folded()).toBe(false));
      expect(within(sections()).getByText(TEST_BUILD_COPY.profile)).toBeTruthy();
      expect(within(sections()).queryByRole('button', { name: TEST_BUILD_COPY.profile })).toBeNull();
      expect(shell().style.getPropertyValue('--cue-nav-width')).toBe('14rem');
    },
  );

  it(
    "lays Active work's count over its square's corner, compact, and still says it; the rail shows no New",
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const navigation = await screen.findByRole('navigation', { name: 'Sections' });
      // With the names: the count and New as chips beside them, said as part of each name. Workflows is open, so its
      // own New has cleared (S3); Projects' has not.
      const queue = await within(navigation).findByRole('button', { name: /^Active work\s*5 waiting$/ });
      const named = queue.querySelector('[data-slot="queue-badge"]') as HTMLElement;
      expect(named.className).not.toContain('rounded-full');
      const newWord = within(navigation).getByRole('button', { name: /^Projects\s*New$/ });
      expect(newWord.querySelector('[data-slot="new-tag"]')?.childNodes).toHaveLength(2);
      await openDesigner('reminders');
      await waitFor(() => expect(folded()).toBe(true));
      // In the rail: a small round count, still said, which can't widen the rail; and no New at all (S3).
      const railed = within(sections()).getByRole('button', { name: /^Active work\s*5 waiting$/ });
      const count = railed.querySelector('[data-slot="queue-badge"]') as HTMLElement;
      expect(count.className).toContain('rounded-full');
      expect(count.textContent).toBe('5 5 waiting');
      expect(within(sections()).getByRole('button', { name: 'Projects' })).toBeTruthy();
      expect(sections().querySelector('[data-slot="new-tag"]')).toBeNull();
    },
  );

  it(
    'in a release build on macOS leaves the traffic lights a strip of their own, and no app bar',
    DESIGNER_SLOW,
    async () => {
      vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)',
      );
      renderApp(workflowService().bridge, { screen: 'workflows' });
      await screen.findByRole('navigation', { name: 'Sections' });
      // Owner feedback 2026-10-30: no bar with a brand and a palette above the screens. The lights sit on a strip of a
      // title bar's height, the window's top, which drags the window and holds nothing.
      expect(document.querySelector('[data-slot="app-shell-brand"]')).toBeNull();
      const strip = document.querySelector('[data-slot="window-strip"]') as HTMLElement;
      expect(shell().firstElementChild).toBe(strip);
      expect(strip.hasAttribute('data-tauri-drag-region')).toBe(true);
      expect(strip.childNodes).toHaveLength(0);
      await openDesigner('reminders');
      await waitFor(() => expect(folded()).toBe(true));
      // The rail below it is as narrow as in a test build, and the strip stays.
      expect(shell().firstElementChild).toBe(strip);
      expect(shell().style.getPropertyValue('--cue-nav-width')).toBe(RAIL_WIDTH);
    },
  );
});

describe('Describe it in a narrower window', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it(
    'Compare with saved opens with Now hidden, which Show Now brings back; the providers a compact choice',
    DESIGNER_SLOW,
    async () => {
      // A window of 1000 pixels: under the 1300 Describe it needs for Now beside the draft.
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(max-width: 1299px)',
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }));
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      fireEvent.click(within(editor).getByRole('button', { name: 'Describe it…' }));
      // The conversation beside the draft (round 4 §1.1); round 3's Now | Draft is Compare with saved.
      await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      fireEvent.click(within(editor).getByRole('button', { name: 'Compare with saved' }));
      const draft = await within(editor).findByRole('region', { name: SPLIT_COPY.draft });
      expect(within(editor).queryByRole('region', { name: SPLIT_COPY.now })).toBeNull();
      fireEvent.click(within(draft).getByRole('button', { name: SPLIT_COPY.showNow }));
      expect(within(editor).getByRole('region', { name: SPLIT_COPY.now })).toBeTruthy();
      // Who drafts it: three short choices, the chosen one said whole under them.
      const talk = within(editor).getByRole('region', { name: DESCRIBE_COPY.title });
      const who = within(talk).getByRole('group', { name: DESCRIBE_COPY.who });
      expect(
        within(who)
          .getAllByRole('button')
          .map((each) => each.textContent),
      ).toEqual(['Your Claude', 'OpenRouter', 'Anthropic']);
      fireEvent.click(within(who).getByRole('button', { name: 'OpenRouter' }));
      await waitFor(() =>
        expect(talk.querySelector('[data-slot="provider-line"]')?.textContent).toBe(DESCRIBE_COPY.providers.openrouter),
      );
    },
  );
});

describe('Goes to, from the gate', () => {
  it('names the first step as the canvas does: what it is and what it does, never its id', DESIGNER_SLOW, async () => {
    renderApp(workflowService().bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    await box(editor, 'wait');
    fireEvent.click(editor.querySelector('.react-flow__node[data-id="gate:keep"]') as HTMLElement);
    const first = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="starts-at"]');
      if (found === null) throw new Error('no first step yet');
      return found;
    });
    expect(first.querySelector('[data-slot="step-sentence"]')?.textContent).toBe('Wait 1 hour, up to 1 hour');
    expect(first.textContent).toContain('Wait for a time');
    expect(first.querySelector('.font-mono')).toBeNull();
    fireEvent.click(first);
    await waitFor(() => expect(editor.querySelector('[data-settings="wait"]')).not.toBeNull());
  });
});
