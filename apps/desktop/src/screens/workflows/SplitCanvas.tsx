/**
 * The split canvas (0.37 round 3 §1.1, board 1): while Describe it is open, the canvas is two —
 *
 * - **Now**, on the left: the version saved, drawn only, at its own zoom; "Nothing saved yet." for a new workflow;
 * - **Draft**, on the right: the draft as it is built, editable as in the designer, with its marks — new and changed
 *   against Now (`compareDrafts`), still being decided, asked about, shown by the agent, and a case's path numbered —
 *   each said in words in a step's corner as well as by its outline.
 *
 * Each side opens as the designer's canvas does, at a size its boxes can be read at, from the trigger (round 3, the
 * owner's second look: two whole flows side by side could not be read). **Hide Now** gives the draft the whole canvas,
 * and a window under 1300 pixels opens Describe it with Now hidden (`Views`). Pressing a step on the draft (or Enter on it) picks it:
 * in Describe it, the step the person is talking about. A simpler version (§4.2) uses the same canvas with its own
 * words: yours on the left, the simpler on the right, drawn only.
 */
import { Button } from '@cueplusplus/ui';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import type { JsonDocument } from '../../ipc.ts';
import type { JsonObject } from '../../rule-editor/model.ts';
import type { Lit } from '../../workflows/canvas.ts';
import { compareDrafts, type DraftMarks, MARK_WORDS, stepMarks } from '../../workflows/compare.ts';
import { Designer, type DesignerContext } from './Designer.tsx';

export const SPLIT_COPY = {
  now: 'Now',
  nowLine: 'what is saved',
  nothingSaved: 'Nothing saved yet.',
  draft: 'Draft',
  draftLine: 'being built, it fills in as you answer',
  hideNow: 'Hide Now',
  showNow: 'Show Now',
  nowCanvas: 'The version saved, drawn',
  draftCanvas: 'The draft, drawn',
  legend: `${MARK_WORDS.new}, ${MARK_WORDS.changed}: against what is saved. ${MARK_WORDS.undecided}: a question is about it. ${MARK_WORDS.asked}: the question showing is about it.`,
} as const;

/** The words a split canvas's two sides are called by, and what each canvas is called for a screen reader. */
export interface SplitLabels {
  readonly now: string;
  readonly nowLine: string;
  readonly nothing: string;
  readonly draft: string;
  readonly draftLine: string;
  readonly nowCanvas: string;
  readonly draftCanvas: string;
}

const DESCRIBE_LABELS: SplitLabels = {
  now: SPLIT_COPY.now,
  nowLine: SPLIT_COPY.nowLine,
  nothing: SPLIT_COPY.nothingSaved,
  draft: SPLIT_COPY.draft,
  draftLine: SPLIT_COPY.draftLine,
  nowCanvas: SPLIT_COPY.nowCanvas,
  draftCanvas: SPLIT_COPY.draftCanvas,
};

/** A context for a canvas that only draws: nothing to drop, no judge to read, nothing to open as text. */
const DRAWING: DesignerContext = {
  names: new Map(),
  takenTargetIds: new Set(),
  webhooks: [],
  judges: [],
  readJudge: async () => null,
  linear: null,
  onEditAsText: () => undefined,
  visual: {
    names: new Map(),
    judges: [],
    onChooseJudge: () => undefined,
    judgeReading: false,
    judgeProblem: null,
    linear: null,
    takenTargetIds: new Set(),
    onEditAsText: () => undefined,
    onIntegrations: null,
  },
};

