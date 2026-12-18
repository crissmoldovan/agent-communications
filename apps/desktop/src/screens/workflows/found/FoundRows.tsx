/**
 * Found by Discover, in Workflows' list (kept findings design 2026-11-23 §11; board `workflows-kept-findings.html`
 * `list`, `refound`): its own group under the workflows, its heading with how many; a row each — its title alone on the
 * first line, "Mail · 7 times · last 3 days ago" on the second, and its mark where a workflow's status sits: Found, a quiet
 * grey pill; Found again, a slightly stronger grey; New, in the accent. No dots, so a mark is never read as a workflow's
 * state. The title is someone else's words, shown as text and never as markup.
 */
import { ListItem, RowLines } from '../../../components/ListItems.tsx';
import { SenderWords } from '../../../components/OutsideText.tsx';
import type { KeptMarkV1 } from '../../../ipc.ts';
import { FOUND_COPY, markWords } from './copy.ts';
import type { KeptRef, KeptRow } from './use-kept-findings.ts';

const MARK_LOOK: Readonly<Record<'found' | 'again' | 'new', string>> = {
  found: 'bg-surface-2 text-fg-subtle ring-1 ring-border ring-inset',
  again: 'bg-surface-3 text-fg',
  new: 'bg-(--cue-accent-soft) font-medium text-accent',
};

/** A row's mark: a pill with its word, never a dot. */
export function FoundMark({ mark }: { mark: KeptMarkV1 }) {
  const which = mark ?? 'found';
  return (
    <span
      data-slot="found-mark"
      data-mark={which}
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-(--cue-space-2) text-(length:--cue-text-label) leading-snug ${MARK_LOOK[which]}`}
    >
      {markWords(mark)}
    </span>
  );
}

/** The group: its heading and count, a line above it when workflows stand over it, and its rows in the order given. */
export function FoundRows({
  rows,
  current,
  onOpen,
  apart,
  now,
}: {
  rows: readonly KeptRow[];
  /** The one open beside the list. */
  current: KeptRef | null;
  onOpen: (ref: KeptRef) => void;
  /** Workflows stand above it: a line sets it apart. */
  apart: boolean;
  now?: number | undefined;
}) {
  if (rows.length === 0) return null;
  return (
    <section
      aria-label={FOUND_COPY.group}
      data-slot="found-group"
      className={`flex min-w-0 flex-col gap-(--cue-space-1) ${apart ? 'mt-(--cue-space-2) border-border border-t' : ''}`}
    >
      <h2
        data-slot="found-group-head"
        className="m-0 flex min-w-0 items-center gap-(--cue-space-2) px-(--cue-space-3) pt-(--cue-space-3) pb-(--cue-space-1) font-medium text-(length:--cue-text-label) text-fg-subtle"
      >
        <span>{FOUND_COPY.group}</span>
        <span data-slot="found-group-count" className="font-normal tabular-nums">
          {rows.length}
        </span>
      </h2>
      <ul className="m-0 flex min-w-0 list-none flex-col gap-(--cue-space-1) p-0">
        {rows.map((row) => (
          <ListItem
            key={`${row.workspace}/${row.id}`}
            current={current !== null && current.workspace === row.workspace && current.id === row.id}
            onOpen={() => onOpen({ workspace: row.workspace, id: row.id })}
            data-finding={row.id}
          >
            <RowLines
              title={<SenderWords text={row.title} />}
              meta={<span data-slot="found-facts">{FOUND_COPY.facts(row, now)}</span>}
              status={<FoundMark mark={row.mark} />}
            />
          </ListItem>
        ))}
      </ul>
    </section>
  );
}
