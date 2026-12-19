/**
 * The parts a list beside its detail (`ListDetail`) is made of, on every screen that has one (the owner, 2026-11-13:
 * "We need to generalize this main, sub, and sub-sidebars layout throughout the app"): one row per item, the whole row
 * opening it and the one open marked; what shows beside the list while nothing is open; and the item's page while it is
 * still being read.
 */
import { EmptyState, Panel, Skeleton } from '@cueplusplus/ui';
import { type ElementType, type ReactNode, useId } from 'react';
import { COPY } from '../copy.ts';
import { LoadingRows } from './Loading.tsx';

/**
 * One item of a list beside its detail: the whole row is one button that opens it, marked while it is the one open
 * (`aria-current`). What acts on the item without opening it (`aside`: its run, its menu) sits beside the row, never
 * inside its button, and so does what it holds that acts (`below`: a stopped workflow's fix), under the row. What the
 * row is known by (`data-person`, `data-delivery`…) is put on the button; `item` puts attributes on the list item that
 * holds it.
 */
export function ListItem({
  current,
  onOpen,
  children,
  aside,
  below,
  label,
  disabled = false,
  item,
  ...data
}: {
  current: boolean;
  onOpen: () => void;
  children: ReactNode;
  aside?: ReactNode;
  /** Under the row, across its width, outside its button: what acts on the item from the list. */
  below?: ReactNode;
  /**
   * The row's name for a screen reader ("Open Acme site"), where its words alone would be long: what the row shows is
   * then said after it, as its description, chips' meanings among it.
   */
  label?: string | undefined;
  /** An item that cannot be opened: its row shows, and does nothing. */
  disabled?: boolean;
  /** Attributes of the list item that holds the row: what a reader of the page finds it by. */
  item?: { readonly [key: `data-${string}`]: string | undefined } | undefined;
} & { [key: `data-${string}`]: string | undefined }) {
  // One ground class at a time: beside `bg-transparent` the open row's ground lost, by the stylesheet's order.
  const marked = current ? 'bg-(--cue-accent-soft)' : 'bg-transparent hover:bg-surface-2';
  const words = useId();
  return (
    <li {...item} data-current={current ? '' : undefined} className="group flex min-w-0 flex-col">
      <div className="flex min-w-0 items-start gap-(--cue-space-1)">
        {disabled ? (
          <div
            {...data}
            className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1) rounded-control p-(--cue-space-2) text-left text-fg"
          >
            {children}
          </div>
        ) : (
          <button
            type="button"
            {...data}
            aria-current={current ? 'true' : undefined}
            aria-label={label}
            aria-describedby={label === undefined ? undefined : words}
            onClick={onOpen}
            className={`flex min-w-0 flex-1 cursor-pointer flex-col items-stretch gap-(--cue-space-1) rounded-control border-0 px-(--cue-space-3) py-(--cue-space-2) text-left text-fg transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${marked}`}
          >
            {label === undefined ? (
              children
            ) : (
              <span id={words} className="contents">
                {children}
              </span>
            )}
          </button>
        )}
        {aside === undefined ? null : <span className="flex shrink-0 items-center pt-(--cue-space-1)">{aside}</span>}
      </div>
      {below == null ? null : <div className="px-(--cue-space-2) pb-(--cue-space-2)">{below}</div>}
    </li>
  );
}

/** The rows of a list beside its detail, as a list for a screen reader. */
export function ListItems({ label, children }: { label?: string | undefined; children: ReactNode }) {
  return (
    <ul aria-label={label} className="flex min-w-0 flex-col gap-(--cue-space-1)">
      {children}
    </ul>
  );
}

/**
 * A run of a list's rows under a quiet caption (Today, Yesterday; a workspace's name in All): the caption names the group
 * for a screen reader, `mark` stands before it (a workspace's tile), `action` after it (a folder's ⋯), and the rows are
 * `ListItem`s.
 */
