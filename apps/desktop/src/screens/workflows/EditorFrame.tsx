/**
 * The editor's frame for what is read rather than edited (screens rework design 2026-11-16, L7; boards
 * `workflow-run.html`, `workflow-review.html`, `workflows.html` "An older version opened"): one toolbar — back, the
 * page's title, its state as a dot and a word with a quiet fact or two, and its actions at the row's end — then three
 * panes, each scrolling on its own: a list down the left (a run's steps, what changed, the versions), the canvas at a
 * readable zoom in the middle, and what is selected down the right. A run, a review and an older version open in it, so
 * each reads as the designer does, never as a page of stacked cards.
 */
import { IconButton, Tooltip } from '@cueplusplus/ui';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { type MarkTone, StatusMark } from '../../components/ListItems.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';

export interface FrameState {
  readonly tone: MarkTone;
  readonly words: string;
}

export function EditorFrame({
  label,
  back,
  title,
  state,
  facts = [],
  actions,
  left,
  leftLabel,
  leftWidth = 'w-64',
  center,
  right,
  rightLabel,
  slot,
}: {
  /** The page's name, for a screen reader. */
  label: string;
  back: { label: string; onBack: () => void };
  /** The page's title, the workflow author's words among it. */
  title: string;
  state?: FrameState | null;
  /** Quiet facts after the state: "version 4", "on 11–12 Nov". */
  facts?: readonly ReactNode[];
  /** At the toolbar's end: the primary last, ⋯ after it. */
  actions?: ReactNode;
  left: ReactNode;
  leftLabel: string;
  /** The left pane's width, as a class: a review's list is wider than a run's steps. */
  leftWidth?: string;
  center: ReactNode;
  right: ReactNode;
  rightLabel: string;
  /** What the frame is, for a reader of the page: `run`, `review`, `version`. */
  slot: string;
}) {
  return (
    <section aria-label={label} data-slot={`frame-${slot}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-slot="frame-toolbar"
        className="flex min-h-12 shrink-0 items-center gap-(--cue-space-3) border-border border-b bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
      >
        <Tooltip.Root>
          <Tooltip.Trigger
            render={
              <IconButton
                size="sm"
                icon={ArrowLeft}
                aria-label={back.label}
                className="shrink-0"
                onClick={back.onBack}
              />
            }
          />
          <Tooltip.Content side="bottom">
            <UntrustedText text={back.label} />
          </Tooltip.Content>
        </Tooltip.Root>
        <h2
          data-slot="frame-title"
          title={title}
          className="m-0 min-w-0 shrink truncate font-semibold text-(length:--cue-text-emphasis) text-fg"
        >
          <UntrustedText text={title} />
        </h2>
        <span
          data-slot="frame-state"
          className="flex min-w-0 shrink items-center gap-(--cue-space-2) whitespace-nowrap text-(length:--cue-text-ui) text-fg-muted"
        >
          {state == null ? null : <StatusMark tone={state.tone}>{state.words}</StatusMark>}
          {facts.map((fact, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the facts come in a fixed order for the page.
            <span key={index} className="truncate">
              {fact}
            </span>
          ))}
        </span>
        <span className="flex-1" />
        {actions == null ? null : (
          <span data-slot="frame-actions" className="flex shrink-0 items-center gap-(--cue-space-2)">
            {actions}
          </span>
        )}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <aside
          aria-label={leftLabel}
          data-slot="frame-left"
          className={`flex min-h-0 shrink-0 flex-col gap-(--cue-space-2) overflow-y-auto border-border border-r p-(--cue-space-3) ${leftWidth}`}
        >
          {left}
        </aside>
        <div data-slot="frame-center" className="flex min-h-0 min-w-0 flex-1 flex-col p-(--cue-space-3)">
          {center}
        </div>
        <aside
          aria-label={rightLabel}
          data-slot="frame-right"
          className="flex min-h-0 w-76 shrink-0 flex-col gap-(--cue-space-4) overflow-y-auto border-border border-l bg-surface-1 p-(--cue-space-4)"
        >
          {right}
        </aside>
      </div>
    </section>
  );
}

/** A plain section of a right pane (L5): its small heading, then what it says. */
export function FrameSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-(--cue-space-1)">
      <h3 className="m-0 font-normal text-(length:--cue-text-ui) text-fg-muted">{title}</h3>
      <div className="text-(length:--cue-text-body) text-fg">{children}</div>
    </section>
  );
}

/** A step's head in a right pane: its kind's mark, its title, and its sentence as one quiet line. */
export function StepHead({ icon, title, sentence }: { icon?: ReactNode; title: string; sentence: ReactNode }) {
  return (
    <div data-slot="step-head" className="flex min-w-0 items-start gap-(--cue-space-3)">
      {icon == null ? null : (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-(--cue-accent-soft) text-accent">
          {icon}
        </span>
      )}
      <div className="flex min-w-0 flex-col gap-(--cue-space-1)">
        <span className="font-semibold text-(length:--cue-text-emphasis) text-fg">{title}</span>
        <span className="line-clamp-2 text-(length:--cue-text-ui) text-fg-muted">{sentence}</span>
      </div>
    </div>
  );
}
