/**
 * The one approve card (screens rework design 2026-11-16, J2; board `approve-card.html`): wherever a change waits for
 * the person's yes. "Approve: <what changes>" as its heading; what changes in plain lines, Now → After, or what agents
 * could then do; the exact text core will act on folded under Exact change; then Cancel · Approve. A question the person
 * must answer first (a send from another workspace's account) is a line and a tick above the lines, and Approve waits
 * for the tick.
 *
 * It is the one card on a page of plain sections (L5): its ground and a hairline set it apart, never a stripe (H1).
 */
import { Button, Checkbox } from '@cueplusplus/ui';
import { type ReactNode, useId, useState } from 'react';

export const APPROVE_CARD_COPY = {
  heading: (what: string) => `Approve: ${what}`,
  now: 'Now',
  after: 'After',
  agentsCould: 'Agents could then:',
  exact: 'Exact change',
  cancel: 'Cancel',
  approve: 'Approve',
} as const;

/** One plain line: a term and what it names (From, To, Updates), or what it is now and after. */
export interface ApproveLine {
  readonly term: string;
  /** What it names; with `after`, what it is now. */
  readonly value: ReactNode;
  /** What it becomes: the line reads value → after. */
  readonly after?: ReactNode;
}

export function ApproveCard({
  what,
  lines = [],
  now,
  after,
  agentsCould,
  note,
  body,
  exact,
  exactOpen = false,
  confirm,
  question,
  cancelLabel = APPROVE_CARD_COPY.cancel,
  approveLabel = APPROVE_CARD_COPY.approve,
  onCancel,
  onApprove,
  busy = null,
  disabled = false,
  result,
}: {
  /** What changes, after "Approve: ": "send this reply", "stop updates on this Mac"; a node where it names something an
   * outsider chose, boxed (`withName`). */
  what: ReactNode;
  /** Plain lines, a term beside each (From, To, Subject). */
  lines?: readonly ApproveLine[];
  /** What it is now, and what it is after (Now → After). */
  now?: ReactNode;
  after?: ReactNode;
  /** What agents could then do, one plain line each. */
  agentsCould?: readonly ReactNode[] | undefined;
  /** One quiet line under the lines: where it applies. */
  note?: ReactNode;
  /** What it says, standing on its own (a reply's words, From outside). */
  body?: ReactNode;
  /** The exact text core acts on, folded. */
  exact?: ReactNode;
  /** The exact text shown open: the preview read back for the approval being approved in the app. */
  exactOpen?: boolean;
  /** What the person gives before Approve, above the buttons: the code they type, or where files go (DA18). */
  confirm?: ReactNode;
  /** A question to answer first: its line, and the tick's words. Approve waits for the tick. */
  question?: { readonly line: ReactNode; readonly tick: string } | undefined;
  cancelLabel?: string;
  approveLabel?: string;
  onCancel?: (() => void) | undefined;
  /** Approve; none, and only Cancel shows. */
  onApprove?: (() => void) | undefined;
  /** Which of the two is under way. */
  busy?: 'cancel' | 'approve' | null;
  disabled?: boolean;
  /** What came of it: an error with its fix, or Terminal's answer, under the buttons' row. */
  result?: ReactNode;
}) {
  const headingId = useId();
  const [ticked, setTicked] = useState(false);
  const heading: ReactNode =
    typeof what === 'string' ? (
      APPROVE_CARD_COPY.heading(what)
    ) : (
      <>
        {APPROVE_CARD_COPY.heading('')}
        {what}
      </>
    );
  return (
    <section
      aria-labelledby={headingId}
      data-slot="approve-card"
      className={`flex max-w-[40rem] flex-col gap-(--cue-space-4) rounded-surface border bg-surface-1 px-(--cue-space-5) py-(--cue-space-4) ${
        question === undefined ? 'border-border' : 'border-warn bg-(--cue-warn-soft)'
      }`}
    >
      <h3 id={headingId} className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg leading-snug">
        {heading}
      </h3>
      {question === undefined ? null : (
        <div data-slot="approve-question" className="flex flex-col gap-(--cue-space-2)">
          <div className="font-medium text-(length:--cue-text-body) text-fg">{question.line}</div>
          <Checkbox label={question.tick} checked={ticked} onCheckedChange={(next) => setTicked(next)} />
        </div>
      )}
      {lines.length === 0 && now == null ? null : (
        <dl
          data-slot="approve-lines"
          className="m-0 grid grid-cols-[auto_1fr] items-baseline gap-x-(--cue-space-5) gap-y-(--cue-space-2) text-(length:--cue-text-body)"
        >
          {now == null ? null : (
            <>
              <dt className="text-(length:--cue-text-ui) text-fg-subtle">{APPROVE_CARD_COPY.now}</dt>
              <dd className="m-0 min-w-0 text-fg">{now}</dd>
              <dt className="text-(length:--cue-text-ui) text-fg-subtle">{APPROVE_CARD_COPY.after}</dt>
              <dd className="m-0 min-w-0 text-fg">{after}</dd>
            </>
          )}
          {lines.map((line) => (
            <div key={line.term} className="contents">
              <dt className="text-(length:--cue-text-ui) text-fg-subtle">{line.term}</dt>
              <dd className="m-0 min-w-0 break-words text-fg">
                {line.value}
                {line.after === undefined ? null : (
                  <>
                    <span aria-hidden="true" className="mx-(--cue-space-2) text-fg-subtle">
                      →
                    </span>
                    <span className="sr-only"> becomes </span>
                    {line.after}
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {agentsCould === undefined || agentsCould.length === 0 ? null : (
        <div data-slot="approve-could" className="flex flex-col gap-(--cue-space-2) text-(length:--cue-text-body)">
          <p className="m-0 text-fg">{APPROVE_CARD_COPY.agentsCould}</p>
          <ul className="m-0 flex list-disc flex-col gap-(--cue-space-1) ps-(--cue-space-5) text-fg">
            {agentsCould.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines are fixed for the card, in their order.
              <li key={index}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {note == null ? null : <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{note}</p>}
      {body == null ? null : (
        <div data-slot="approve-body" className="text-(length:--cue-text-body) text-fg leading-relaxed">
          {body}
        </div>
      )}
      {exact == null ? null : (
        <details data-slot="approve-exact" open={exactOpen} className="text-(length:--cue-text-ui) text-fg-muted">
          <summary className="w-max cursor-pointer">{APPROVE_CARD_COPY.exact}</summary>
          <div className="mt-(--cue-space-2) whitespace-pre-wrap rounded-control border border-border bg-bg px-(--cue-space-3) py-(--cue-space-2) font-mono text-(length:--cue-text-ui) text-fg-muted">
            {exact}
          </div>
        </details>
      )}
      {confirm == null ? null : (
        <div data-slot="approve-confirm" className="flex flex-col gap-(--cue-space-2)">
          {confirm}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-(--cue-space-2)">
        {result == null ? null : <div className="mr-auto flex min-w-0 flex-col gap-(--cue-space-1)">{result}</div>}
        {onCancel === undefined ? null : (
          <Button variant="secondary" size="sm" loading={busy === 'cancel'} disabled={busy !== null} onClick={onCancel}>
            {cancelLabel}
          </Button>
        )}
        {onApprove === undefined ? null : (
          <Button
            variant="primary"
            size="sm"
            loading={busy === 'approve'}
            disabled={disabled || busy !== null || (question !== undefined && !ticked)}
            onClick={onApprove}
          >
            {approveLabel}
          </Button>
        )}
      </div>
    </section>
  );
}
