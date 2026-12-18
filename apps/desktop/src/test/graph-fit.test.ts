/*
 * The graph beside Describe it's conversation, fitted to its pane (0.37 round 4, the lead's second polish pass): the
 * whole flow when it can be read so, laid out top to bottom (the owner's word, 2026-11-03), and the step selected
 * always in view. Asserted on the layout's and the viewport's numbers — React Flow's own transform, `p * zoom + (x, y)`
 * — not on pixels, for a draft of five steps behind its trigger, as the screenshots draw it.
 */
import { describe, expect, it } from 'vitest';
import type { JsonObject } from '../rule-editor/model.ts';
import { type CanvasNode, toGraph } from '../workflows/canvas.ts';
import {
  type Box,
  boundsOf,
  FIT_PADDING,
  fitView,
  fitZoom,
  focusView,
  inView,
  READABLE_FLOOR,
} from '../workflows/fit.ts';
import { OWNER } from './workflow-bridge.ts';

const owner = OWNER as unknown as { retention: JsonObject; flow: { limits: JsonObject } };

/** The draft the screenshots draw: five steps on acme's Slack, behind its trigger, its messages and what it keeps. */
const DRAFT: JsonObject = {
  ruleId: 'release-notes',
  version: 1,
  source: { channel: 'slack', accountIds: ['acme/slack'], options: { channel: 'slack', conversations: ['C0123'] } },
  event: { type: 'slack.message.posted', version: 1 },
  condition: { path: '/text', op: 'exists' },
  mapping: { text: { $path: '/text' }, files: { $path: '/files' } },
  targets: [],
  subscribers: [],
  judges: [],
  deliveryRateCap: 60,
  retention: owner.retention,
  flow: {
    flowVersion: 1,
    start: 'asks',
    steps: {
      asks: {
        kind: 'condition',
        when: { path: '/fields/text', op: 'contains', value: 'release note', caseSensitive: false },
        next: { yes: 'zip', no: 'end' },
      },
      zip: { kind: 'condition', when: { path: '/fields/files', op: 'exists' }, next: { yes: 'quiet', no: 'tell' } },
      quiet: { kind: 'wait', for: { time: { afterMs: 1800000 } }, timeoutMs: 1800000, next: { elapsed: 'tell' } },
      tell: { kind: 'notify', text: 'Sam asked for a release note', next: { otherwise: 'mark' } },
      mark: { kind: 'raise', name: 'release-note-asked', next: {} },
    },
    limits: owner.flow.limits,
    events: { namespace: 'acme', workflow: 'release-notes' },
  },
};

/** The canvas's pane in a 1000 × 740 window with the conversation and the inspector open, in pixels: the window less
 * the rail (49), the conversation at its least (320), the inspector at its start (19 rem, 304), the two seams and the
 * canvas's padding; less the app bar, the title row, the toolbar and the status bar in height. */
const NARROW = { width: 1000 - 49 - 320 - 304 - 2 - 24, height: 740 - 56 - 57 - 49 - 29 - 24 };
/** The same at 1600 × 1000, the conversation at about a third of the editor. */
const WIDE = {
  width: 1600 - 49 - Math.round(0.34 * (1600 - 49)) - 304 - 2 - 24,
  height: 1000 - 56 - 57 - 49 - 29 - 24,
};

const boxOf = (node: CanvasNode): Box => ({
  x: node.position.x,
  y: node.position.y,
  width: node.width ?? 0,
  height: node.height ?? 0,
});
const steps = (nodes: readonly CanvasNode[]) => nodes.filter((node) => node.type === 'step');

/** What the designer does when fitted: its graph, and the view with `selected` in focus. */
function fitted(pane: { width: number; height: number }, selected: string | null) {
  const graph = toGraph(DRAFT, {});
  const bounds = boundsOf(graph.nodes.map(boxOf)) as Box;
  const focus = graph.nodes.find((node) => node.id === selected);
  const start = graph.nodes[0] === undefined ? null : boxOf(graph.nodes[0]);
  const view = fitView(bounds, pane.width, pane.height, focus === undefined ? null : boxOf(focus), start);
  return { graph, bounds, view };
}

