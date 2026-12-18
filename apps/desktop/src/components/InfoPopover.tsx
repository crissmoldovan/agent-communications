/**
 * A term's ⓘ (screens rework design 2026-11-16, I1): a small round button beside a word the person may not know
 * (Judging, Describe it, Lane), that opens two or three plain sentences — what it is, what it runs on, an example — in a
 * popover, never a line on the page. Escape and a click outside close it, and focus goes back to the button.
 */
import { Popover } from '@cueplusplus/ui';
import type { ReactElement } from 'react';

export const INFO_POPOVER_COPY = {
  about: (term: string) => `About ${term}`,
} as const;

/** The most sentences an ⓘ says (I1). */
export const INFO_MOST_SENTENCES = 3;

export function InfoPopover({
  term,
  sentences,
  label,
  trigger,
}: {
  /** The word it explains: the popover's heading, and the button's name ("About Lane"). */
  term: string;
  /** Two or three plain sentences. */
  sentences: readonly string[];
  /** The button's name, where "About <term>" would not do. */
  label?: string | undefined;
  /**
   * Another button that opens it, in place of the small ⓘ: a row's own mark that, pressed, can only say where to act
   * (Discover's warning triangle, where Claude Stream has no link to add a folder). It is named by `label`.
   */
  trigger?: ReactElement | undefined;
}) {
  const name = label ?? INFO_POPOVER_COPY.about(term);
  return (
    <Popover.Root>
      {trigger === undefined ? (
        <Popover.Trigger
          aria-label={name}
          data-slot="info-popover"
          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border bg-transparent p-0 font-semibold text-(length:--cue-text-micro) text-fg-subtle leading-none hover:border-border-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <span aria-hidden="true">i</span>
        </Popover.Trigger>
      ) : (
        <Popover.Trigger aria-label={name} render={trigger} />
      )}
      <Popover.Content align="start" className="flex max-w-72 flex-col gap-(--cue-space-2)">
        <Popover.Title className="font-semibold text-(length:--cue-text-body) text-fg">{term}</Popover.Title>
        {sentences.slice(0, INFO_MOST_SENTENCES).map((sentence) => (
          <p key={sentence} className="m-0 text-(length:--cue-text-body) text-fg-muted">
            {sentence}
          </p>
        ))}
      </Popover.Content>
    </Popover.Root>
  );
}
