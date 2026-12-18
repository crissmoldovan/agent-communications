/**
 * A long screen's parts, one shown at a time (sub-navigation design, 2026-11-11; boards in
 * docs/prototypes/2026-11-11-sub-navigation). A rail of the parts sits on the page's own ground: the chosen part is
 * marked in the accent, so it never reads as a second main sidebar, whose mark stays grey. In the shell the rail is a
 * column of its own against the sidebar, the window's height, its width the person's to drag (the owner, 2026-11-13:
 * under the title it stopped short of the page's foot and stood in the page's margins); a screen drawn on its own keeps
 * it in the page, beside the part.
 * Each part may say how it stands (a word, a dot, a count); a long part lists its own sections under it while it is
 * open, and there is never a third level.
 *
 * The rail stays put (the owner, 2026-11-18: Settings' parts folded into a "Your agents ▾" menu as Sessions opened, "the
 * layout is not consistent"): it never folds into a menu, never goes and never moves, whatever the window's width and
 * whatever the part shown. A part that needs a list and its detail splits the content to its right (`useClaimRail`
 * leaves them their room). Where room is short the rail narrows to its least (`FRAME_MIN_PX.rail`), as the list and the
 * item beside it do; nothing folds, the main sidebar neither.
 *
 * `useScreenPart` keeps which part is shown: the one a link asked for, else the one the person left the screen on,
 * else the first. A list screen's filter rail (Messages, People) is the same rail with counts.
 */
import { PaneSeam, ScrollableTabsList, Sidebar, Skeleton, Tabs } from '@cueplusplus/ui';
import {
  type CSSProperties,
  type ElementType,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { COPY } from '../copy.ts';
import { guardLeave } from '../leave-guard.ts';
import { type Destination, takeDestination, useArrival } from '../navigation.tsx';
import { HeadTaken, useAsPart, useScreenHead } from '../screens/Screen.tsx';
import { readPaneWidth, remPx, writePaneWidth } from '../workflows/pane-widths.ts';
import { FRAME_MIN_PX, useClaimRail, useItemTabs, useRailSlot } from './Workspace.tsx';

export type PartTone = 'ok' | 'warn' | 'bad';

export type ScreenPart = {
  readonly id: string;
  readonly name: string;
  /** A short word saying how the part stands: On, Paused, 1 of 5. */
  readonly hint?: string | undefined;
  readonly hintTone?: PartTone | undefined;
  /** A dot before the name, for a part with a state (Doctor's products, the event service). */
  readonly dot?: PartTone | 'none' | undefined;
  /** A count, for a part or a filter holding things; `warn` tints it. */
  readonly count?: number | undefined;
  readonly countTone?: 'warn' | undefined;
  /** A long part's own sections, listed under it while it is open: each is the `id` of an element inside the part. */
  readonly kids?: readonly { readonly id: string; readonly name: string }[] | undefined;
  /** Before the name: a small mark of what it is (an account's channel). Hidden from a screen reader: the name says it. */
  readonly icon?: ElementType<{ className?: string }> | undefined;
  /**
   * How it stands, as a small dot at its right end (the owner, 2026-11-14: a dot before one item's name and a word after
   * another's read as badly organised): the words are said with its name to a screen reader, and shown on hover.
   */
  readonly state?: { readonly tone: PartTone; readonly words: string } | undefined;
  /** Its whole name, shown on hover, where the rail may cut it. */
  readonly tip?: string | undefined;
  /** Does something rather than show a part (Add an account…): never marked as shown, and last in its group. */
  readonly action?: boolean | undefined;
};

export type ScreenPartGroup = {
  /** A group's caption (Automations, Advanced); a group without one is set apart by a line. */
  readonly caption?: string | undefined;
  readonly parts: readonly ScreenPart[];
  /** More of its parts are still being read: placeholder rows show where they will go, before its actions. */
  readonly loading?: boolean | undefined;
};

/** The rail's chosen part in the accent, whatever the theme draws the main sidebar's with. */
const ACCENT_MARK = {
  '--cue-style-nav-active-ground': 'var(--cue-accent-soft)',
  '--cue-style-selected-ink': 'var(--cue-accent)',
  '--cue-style-selected-weight': '500',
} as CSSProperties;

/** The rail's column, in rems: where it starts, and the least and most a drag leaves it (its least, `FRAME_MIN_PX.rail`). */
const RAIL_REM = { start: 13.25, min: 11.25, max: 22 } as const;

/**
 * The rail column's width: as the person left it, narrowed where the work area (`@container/screen`) has less room, so a
 * list and its detail keep their least beside it, never under the rail's own least.
 */
function railWidth(kept: string): string {
  const after = FRAME_MIN_PX.seam + FRAME_MIN_PX.list + FRAME_MIN_PX.seam + FRAME_MIN_PX.detail;
  return `clamp(${FRAME_MIN_PX.rail}px, ${kept}, calc(100cqw - ${after}px))`;
}

export const SCREEN_PARTS_COPY = {
  resize: (label: string) => `Resize ${label}`,
} as const;

const HINT_TONE: Record<PartTone, string> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-danger' };
const DOT_TONE: Record<PartTone | 'none', string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  bad: 'bg-danger',
  none: 'bg-fg-subtle',
};