export function ListGroup({
  title,
  mark,
  hint,
  action,
  children,
  ...data
}: {
  title: ReactNode;
  mark?: ReactNode;
  /** On hover over the caption: what the group is, or its whole name where it is cut. */
  hint?: string | undefined;
  /** At the caption's end, outside it: what acts on the whole group (its ⋯). */
  action?: ReactNode;
  children: ReactNode;
} & { [key: `data-${string}`]: string | undefined }) {
  const id = useId();
  const caption = (
    <h2
      id={id}
      title={hint}
      className={`m-0 flex min-w-0 items-center gap-(--cue-space-2) px-(--cue-space-3) pt-(--cue-space-3) pb-(--cue-space-1) font-medium text-(length:--cue-text-label) text-fg-subtle ${action == null ? '' : 'flex-1'}`}
    >
      {mark}
      <span className="min-w-0 truncate">{title}</span>
    </h2>
  );
  return (
    <section
      {...data}
      aria-labelledby={id}
      data-slot="list-group"
      className="flex min-w-0 flex-col gap-(--cue-space-1)"
    >
      {action == null ? (
        caption
      ) : (
        <div data-slot="list-group-head" className="flex min-w-0 items-end gap-(--cue-space-1) pr-(--cue-space-1)">
          {caption}
          <span className="flex shrink-0 items-center">{action}</span>
        </div>
      )}
      <ul className="m-0 flex min-w-0 list-none flex-col gap-(--cue-space-1) p-0">{children}</ul>
    </section>
  );
}

/** Beside the list while nothing is open: one quiet line in the middle of the space, no card around it. */
export function NothingOpen({ title }: { title: string }) {
  return (
    <div
      data-slot="nothing-open"
      className="flex min-h-[40vh] items-center justify-center text-(length:--cue-text-ui) text-fg-subtle"
    >
      <p className="m-0">{title}</p>
    </div>
  );
}

/**
 * A list with nothing in it, as `ListDetail`'s `empty` shows it in the page (the owner, 2026-11-14: an empty list in a
 * column and an empty page beside it said nothing twice): what is missing, and the one way to add the first.
 */
export function ListEmpty({
  title,
  icon,
  action,
}: {
  title: ReactNode;
  icon?: ElementType | undefined;
  action?: ReactNode;
}) {
  return (
    <Panel data-slot="list-empty" className="py-(--cue-space-7)">
      <EmptyState title={title} {...(icon === undefined ? {} : { icon })} action={action} />
    </Panel>
  );
}

/** A status's tone, as a list row marks it: a dot of its colour before its word. */
export type MarkTone = 'ok' | 'warn' | 'danger' | 'info' | 'accent' | 'neutral' | 'busy';

const MARK_DOT: Readonly<Record<MarkTone, string>> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
  info: 'bg-info',
  accent: 'bg-accent',
  neutral: 'bg-fg-subtle',
  busy: 'bg-busy',
};

/**
 * A status in a list row (the owner, 2026-11-14: rows with a chip each were "extremely cramped and very unpleasant to
 * read"): a small dot of its tone and its word, quiet, never a box. The item's own header keeps the chip.
 */
export function StatusMark({ tone, children }: { tone: MarkTone; children: ReactNode }) {
  return (
    <span
      data-slot="status-mark"
      data-tone={tone}
      className="inline-flex shrink-0 items-center gap-(--cue-space-2) whitespace-nowrap text-(length:--cue-text-ui) text-fg-muted"
    >
      <span aria-hidden="true" className={`size-[0.4375rem] shrink-0 rounded-full ${MARK_DOT[tone]}`} />
      {children}
    </span>
  );
}

/**
 * A list row's words, in one shape on every list: its name and when, on the first line; what it is and how it stands,
 * quieter, on the second. Each line keeps to one line and cuts what is too long; nothing wraps under another.
 */
