/**
 * A workspace that fills the window below the app bar (the 0.37 layout design §2, §3): the workflow builder and a
 * run's view. A screen's page is a column of measured prose in the shell's scroller; a workspace is the work itself,
 * as wide and as tall as the window leaves it. So a screen that opens one hands it to the shell, which shows it in the
 * scroller's place, and hides the page behind it, so nothing scrolls under it and nothing behind it takes focus.
 *
 * The workspace stays where the screen rendered it in React (`createPortal`): its context, its state and its screen's
 * own state are all kept, and closing it shows the page again as it was. Outside the shell (a component drawn on its
 * own), it renders where it stands.
 *
 * A workspace that needs the window's width more than the sections' names (`rail`: the workflow editor, 0.37 round 3,
 * the owner's second look) asks the shell to fold its sidebar to icons while it is open (`NavRailContext`); closing it
 * gives the sidebar back.
 *
 * A long screen's rail of parts (`ScreenParts`) has a column of its own at the work area's left, the window's height,
 * against the sidebar (the owner, 2026-11-13: in the page, under its title, it stopped short of the page's foot and
 * stood in the page's margins). The screen draws it there (`useRailSlot`); a page behind an open workspace draws none,
 * so only the workspace's own rail, if it has one, is shown beside it.
 *
 * A list screen's list (`ListDetail`: Messages' threads, People) has the next column, after the rail, while the work area
 * is wide enough (`listDetailMinPx`): the item opened shows in the page beside it, and the list stays (the owner,
 * 2026-11-13: a thread's message "took me out of this shell into a single page… This should become its own list and
 * detail").
 *
 * The frame stays put (the owner, 2026-11-18: Settings' parts folded into a menu as Your agents' Sessions opened, "the
 * layout is not consistent"; and the main sidebar folding by itself "should not happen"): the main sidebar, the screen's
 * rail, then the content, which splits into a list and its detail where a part needs both. Neither sidebar folds, goes or
 * moves by itself. Where room is short the list and the detail narrow, to their least (`FRAME_MIN_PX`), and the rail to
 * its least; the window is never narrower than all of them at their least (`MIN_WINDOW_PX`).
 *
 * An item opened beside its list that has parts of its own (a project's, a workflow's, a connection's) draws its rail in
 * the column after the list (`DetailRails`), so the screen reads sidebar, list, the item's parts and the part (the owner,
 * 2026-11-13: "this main, sub, and sub-sidebars layout throughout the app").
 */
import { AppShell } from '@cueplusplus/ui';
import { type ReactNode, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { keptContext } from '../kept-context.ts';

interface Host {
  /** Where a workspace is drawn: the shell's own place beside the scroller, once it is in the page. */
  readonly slot: HTMLElement | null;
  /** Where a screen's rail is drawn: the column at the work area's left, once it is in the page. */
  readonly rail: HTMLElement | null;
  /** Where a list screen's list is drawn (`ListDetail`): the column after the rail, once it is in the page. */
  readonly list: HTMLElement | null;
  /** Where the rail of an item opened beside its list is drawn (`DetailRails`): the column after the list. */
  readonly detailRail: HTMLElement | null;
  /** Whether the work area is wide enough for a list and its detail side by side (`listDetailMinPx`). */
  readonly wide: boolean;
  /** Whether it is wide enough for an opened item's own parts as a column too (`ITEM_RAIL_MIN_REM`); else tabs. */
  readonly spacious: boolean;
  /** Says a screen's rail is drawn as its column; what it returns says it no longer is. */
  readonly claimRail: () => () => void;
  /** Whether a workspace is open over the page. */
  readonly covered: boolean;
  /** Says a workspace is open; what it returns says it closed. */
  readonly claim: () => () => void;
  /** Takes the screens' scroller back to its top. */
  readonly toTop: () => void;
}

const HostContext = keptContext<Host | null>('WorkspaceHost', null);

/** Inside a workspace: its rail is the one shown while it is open. */
const InWorkspace = keptContext('InWorkspace', false);

/** Inside an item opened beside its list: its rail of parts is the column after the list. */
const InDetail = keptContext('InDetail', false);

/** The shell's: says a workspace wants the sidebar folded to icons; what it returns says it no longer does. */
export const NavRailContext = keptContext<(() => () => void) | null>('NavRail', null);

/**
 * The least widths of the frame's columns, in pixels (the owner, 2026-11-18): the main sidebar with its names (cue-ui's
 * 14rem), a screen's rail, a list and the item open beside it, and the seam each resizable column has at its edge. Where
 * room is short the list and the item narrow to these, and the rail too; nothing folds.
 */
export const FRAME_MIN_PX = { sections: 224, rail: 180, list: 240, detail: 360, seam: 4 } as const;

/**
 * The window's least width, in pixels: the main sidebar with its names, a rail, a list and its detail, each at its least,
 * with their seams. `window.rs` sets the same (`min_inner_size`); a test holds the two to each other.
 */
export const MIN_WINDOW_PX =
  FRAME_MIN_PX.sections + FRAME_MIN_PX.rail + FRAME_MIN_PX.list + FRAME_MIN_PX.detail + 3 * FRAME_MIN_PX.seam;

/**
 * The least width of the work area, in pixels, that shows a list and its detail side by side: each at its least, and
 * the rail's least before them where the screen has one. Under it (a sidebar the person widened), one shows at a time.
 */
export function listDetailMinPx(railed: boolean): number {
  const pair = FRAME_MIN_PX.list + FRAME_MIN_PX.seam + FRAME_MIN_PX.detail;
  return railed ? FRAME_MIN_PX.rail + FRAME_MIN_PX.seam + pair : pair;
}

/**
 * The least width of the work area, in rems, that shows an opened item's own parts (a project's, a workflow's) as a
 * column between the list and the part. Under it they are tabs at the item's top: five columns at an ordinary window's
 * width left each too narrow to read (the owner, 2026-11-14).
 */
export const ITEM_RAIL_MIN_REM = 96;

/**
 * Whether `element` is at least `rem` rems wide (or `px` pixels), kept as it resizes. Where the window cannot say (no
 * ResizeObserver, or a document that lays nothing out, as in a test), it is taken as wide.
 */
function useWideEnough(element: HTMLElement | null, rem: number, px = 0): boolean {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWide(width === 0 || width >= rem * size + px);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, rem, px]);
  return wide;
}