export interface SplitCanvasProps {
  /** The version saved, or null for a workflow never saved. */
  readonly now: JsonDocument | null;
  /** The draft, as it is built. */
  readonly draft: JsonDocument;
  readonly marks: DraftMarks;
  /** A step pressed on the draft (or Enter on it). */
  onPick(stepId: string): void;
  /** Whether the draft has the whole canvas. */
  readonly hideNow: boolean;
  /** Hide Now pressed: without it, there is no Hide Now. */
  readonly onHideNow?: (hide: boolean) => void;
  /** The draft changed on its canvas: without it, the draft is drawn only. */
  readonly onChange?: (next: JsonObject) => void;
  /** The step picked, drawn selected on the draft. */
  readonly selected?: string | null;
  /** The draft's pane pressed where no step is: the pick is put away. */
  readonly onClear?: () => void;
  /** What the canvases know beside the documents: the accounts' names, the judges and targets a drop uses. */
  readonly context?: DesignerContext;
  /** A path drawn live on the draft: a case played out. */
  readonly lit?: Lit | null;
  /** What is said above the draft: "Playing out a case: …". */
  readonly strip?: ReactNode;
  /** The sides' own words: a simpler version's "Yours" and "Simpler". */
  readonly labels?: SplitLabels;
  /** Marks on Now, too: a simpler version numbers each change on both sides (§4.2). */
  readonly nowMarks?: DraftMarks;
  /** What is said under the canvases, in place of the marks' legend. */
  readonly legend?: string;
}

export function SplitCanvas({
  now,
  draft,
  marks,
  onPick,
  hideNow,
  onHideNow,
  onChange,
  selected = null,
  onClear,
  context = DRAWING,
  lit = null,
  strip,
  labels = DESCRIBE_LABELS,
  nowMarks,
  legend = SPLIT_COPY.legend,
}: SplitCanvasProps) {
  const changes = useMemo(() => compareDrafts(now, draft), [now, draft]);
  const marked = useMemo(() => stepMarks(changes, marks), [changes, marks]);
  const nowMarked = useMemo(() => (nowMarks === undefined ? null : stepMarks(null, nowMarks)), [nowMarks]);
  const editable = onChange !== undefined;
  const select = (id: string | null) => {
    if (id === null) onClear?.();
    else if (!id.startsWith('gate:')) onPick(id);
  };
  return (
    <div data-slot="split-canvas" className="flex min-h-0 min-w-0 flex-1 gap-(--cue-space-3) p-(--cue-space-3)">
      {hideNow ? null : (
        <section
          aria-label={labels.now}
          data-pane="now"
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-(--cue-space-2)"
        >
          <h3 className="shrink-0 font-semibold text-fg">
            {labels.now} <span className="font-normal text-fg-muted">{`— ${labels.nowLine}`}</span>
          </h3>
          {now === null ? (
            <div
              data-slot="nothing-saved"
              className="flex min-h-0 flex-1 items-center justify-center rounded-surface border border-border border-dashed bg-surface-1 p-(--cue-space-4) text-fg-muted"
            >
              {labels.nothing}
            </div>
          ) : (
            <Designer
              fill
              readOnly
              label={labels.nowCanvas}
              document={now as JsonObject}
              onChange={() => undefined}
              context={context}
              marks={nowMarked}
            />
          )}
        </section>
      )}
      <section
        aria-label={labels.draft}
        data-pane="draft"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-(--cue-space-2)"
      >
        <div className="flex shrink-0 items-start gap-(--cue-space-2)">
          {/* Its words wrap rather than being cut short beside Hide Now in a narrow window. */}
          <h3 className="min-w-0 flex-1 font-semibold text-fg">
            {labels.draft} <span className="font-normal text-fg-muted">{`— ${labels.draftLine}`}</span>
          </h3>
          {onHideNow === undefined ? null : (
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto shrink-0"
              icon={hideNow ? PanelLeftOpen : PanelLeftClose}
              aria-pressed={hideNow}
              onClick={() => onHideNow(!hideNow)}
            >
              {hideNow ? SPLIT_COPY.showNow : SPLIT_COPY.hideNow}
            </Button>
          )}
        </div>
        {strip}
        <Designer
          fill
          label={labels.draftCanvas}
          document={draft as JsonObject}
          onChange={onChange ?? (() => undefined)}
          readOnly={!editable}
          context={context}
          marks={marked}
          lit={lit}
          {...(editable ? { selected, onSelect: select } : { onPick })}
        />
        <p className="shrink-0 text-(length:--cue-text-label) text-fg-muted">{legend}</p>
      </section>
    </div>
  );
}
