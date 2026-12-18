/**
 * Which way every workflow graph reads (the owner's word, 2026-11-04: "a switch to display the workflow in the graph
 * horizontally or vertically"): top to bottom, the app's own since 2026-11-03, or left to right. One choice for the
 * whole app — the designer, the canvas beside Describe it, Approve… and a run's graph all follow it — kept in this
 * window's own storage as the panes' widths are (`pane-widths.ts`). A convenience only: storage that is missing, full
 * or refused gives `down` back, and a choice it would not keep holds for as long as the window is open.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { LayoutDirection } from './layout.ts';

const KEY = 'agentcomms.workflow-direction.v1';

/** The choice when none was kept, or what was kept is not one. */
export const DEFAULT_DIRECTION: LayoutDirection = 'down';

/** A choice the window's storage would not keep: held here instead, for this window's life. */
let unkept: LayoutDirection | null = null;

const listeners = new Set<() => void>();

const isDirection = (value: unknown): value is LayoutDirection => value === 'down' || value === 'right';

/** The way the graphs read: what was chosen last, or top to bottom. */
export function readDirection(): LayoutDirection {
  if (unkept !== null) return unkept;
  try {
    const kept = globalThis.localStorage?.getItem(KEY);
    return isDirection(kept) ? kept : DEFAULT_DIRECTION;
  } catch {
    return DEFAULT_DIRECTION;
  }
}

/** Keeps `direction` as the way every graph reads, and tells each graph drawn now to lay itself out again. */
export function writeDirection(direction: LayoutDirection): void {
  if (!isDirection(direction)) return;
  try {
    if (globalThis.localStorage === undefined) unkept = direction;
    else {
      globalThis.localStorage.setItem(KEY, direction);
      unkept = null;
    }
  } catch {
    unkept = direction;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window of the app that changes it is heard too.
  const heard = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) listener();
  };
  globalThis.addEventListener?.('storage', heard);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.('storage', heard);
  };
}

/** The way the graphs read, and a way to change it: every graph using it is laid out again at once. */
export function useGraphDirection(): [LayoutDirection, (direction: LayoutDirection) => void] {
  const direction = useSyncExternalStore(subscribe, readDirection, () => DEFAULT_DIRECTION);
  const set = useCallback((next: LayoutDirection) => writeDirection(next), []);
  return [direction, set];
}