describe('the graph fitted to its pane', () => {
  it('in a 1000-pixel window with the conversation and the inspector open, the step selected is in view', () => {
    const { graph, bounds, view } = fitted(NARROW, 'quiet');
    // Every box's arrow in is on its top: the gate's and the steps'.
    expect(graph.nodes.every((node) => (node.data as { direction?: string }).direction === 'down')).toBe(true);
    const quiet = graph.nodes.find((node) => node.id === 'quiet') as CanvasNode;
    expect(inView(boxOf(quiet), view, NARROW.width, NARROW.height)).toBe(true);
    if (fitZoom(bounds, NARROW.width, NARROW.height) >= READABLE_FLOOR)
      for (const node of steps(graph.nodes))
        expect(inView(boxOf(node), view, NARROW.width, NARROW.height), node.id).toBe(true);
    else expect(view.zoom).toBe(READABLE_FLOOR);
  });

  it('at 1600 pixels, readable, the step selected in view, and every step when the whole flow fits so', () => {
    const { graph, bounds, view } = fitted(WIDE, 'quiet');
    expect(view.zoom).toBeGreaterThanOrEqual(READABLE_FLOOR);
    expect(view.zoom).toBeLessThanOrEqual(1);
    const quiet = graph.nodes.find((node) => node.id === 'quiet') as CanvasNode;
    expect(inView(boxOf(quiet), view, WIDE.width, WIDE.height)).toBe(true);
    if (fitZoom(bounds, WIDE.width, WIDE.height) >= READABLE_FLOOR)
      for (const node of graph.nodes) expect(inView(boxOf(node), view, WIDE.width, WIDE.height), node.id).toBe(true);
  });

  it('a flow that fits is shown whole, centred and never past full size', () => {
    const small = { width: 1200, height: 4000 };
    const { graph, view } = fitted(small, null);
    expect(view.zoom).toBe(1);
    for (const node of graph.nodes) expect(inView(boxOf(node), view, small.width, small.height), node.id).toBe(true);
  });

  it('reads top to bottom by default: each row below the last, every wire going down, none overlapping', () => {
    const { nodes, edges } = toGraph(DRAFT, {});
    const boxes = nodes.map(boxOf);
    for (const [index, a] of boxes.entries())
      for (const b of boxes.slice(index + 1))
        expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(
          true,
        );
    // The gate's boxes one under another, the trigger on top, the flow's start below them, and its last step lowest.
    const at = (id: string) => (nodes.find((node) => node.id === id) as CanvasNode).position;
    const gates = nodes.filter((node) => node.type === 'gate');
    expect(gates.length).toBeGreaterThan(1);
    expect(gates[0]?.position.y).toBe(0);
    for (const [index, gate] of gates.entries())
      if (index > 0) expect(gate.position.y).toBeGreaterThan(gates[index - 1]?.position.y ?? 0);
    expect(new Set(gates.map((gate) => gate.position.x)).size).toBe(1);
    expect(at('asks').y).toBeGreaterThan(gates.at(-1)?.position.y ?? 0);
    expect(at('mark').y).toBeGreaterThan(at('tell').y);
    for (const edge of edges) expect(at(edge.target).y, edge.id).toBeGreaterThan(at(edge.source).y);
  });

  it('a step selected that is out of view is centred, at the zoom the canvas has, never past full size', () => {
    const box = { x: 2000, y: 400, width: 240, height: 120 };
    const pane = { width: 600, height: 500 };
    const view = focusView(box, { x: 0, y: 0, zoom: 1.5 }, pane.width, pane.height);
    expect(view.zoom).toBe(1);
    expect(inView(box, view, pane.width, pane.height)).toBe(true);
    // One already in view leaves the view as it is.
    const kept = { x: -1900, y: -300, zoom: 1 };
    expect(focusView(box, kept, pane.width, pane.height)).toBe(kept);
    // Below the floor with nothing selected, the flow shows from its top: its left edge with no start given, or with
    // its start — the trigger's box — in the middle across.
    const start = fitView({ x: 0, y: 0, width: 5000, height: 5000 }, 300, 300);
    expect(start).toEqual({ x: FIT_PADDING, y: FIT_PADDING, zoom: READABLE_FLOOR });
    const trigger = { x: 2380, y: 0, width: 240, height: 116 };
    const fromTrigger = fitView({ x: 0, y: 0, width: 5000, height: 5000 }, 300, 300, null, trigger);
    expect(fromTrigger).toEqual({ x: 150 - 2500 * READABLE_FLOOR, y: FIT_PADDING, zoom: READABLE_FLOOR });
    expect(inView(trigger, fromTrigger, 300, 300)).toBe(true);
  });
});
