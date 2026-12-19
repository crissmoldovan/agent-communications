/**
 * How the graph beside Describe it's conversation is fitted to its pane (0.37 round 4, the lead's second polish pass):
 * the whole flow, with room round it, never larger than full size, whenever a draft lands or changes and whenever the
 * pane changes size (the conversation or the inspector opened, closed or resized, the window resized).
 *
 * - **A readable floor:** fitted below `READABLE_FLOOR` (0.55: a box's body text about seven pixels high, the least
 *   still read at a glance) a flow is too small to read. The flow reads top to bottom (the owner's word, 2026-11-03)
 *   or left to right, as the person chooses (2026-11-04, `direction.ts`).
 * - **Below the floor**, it is shown at the floor, on the step selected, centred, or from its start: at the top, the
 *   trigger in the middle across, read down; at the left, the trigger in the middle down, read across.
 * - **A step selected** that is not wholly in view is brought into view, centred, at the zoom the canvas has, never
 *   past full size (`focusView`); one in view leaves the view as it is.
 *
 * Pure numbers: rectangles in the flow's own units, panes and views in pixels, as React Flow's viewport is.
 */
import type { LayoutDirection } from './layout.ts';

/** The least zoom a fitted flow is shown at: below it, a box's words are too small to read. */
export const READABLE_FLOOR = 0.55;
/** Room kept round a fitted flow, in pixels, on every side. */
export const FIT_PADDING = 24;
/** The most a fitted flow is zoomed: full size. */
const MOST = 1;

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** React Flow's viewport: a flow point `p` is drawn at `p * zoom + (x, y)`. */
export interface View {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** The box round `boxes`; null with none. */
export function boundsOf(boxes: readonly Box[]): Box | null {
  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The zoom that fits `bounds` in a pane `width` by `height` with its padding, never past full size. */
export function fitZoom(bounds: Box, width: number, height: number): number {
  const room = { width: Math.max(1, width - 2 * FIT_PADDING), height: Math.max(1, height - 2 * FIT_PADDING) };
  return Math.min(MOST, room.width / Math.max(1, bounds.width), room.height / Math.max(1, bounds.height));
}

/** The view that puts `box`'s middle in the pane's middle at `zoom`. */
function centredOn(box: Box, width: number, height: number, zoom: number): View {
  return {
    x: width / 2 - (box.x + box.width / 2) * zoom,
    y: height / 2 - (box.y + box.height / 2) * zoom,
    zoom,
  };
}

/**
 * Where a flow starts along one axis of its pane, at `zoom`: centred where it fits along it; where it does not, its
 * leading edge a `margin` in — or, where `start` (the trigger's box, along that axis) is given, the trigger's middle in
 * the pane's.
 */
export function openingAlong(
  flow: { readonly from: number; readonly size: number },
  space: number,
  zoom: number,
  margin: number,
  start: { readonly from: number; readonly size: number } | null = null,
): number {
  if (flow.size * zoom <= space - 2 * margin) return (space - flow.size * zoom) / 2 - flow.from * zoom;
  return start === null ? margin - flow.from * zoom : space / 2 - (start.from + start.size / 2) * zoom;
}

/**
 * The view of a flow in its pane: the whole flow, centred, when it fits at the readable floor or more; else at the
 * floor, centred on `focus` (the step selected) or, with none, from the flow's start. Read down (`direction`, the
 * default), that is its top, with `start` (the trigger's box) in the middle across where the flow is wider than the
 * pane, its left edge where `start` is not given. Read across, the mirror: its left, with the trigger in the middle down
 * where the flow is taller than the pane, its top edge where `start` is not given.
 */
export function fitView(
  bounds: Box,
  width: number,
  height: number,
  focus: Box | null = null,
  start: Box | null = null,
  direction: LayoutDirection = 'down',
): View {
  const zoom = fitZoom(bounds, width, height);
  if (zoom >= READABLE_FLOOR) return centredOn(bounds, width, height, zoom);
  if (focus !== null) return centredOn(focus, width, height, READABLE_FLOOR);
  const horizontal = { from: bounds.x, size: bounds.width };
  const vertical = { from: bounds.y, size: bounds.height };
  if (direction === 'right')
    return {
      x: FIT_PADDING - bounds.x * READABLE_FLOOR,
      y: openingAlong(
        vertical,
        height,
        READABLE_FLOOR,
        FIT_PADDING,
        start === null ? null : { from: start.y, size: start.height },
      ),
      zoom: READABLE_FLOOR,
    };
  return {
    x: openingAlong(
      horizontal,
      width,
      READABLE_FLOOR,
      FIT_PADDING,
      start === null ? null : { from: start.x, size: start.width },
    ),
    y: FIT_PADDING - bounds.y * READABLE_FLOOR,
    zoom: READABLE_FLOOR,
  };
}

/** Whether `box` is wholly inside a pane `width` by `height` at `view`. */
export function inView(box: Box, view: View, width: number, height: number): boolean {
  const left = box.x * view.zoom + view.x;
  const top = box.y * view.zoom + view.y;
  return left >= 0 && top >= 0 && left + box.width * view.zoom <= width && top + box.height * view.zoom <= height;
}

/**
 * The view once a step is selected: as it is, when the step is wholly in view; else the step centred, at the zoom the
 * canvas has, never past full size.
 */
export function focusView(box: Box, view: View, width: number, height: number): View {
  if (inView(box, view, width, height)) return view;
  return centredOn(box, width, height, Math.min(MOST, view.zoom));
}
