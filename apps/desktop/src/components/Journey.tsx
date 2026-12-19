/**
 * The journey shell (screens rework design 2026-11-16, J1; boards `workspace-settings.html` Linear's connect journey,
 * `approve-card.html`'s fallback): every set-up is a dialog of steps, never a form dumped on a page. At its top, the
 * journey's name and a bar of its steps; "Step N of M"; the steps already answered, each ticked, with what was chosen and
 * Change, which goes back to it; then only the question still open; and at its end the actions that go on (Next, Check
 * key, or an approve card's). Done, it ends where the thing now lives (`end`).
 */
import { Dialog } from '@cueplusplus/ui';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

export const JOURNEY_COPY = {
  step: (at: number, of: number) => `Step ${at} of ${of}`,
  change: 'Change',
  close: 'Close',
  changeStep: (what: string) => `Change ${what}`,
} as const;

/** A step already answered, ticked above the open question. */
export interface JourneyDone {
  readonly id: string;
  /** What the step asked, short: "Name". */
  readonly label: string;
  /** What was chosen: "Ana E.". */
  readonly value: ReactNode;
  /** Goes back to the step; none for a step that cannot be changed now. */
  readonly onChange?: (() => void) | undefined;
  /** What was chosen says it all ("Claude Code", a folder and what it is): shown without "label:" before it. */
  readonly bare?: boolean | undefined;
}

/** The bar of the journey's steps: those reached in the accent. */
function StepBar({ at, of }: { at: number; of: number }) {
  return (
    <div aria-hidden="true" data-slot="journey-bar" className="flex gap-(--cue-space-1)">
      {Array.from({ length: of }, (_, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the bar's steps are its places, in order.
          key={index}
          className={`h-1 flex-1 rounded-full ${index < at ? 'bg-accent' : 'bg-surface-3'}`}
        />
      ))}
    </div>
  );
}

/**
 * The shell. `step` and `of` place the open question; `done` are the steps answered before it; `children` is the open
 * question itself (its heading and its field, or an approve card); `actions` are at its foot. With `end`, the journey is
 * over: the bar is full, and `end` says where the thing now lives.
 */
export function JourneyShell({
  open,
  onOpenChange,
  title,
  step,
  of,
  done = [],
  children,
  actions,
  end,
  steps = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The journey's name: "Connect Linear · Acme Studio". */
  title: ReactNode;
  step: number;
  of: number;
  done?: readonly JourneyDone[];
  children?: ReactNode;
  actions?: ReactNode;
  end?: ReactNode;
  /** False for a journey of one step (Approve again in Linear): no bar and no "Step 1 of 1". */
  steps?: boolean;
}) {
  const finished = end != null;
  return (
    <Dialog.Root open={open} onOpenChange={(next: boolean) => onOpenChange(next)}>
      <Dialog.Content width="md" closeLabel={JOURNEY_COPY.close} data-slot="journey">
        <Dialog.Title>{title}</Dialog.Title>
        <div className="flex flex-col gap-(--cue-space-4)">
          {steps ? (
            <div className="flex flex-col gap-(--cue-space-2)">
              <StepBar at={finished ? of : step} of={of} />
              {finished ? null : (
                <p data-slot="journey-step" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
                  {JOURNEY_COPY.step(step, of)}
                </p>
              )}
            </div>
          ) : null}
          {done.length === 0 ? null : (
            <ul data-slot="journey-done" className="m-0 flex list-none flex-col gap-(--cue-space-2) p-0">
              {done.map((each) => (
                <li key={each.id} data-done={each.id} className="flex min-w-0 items-center gap-(--cue-space-3)">
                  <span
                    aria-hidden="true"
                    className="flex size-4 shrink-0 items-center justify-center rounded-full bg-(--cue-ok-soft) text-ok"
                  >
                    <Check className="size-3" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-(length:--cue-text-body) text-fg">
                    {each.bare === true ? null : `${each.label}: `}
                    {each.value}
                  </span>
                  {each.onChange === undefined ? null : (
                    <button
                      type="button"
                      aria-label={JOURNEY_COPY.changeStep(each.label)}
                      onClick={each.onChange}
                      className="shrink-0 cursor-pointer border-0 bg-transparent p-0 font-medium text-(length:--cue-text-ui) text-accent hover:underline"
                    >
                      {JOURNEY_COPY.change}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {finished ? end : children}
          {actions == null ? null : (
            <div data-slot="journey-actions" className="flex flex-wrap items-center justify-end gap-(--cue-space-2)">
              {actions}
            </div>
          )}
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
