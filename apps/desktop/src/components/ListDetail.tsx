/**
 * A list and the item opened from it, side by side (the owner, 2026-11-13: opening a thread's message "has basically
 * taken me out of this shell into a single page… This should become its own list and detail page when one is
 * selected, instead of going to a completely different screen layout"; and for People, "This should be everywhere,
 * where there's a list with a sublist and a sub-sublist").
 *
 * In the shell, with room for both (`listDetailMinPx`), the list is a column of its own after the screen's rail,
 * the window's height, its own scroller, its width the person's to drag and kept for every list screen; its `header`
 * (a search, a switch) stays at its top. What is open shows in the page beside it, under the screen's title; with
 * nothing open, `placeholder` does. The list stays as it was — its scroll, what is expanded — while items open and close.
 *
 * Without the room, or outside the shell, one shows at a time: the list, or the item opened with a Back to the list.
 *
 * A part whose own heading carries its tab switch (Settings → Your agents: How agents sign | Sessions) splits the page's
 * column under that heading instead (`inPage`): the heading, its switch and the screen's rail stay where every other tab
 * of the part has them (the owner, 2026-11-18: "the layout is not consistent").
 *
 * The list's levels (a thread, its exchanges, their messages) are the screen's own: `ListTree` draws them, one row per
 * item, indented, each with what it holds folded or shown, the open one marked.
 */
import { Button, PaneSeam } from '@cueplusplus/ui';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useScreenHead } from '../screens/Screen.tsx';
import { readPaneWidth, remPx, writePaneWidth } from '../workflows/pane-widths.ts';
import { FRAME_MIN_PX, useListSlot, useSideBySide } from './Workspace.tsx';

/** The list column, in rems: where it starts, and the least and most a drag leaves it (its least, `FRAME_MIN_PX.list`). */
export const LIST_REM = { start: 22, min: 15, max: 36 } as const;

/**
 * The list column's width: as the person left it, narrowed where the content after the rail (`screen-content`) has less
 * room, so the item beside it keeps its least (`FRAME_MIN_PX.detail`), never under the list's own least.
 */
function columnWidth(kept: string): string {
  return `clamp(${FRAME_MIN_PX.list}px, ${kept}, calc(100cqw - ${FRAME_MIN_PX.seam + FRAME_MIN_PX.detail}px))`;
}

export const LIST_DETAIL_COPY = {
  back: 'Back',
  resize: (label: string) => `Resize ${label}`,
  expand: (name: string) => `Show what ${name} holds`,
  collapse: (name: string) => `Hide what ${name} holds`,
} as const;