function dotIcon(tone: PartTone | 'none') {
  return function PartDot({ className }: { className?: string }) {
    return (
      <span aria-hidden="true" className={`${className ?? ''} flex items-center justify-center`}>
        <span className={`size-[0.4375rem] rounded-full ${DOT_TONE[tone]}`} />
      </span>
    );
  };
}
const DOTS = { ok: dotIcon('ok'), warn: dotIcon('warn'), bad: dotIcon('bad'), none: dotIcon('none') };

/** A part's state, as a small dot at the item's end: its words for a screen reader, beside its name. */
function StateDot({ state }: { state: NonNullable<ScreenPart['state']> }) {
  return (
    <span data-slot="part-state" data-tone={state.tone} className="flex items-center">
      <span aria-hidden="true" className={`size-[0.4375rem] rounded-full ${DOT_TONE[state.tone]}`} />
      <span className="sr-only">{state.words}</span>
    </span>
  );
}

/**
 * What an item says after its name: a count, its state's dot, or a word. A rail of `quiet` counts draws each as a muted
 * number, with no ground, so a count and a dot read as one style down the rail.
 */
function PartBadge({ part, quiet = false }: { part: ScreenPart; quiet?: boolean }) {
  if (part.count !== undefined) {
    if (quiet) {
      return (
        <span
          data-slot="part-count"
          className={`text-(length:--cue-text-label) tabular-nums ${part.countTone === 'warn' ? 'font-semibold text-warn' : 'text-fg-subtle'}`}
        >
          {part.count}
        </span>
      );
    }
    return (
      <span
        className={`inline-flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-full px-(--cue-space-1) font-semibold text-(length:--cue-text-label) ${part.countTone === 'warn' ? 'bg-warn/15 text-warn' : 'bg-surface-2 text-fg-muted'}`}
      >
        {part.count}
      </span>
    );
  }
  if (part.state !== undefined) return <StateDot state={part.state} />;
  if (part.hint === undefined || part.hint === '') return null;
  return (
    <span
      className={`whitespace-nowrap font-medium text-(length:--cue-text-label) ${part.hintTone === undefined ? 'text-fg-subtle' : HINT_TONE[part.hintTone]}`}
    >
      {part.hint}
    </span>
  );
}

/** What an item shows on hover: its whole name where the rail may cut it, and what its state's dot means. */
function tipOf(part: ScreenPart): string | undefined {
  const words = [part.tip, part.state?.words].filter((each): each is string => each !== undefined && each !== '');
  return words.length === 0 ? undefined : words.join(' · ');
}

/** Scrolls a long part to one of its own sections, and moves focus there for a keyboard or a screen reader. */
function goToKid(id: string): void {
  const element = document.getElementById(id);
  if (element === null) return;
  element.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  element.focus({ preventScroll: true });
}