export function RowLines({
  title,
  when,
  meta,
  status,
  count,
  countLabel,
  muted = false,
}: {
  title: ReactNode;
  when?: ReactNode;
  meta?: ReactNode;
  status?: ReactNode;
  /** How many it holds (a thread's messages), after its name. */
  count?: number | undefined;
  /** What the count counts, said to a screen reader and on hover ("Messages in this thread"). */
  countLabel?: string | undefined;
  /** Its name in a quieter ink: an item whose own words are not known. */
  muted?: boolean;
}) {
  return (
    <span data-slot="row-lines" className="flex min-w-0 flex-col gap-(--cue-space-1) leading-snug">
      <span className="flex min-w-0 items-baseline gap-(--cue-space-2)">
        <span
          data-slot="row-title"
          // One line, however its words are drawn (a sender's words keep their own spaces): cut with an ellipsis.
          className={`min-w-0 flex-1 truncate text-(length:--cue-text-body) [&_*]:whitespace-nowrap ${muted ? 'text-fg-muted' : 'font-medium text-fg'}`}
        >
          {title}
        </span>
        {count === undefined ? null : (
          <span
            data-slot="row-count"
            title={countLabel}
            // A quiet pill, so a count beside the time never reads as part of a date ("5 Oct 25").
            className="shrink-0 self-center rounded-full bg-surface-3 px-(--cue-space-2) font-medium text-(length:--cue-text-label) text-fg-muted tabular-nums leading-snug"
          >
            {countLabel === undefined ? null : <span className="sr-only">{`${countLabel}: `}</span>}
            {count}
          </span>
        )}
        {when == null ? null : (
          <span data-slot="row-when" className="shrink-0 text-(length:--cue-text-ui) text-fg-subtle tabular-nums">
            {when}
          </span>
        )}
      </span>
      {meta == null && status == null ? null : (
        <span className="flex min-w-0 items-center gap-(--cue-space-2)">
          <span
            data-slot="row-meta"
            className="min-w-0 flex-1 truncate text-(length:--cue-text-ui) text-fg-muted [&_*]:whitespace-nowrap"
          >
            {meta}
          </span>
          {status}
        </span>
      )}
    </span>
  );
}

/** An item's state on its header's quiet line (L3): a dot of its tone and a word, never a chip. */
export interface DetailState {
  readonly tone: MarkTone;
  readonly words: string;
}

/**
 * An opened item's header (screens rework design 2026-11-16, L3; the owner, 2026-11-14: titles "pushed into" each other
 * and too large): its name, at most two lines, with its actions on the same row, the primary first and ⋯ for the rest;
 * under it one quiet line of what it is, its state as a dot and a word (`state`) and, at its far end, a link that leads
 * elsewhere (`aside`: Open in Active work). `up` is the way back to what holds it (a message's thread), above the name.
 * The screen's own title is at the list's top, so this is the page's second level. No chips, no heading that repeats a
 * tab's name: an item's own parts are `DetailTabs`, four at most.
 */
export function DetailHeader({
  title,
  titleId,
  mark,
  meta,
  facts,
  state,
  status,
  actions,
  aside,
  up,
  beside,
}: {
  title: ReactNode;
  /** The heading's id, for a page named by it (`aria-labelledby`). */
  titleId?: string | undefined;
  /** Before the name: a tile or an icon. */
  mark?: ReactNode;
  /** The quiet line's first part: what it is and where. */
  meta?: ReactNode;
  /** More facts on the quiet line, each after a dot: when, a version. */
  facts?: readonly ReactNode[] | undefined;
  /** How it stands, as a dot and a word at the quiet line's end. */
  state?: DetailState | undefined;
  /** How it stands, drawn by the screen, on the quiet line: prefer `state`. */
  status?: ReactNode;
  /** On the name's row: the primary action first, then ⋯ (a `RowMenu` with `always`). */
  actions?: ReactNode;
  /** At the quiet line's far end: a link that leads elsewhere. */
  aside?: ReactNode;
  /** The way back to what holds it, above the name. */
  up?: ReactNode;
  /** Right after the name, before the actions: a small icon that acts on the name itself (Rename). */
  beside?: ReactNode;
}) {
  const said = (part: ReactNode): boolean => part !== null && part !== undefined && part !== false && part !== '';
  // Each part keyed by what it is: the line's parts are fixed for the item, in their order.
  const parts: { readonly key: string; readonly node: ReactNode }[] = [
    { key: 'meta', node: meta },
    ...(facts ?? []).map((node, index) => ({ key: `fact-${index}`, node })),
    {
      key: 'state',
      node: state === undefined ? null : <StatusMark tone={state.tone}>{state.words}</StatusMark>,
    },
    { key: 'status', node: status },
  ].filter((part) => said(part.node));
  return (
    <header data-slot="detail-header" className="flex min-w-0 flex-col gap-(--cue-space-1)">
      {up == null ? null : <div data-slot="detail-up">{up}</div>}
      <div className="flex min-w-0 items-start gap-(--cue-space-3)">
        {mark == null ? null : <span className="flex shrink-0 items-center pt-(--cue-space-1)">{mark}</span>}
        <h2
          id={titleId}
          data-slot="detail-title"
          className={`m-0 line-clamp-2 min-w-0 break-words font-semibold text-(length:--cue-text-emphasis) text-fg leading-snug ${beside == null ? 'flex-1' : 'flex-initial'}`}
        >
          {title}
        </h2>
        {beside == null ? null : (
          <>
            <span data-slot="detail-beside" className="flex shrink-0 items-center">
              {beside}
            </span>
            <span aria-hidden="true" className="flex-1" />
          </>
        )}
        {actions == null ? null : (
          <span data-slot="detail-actions" className="flex shrink-0 items-center gap-(--cue-space-2)">
            {actions}
          </span>
        )}
      </div>
      {parts.length === 0 && aside == null ? null : (
        <div
          data-slot="detail-meta"
          className="flex min-w-0 items-center gap-(--cue-space-2) whitespace-nowrap text-(length:--cue-text-ui) text-fg-muted"
        >
          {parts.map((part, index) => (
            <span
              key={part.key}
              className={`flex items-center gap-(--cue-space-2) ${index === 0 ? 'min-w-0 shrink' : 'shrink-0'}`}
            >
              {index === 0 ? null : (
                <span aria-hidden="true" className="text-fg-subtle">
                  ·
                </span>
              )}
              <span className={index === 0 ? 'min-w-0 truncate' : 'flex items-center'}>{part.node}</span>
            </span>
          ))}
          {aside == null ? null : (
            <span data-slot="detail-aside" className="ml-auto flex shrink-0 items-center">
              {aside}
            </span>
          )}
        </div>
      )}
    </header>
  );
}

