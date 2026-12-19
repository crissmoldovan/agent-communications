import { Panel, Row, Skeleton } from '@cueplusplus/ui';
import { COPY } from '../copy.ts';

/**
 * Where rows will go while the read that brings them is still out (owner feedback 2026-11-08, "no loading states"): a
 * few placeholder rows in the shape of a list's rows, said as loading to a screen reader. A list's empty state waits for
 * the read to answer, so "nothing here" is never said of a list that is only still coming.
 */
export function LoadingRows({ rows = 3, label = COPY.loading }: { rows?: number; label?: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      data-slot="loading-rows"
      className="flex flex-col gap-(--cue-space-3) p-(--cue-space-4)"
    >
      {Array.from({ length: rows }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, all alike, that never move.
        <div key={index} className="flex items-center gap-(--cue-space-3)">
          <Skeleton className="size-control-md shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A value or a line that is still being read, where it will show: a placeholder the width of a few words. */
export function LoadingLine({ label = COPY.loading, wide = false }: { label?: string; wide?: boolean }) {
  return (
    <span role="status" aria-label={label} data-slot="loading-line" className="inline-flex items-center">
      <Skeleton className={`inline-block h-4 ${wide ? 'w-48' : 'w-10'}`} />
    </span>
  );
}

/*
 * The placeholders below are held back a moment, then fade in (the owner's ui-ux guidance, 2026-11-13: no flicker for a
 * read that answers at once). They take their room from the first frame, so nothing below them moves when the content
 * comes; only a read that takes longer than a blink shows them. Each is one `role="status"`, said once to a screen
 * reader, its shapes hidden from it.
 */
const HELD_BACK = 'transition-opacity duration-200 delay-150 starting:opacity-0';

/** A line of text's own height, with a bar in it: a line of placeholder takes the room the line it stands for will. */
function Bar({ width, size = 'text' }: { width: string; size?: 'text' | 'small' }) {
  return (
    <span className={`flex h-lh min-w-0 items-center ${size === 'small' ? 'text-(length:--cue-text-label)' : ''}`}>
      <Skeleton className={`${size === 'small' ? 'h-2.5' : 'h-3'} ${width}`} />
    </span>
  );
}

/** The widths a run of lines takes in turn, so a block reads as text and not as a grid. */
const LINE_WIDTHS = ['w-3/5', 'w-4/5', 'w-2/5', 'w-2/3'] as const;
const NAME_WIDTHS = ['w-28', 'w-36', 'w-24', 'w-32'] as const;

const widthAt = (widths: readonly string[], index: number): string => widths[index % widths.length] ?? 'w-1/2';

function Lines({ lines }: { lines: number }) {
  return (
    <div className="flex flex-col">
      {Array.from({ length: lines }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, all alike, that never move.
        <Bar key={index} width={widthAt(LINE_WIDTHS, index)} />
      ))}
    </div>
  );
}

/**
 * A panel's body, a part or a page that is still being read, where it will show: a few lines in the shape of text,
 * each a line of text's height. `framed` draws them in a panel of their own, for a card or a panel that is not there yet.
 */
export function LoadingBlock({
  lines = 3,
  label = COPY.loading,
  framed = false,
}: {
  lines?: number;
  label?: string;
  framed?: boolean;
}) {
  const block = (
    <div role="status" aria-label={label} data-slot="loading-block" className={HELD_BACK}>
      <Lines lines={lines} />
    </div>
  );
  return framed ? <Panel className="p-(--cue-space-5)">{block}</Panel> : block;
}

/** What a panel's row ends with: its value, a button, a switch, or nothing. */
export type LoadingRowEnd = 'value' | 'button' | 'switch' | 'none';

function RowEnd({ end }: { end: LoadingRowEnd }) {
  if (end === 'none') return null;
  if (end === 'switch') return <Skeleton className="ml-auto h-5 w-9 shrink-0 rounded-full" />;
  if (end === 'button') return <Skeleton className="ml-auto h-control-sm w-20 shrink-0" />;
  return (
    <span className="ml-auto flex h-lh items-center">
      <Skeleton className="h-3 w-24" />
    </span>
  );
}

/**
 * A panel's own rows still being read — facts, settings, checks, lanes — as cue-ui's rows, so the rows that come take the
 * same room: a name at the start, a line under it when the rows have one (`detail`), and what the row ends with.
 * `padded={false}` draws them without a row's own padding and rules, for a panel that pads what it holds itself.
 */
export function LoadingPanelRows({
  rows = 3,
  label = COPY.loading,
  detail = false,
  end = 'value',
  padded = true,
}: {
  rows?: number;
  label?: string;
  detail?: boolean;
  end?: LoadingRowEnd;
  padded?: boolean;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      data-slot="loading-panel-rows"
      className={padded ? HELD_BACK : `flex flex-col gap-(--cue-space-3) ${HELD_BACK}`}
    >
      {Array.from({ length: rows }, (_, index) => {
        const shape = (
          <>
            <span className="flex min-w-0 flex-1 flex-col">
              <Bar width={widthAt(NAME_WIDTHS, index)} />
              {detail ? <Bar width={widthAt(LINE_WIDTHS, index + 1)} size="small" /> : null}
            </span>
            <RowEnd end={end} />
          </>
        );
        return padded ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, all alike, that never move.
          <Row key={index} className={detail ? 'items-start' : undefined}>
            {shape}
          </Row>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, all alike, that never move.
          <div key={index} className={`flex w-full gap-(--cue-space-3) ${detail ? 'items-start' : 'items-center'}`}>
            {shape}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Cards still being read, where they will show (the queue's items, the messages nobody took, approvals): each a panel in
 * a card's shape — a line of where and when, who it is from and the start of the text, and its actions.
 */
export function LoadingCards({ cards = 2, label = COPY.loading }: { cards?: number; label?: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      data-slot="loading-cards"
      className={`flex flex-col gap-(--cue-space-3) ${HELD_BACK}`}
    >
      {Array.from({ length: cards }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, all alike, that never move.
        <Panel key={index} className="flex flex-col gap-(--cue-space-3) p-(--cue-space-4)">
          <span className="flex items-center gap-(--cue-space-3)">
            <Bar width="w-36" size="small" />
            <span className="ml-auto">
              <Bar width="w-12" size="small" />
            </span>
          </span>
          <span className="flex flex-col gap-(--cue-space-1)">
            <Bar width={widthAt(NAME_WIDTHS, index)} />
            <Bar width={widthAt(LINE_WIDTHS, index + 1)} />
          </span>
          <span className="flex items-center gap-(--cue-space-2)">
            <Bar width="w-24" size="small" />
            <Skeleton className="ml-auto h-control-sm w-20" />
            <Skeleton className="h-control-sm w-16" />
          </span>
        </Panel>
      ))}
    </div>
  );
}

/**
 * A page of sections still being read, where they will show (Updates, a part of a screen): each a heading over a panel
 * of a few lines, the shape a section header and its panel take.
 */
export function LoadingSections({
  sections = 3,
  lines = 3,
  label = COPY.loading,
}: {
  sections?: number;
  lines?: number;
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      data-slot="loading-sections"
      className={`flex flex-col gap-(--cue-space-6) ${HELD_BACK}`}
    >
      {Array.from({ length: sections }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, all alike, that never move.
        <div key={index} className="flex flex-col gap-(--cue-space-2)">
          <Bar width={widthAt(NAME_WIDTHS, index)} size="small" />
          <Panel className="p-(--cue-space-5)">
            <Lines lines={lines} />
          </Panel>
        </div>
      ))}
    </div>
  );
}

/**
 * The window while the app reads which agent-communications this Mac has, before any screen can draw (the owner,
 * 2026-11-13: skeletons everywhere things load): the shell's shape — the sidebar's rows on its ground, and a page's
 * title over its sections — said once as loading, so the first frame is the app's outline rather than a spinner.
 */
export function LoadingApp({ label = COPY.loading }: { label?: string }) {
  return (
    <div role="status" aria-label={label} data-slot="loading-app" className="flex h-dvh min-h-0 w-full bg-bg">
      <div aria-hidden="true" className="flex w-56 shrink-0 flex-col gap-(--cue-space-2) bg-sunken p-(--cue-space-3)">
        {['w-3/4', 'w-1/2', 'w-2/3', 'w-3/5', 'w-1/2', 'w-2/3', 'w-2/5'].map((width, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, all alike, that never move.
          <div key={index} className="flex h-control-md items-center gap-(--cue-space-3) px-(--cue-space-2)">
            <Skeleton className="size-4 shrink-0" />
            <Skeleton className={`h-3.5 ${width}`} />
          </div>
        ))}
      </div>
      <div aria-hidden="true" className="flex min-w-0 flex-1 flex-col gap-(--cue-space-5) p-(--cue-space-6)">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-24 w-full max-w-3xl" />
        <Skeleton className="h-24 w-full max-w-3xl" />
      </div>
    </div>
  );
}
