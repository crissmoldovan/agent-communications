/**
 * How wide the designer's panes were left (0.37 round 4, design 2026-10-30 §1.1: "their widths are remembered"): the
 * conversation beside the canvas, the inspector, and the palette, each in pixels, kept in this window's own storage.
 * The shell's two sidebars are kept here too (the owner, 2026-11-13: both resizable while they show their names): the
 * sections, and a long screen's parts, one width for every screen's; and a list screen's list column beside its detail
 * (`ListDetail`), one width for every screen's too.
 * A convenience only: storage that is missing, full or refused (a private window, a test) gives nothing back, and a
 * width that is not one is ignored, so each pane then opens at its own start.
 */

const PANES = ['conversation', 'inspector', 'palette', 'sections', 'parts', 'list'] as const;

/** The panes whose width is kept. */
export type Pane = (typeof PANES)[number];

const KEY = 'agentcomms.workflow-panes.v1';

type Widths = Partial<Record<Pane, number>>;

function readAll(): Widths {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (raw == null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const widths: Widths = {};
    for (const pane of PANES) {
      const width = (parsed as Record<string, unknown>)[pane];
      if (typeof width === 'number' && Number.isFinite(width) && width > 0 && width < 10_000) widths[pane] = width;
    }
    return widths;
  } catch {
    return {};
  }
}

/** The width `pane` was left at, or null. */
export function readPaneWidth(pane: Pane): number | null {
  return readAll()[pane] ?? null;
}

/** Keeps the width `pane` was left at; storage that refuses it keeps nothing, and says nothing. */
export function writePaneWidth(pane: Pane, width: number): void {
  if (!Number.isFinite(width) || width <= 0) return;
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify({ ...readAll(), [pane]: Math.round(width) }));
  } catch {
    // A convenience: a width that could not be kept opens at the pane's start next time.
  }
}

/** One rem, in pixels, as this window draws it: the seams measure in pixels. */
export function remPx(): number {
  const size = Number.parseFloat(globalThis.getComputedStyle?.(globalThis.document.documentElement).fontSize ?? '');
  return Number.isFinite(size) && size > 0 ? size : 16;
}