/** One of an item's own parts (L3): Overview, Runs, Versions. */
export interface DetailTab {
  readonly id: string;
  readonly name: string;
  /** A dot after the name, in a tone: something in the part to look at. */
  readonly dot?: MarkTone | undefined;
}

/** An item's parts: four at most (L3). */
export type DetailTabList =
  | readonly [DetailTab]
  | readonly [DetailTab, DetailTab]
  | readonly [DetailTab, DetailTab, DetailTab]
  | readonly [DetailTab, DetailTab, DetailTab, DetailTab];

/** The most tabs an item's header carries (L3). */
export const DETAIL_TABS_MOST = 4;

/**
 * An item's own parts under its header (L3): at most four, never a heading under them that repeats the chosen one's name.
 * A list of five or more is refused, so a fifth part has to find another home (a menu, a section).
 */
export function DetailTabs({
  label,
  tabs,
  current,
  onPick,
  end,
}: {
  label: string;
  tabs: DetailTabList;
  current: string;
  onPick: (id: string) => void;
  /** At the row's far end, outside the tab list: the chosen part's own menu (a workflow's Runs: Show). */
  end?: ReactNode;
}) {
  if (tabs.length > DETAIL_TABS_MOST) throw new Error(`An item's header carries at most ${DETAIL_TABS_MOST} tabs.`);
  const list = (
    <div
      role="tablist"
      aria-label={label}
      data-slot="detail-tabs"
      className={`flex min-w-0 items-center gap-(--cue-space-5) ${end == null ? 'border-border border-b' : 'flex-1'}`}
    >
      {tabs.map((tab) => {
        const chosen = tab.id === current;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={chosen}
            data-tab={tab.id}
            onClick={() => onPick(tab.id)}
            className={`-mb-px flex h-control-md cursor-pointer items-center gap-(--cue-space-2) border-0 border-b-2 bg-transparent px-0 text-(length:--cue-text-body) ${
              chosen ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg'
            }`}
          >
            {tab.name}
            {tab.dot === undefined ? null : (
              <span aria-hidden="true" className={`size-1.5 rounded-full ${MARK_DOT[tab.dot]}`} />
            )}
          </button>
        );
      })}
    </div>
  );
  if (end == null) return list;
  return (
    <div data-slot="detail-tabs-row" className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-b">
      {list}
      <span data-slot="detail-tabs-end" className="flex shrink-0 items-center">
        {end}
      </span>
    </div>
  );
}

/**
 * An item's page while it is still being read (owner, 2026-11-13: "skeletons everywhere things are being loaded"): its
 * title's place and a few rows in the shape of its parts, said as loading.
 */
export function DetailLoading({ label = COPY.loading }: { label?: string }) {
  return (
    <div data-slot="detail-loading" className="flex flex-col gap-(--cue-space-4)">
      <div aria-hidden="true" className="flex items-center gap-(--cue-space-3)">
        <Skeleton className="size-control-md shrink-0" />
        <Skeleton className="h-5 w-1/3" />
      </div>
      <Panel>
        <LoadingRows rows={4} label={label} />
      </Panel>
    </div>
  );
}
