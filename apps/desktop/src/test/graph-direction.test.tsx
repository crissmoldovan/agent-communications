/*
 * Which way a workflow's graph reads (the owner's word, 2026-11-04: "a switch to display the workflow in the graph
 * horizontally or vertically. When it is horizontal, I need those connectors to be to the right and left: input on the
 * left, output on the right. When this is vertical, the input should be on top, and the output should be on the
 * bottom."). One remembered choice for the whole app, switched in the editor's toolbar; every box's connectors on the
 * edges it says, each outcome's handle included; each direction's own kept places; and a flow too large to read whole
 * opening at its start either way. A run's graph is `run-view.test.tsx`'s. Every answer is a fixture.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '../rule-editor/model.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import { openingView } from '../screens/workflows/Designer.tsx';
import { DIRECTION_COPY } from '../screens/workflows/DirectionSwitch.tsx';
import { VIEWS_COPY } from '../screens/workflows/Views.tsx';
import { type CanvasNode, GATE, type StepBox, toGraph } from '../workflows/canvas.ts';
import { EDITOR_LAYOUT_COPY } from '../workflows/copy.ts';
import { readDirection, writeDirection } from '../workflows/direction.ts';
import { FIT_PADDING, fitView, inView, READABLE_FLOOR } from '../workflows/fit.ts';
import { boxHeight, boxWidth, NODE_WIDTH, OUTCOME_WIDTH, titleLines } from '../workflows/layout.ts';
import { PALETTE_MIME } from '../workflows/palette.ts';
import { renderApp } from './render.tsx';
import { box, DESIGNER_SLOW, OWNER, openDesigner, polyfillCanvas, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

afterEach(() => {
  vi.restoreAllMocks();
  // A choice storage refused is held for the window's life: let it go between tests.
  writeDirection('down');
});

const KEY = 'agentcomms.workflow-direction.v1';
const doc = (): JsonObject => JSON.parse(JSON.stringify(OWNER)) as JsonObject;

type Rect = { x: number; y: number; width: number; height: number };
const rectOf = (node: CanvasNode): Rect => ({
  x: node.position.x,
  y: node.position.y,
  width: node.width ?? 0,
  height: node.height ?? 0,
});
const overlap = (a: Rect, b: Rect) =>
  !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);

/** The handle `id` on a drawn box, and the edge it is on (React Flow's `data-handlepos`). */
const side = (drawn: Element, id: string) =>
  drawn.querySelector<HTMLElement>(`[data-handleid="${id}"]`)?.dataset.handlepos ?? null;

