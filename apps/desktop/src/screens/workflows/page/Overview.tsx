/**
 * A workflow's Overview canvas (screens rework design 2026-11-16, board `workflows.html`): the version that is on, drawn
 * at a readable zoom, read only, under the strip (`Strip.tsx`). Pressing a box shows its sentence beside it, with Edit
 * this step ›; nothing on the canvas changes the workflow. It loads with the designer's code, lazily.
 */
import { Button, IconButton } from '@cueplusplus/ui';
import { X } from 'lucide-react';
import { useState } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { flowOfDocument, stepSentence, stepTitle } from '../../../workflows/canvas.ts';
import { Designer } from '../Designer.tsx';
import { StepWords } from '../StepWords.tsx';
import { StepIcon, viewOnlyContext } from '../step-look.tsx';

export const OVERVIEW_COPY = {
  canvas: 'The workflow, drawn',
  editStep: 'Edit this step',
  close: 'Close',
} as const;

/** The step pressed on the canvas: its title and sentence, beside the canvas, with the way to edit it. */
function Pressed({
  document,
  stepId,
  names,
  onEdit,
  onClose,
}: {
  document: JsonObject;
  stepId: string;
  names: AccountNames;
  onEdit?: ((stepId: string) => void) | undefined;
  onClose: () => void;
}) {
  const steps = flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, unknown>>;
  const title = stepTitle(document, steps[stepId] as never);
  return (
    <div
      role="dialog"
      aria-label={title}
      data-slot="step-pressed"
      data-step-pressed={stepId}
      className="absolute top-(--cue-space-3) right-(--cue-space-3) z-10 flex w-72 flex-col gap-(--cue-space-2) rounded-surface border border-border bg-surface-1 p-(--cue-space-3) shadow-lg"
    >
      <div className="flex items-start gap-(--cue-space-2)">
        <span className="mt-0.5 shrink-0 text-fg-muted">
          <StepIcon document={document} stepId={stepId} />
        </span>
        <span className="min-w-0 flex-1 font-semibold text-fg">{title}</span>
        <IconButton size="sm" icon={X} aria-label={OVERVIEW_COPY.close} onClick={onClose} />
      </div>
      <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">
        <StepWords parts={stepSentence(document, stepId)} names={names} />
      </p>
      {onEdit === undefined ? null : (
        <div>
          <Button size="sm" variant="ghost" onClick={() => onEdit(stepId)}>
            {`${OVERVIEW_COPY.editStep} ›`}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The version that is on, drawn at a readable zoom; a box pressed says its sentence. */
export function OverviewCanvas({
  document,
  names,
  onEditStep,
}: {
  document: JsonObject;
  names: AccountNames;
  onEditStep?: ((stepId: string) => void) | undefined;
}) {
  const [pressed, setPressed] = useState<string | null>(null);
  const steps = flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, unknown>>;
  return (
    <div data-slot="workflow-overview-canvas" className="relative flex h-[calc(100dvh-13.5rem)] min-h-72 flex-col">
      <Designer
        fill
        readOnly
        document={document}
        onChange={() => undefined}
        context={viewOnlyContext(names)}
        label={OVERVIEW_COPY.canvas}
        // A gate's box (what starts it, which messages) has no sentence of its own here: only a step's is said.
        onPick={(id) => setPressed(Object.hasOwn(steps ?? {}, id) ? id : null)}
      />
      {pressed === null ? null : (
        <Pressed
          document={document}
          stepId={pressed}
          names={names}
          onEdit={onEditStep}
          onClose={() => setPressed(null)}
        />
      )}
    </div>
  );
}
