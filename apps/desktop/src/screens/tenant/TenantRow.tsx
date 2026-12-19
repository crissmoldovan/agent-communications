/**
 * One row of a workspace's lists: a tile, who or what it is, a chip saying how it stands, and what to do next at its
 * end. What the chip means is its hover, and a screen reader hears it with the chip (screen text design 2026-11-13, T1
 * and T2: the line under each row's name made every screen too long); a row with no chip keeps those words in a line.
 */
import { Chip, Row, Tooltip } from '@cueplusplus/ui';
import type { ReactNode } from 'react';
import { UntrustedText } from '../../components/UntrustedText.tsx';

export type RowTone = 'ok' | 'warn' | 'danger' | 'neutral' | 'accent';

/** The heading of the accounts in no workspace, last in a list grouped by workspace. */
export const IN_NO_WORKSPACE = 'In no workspace';

export function TenantTile({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-control-md shrink-0 items-center justify-center rounded-control bg-surface-2 font-semibold text-(length:--cue-text-label) text-fg-muted"
    >
      {children}
    </span>
  );
}

/**
 * A state's chip, its meaning (`say`) its hover, reachable by keyboard, and heard with it by a screen reader (screen text
 * design T1 and T2).
 */
export function SayChip({ chip, say }: { chip: { words: string; tone: RowTone }; say?: string | undefined }) {
  if (say === undefined) {
    return (
      <Chip tone={chip.tone} variant="tinted">
        {chip.words}
      </Chip>
    );
  }
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={<span />}
        tabIndex={0}
        data-slot="row-say"
        className="inline-flex rounded-full focus-visible:outline-solid focus-visible:outline-[length:var(--cue-style-focus-width,var(--cue-focus-ring))] focus-visible:outline-(--cue-focus) focus-visible:outline-offset-1"
      >
        <Chip tone={chip.tone} variant="tinted">
          {chip.words}
        </Chip>
        <span className="sr-only">
          {'. '}
          <UntrustedText text={say} />
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content className="max-w-(--cue-measure-narrow)">
        <UntrustedText text={say} />
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

export function TenantRow({
  tile,
  name,
  sub,
  chip,
  say,
  actions,
  rowKey,
  extra,
  below,
}: {
  tile?: ReactNode;
  /** Left out for a row that is only a state: its chip and its line say it, as the profile's "How it stands" does. */
  name?: ReactNode;
  sub?: string | undefined;
  chip?: { words: string; tone: RowTone } | undefined;
  say?: string | undefined;
  actions?: ReactNode;
  /** What the row is, for anything that reads the page. */
  rowKey?: string | undefined;
  /** Beside the chip: where an AI account is available, or that it needs setting up first. */
  extra?: ReactNode;
  /** Under the row, across its width: a form, or what to do at a terminal. */
  below?: ReactNode;
}) {
  // Sized by the row's own room (`@container`), never the window's (owner feedback 2026-11-11: a button pushed onto a line
  // of its own). With room for every column, the columns line up from row to row. With less, the chip, the extra and
  // the actions keep their places on the first line at their own widths, and the line saying what it means moves under
  // the name, lined up with it.
  return (
    <Row
      data-tenant-row={rowKey}
      className="@container group flex-wrap items-center gap-x-(--cue-space-3) gap-y-(--cue-space-1)"
    >
      {tile}
      {name === undefined ? null : (
        <span
          className={`flex min-w-0 grow basis-40 flex-col ${extra === undefined ? '@min-[57rem]:basis-52' : '@min-[57rem]:basis-44'}`}
        >
          <span className="min-w-0 truncate font-medium text-fg">{name}</span>
          {sub === undefined ? null : (
            <span className="min-w-0 truncate text-(length:--cue-text-label) text-fg-muted">
              <UntrustedText text={sub} />
            </span>
          )}
        </span>
      )}
      <span className={`flex shrink-0 items-center ${extra === undefined ? '@min-[57rem]:w-44' : '@min-[57rem]:w-36'}`}>
        {chip === undefined ? null : <SayChip chip={chip} say={say} />}
      </span>
      {extra === undefined ? null : <span className="flex shrink-0 items-center @min-[57rem]:w-36">{extra}</span>}
      <span
        className={`order-last min-w-0 basis-full text-fg-muted @max-[57rem]:empty:hidden @min-[57rem]:order-none @min-[57rem]:grow-[3] @min-[57rem]:pl-0 ${tile === undefined ? '' : 'pl-[calc(var(--cue-control-md)_+_var(--cue-space-3))]'} ${extra === undefined ? '@min-[57rem]:basis-64' : '@min-[57rem]:basis-48'}`}
      >
        {say === undefined || chip !== undefined ? null : <UntrustedText text={say} />}
      </span>
      {actions == null ? null : (
        <span
          className={`ml-auto flex shrink-0 items-center justify-end gap-(--cue-space-1) ${extra === undefined ? '@min-[57rem]:min-w-44' : '@min-[57rem]:min-w-32'}`}
        >
          {actions}
        </span>
      )}
      {below == null ? null : <div className="order-last w-full empty:hidden">{below}</div>}
    </Row>
  );
}

/** A heading for a group of rows, with an optional quiet note beside it. */
export function TenantGroup({
  title,
  note,
  mark,
  action,
  children,
}: {
  title: ReactNode;
  note?: string | undefined;
  mark?: ReactNode;
  /** At the heading's far end: Enable another…. */
  action?: ReactNode;
  children: ReactNode;
}) {
  const label = typeof title === 'string' ? title : undefined;
  return (
    <section aria-label={label} className="flex flex-col gap-(--cue-space-2)">
      <div className="flex flex-wrap items-center gap-x-(--cue-space-2) px-(--cue-space-1)">
        {mark}
        <h2 className="font-semibold text-(length:--cue-text-ui) text-fg">{title}</h2>
        {note === undefined ? null : (
          <span className="text-(length:--cue-text-label) text-fg-muted">
            <UntrustedText text={note} />
          </span>
        )}
        {action === undefined ? null : <span className="ml-auto">{action}</span>}
      </div>
      {children}
    </section>
  );
}