export function ListDetail({
  label,
  header,
  children,
  detail,
  placeholder,
  onBack,
  busy = false,
  inPage = false,
  empty,
  title,
  titleActions,
}: {
  /** The list's name, for a screen reader and its seam ("Messages", "People"). */
  label: string;
  /** What stays at the list's top while it scrolls: its search, its switches. */
  header?: ReactNode;
  /** The list itself. */
  children: ReactNode;
  /** The item open, or null. */
  detail: ReactNode | null;
  /** Beside the list while nothing is open (side by side only). */
  placeholder?: ReactNode;
  /** Closes the item: the Back shown above it when one shows at a time. */
  onBack?: (() => void) | undefined;
  /** The list is still being read: said to a screen reader on its column. */
  busy?: boolean;
  /**
   * Split the page's column under the part's own heading, rather than take the shell's list column: for a part whose
   * heading holds its tab switch, which must not move as its tabs change (Your agents' Sessions).
   */
  inPage?: boolean;
  /**
   * The list has nothing in it: this shows in the page alone, with no list column and no "nothing open" beside it (the
   * owner, 2026-11-14: an empty list in a column and an empty page beside it said nothing twice).
   */
  empty?: ReactNode;
  /** The list's own title at its top, in place of the screen's (a settings part's list: Accounts, Event subscribers). */
  title?: ReactNode;
  /** At the end of the title's row: the list's own Add. */
  titleActions?: ReactNode;
}) {
  const shell = useListSlot();
  const sideBySide = useSideBySide();
  const nothing = empty !== undefined && detail === null;
  const slot = nothing || inPage ? undefined : shell;
  const [width, setWidth] = useState(() => readPaneWidth('list'));
  const screenHead = useScreenHead();
  // Side by side and drawn (not while a workspace covers the page), the list draws the screen's heading at its top, and
  // the page none (the owner, 2026-11-14).
  const drawn = slot !== undefined && slot !== null;
  const ownsHead = drawn && screenHead !== null;
  useLayoutEffect(() => (ownsHead ? screenHead.claim() : undefined), [ownsHead, screenHead?.claim]);

  if (nothing) return <div data-slot="list-detail-empty">{empty}</div>;

  if (inPage && sideBySide) {
    // Under the part's heading, the page's column split: the list, then the item open or "nothing open".
    return (
      <div
        data-slot="list-detail-split"
        className="grid min-w-0 grid-cols-[minmax(14rem,20rem)_minmax(0,1fr)] items-start gap-(--cue-space-6)"
      >
        <section
          aria-label={label}
          aria-busy={busy || undefined}
          data-slot="list-detail-list"
          className="flex min-w-0 flex-col gap-(--cue-space-3)"
        >
          {header === undefined ? null : <div className="flex flex-col gap-(--cue-space-3)">{header}</div>}
          <div data-slot="list-detail-scroller" className="flex min-w-0 flex-col gap-(--cue-space-1)">
            {children}
          </div>
        </section>
        <div data-slot="list-detail-item" className="flex min-w-0 flex-col gap-(--cue-space-4)">
          {detail ?? placeholder ?? null}
        </div>
      </div>
    );
  }

  if (slot === undefined) {
    // One at a time: the item opened, with its way back; else the list, in the page.
    if (detail !== null) {
      return (
        <div data-slot="list-detail-item" className="flex min-w-0 flex-col gap-(--cue-space-4)">
          {onBack === undefined ? null : (
            <div>
              <Button size="sm" variant="ghost" onClick={onBack}>
                <ChevronLeft aria-hidden="true" className="size-icon-sm" />
                {LIST_DETAIL_COPY.back}
              </Button>
            </div>
          )}
          {detail}
        </div>
      );
    }
    return (
      <section
        aria-label={label}
        aria-busy={busy || undefined}
        data-slot="list-detail-list"
        className="flex min-w-0 flex-col gap-(--cue-space-3)"
      >
        {titleActions == null ? null : (
          <div data-slot="list-detail-title-actions" className="flex justify-end">
            {titleActions}
          </div>
        )}
        {header === undefined ? null : <div className="flex flex-col gap-(--cue-space-3)">{header}</div>}
        {children}
      </section>
    );
  }

  const rem = remPx();
  const keep = (next: number) => {
    setWidth(next);
    writePaneWidth('list', next);
  };
  const head = ownsHead ? screenHead.head : null;
  return (
    <>
      {slot === null
        ? null
        : createPortal(
            <div data-list-detail-column="" className="flex min-h-0">
              <section
                aria-label={label}
                aria-busy={busy || undefined}
                data-slot="list-detail-list"
                className="flex min-h-0 flex-col bg-surface"
                style={{ width: columnWidth(width === null ? `${LIST_REM.start}rem` : `${width}px`) }}
              >
                {head === null && header === undefined && titleActions == null ? null : (
                  <div
                    data-slot="list-detail-header"
                    className="flex shrink-0 flex-col gap-(--cue-space-3) border-border border-b px-(--cue-space-4) pt-(--cue-space-4) pb-(--cue-space-3)"
                  >
                    {head === null ? null : (
                      <div
                        data-slot="list-detail-head"
                        // The screen's actions never wrap under the title (the owner, 2026-11-23): the title gives way.
                        className="flex min-h-control-sm min-w-0 flex-nowrap items-center gap-(--cue-space-2) [&>[data-slot=screen-actions]]:shrink-0 [&>[data-slot=screen-actions]]:flex-nowrap"
                      >
                        <h1 className="m-0 min-w-0 truncate font-semibold text-(length:--cue-text-emphasis) text-fg">
                          {title ?? head.title}
                        </h1>
                        {head.help}
                        {head.beside}
                        {head.actions}
                        {titleActions == null ? null : (
                          <span data-slot="list-detail-title-actions" className="ml-auto flex shrink-0 items-center">
                            {titleActions}
                          </span>
                        )}
                      </div>
                    )}
                    {head?.note ?? null}
                    {head !== null || titleActions == null ? null : (
                      <div data-slot="list-detail-title-actions" className="flex justify-end">
                        {titleActions}
                      </div>
                    )}
                    {header}
                  </div>
                )}
                <div
                  data-slot="list-detail-scroller"
                  className="flex min-h-0 flex-1 flex-col gap-(--cue-space-1) overflow-y-auto overscroll-contain px-(--cue-space-2) py-(--cue-space-2)"
                >
                  {children}
                </div>
              </section>
              <PaneSeam
                label={LIST_DETAIL_COPY.resize(label)}
                min={LIST_REM.min * rem}
                max={LIST_REM.max * rem}
                value={width ?? LIST_REM.start * rem}
                onValueChange={keep}
              />
            </div>,
            slot,
          )}
      <div data-slot="list-detail-item" className="flex min-w-0 flex-col gap-(--cue-space-4)">
        {detail ?? placeholder ?? null}
      </div>
    </>
  );
}

