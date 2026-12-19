/**
 * Where a box goes when the person never put it anywhere (workflows design §11.3, Q13): a small function of the flow,
 * with no layout library. The workflow reads in layers: the gate's boxes (what starts it, which messages, its judge,
 * what it keeps) one layer each, then the flow's steps from `start`, one layer per depth, a step that several arrows
 * reach in the layer after the deepest of them. Each layer holds its steps in the printer's order, each box its own
 * height and a gap apart, so no two boxes overlap. A box's height is fixed by what it shows: its title — up to three
 * lines of what the step does (0.37 round 3, the owner's second look: readable at the fitted zoom) — then one row for
 * its id and one per outcome (`boxHeight`). A position the person kept wins over every one of these. It reads the flow
 * and writes nothing.
 *
 * A canvas reads top to bottom (`direction: 'down'`, the owner's word 2026-11-03: "top-down instead of left-right"):
 * a row per layer, each row's boxes centred on the widest. Or left to right (`'right'`, a column per layer), as the
 * person chooses (the owner's word, 2026-11-04: "a switch to display the workflow in the graph horizontally or
 * vertically"; `direction.ts`). Read down, a step's outcomes sit side by side along its foot, so a box with many is wider
 * (`boxWidth`) and no taller than its rows of words.
 */
import { type FlowDocumentV1, type FlowStep, stepOrder, successors } from './flow.ts';

/** A box's place on the canvas, in the canvas's own units. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Every box's kept place, by its id: a step's id, or a gate box's (`gate:trigger` …). */
export type Positions = Readonly<Record<string, Point>>;

/** A box's width, and the heights it is made of (cue-ui's `NodeCard`: its frame is an outline, so the box is the number). */
export const NODE_WIDTH = 240;
/** The title's band: its padding, and one line of the app's body size. */
const TITLE_PADDING = 16;
const LINE_HEIGHT = 20;
const ROW_HEIGHT = 24;
const BODY_PADDING = 8;
const COLUMN_GAP = 96;
const ROW_GAP = 40;
/** About how many characters of a title one line of a box holds, at the body size in the app's sans. */
const LINE_CHARS = 28;
/** The most lines a title wraps to; a longer one is cut, and whole on hover. */
export const TITLE_LINES = 3;

/**
 * How many lines a box's title of `text` takes, from one to three. An estimate, as the layout measures nothing: a title
 * that takes a line more or less moves the rows under it, which share what is left of the box.
 */
export function titleLines(text: string): number {
  return Math.min(TITLE_LINES, Math.max(1, Math.ceil(text.length / LINE_CHARS)));
}

/** The height of a box with a title of `lines` lines and `rows` rows under it. */
export function boxHeight(rows: number, lines = 1): number {
  const title = Math.min(TITLE_LINES, Math.max(1, lines));
  return TITLE_PADDING + title * LINE_HEIGHT + BODY_PADDING + Math.max(1, rows) * ROW_HEIGHT;
}

/** The least a box is: a title of one line, its id and two outcomes. */
export const NODE_HEIGHT: number = boxHeight(3);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Which way a flow reads: top to bottom, the app's own, or left to right, as the person chooses. */
export type LayoutDirection = 'right' | 'down';

/** Read down, the least room one outcome's words take along a box's foot, its handle under them. */
export const OUTCOME_WIDTH = 72;

/**
 * A box's width: `NODE_WIDTH`; or, read down, wide enough for its `outcomes` side by side along its foot, each
 * `OUTCOME_WIDTH` at least. Read across, its outcomes are rows, one under another, and every box is `NODE_WIDTH`.
 */
export function boxWidth(outcomes: number, direction: LayoutDirection): number {
  return direction === 'down' ? Math.max(NODE_WIDTH, Math.max(0, outcomes) * OUTCOME_WIDTH) : NODE_WIDTH;
}

/** Top to bottom, the gap between two boxes in one row, and between two rows. */
const DOWN_COLUMN_GAP = 48;
const DOWN_ROW_GAP = 40;

/**
 * Each box's place: `lead`'s boxes (the gate) a layer each, then every step of `flow` by its depth from `start`, and
 * any step no arrow reaches in a layer after the last — rows down the canvas, or columns across it, each box as tall as
 * `heightOf` says and as wide as `widthOf` does (`NODE_HEIGHT` and `NODE_WIDTH` for each when not given). `kept` places
 * a box where the person put it.
 */
export function layout(
  flow: FlowDocumentV1,
  kept: Positions,
  lead: readonly string[] = [],
  heightOf: (id: string) => number = () => NODE_HEIGHT,
  direction: LayoutDirection = 'down',
  widthOf: (id: string) => number = () => NODE_WIDTH,
): Record<string, Point> {
  const steps = (isRecord(flow.steps) ? flow.steps : {}) as Readonly<Record<string, FlowStep>>;
  const order = stepOrder({ ...flow, steps });
  const depth = new Map<string, number>();
  if (typeof flow.start === 'string' && Object.hasOwn(steps, flow.start)) depth.set(flow.start, 0);
  for (const id of order) {
    const here = depth.get(id);
    const step = steps[id];
    if (here === undefined || !isRecord(step)) continue;
    for (const next of successors(step))
      if (next !== id && Object.hasOwn(steps, next)) depth.set(next, Math.max(depth.get(next) ?? 0, here + 1));
  }
  const deepest = Math.max(-1, ...depth.values());
  const placed = new Map<string, Point>();
  // The layers: the gate's boxes one each, then the steps by their depth, any no arrow reaches after the last.
  const layers: string[][] = lead.map((id) => [id]);
  for (const id of order) {
    const at = lead.length + (depth.get(id) ?? deepest + 1);
    while (layers.length <= at) layers.push([]);
    layers[at]?.push(id);
  }
  if (direction === 'down') {
    // A row per layer — each of the gate's boxes, then the steps by depth — its boxes side by side and centred on the
    // widest row, each row as tall as its tallest box.
    const rowWidth = (row: readonly string[]) =>
      row.reduce((sum, id) => sum + widthOf(id), 0) + Math.max(0, row.length - 1) * DOWN_COLUMN_GAP;
    const widest = Math.max(0, ...layers.map(rowWidth));
    let y = 0;
    for (const row of layers) {
      if (row.length === 0) continue;
      let x = (widest - rowWidth(row)) / 2;
      for (const id of row) {
        placed.set(id, { x, y });
        x += widthOf(id) + DOWN_COLUMN_GAP;
      }
      y += Math.max(...row.map(heightOf)) + DOWN_ROW_GAP;
    }
  } else {
    // A column per layer, each as wide as its widest box, its boxes stacked by their heights.
    let x = 0;
    for (const column of layers) {
      let y = 0;
      for (const id of column) {
        placed.set(id, { x, y });
        y += heightOf(id) + ROW_GAP;
      }
      x += Math.max(NODE_WIDTH, ...column.map(widthOf)) + COLUMN_GAP;
    }
  }
  for (const [id, point] of Object.entries(kept))
    if (placed.has(id) && Number.isFinite(point.x) && Number.isFinite(point.y))
      placed.set(id, { x: point.x, y: point.y });
  return Object.fromEntries(placed);
}
