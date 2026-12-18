/**
 * A part's own heading, as the sub-navigation boards draw it (2026-11-11): the part's name, then a quiet button that
 * says what its words mean, and the part's own actions at the far end. The screen's title stays the page's one `<h1>`;
 * a part's name is an `<h2>`, and the groups inside a part are `<h3>`s (`PartGroup`). No line explains a part beside
 * its name: that is its help's (screen text design 2026-11-13, T3).
 */
import { Button, Popover, Tooltip } from '@cueplusplus/ui';
import type { ReactNode } from 'react';
import { UntrustedText } from './UntrustedText.tsx';

export function PartHeading({
  title,
  id,
  help,
  actions,
}: {
  title: ReactNode;
  /** The heading's id, for the part's region to be named by it. */
  id?: string | undefined;
  /** What the part's words mean: a `PartHelp`. */
  help?: ReactNode;
  /** At the far end: Change folders…, Check this again. */
  actions?: ReactNode;
}) {
  return (
    <div
      data-slot="part-heading"
      className="flex min-h-control-md flex-wrap items-center gap-x-(--cue-space-3) gap-y-(--cue-space-1)"
    >
      <h2 id={id} className="font-semibold text-(length:--cue-text-emphasis) text-fg">
        {title}
      </h2>
      {help}
      {actions == null ? null : (
        <div className="ml-auto flex flex-wrap items-center gap-(--cue-space-2)">{actions}</div>
      )}
    </div>
  );
}

/**
 * What a part's words mean, behind a quiet button beside its name (the boards' "What the words mean"), in a popover:
 * never a card on the page. A long one scrolls inside the room the window leaves it.
 */
export function PartHelp({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger
        render={
          <Button size="sm" variant="ghost">
            {label}
          </Button>
        }
      />
      <Popover.Content align="start" className="max-h-(--available-height) overflow-y-auto">
        <Popover.Title>{title}</Popover.Title>
        {children}
      </Popover.Content>
    </Popover.Root>
  );
}

/** A group inside a part: its name above its rows, and the id a rail's link lands on. */
export function PartGroup({ id, title, children }: { id?: string | undefined; title: string; children: ReactNode }) {
  const headingId = id === undefined ? undefined : `${id}-heading`;
  return (
    <section
      id={id}
      aria-label={headingId === undefined ? title : undefined}
      aria-labelledby={headingId}
      className="flex scroll-mt-(--cue-space-3) flex-col gap-(--cue-space-2) outline-none"
    >
      <div className="flex flex-wrap items-baseline gap-x-(--cue-space-2) px-(--cue-space-1)">
        <h3 id={headingId} className="font-semibold text-fg">
          {title}
        </h3>
      </div>
      {children}
    </section>
  );
}

/**
 * A status — a chip, mostly — whose meaning is its hover (screen text design T2), as `TenantRow`'s chip has it: the
 * trigger takes focus, so a keyboard reaches the words too, and a screen reader hears them with the status.
 */
export function StatusTip({ say, children }: { say: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={<span />}
        tabIndex={0}
        data-slot="status-say"
        className="inline-flex rounded-full focus-visible:outline-solid focus-visible:outline-[length:var(--cue-style-focus-width,var(--cue-focus-ring))] focus-visible:outline-(--cue-focus) focus-visible:outline-offset-1"
      >
        {children}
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