/** One item of a list, at its level: a thread, an exchange in it, a message in that. */
export type ListTreeItem = {
  readonly key: string;
  /** What the row shows: the item's own words, chips and time. */
  readonly row: ReactNode;
  /** Its name, for the fold button's words and a screen reader. */
  readonly name: string;
  /** What it holds, one level down; none for a leaf. */
  readonly kids?: readonly ListTreeItem[] | undefined;
};

/**
 * A list with levels, as a tree (WAI-ARIA tree view): each row opens its item; one with kids has a fold button before
 * it that shows or hides them. `open` is the item open in the detail, marked; `expanded` the keys whose kids show.
 */
export function ListTree({
  label,
  items,
  open,
  expanded,
  onOpen,
  onToggle,
}: {
  label: string;
  items: readonly ListTreeItem[];
  open: string | null;
  expanded: ReadonlySet<string>;
  onOpen: (key: string) => void;
  onToggle: (key: string) => void;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a tree is a list of its items, as the tree view pattern has it.
    <ul role="tree" aria-label={label} className="flex flex-col gap-(--cue-space-3)">
      {items.map((item) => (
        <TreeRow
          key={item.key}
          item={item}
          level={1}
          open={open}
          expanded={expanded}
          onOpen={onOpen}
          onToggle={onToggle}
        />
      ))}
    </ul>
  );
}

function TreeRow({
  item,
  level,
  open,
  expanded,
  onOpen,
  onToggle,
}: {
  item: ListTreeItem;
  level: number;
  open: string | null;
  expanded: ReadonlySet<string>;
  onOpen: (key: string) => void;
  onToggle: (key: string) => void;
}) {
  const hasKids = item.kids !== undefined && item.kids.length > 0;
  const shown = hasKids && expanded.has(item.key);
  const current = open === item.key;
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the row's own buttons take focus (the fold and the open), each named.
    <li
      role="treeitem"
      aria-level={level}
      aria-selected={current}
      {...(hasKids ? { 'aria-expanded': shown } : {})}
      data-tree-key={item.key}
      className="flex flex-col"
    >
      {/* A small fold before the row, level with its first line; one step of indent a level, so a narrow column keeps
          its words (the owner, 2026-11-14: the list was "extremely cramped"). */}
      <div
        className={`flex min-w-0 items-start rounded-control transition-colors duration-fast ${current ? 'bg-(--cue-accent-soft)' : 'hover:bg-surface-2'}`}
        style={{ paddingLeft: `calc(${level - 1} * var(--cue-space-5))` }}
      >
        {hasKids ? (
          <button
            type="button"
            aria-label={shown ? LIST_DETAIL_COPY.collapse(item.name) : LIST_DETAIL_COPY.expand(item.name)}
            onClick={() => onToggle(item.key)}
            className="mt-(--cue-space-3) ml-(--cue-space-1) flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {shown ? (
              <ChevronDown aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronRight aria-hidden="true" className="size-3.5" />
            )}
          </button>
        ) : (
          <span aria-hidden="true" className="ml-(--cue-space-1) w-5 shrink-0" />
        )}
        <button
          type="button"
          aria-current={current ? 'true' : undefined}
          onClick={() => onOpen(item.key)}
          className="flex min-w-0 flex-1 cursor-pointer flex-col items-stretch rounded-control border-0 bg-transparent py-(--cue-space-3) pr-(--cue-space-3) pl-(--cue-space-2) text-left text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {item.row}
        </button>
      </div>
      {shown ? (
        // biome-ignore lint/a11y/useSemanticElements: a tree's group is a list of its items, as the tree view pattern has it.
        <ul role="group" className="mt-(--cue-space-3) flex flex-col gap-(--cue-space-3)">
          {item.kids?.map((kid) => (
            <TreeRow
              key={kid.key}
              item={kid}
              level={level + 1}
              open={open}
              expanded={expanded}
              onOpen={onOpen}
              onToggle={onToggle}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}