/**
 * The shell's work area: the screens' scroller, and beside it the place a workspace takes while one is open. Every screen
 * shares the one scroller, so each screen opens at its top (`page`): the owner, 2026-10-30, opened Workflows after
 * Settings had scrolled to its event service, and the next page started with its title under the window's top edge.
 */
export function WorkspaceHost({ page, children }: { page?: string; children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const [detailRail, setDetailRail] = useState<HTMLDivElement | null>(null);
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const [rails, setRails] = useState(0);
  const claimRail = useCallback(() => {
    setRails((count) => count + 1);
    return () => setRails((count) => count - 1);
  }, []);
  const wide = useWideEnough(area, 0, listDetailMinPx(rails > 0));
  const spacious = useWideEnough(area, ITEM_RAIL_MIN_REM);
  const [open, setOpen] = useState(0);
  const scroller = useRef<HTMLDivElement | null>(null);
  const claim = useCallback(() => {
    setOpen((count) => count + 1);
    return () => setOpen((count) => count - 1);
  }, []);
  const toTop = useCallback(() => {
    if (scroller.current !== null) scroller.current.scrollTop = 0;
  }, []);
  const covered = open > 0;
  const host = useMemo(
    () => ({
      slot,
      rail,
      list,
      detailRail,
      wide,
      spacious,
      claimRail,
      covered,
      claim,
      toTop,
    }),
    [slot, rail, list, detailRail, wide, spacious, claimRail, covered, claim, toTop],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the screen changing is what takes the scroller to its top.
  useLayoutEffect(toTop, [page, toTop]);
  return (
    <HostContext.Provider value={host}>
      {/* The screen's own width, which a list beside its detail is measured by (`ListDetail`): the work area. */}
      <div ref={setArea} data-slot="screen-host" className="@container/screen flex min-h-0 min-w-0 flex-1">
        <div ref={setRail} data-slot="screen-rail" className="flex min-h-0 shrink-0" />
        {/* What follows the rail, which a list's column narrows by (`ListDetail`), leaving its detail the least room. */}
        <div data-slot="screen-content" className="@container/content flex min-h-0 min-w-0 flex-1">
          <div ref={setList} data-slot="screen-list" className="flex min-h-0 shrink-0" />
          <div ref={setDetailRail} data-slot="screen-detail-rail" className="flex min-h-0 shrink-0" />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <AppShell.Scroller ref={scroller} hidden={covered}>
              {children}
            </AppShell.Scroller>
            <div
              ref={setSlot}
              data-slot="workspace"
              hidden={!covered}
              className="flex min-h-0 min-w-0 flex-1 flex-col"
            />
          </div>
        </div>
      </div>
    </HostContext.Provider>
  );
}

/**
 * A workspace: `fill` is the window's height and scrolls nothing itself (its panes each scroll on their own); `page`
 * scrolls as one page, at the window's full width.
 */
export function Workspace({
  kind,
  rail = false,
  children,
}: {
  kind: 'fill' | 'page';
  /** Fold the shell's sidebar to icons while this is open. */
  rail?: boolean;
  children: ReactNode;
}) {
  const host = useContext(HostContext);
  const railing = useContext(NavRailContext);
  useLayoutEffect(() => host?.claim(), [host]);
  useLayoutEffect(() => (rail ? railing?.() : undefined), [rail, railing]);
  const body = (
    <div
      data-workspace={kind}
      className={
        kind === 'fill'
          ? 'flex min-h-0 min-w-0 flex-1 flex-col'
          : 'flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-(--cue-space-5)'
      }
    >
      {children}
    </div>
  );
  if (host === null) return body;
  // The shell's place is in the page from its first paint; until it is, nothing is drawn, so the workspace is never
  // drawn in one place and then moved, which would start it again.
  return host.slot === null
    ? null
    : createPortal(
        <InWorkspace.Provider value>
          <InDetail.Provider value={false}>{body}</InDetail.Provider>
        </InWorkspace.Provider>,
        host.slot,
      );
}

/**
 * Where a screen's rail is drawn: the shell's column for it, null until that is in the page or while a workspace covers
 * the page the rail belongs to, and undefined outside the shell (a screen drawn on its own), where the rail stands in
 * its page.
 */
export function useRailSlot(): HTMLElement | null | undefined {
  const host = useContext(HostContext);
  const inWorkspace = useContext(InWorkspace);
  const inDetail = useContext(InDetail);
  if (host === null) return undefined;
  if (host.covered && !inWorkspace) return null;
  return inDetail ? host.detailRail : host.rail;
}

/**
 * Whether a rail here is an opened item's own parts, drawn as tabs at its top (`ScreenParts`): it is inside an item
 * opened beside its list (`DetailRails`), and the work area has no room for them as a column (`ITEM_RAIL_MIN_REM`).
 */
export function useItemTabs(): boolean {
  const host = useContext(HostContext);
  const inDetail = useContext(InDetail);
  return host !== null && inDetail && !host.spacious;
}

/**
 * An item opened beside its list (`ListDetail`'s `detail`): a rail of the item's own parts inside it (`ScreenParts`) is
 * drawn in the column after the list, not in the screen's before it, where there is room; else as tabs at its top.
 */
export function DetailRails({ children }: { children: ReactNode }) {
  return <InDetail.Provider value>{children}</InDetail.Provider>;
}

/**
 * Where a list screen's list is drawn (`ListDetail`): the shell's column for it while the work area is wide enough for a
 * list and its detail side by side; null until that column is in the page, or while a workspace covers the page; and
 * undefined outside the shell or in a narrow work area, where the list and its detail show one at a time.
 */
export function useListSlot(): HTMLElement | null | undefined {
  const host = useContext(HostContext);
  const inWorkspace = useContext(InWorkspace);
  if (host === null || !host.wide) return undefined;
  if (host.covered && !inWorkspace) return null;
  return host.list;
}

/**
 * Says a screen's rail is drawn as its column while the caller is mounted (`ScreenParts`), so a list and its detail
 * leave room for it; nothing outside the shell.
 */
export function useClaimRail(active: boolean): void {
  const claim = useContext(HostContext)?.claimRail;
  useLayoutEffect(() => (active ? claim?.() : undefined), [active, claim]);
}

/**
 * Whether a list and its detail have room side by side in the work area (`listDetailMinPx`), wherever they are
 * drawn: in the shell's column, or splitting the page's under a part's heading (`ListDetail`'s `inPage`). Outside the
 * shell, false: one shows at a time.
 */
export function useSideBySide(): boolean {
  return useContext(HostContext)?.wide === true;
}

/** A page opened within a screen — a workflow's, a delivery's — starts at the top too, each time `key` changes. */
export function usePageAtTop(key: string): void {
  const host = useContext(HostContext);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page changing is what takes the scroller to its top.
  useLayoutEffect(() => host?.toTop(), [host, key]);
}