/** The drawn box whose node is `id`: a step's or one of the gate's. */
const node = (editor: HTMLElement, id: string) =>
  editor.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`) as HTMLElement;
const placeOf = (editor: HTMLElement, id: string) => node(editor, id)?.style.transform ?? '';

/** The switch in the editor's toolbar, and its two segments. */
function directionSwitch(editor: HTMLElement) {
  const toolbar = within(editor).getByRole('toolbar', { name: EDITOR_LAYOUT_COPY.toolbar });
  const group = within(toolbar).getByRole('group', { name: DIRECTION_COPY.label });
  return {
    group,
    down: within(group).getByRole('button', { name: DIRECTION_COPY.down }),
    right: within(group).getByRole('button', { name: DIRECTION_COPY.right }),
  };
}

const FIND_OUTCOMES = ['idle', 'busy', 'none', 'watched', 'otherwise'];

describe('the choice, one for the whole app', () => {
  it("is top to bottom until another is chosen, kept in the window's storage; one not a direction is top to bottom", () => {
    expect(readDirection()).toBe('down');
    writeDirection('right');
    expect(readDirection()).toBe('right');
    expect(globalThis.localStorage.getItem(KEY)).toBe('right');
    for (const kept of ['sideways', '"right"', 'RIGHT', '']) {
      globalThis.localStorage.setItem(KEY, kept);
      expect(readDirection(), kept).toBe('down');
    }
    writeDirection('down');
    expect(globalThis.localStorage.getItem(KEY)).toBe('down');
  });

  it('storage that refuses it: the choice holds while the window is open, and nothing throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    expect(() => writeDirection('right')).not.toThrow();
    expect(readDirection()).toBe('right');
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('refused');
    });
    writeDirection('down');
    expect(readDirection()).toBe('down');
  });
});

describe('the graph laid out either way', () => {
  it('read across: every box NODE_WIDTH, an outcome a row, every wire going right, none overlapping', () => {
    const { nodes, edges } = toGraph(doc(), {}, { direction: 'right' });
    expect(nodes.every((each) => each.data.direction === 'right')).toBe(true);
    for (const each of nodes) expect(each.width, each.id).toBe(NODE_WIDTH);
    const find = nodes.find((each) => each.id === 'find') as CanvasNode;
    const sentence = (find.data as StepBox).sentence.map((part) => part.text).join('');
    expect(find.height).toBe(boxHeight(1 + FIND_OUTCOMES.length, titleLines(sentence)));
    const at = (id: string) => (nodes.find((each) => each.id === id) as CanvasNode).position;
    for (const edge of edges) expect(at(edge.target).x, edge.id).toBeGreaterThan(at(edge.source).x);
    for (const [index, a] of nodes.entries())
      for (const b of nodes.slice(index + 1)) expect(overlap(rectOf(a), rectOf(b)), `${a.id} ${b.id}`).toBe(false);
  });

  it("read down: a step's outcomes side by side along its foot, as wide as they need, every wire going down", () => {
    const { nodes, edges } = toGraph(doc(), {});
    expect(nodes.every((each) => each.data.direction === 'down')).toBe(true);
    const find = nodes.find((each) => each.id === 'find') as CanvasNode;
    const data = find.data as StepBox;
    // Five outcomes, each at least OUTCOME_WIDTH: wider than a box of one or two.
    expect(find.width).toBe(boxWidth(FIND_OUTCOMES.length, 'down'));
    expect(find.width).toBe(FIND_OUTCOMES.length * OUTCOME_WIDTH);
    expect((nodes.find((each) => each.id === 'tell') as CanvasNode).width).toBe(NODE_WIDTH);
    // A row for the words of the outcomes, and one for "Stops" where one of them stops.
    const rows = data.handles.some((handle) => handle.stops) ? 2 : 1;
    expect(find.height).toBe(boxHeight(1 + rows, titleLines(data.sentence.map((part) => part.text).join(''))));
    const at = (id: string) => (nodes.find((each) => each.id === id) as CanvasNode).position;
    for (const edge of edges) expect(at(edge.target).y, edge.id).toBeGreaterThan(at(edge.source).y);
    for (const [index, a] of nodes.entries())
      for (const b of nodes.slice(index + 1)) expect(overlap(rectOf(a), rectOf(b)), `${a.id} ${b.id}`).toBe(false);
  });
});

describe('a flow too large to read whole, read across', () => {
  const big = { x: 0, y: 0, width: 5000, height: 5000 };

  it('fitted beside the conversation, opens at its start, the left, with the trigger in the middle down', () => {
    const trigger = { x: 0, y: 2380, width: 240, height: 116 };
    const view = fitView(big, 300, 300, null, trigger, 'right');
    expect(view).toEqual({ x: FIT_PADDING, y: 150 - 2438 * READABLE_FLOOR, zoom: READABLE_FLOOR });
    expect(inView(trigger, view, 300, 300)).toBe(true);
    // With no start given, its top edge; a flow that fits down is centred down.
    expect(fitView(big, 300, 300, null, null, 'right')).toEqual({
      x: FIT_PADDING,
      y: FIT_PADDING,
      zoom: READABLE_FLOOR,
    });
    const long = fitView({ x: 0, y: 0, width: 5000, height: 100 }, 300, 300, null, null, 'right');
    expect(long.x).toBe(FIT_PADDING);
    expect(long.y).toBeCloseTo((300 - 100 * READABLE_FLOOR) / 2);
    // Read down it is still the mirror: its top, the trigger in the middle across.
    const across = { x: 2380, y: 0, width: 240, height: 116 };
    expect(fitView(big, 300, 300, null, across)).toEqual({
      x: 150 - 2500 * READABLE_FLOOR,
      y: FIT_PADDING,
      zoom: READABLE_FLOOR,
    });
  });

  it('in the designer, opens at the least readable size from its start, the left, the trigger in the middle down', () => {
    const trigger = { x: 0, y: 1400, width: 240, height: 116 };
    const view = openingView({ x: 0, y: 0, width: 2000, height: 3000 }, 400, 400, 0.75, trigger, 'right');
    expect(view.zoom).toBe(0.75);
    expect(view.x).toBe(24);
    expect(view.y).toBeCloseTo(200 - (1400 + 58) * 0.75);
    // A long flow that fits down is centred down, from its left.
    const long = openingView({ x: 0, y: 0, width: 1584, height: 116 }, 360, 500, 0.75, null, 'right');
    expect(long.x).toBe(24);
    expect(long.y).toBeCloseTo((500 - 116 * 0.75) / 2);
  });
});

describe('the switch in the editor', () => {
  it(
    "read down: each box's input on its top, every output on its bottom, each outcome's under its own words",
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      const { down, right } = directionSwitch(editor);
      expect(down.getAttribute('aria-pressed')).toBe('true');
      expect(right.getAttribute('aria-pressed')).toBe('false');
      expect(editor.querySelector('[data-slot="workflow-canvas"]')?.getAttribute('data-direction')).toBe('down');
      const find = (await box(editor, 'find')).closest('.react-flow__node') as HTMLElement;
      expect(side(find, 'in')).toBe('top');
      // Its outcomes along its foot, in order, each handle on the bottom edge inside the words that name it.
      const foot = find.querySelector('[data-slot="step-outcomes"]') as HTMLElement;
      const cells = [...foot.querySelectorAll<HTMLElement>(':scope > [data-outcome]')];
      expect(cells.map((cell) => cell.dataset.outcome)).toEqual(FIND_OUTCOMES);
      for (const cell of cells) {
        const id = cell.dataset.outcome as string;
        expect(side(cell, id), id).toBe('bottom');
        const named = cell.querySelector(`[data-handleid="${id}"]`)?.getAttribute('aria-label') ?? '';
        expect(named, id).not.toBe('');
        expect(cell.textContent, id).toContain(named);
      }
      // The gate's boxes: the trigger only sends, the rest take in on top and send from the bottom.
      expect(side(node(editor, GATE.trigger), 'in')).toBeNull();
      expect(side(node(editor, GATE.trigger), 'out')).toBe('bottom');
      expect(side(node(editor, GATE.condition), 'in')).toBe('top');
      expect(side(node(editor, GATE.keep), 'out')).toBe('bottom');
      // The page's help says what the switch does.
      fireEvent.click(within(editor).getByRole('button', { name: 'About this page' }));
      const help = await screen.findByRole('dialog', { name: 'Drawing a workflow' });
      expect(help.textContent).toContain(
        'Top to bottom or Left to right, in the toolbar, turns every workflow’s graph',
      );
    },
  );

  it('Left to right flips every box at once, and the next graph opened reads so too', DESIGNER_SLOW, async () => {
    const service = workflowService();
    const first = renderApp(service.bridge, { screen: 'workflows' });
    const editor = await openDesigner('client-asks');
    await box(editor, 'route');
    const before = placeOf(editor, 'route');
    fireEvent.click(directionSwitch(editor).right);
    await waitFor(() => expect(side(node(editor, 'find'), 'in')).toBe('left'));
    expect(directionSwitch(editor).right.getAttribute('aria-pressed')).toBe('true');
    expect(editor.querySelector('[data-slot="workflow-canvas"]')?.getAttribute('data-direction')).toBe('right');
    // Each outcome a row again, its handle on the right; no foot.
    const find = node(editor, 'find');
    expect(find.querySelector('[data-slot="step-outcomes"]')).toBeNull();
    for (const id of FIND_OUTCOMES) {
      expect(side(find, id), id).toBe('right');
      expect(find.querySelector(`[data-outcome="${id}"] [data-handleid="${id}"]`), id).not.toBeNull();
    }
    expect(side(node(editor, GATE.condition), 'in')).toBe('left');
    expect(side(node(editor, GATE.condition), 'out')).toBe('right');
    // Laid out again: the flow's start is in another place, and its kept places for left to right were asked for.
    await waitFor(() => expect(placeOf(editor, 'route')).not.toBe(before));
    expect(
      service.bridge.calls.filter((call) => call.command === 'workflowPositions').map((call) => call.args),
    ).toContainEqual(['client-asks', 'right']);
    expect(globalThis.localStorage.getItem(KEY)).toBe('right');
    // Opened again, it reads as it was left.
    first.unmount();
    renderApp(workflowService().bridge, { screen: 'workflows' });
    const again = await openDesigner('reminders');
    await box(again, 'wait');
    expect(directionSwitch(again).right.getAttribute('aria-pressed')).toBe('true');
    expect(side(node(again, 'wait'), 'in')).toBe('left');
    expect(side(node(again, 'wait'), 'elapsed')).toBe('right');
    // And back: top to bottom.
    fireEvent.click(directionSwitch(again).down);
    await waitFor(() => expect(side(node(again, 'wait'), 'elapsed')).toBe('bottom'));
    expect(globalThis.localStorage.getItem(KEY)).toBe('down');
  });

  it(
    'each way keeps its own places: left to right brings back those kept for it, top to bottom its own',
    DESIGNER_SLOW,
    async () => {
      const service = workflowService();
      await service.bridge.setWorkflowPositions('client-asks', 'right', { route: { x: 4321, y: 7 } });
      await service.bridge.setWorkflowPositions('client-asks', 'down', { route: { x: 1234, y: 5 } });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      await waitFor(() => expect(placeOf(editor, 'route')).toContain('1234'));
      fireEvent.click(directionSwitch(editor).right);
      await waitFor(() => expect(placeOf(editor, 'route')).toContain('4321'));
      fireEvent.click(directionSwitch(editor).down);
      await waitFor(() => expect(placeOf(editor, 'route')).toContain('1234'));
      // Switching keeps nothing: only a box moved or dropped is.
      expect(service.bridge.calls.filter((call) => call.command === 'setWorkflowPositions')).toHaveLength(2);
    },
  );

  it('a step dropped while it reads left to right is kept for left to right', DESIGNER_SLOW, async () => {
    writeDirection('right');
    const service = workflowService();
    renderApp(service.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const pane = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('.react-flow');
      if (found === null) throw new Error('no canvas yet');
      return found;
    });
    const transfer = {
      types: [PALETTE_MIME],
      getData: (type: string) => (type === PALETTE_MIME ? 'wait-time' : ''),
      setData: () => undefined,
      dropEffect: 'none',
      effectAllowed: 'all',
    };
    await act(async () => {
      fireEvent.dragOver(pane, { dataTransfer: transfer, clientX: 400, clientY: 300 });
      fireEvent.drop(pane, { dataTransfer: transfer, clientX: 400, clientY: 300 });
    });
    await waitFor(() => expect(editor.querySelector('[data-step="wait-1"]')).not.toBeNull());
    // Kept where it was dropped, for left to right only.
    const kept = await waitFor(() => {
      const args = service.bridge.calls.filter((call) => call.command === 'setWorkflowPositions').at(-1)?.args;
      if (args === undefined) throw new Error('nothing kept yet');
      return args as [string, string, Record<string, { x: number; y: number }>];
    });
    expect(kept.slice(0, 2)).toEqual(['reminders', 'right']);
    expect(Object.keys(kept[2])).toEqual(['wait-1']);
    expect(await service.bridge.workflowPositions('reminders', 'right')).toEqual(kept[2]);
    expect(await service.bridge.workflowPositions('reminders', 'down')).toEqual({});
  });

  it(
    'the graph beside the conversation reads the way the one switch says, and turns with it',
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      const describe = async () => {
        fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
        await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
        expect(editor.dataset.stage).toBe('ready');
        await box(editor, 'find');
      };
      await describe();
      expect(side(node(editor, 'find'), 'in')).toBe('top');
      // Describe it's one header row holds no designer tools (board `describe.html`): the switch is the designer's,
      // and one choice for every graph, so the draft beside the conversation follows what it was left at.
      expect(within(editor).queryByRole('toolbar')).toBeNull();
      fireEvent.click(within(editor).getByRole('button', { name: VIEWS_COPY.done }));
      fireEvent.click((await waitFor(() => directionSwitch(editor))).right);
      await describe();
      await waitFor(() => expect(side(node(editor, 'find'), 'in')).toBe('left'));
      expect(side(node(editor, 'find'), 'busy')).toBe('right');
    },
  );
});
