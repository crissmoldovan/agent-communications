/**
 * What a journey's open question is made of (screens rework design 2026-11-16, J1; boards `ai-journeys.html`,
 * `add-account.html`, `ai-accounts.html`, `workspaces.html`): the question as a heading, with a term's ⓘ beside it; the
 * choices as rows of a radio group, each its name, a short fact under it and a tag at its end (Key added, Needs a key,
 * Suggested), or as tiles two to a line; a wait for something the person does elsewhere (a browser's sign-in), which
 * the app notices by itself; and what came of a step, ticked. They sit inside `JourneyShell`.
 *
 * A chosen choice is marked by its rim and its tint, never a stripe (H1).
 */
import { Chip, Spinner } from '@cueplusplus/ui';
import { Check } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useId } from 'react';

/** The open question: a heading, and what it asks about. */
export function JourneyQuestion({
  title,
  info,
  children,
}: {
  title: ReactNode;
  info?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-slot="journey-question" className="flex flex-col gap-(--cue-space-3)">
      <h3 id={id} className="m-0 flex items-center gap-(--cue-space-2) font-semibold text-(length:--cue-text-emphasis)">
        <span>{title}</span>
        {info}
      </h3>
      {children}
    </section>
  );
}

/** One choice: its value, its name, a fact under it, and a tag at its end. */
export interface JourneyChoice {
  readonly value: string;
  readonly label: ReactNode;
  readonly sub?: ReactNode;
  readonly tag?: { readonly words: string; readonly tone: 'ok' | 'neutral' | 'accent' | 'warn' } | undefined;
  /** Before the name: a tile with the kind's initial. */
  readonly tile?: ReactNode;
  readonly disabled?: boolean | undefined;
}

/**
 * The choices, one of which is picked: rows (`tiles` puts two to a line). Arrow keys move between them, as a radio group
 * does; a press picks one.
 */
export function JourneyChoices({
  label,
  choices,
  value,
  onPick,
  tiles = false,
}: {
  label: string;
  choices: readonly JourneyChoice[];
  value: string | null;
  onPick: (value: string) => void;
  tiles?: boolean;
}) {
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const buttons = [
      ...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []),
    ];
    const next = buttons[(index + step + buttons.length) % buttons.length];
    next?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-slot="journey-choices"
      className={tiles ? 'grid grid-cols-2 gap-(--cue-space-2)' : 'flex flex-col gap-(--cue-space-2)'}
    >
      {choices.map((choice, index) => {
        const chosen = choice.value === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a choice is a whole row with its own words and tag, as the app's other choice rows are.
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={chosen}
            data-choice={choice.value}
            disabled={choice.disabled}
            tabIndex={chosen || (value === null && index === 0) ? 0 : -1}
            onClick={() => onPick(choice.value)}
            onKeyDown={(event) => move(event, index)}
            className={`flex min-w-0 cursor-pointer items-center gap-(--cue-space-3) rounded-surface border px-(--cue-space-4) py-(--cue-space-3) text-left text-fg transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:opacity-55 ${
              chosen ? 'border-accent bg-(--cue-accent-soft)' : 'border-border bg-bg hover:border-border-strong'
            }`}
          >
            {tiles ? null : (
              <span
                aria-hidden="true"
                className={`flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px] ${chosen ? 'border-accent' : 'border-fg-subtle'}`}
              >
                {chosen ? <span className="size-2 rounded-full bg-accent" /> : null}
              </span>
            )}
            {choice.tile}
            <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
              <span className="min-w-0 truncate font-medium text-(length:--cue-text-body)">{choice.label}</span>
              {choice.sub == null ? null : (
                <span
                  className={`min-w-0 text-(length:--cue-text-ui) text-fg-muted ${tiles ? 'line-clamp-2' : 'truncate'}`}
                >
                  {choice.sub}
                </span>
              )}
            </span>
            {choice.tag === undefined ? null : (
              <Chip tone={choice.tag.tone} variant="tinted" className="shrink-0">
                {choice.tag.words}
              </Chip>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A wait for something the person does elsewhere (sign in in the browser): a turning ring, Waiting for you…, and where
 * it opened. The app notices by itself when it is done.
 */
export function JourneyWaiting({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-(--cue-space-2)">
      <div
        role="status"
        data-slot="journey-waiting"
        className="flex items-center gap-(--cue-space-3) rounded-surface border border-border bg-bg px-(--cue-space-4) py-(--cue-space-3)"
      >
        <Spinner aria-hidden="true" className="shrink-0 text-accent" />
        <span className="flex min-w-0 flex-col gap-(--cue-space-1)">
          <span className="font-medium text-fg">{title}</span>
          {sub == null ? null : <span className="text-(length:--cue-text-ui) text-fg-muted">{sub}</span>}
        </span>
      </div>
      {children}
    </div>
  );
}

/** What a step came to, ticked in its own tint: Signed in as …, It works. */
export function JourneyTicked({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      data-slot="journey-ticked"
      className="flex items-center gap-(--cue-space-3) rounded-surface bg-(--cue-ok-soft) px-(--cue-space-4) py-(--cue-space-3) font-medium text-ok"
    >
      <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-ok text-bg">
        <Check className="size-3" />
      </span>
      <span className="min-w-0">{children}</span>
    </div>
  );
}
