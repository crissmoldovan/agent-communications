import { Chip, Tooltip } from '@cueplusplus/ui';
import { type ReactNode, useId } from 'react';
import { StatusMark } from '../components/ListItems.tsx';
import { SenderWords } from '../components/OutsideText.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import type { JoinedMessage } from '../messages/join.ts';
import type { SenderView } from '../messages/read.ts';
import { type Part, statusLabel, unknownSender } from '../messages/story.ts';

/*
 * The parts the Messages list and a message's story share (spec 2026-10-26-owner-feedback-0320 §3.6): what went wrong,
 * a run of the app's and a rule author's words, who a message is from, and its status chip.
 */

/** What went wrong, as text. */
export function Problem({ message }: { message: string }) {
  return (
    <p role="alert" className="text-danger">
      <UntrustedText text={message} />
    </p>
  );
}

/** A run of the app's words and the rule author's, which are shown as text and nothing else. */
export function Said({ parts }: { parts: readonly Part[] }) {
  return (
    <>
      {parts.map((part, index) =>
        'untrusted' in part ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts come in their order and never move.
          <UntrustedText key={index} text={part.untrusted} />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts come in their order and never move.
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

/**
 * Who a message is from and what it is about, the sender's words standing on their own (screen text T5,
 * `SenderWords`): no box, marked From outside for a screen reader and on hover. Or what it is, when nothing kept them.
 */
export function Sender({ sender, channel }: { sender: SenderView | null; channel: string }) {
  if (sender === null) return <span className="text-fg-muted">{unknownSender(channel)}</span>;
  return (
    <span className="flex min-w-0 flex-col gap-(--cue-space-1)">
      {sender.name === null && sender.address === null ? null : (
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-(--cue-space-2)">
          {sender.name === null ? null : (
            <span className="font-medium text-fg" data-slot="message-from">
              <SenderWords text={sender.name} />
            </span>
          )}
          {sender.address === null ? null : (
            <span className="text-(length:--cue-text-label) text-fg-muted">
              <SenderWords text={sender.address} />
            </span>
          )}
        </span>
      )}
      {sender.subject === null ? null : (
        <span className="text-fg leading-normal" data-slot="message-subject">
          <SenderWords text={sender.subject} />
        </span>
      )}
    </span>
  );
}

/**
 * A few words — a chip, who has a message — whose meaning is their hover rather than a line beside them (screen text
 * T1, T2; as `TenantRow`'s chip does it): a keyboard reaches them, and a screen reader hears the meaning with them.
 */
export function Meaning({ meaning, slot, children }: { meaning: ReactNode; slot?: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={<span />}
        tabIndex={0}
        data-slot={slot}
        className="inline-flex max-w-full items-center rounded-full focus-visible:outline-solid focus-visible:outline-[length:var(--cue-style-focus-width,var(--cue-focus-ring))] focus-visible:outline-(--cue-focus) focus-visible:outline-offset-1"
      >
        {children}
        <span className="sr-only">
          {'. '}
          <span data-slot="meaning">{meaning}</span>
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content className="max-w-(--cue-measure-narrow)">{meaning}</Tooltip.Content>
    </Tooltip.Root>
  );
}

/**
 * The status as a list row says it (the owner, 2026-11-14: a chip in every row was "extremely cramped"): a dot of its
 * tone and its word, quiet. The item's own header keeps the chip (`StatusChip`).
 */
export function StatusWord({ message }: { message: JoinedMessage }) {
  const { label, tone } = statusLabel(message.status);
  return (
    <span data-slot="message-status" className="inline-flex shrink-0">
      <StatusMark tone={tone}>{label}</StatusMark>
    </span>
  );
}

/** The status chip: Replied, Acknowledged, Done or Dismissed with who, Read by an agent, Waiting for you, Not seen. */
export function StatusChip({ message }: { message: JoinedMessage }) {
  const { label, tone } = statusLabel(message.status);
  return (
    <Chip tone={tone} variant="tinted" data-slot="message-status">
      {label}
    </Chip>
  );
}

/**
 * One part of a message's story (screens rework design 2026-11-16, L5): a plain section under a quiet heading, never a
 * boxed card; `actions` at the heading's far end act on the whole part (See in Activity). Named by its heading, so a
 * person (or a test) finds it as a region.
 */
export function PlainSection({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-slot="story-section" className="flex min-w-0 flex-col gap-(--cue-space-2)">
      <div className="flex min-h-control-sm min-w-0 items-center gap-(--cue-space-2)">
        <h3 id={id} className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">
          {title}
        </h3>
        {actions == null ? null : <span className="ml-auto flex shrink-0 items-center">{actions}</span>}
      </div>
      {children}
    </section>
  );
}
