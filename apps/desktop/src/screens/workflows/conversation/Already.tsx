/**
 * You already have this (board `describe-already.html`; the owner 2026-12-04: "once I press Start, that should trigger the
 * lookup and then show me if this already exists, and allow me to choose to continue building a new one, or using the
 * one that they have"). Start checks the person's workflows first; when one is close, this page sets their words beside
 * it before anything is drafted.
 *
 * - **You wrote** on the left, the person's words as they wrote them; **You have** on the right, the version that is on
 *   (else the newest), read only: its state, where it listens, its version and last run, its sentence, its steps.
 * - At the top right **Back** (to the words), **Build a new one** (goes on with Start), **Make a variation** and **Use
 *   this one** (main).
 *
 * The workflow's name and steps are the app's own words; a step's sentence marks what came from outside, as everywhere.
 */
import { Button } from '@cueplusplus/ui';
import type { AccountNames } from '../../../account-aliases.ts';
import { InfoPopover } from '../../../components/InfoPopover.tsx';
import { relativeTime } from '../../../components/When.tsx';
import { StatusChip } from '../../events/parts.tsx';
import { StepWords } from '../StepWords.tsx';
import { StepIcon } from '../step-look.tsx';
import { type HaveWorkflow, listensWords } from './already.ts';
import { ALREADY_COPY as COPY } from './copy.ts';

/** When it last ran, in a few words: "last run 3 hours ago", or that it hasn't. */
function lastRunWords(workflow: HaveWorkflow, now: number = Date.now()): string {
  return workflow.lastRun === null ? COPY.neverRun : COPY.lastRun(relativeTime(new Date(workflow.lastRun), now));
}

/** Its sentence: the event service's own, else its steps' titles in the order they run. */
function Sentence({ workflow, names }: { workflow: HaveWorkflow; names: AccountNames }) {
  return workflow.summary !== null && workflow.summary.length > 0 ? (
    <StepWords parts={workflow.summary} names={names} />
  ) : (
    <span>{workflow.steps.map((step) => step.title).join(' → ')}</span>
  );
}

export function AlreadyPeek({
  workflow,
  words,
  names,
  onBack,
  onDifferent,
  onVariation,
  onSame,
}: {
  workflow: HaveWorkflow;
  /** What the person wrote, as they wrote it. */
  words: string;
  names: AccountNames;
  onBack: () => void;
  onDifferent: () => void;
  onVariation: () => void;
  onSame: () => void;
}) {
  const where = listensWords(workflow.document, names);
  const facts = [where === '' ? null : where, COPY.version(workflow.version), lastRunWords(workflow)].filter(
    (part): part is string => part !== null,
  );
  return (
    <div data-slot="describe-peek" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-240 flex-col gap-(--cue-space-4) px-(--cue-space-5) py-(--cue-space-6)">
        <div className="flex flex-wrap items-center gap-(--cue-space-2)">
          <h2 className="m-0 font-semibold text-(length:--cue-text-title) text-fg">{COPY.heading}</h2>
          <InfoPopover term={COPY.heading} label={COPY.about} sentences={COPY.info(workflow.id)} />
          <span className="flex-1" />
          <div data-slot="peek-actions" className="flex flex-wrap items-center gap-(--cue-space-2)">
            <Button size="sm" variant="ghost" onClick={onBack}>
              {COPY.back}
            </Button>
            <Button size="sm" variant="secondary" onClick={onDifferent}>
              {COPY.different}
            </Button>
            <Button size="sm" variant="secondary" onClick={onVariation}>
              {COPY.variation}
            </Button>
            <Button size="sm" variant="primary" onClick={onSame}>
              {COPY.same}
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-(--cue-space-4) md:grid-cols-2">
          <section
            aria-label={COPY.youWrote}
            data-slot="peek-wrote"
            className="flex min-w-0 flex-col gap-(--cue-space-2)"
          >
            <span className="text-(length:--cue-text-label) text-fg-subtle">{COPY.youWrote}</span>
            <p className="m-0 whitespace-pre-wrap rounded-surface border border-border bg-surface-1 p-(--cue-space-3) text-fg">
              {words}
            </p>
          </section>
          <section
            aria-label={COPY.youHave}
            data-slot="peek-have"
            className="flex min-w-0 flex-col gap-(--cue-space-2)"
          >
            <span className="text-(length:--cue-text-label) text-fg-subtle">{COPY.youHave}</span>
            <div className="flex flex-col gap-(--cue-space-2) rounded-surface border border-border bg-surface-1 p-(--cue-space-3)">
              <div className="flex flex-wrap items-center gap-(--cue-space-2)">
                <h3 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">{workflow.id}</h3>
                <StatusChip status={workflow.status} />
              </div>
              <span data-slot="peek-facts" className="text-(length:--cue-text-ui) text-fg-muted tabular-nums">
                {facts.join(' · ')}
              </span>
              <span className="text-(length:--cue-text-ui) text-fg">
                <Sentence workflow={workflow} names={names} />
              </span>
              <ol aria-label={COPY.steps} className="m-0 flex list-none flex-col gap-(--cue-space-2) p-0">
                {workflow.steps.map((step) => (
                  <li key={step.id} data-step={step.id} className="flex items-start gap-(--cue-space-2)">
                    <span className="mt-0.5 shrink-0 text-fg-muted">
                      <StepIcon document={workflow.document} stepId={step.id} />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium text-fg">{step.title}</span>
                      <span className="text-(length:--cue-text-ui) text-fg-muted">
                        <StepWords parts={step.sentence} names={names} />
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