function flatten(groups: readonly ScreenPartGroup[]): ScreenPart[] {
  return groups.flatMap((group) => group.parts);
}

/**
 * Where a rail's parts will go while the read that brings them is still out (the owner, 2026-11-13: "the left-side menu
 * inside the messages doesn't have a skeleton while loading"): rows in the shape of the rail's, said as loading.
 */
function RailLoading({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-label={COPY.loading} data-slot="rail-loading" className="flex flex-col gap-(--cue-space-1)">
      {['w-3/5', 'w-2/5', 'w-1/2'].slice(0, rows).map((width) => (
        <div key={width} className="flex h-control-md items-center gap-(--cue-space-3) px-(--cue-space-3)">
          <Skeleton className={`h-3.5 ${width}`} />
          <Skeleton className="ml-auto h-3.5 w-5" />
        </div>
      ))}
    </div>
  );
}

/**
 * The rail beside the shown part. `label` names it for a screen reader ("Settings' parts"); `foot` is a quiet line
 * under it (Doctor's "Checked today at 09:10"). `loading` draws placeholder rows after the parts already known, while
 * the rest are still being read. The part's own content is `children`.
 */
export function ScreenParts({
  label,
  groups,
  current,
  onPick,
  foot,
  loading = false,
  quietCounts = false,
  titled = false,
  subtitle,
  children,
}: {
  label: string;
  groups: readonly ScreenPartGroup[];
  current: string;
  onPick: (id: string) => void;
  foot?: ReactNode;
  /** More parts are still being read: placeholder rows show where they will go. */
  loading?: boolean;
  /** Counts as muted numbers, beside states drawn as dots: one quiet style for every item's badge. */
  quietCounts?: boolean;
  /**
   * The rail carries the screen's title at its top, with its ⓘ, while it is a column (the boards `settings.html`,
   * `workspace-settings.html`): the page then shows only the part's own title, never the screen's above it.
   */
  titled?: boolean;
  /** A quiet word under the rail's title: "Settings", under a workspace's name. */
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  const slot = useRailSlot();
  // A screen drawn as a part of another (`AsPart`: Doctor as Settings' Health): its parts are tabs at its top.
  const asPart = useAsPart();
  const tabs = useItemTabs();
  const [width, setWidth] = useState(() => readPaneWidth('parts'));
  const column = slot !== undefined;
  const railColumn = column && slot !== null && !tabs && !asPart;
  // The shell keeps room for the rail: it folds its own sidebar to icons first where the window is narrow.
  useClaimRail(railColumn);
  // The screen's title at the rail's top, while the rail is a column beside the part (not tabs).
  const screenHead = useScreenHead();
  const titling = titled && railColumn && screenHead !== null;
  useLayoutEffect(() => (titling ? screenHead?.claim() : undefined), [titling, screenHead?.claim]);
  const railHead =
    titling && screenHead !== null ? (
      <div
        data-slot="rail-head"
        className="flex min-w-0 flex-col gap-(--cue-space-1) px-(--cue-space-3) pt-(--cue-space-1) pb-(--cue-space-3)"
      >
        <div className="flex min-h-control-sm min-w-0 items-center gap-(--cue-space-2)">
          <h1 className="m-0 min-w-0 truncate font-semibold text-(length:--cue-text-emphasis) text-fg">
            {screenHead.head.title}
          </h1>
          {screenHead.head.help}
        </div>
        {subtitle == null ? null : (
          <p data-slot="rail-subtitle" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
            {subtitle}
          </p>
        )}
      </div>
    ) : null;
  const rail = (
    <Sidebar.Root
      aria-label={label}
      width="100%"
      style={ACCENT_MARK}
      className={column ? 'border-r-0 bg-transparent' : 'sticky top-(--cue-space-3) h-auto border-r-0 bg-transparent'}
    >
      {railHead}
      {groups.map((group, index) => (
        <Sidebar.Section
          key={group.caption ?? `group-${index}`}
          label={group.caption}
          {...(column ? {} : { className: 'px-0 pr-(--cue-space-3)' })}
        >
          {group.caption === undefined && index > 0 ? (
            <div aria-hidden="true" className="mx-(--cue-space-3) mb-(--cue-space-1) h-px bg-border" />
          ) : null}
          {[
            ...group.parts.filter((part) => part.action !== true),
            ...(group.loading === true ? [null] : []),
            ...group.parts.filter((part) => part.action === true),
          ].map((part) => {
            if (part === null) return <RailLoading key="loading" rows={2} />;
            const active = part.action !== true && part.id === current;
            const icon = part.icon ?? (part.dot === undefined ? undefined : DOTS[part.dot]);
            return (
              <div key={part.id} className="flex flex-col">
                <Sidebar.Item
                  data-part={part.id}
                  active={active}
                  {...(icon === undefined ? {} : { icon })}
                  title={tipOf(part)}
                  badge={<PartBadge part={part} quiet={quietCounts} />}
                  onClick={() => onPick(part.id)}
                >
                  {part.name}
                </Sidebar.Item>
                {active && part.kids !== undefined && part.kids.length > 0 ? (
                  <div className="mt-(--cue-space-1) mb-(--cue-space-1) ml-(--cue-space-5) flex flex-col border-border border-l pl-(--cue-space-2)">
                    {part.kids.map((kid) => (
                      <button
                        key={kid.id}
                        type="button"
                        data-part-kid={kid.id}
                        onClick={() => goToKid(kid.id)}
                        className="flex h-control-sm cursor-pointer items-center rounded-control border-0 bg-transparent px-(--cue-space-2) text-left text-(length:--cue-text-label) text-fg-subtle hover:bg-surface-2 hover:text-fg"
                      >
                        {kid.name}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </Sidebar.Section>
      ))}
      {loading ? (
        <Sidebar.Section>
          <RailLoading />
        </Sidebar.Section>
      ) : null}
      {foot === undefined ? null : (
        <p className="px-(--cue-space-3) pr-(--cue-space-5) text-(length:--cue-text-label) text-fg-subtle">{foot}</p>
      )}
    </Sidebar.Root>
  );
  const shown = (
    <div data-part-shown={current} className="flex min-w-0 flex-1 flex-col gap-(--cue-space-4)">
      {children}
    </div>
  );

  if (!column) {
    // A screen drawn on its own: the rail stands in the page, beside the part, whatever the page's width.
    return (
      <div data-screen-parts="" className="flex w-full min-w-0 items-start gap-(--cue-space-7)">
        <div data-screen-parts-rail="" className="w-[13.25rem] shrink-0 self-stretch border-border border-r">
          {rail}
        </div>
        {shown}
      </div>
    );
  }

  // An opened item's own parts, with no room for a column of them (`useItemTabs`), or a part's own parts (`AsPart`):
  // tabs at its top.
  if ((column && tabs) || asPart) {
    return (
      <div data-screen-parts="" data-parts-tabs="" className="flex w-full min-w-0 flex-col gap-(--cue-space-4)">
        <Tabs.Root swipe value={current} onValueChange={(value) => onPick(String(value))}>
          <ScrollableTabsList aria-label={label} activeValue={current}>
            {flatten(groups)
              .filter((part) => part.action !== true)
              .map((part) => (
                <Tabs.Tab key={part.id} value={part.id} data-part={part.id}>
                  <span className="flex items-center gap-(--cue-space-2)">
                    {part.name}
                    <PartBadge part={part} />
                  </span>
                </Tabs.Tab>
              ))}
            <Tabs.Indicator />
          </ScrollableTabsList>
        </Tabs.Root>
        {foot === undefined ? null : <p className="text-(length:--cue-text-label) text-fg-subtle">{foot}</p>}
        {shown}
      </div>
    );
  }

  // In the shell: the rail's column against the sidebar, as wide as it was left, with the seam that resizes it as its
  // edge, whatever the work area's width and whatever the part shown.
  const rem = remPx();
  const keep = (next: number) => {
    setWidth(next);
    writePaneWidth('parts', next);
  };
  return (
    <>
      {slot === null
        ? null
        : createPortal(
            <div data-screen-parts-rail="" className="flex min-h-0">
              <div
                className="flex min-h-0 flex-col"
                style={{ width: railWidth(width === null ? `${RAIL_REM.start}rem` : `${width}px`) }}
              >
                {rail}
              </div>
              <PaneSeam
                label={SCREEN_PARTS_COPY.resize(label)}
                min={RAIL_REM.min * rem}
                max={RAIL_REM.max * rem}
                value={width ?? RAIL_REM.start * rem}
                onValueChange={keep}
              />
            </div>,
            slot,
          )}
      <div data-screen-parts="" className="flex w-full min-w-0 flex-col gap-(--cue-space-4)">
        <HeadTaken taken={titling}>{shown}</HeadTaken>
      </div>
    </>
  );
}

const REMEMBERED_KEY = 'agent-comms.parts.v1';

function remembered(key: string): string | null {
  try {
    const all = JSON.parse(localStorage.getItem(REMEMBERED_KEY) ?? '{}') as Record<string, unknown>;
    const value = all[key];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function remember(key: string, part: string): void {
  try {
    const all = JSON.parse(localStorage.getItem(REMEMBERED_KEY) ?? '{}') as Record<string, unknown>;
    localStorage.setItem(REMEMBERED_KEY, JSON.stringify({ ...all, [key]: part }));
  } catch {
    // Remembering is a convenience: without storage the screen opens on its first part.
  }
}

function partOf(destination: Destination): string | undefined {
  const asked = destination as { readonly part?: string | undefined; readonly section?: string | undefined };
  return asked.part ?? asked.section;
}

/**
 * Which part a screen shows, and a way to pick another. `key` is what the last part is remembered under (`settings`,
 * `account`, `workflow`); `parts` the ids the screen shows now, so a part that is gone (Workspace's Set up, once
 * nothing is left) falls back to `fallback`. With `screen`, a link that asks for a part opens it, whether the screen
 * was closed (read as it mounts) or open (`useArrival`); `match` limits that to the destinations meant for this
 * screen's parts, as a workflow's page takes only its own.
 */
export function useScreenPart<S extends Destination['screen']>({
  key,
  parts,
  fallback,
  screen,
  match,
  initial,
  guarded = true,
}: {
  key: string;
  parts: readonly string[];
  fallback: string;
  /**
   * Whether another part is a way out (`guardLeave`): it is, unless the parts share one draft, as an account page's tabs
   * do (each stays mounted, and the page's banner holds what they changed).
   */
  guarded?: boolean | undefined;
  /** A part the screen was opened at by a reader of its own: a destination naming an account and its part. */
  initial?: string | undefined;
  screen?: S | undefined;
  match?: ((destination: Extract<Destination, { screen: S }>) => boolean) | undefined;
}): { part: string; pick: (part: string) => void } {
  const [chosen, setChosen] = useState<string>(() => {
    if (initial !== undefined) return initial;
    if (screen !== undefined) {
      const asked = takeDestination(
        screen,
        (destination) => partOf(destination) !== undefined && (match?.(destination) ?? true),
      );
      const part = asked === null ? undefined : partOf(asked);
      if (part !== undefined) return part;
    }
    return remembered(key) ?? fallback;
  });
  const shown = useRef(chosen);
  shown.current = chosen;
  // Another part is a way out of this one: a part holding changes not applied asks first (`guardLeave`).
  const pick = useCallback(
    (part: string) => {
      const go = () => {
        setChosen(part);
        remember(key, part);
      };
      if (part === shown.current || !guarded) go();
      else guardLeave(go);
    },
    [key, guarded],
  );
  useArrival(
    screen ?? ('settings' as S),
    (destination) => {
      const part = partOf(destination);
      if (part !== undefined) setChosen(part);
    },
    (destination) => screen !== undefined && partOf(destination) !== undefined && (match?.(destination) ?? true),
  );
  return { part: parts.includes(chosen) ? chosen : fallback, pick };
}
