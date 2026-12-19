/**
 * The card Describe it's start page shows under the text box when a kept finding is close to the person's words (kept
 * findings design 2026-11-23 §10; board `workflows-kept-findings.html` `describe-suggest`): "Discover found this" with
 * its ⓘ, the finding's title, its facts — where, how often, when last — and **Use what was seen** (the main button,
 * spinning while the finding is read and written up) and **Not this**. One card, never a list.
 *
 * The title is someone else's words (the AI's, from other people's messages): plain text marked From outside, never
 * markup. The facts are the app's own. When the write-up couldn't be made, one line says so, with Try again.
 */
import { Button } from '@cueplusplus/ui';
import { CircleAlert } from 'lucide-react';
import { InfoPopover } from '../../../components/InfoPopover.tsx';
import { DISCOVER_ICON } from '../../../components/ListHeader.tsx';
import { SenderWords } from '../../../components/OutsideText.tsx';
import { relativeTime } from '../../../components/When.tsx';
import type { KeptFindingRowV1 } from '../../../ipc.ts';
import { SUGGEST_CARD_COPY as COPY } from './copy.ts';

/** A kept finding's facts, in a line: "Mail · 7 times · last 3 days ago". */
export function foundFacts(row: KeptFindingRowV1, now: number = Date.now()): string {
  const last = row.last === null ? Number.NaN : Date.parse(row.last);
  return [
    COPY.source[row.source],
    COPY.times(row.count),
    ...(Number.isFinite(last) ? [COPY.last(relativeTime(new Date(last), now))] : []),
  ].join(' · ');
}

export function SuggestCard({
  row,
  using,
  failed,
  onUse,
  onNotThis,
}: {
  row: KeptFindingRowV1;
  /** Use what was seen is reading the finding, and writing what was seen. */
  using: boolean;
  /** What was seen couldn't be written: the line, and Try again in place of the main button's words. */
  failed: boolean;
  onUse: () => void;
  onNotThis: () => void;
}) {
  const Icon = DISCOVER_ICON;
  return (
    <section
      aria-label={COPY.heading}
      data-slot="describe-suggest"
      data-finding={row.id}
      className="flex flex-col gap-(--cue-space-1) rounded-surface border border-border bg-surface-1 px-(--cue-space-4) py-(--cue-space-3) shadow-(--cue-shadow-1)"
    >
      <span className="flex items-center gap-(--cue-space-1) text-(length:--cue-text-label) text-fg-subtle">
        <Icon aria-hidden="true" className="size-(--cue-icon-sm) shrink-0 text-accent" />
        <span data-slot="suggest-heading">{COPY.heading}</span>
        <InfoPopover term={COPY.heading} label={COPY.about} sentences={COPY.info(row.count)} />
      </span>
      <span data-slot="suggest-title" className="font-semibold text-(length:--cue-text-body) text-fg">
        <SenderWords text={row.title} />
      </span>
      <span data-slot="suggest-facts" className="text-(length:--cue-text-ui) text-fg-muted tabular-nums">
        {foundFacts(row)}
      </span>
      {failed ? (
        <p
          role="alert"
          data-slot="suggest-failed"
          className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
        >
          <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
          {COPY.couldntWrite}
        </p>
      ) : null}
      <div data-slot="suggest-actions" className="mt-(--cue-space-1) flex flex-wrap items-center gap-(--cue-space-2)">
        <Button size="sm" variant="primary" loading={using} onClick={onUse}>
          {failed ? COPY.tryAgain : COPY.use}
        </Button>
        <Button size="sm" variant="secondary" onClick={onNotThis}>
          {COPY.notThis}
        </Button>
      </div>
    </section>
  );
}
