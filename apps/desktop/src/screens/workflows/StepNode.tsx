/**
 * A box on the designer's canvas (workflows design §11.3): cue-ui's `NodeCard`, its frame toned by what the step is —
 * the trigger an input, a step that stays in Agent Comms processing, one that acts outside it an output — with its
 * connectors where the flow's direction puts them (the owner's word, 2026-11-04): read down, its input on its top edge
 * and its outcomes side by side along its foot, each `NodeHandle` on the bottom edge under its own words; read across,
 * its input on its left and, down its right, a row per outcome with its handle. An outcome no wire leaves is marked
 * "Stops": that branch ends there. A step that raises events carries a small mark with how many are ticked, and one
 * the checks refuse a warning chip. The gate's boxes (what starts the workflow, which messages, its judge, what it
 * keeps) say their part in the rule editor's own sentences.
 *
 * A step's title is what it is ("Find a session", the screens rework, board `designer.html`), and under it, quieter, its
 * label or what it does in plain words (`describeStep`'s sentence, two lines at most, whole on hover) — never its id
 * (W1). A box is set in the app's sans at its body size, not the card's small mono. On the split canvas's draft (§1.1) a step carries its marks — new, changed, being
 * decided, asked about, shown by the agent, its place on a case's path — each said in words above its corner as well as
 * by its outline (dashed while being decided, ringed while asked about or shown), never by colour alone. Its id, its label and what its sentence quotes are the workflow author's text — or
 * a model's, in a draft Describe it brought back — shown as text; nothing a sender wrote is on a box.
 */
import { Chip } from '@cueplusplus/ui';
import { type FlowHandleTone, NodeCard, NodeHandle } from '@cueplusplus/ui/flow';
import { type Node, type NodeProps, Position } from '@xyflow/react';
import { Radio, TriangleAlert } from 'lucide-react';
import { createContext, useContext } from 'react';
import type { AccountNames } from '../../account-aliases.ts';
import { aliasOf } from '../../account-aliases.ts';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { judgeLine, watches, whatsKept, whichMessages } from '../../events-rules.ts';
import type { JsonObject } from '../../rule-editor/model.ts';
import { type GateBox, type HandleView, IN, OUT, partsText, type StepBox } from '../../workflows/canvas.ts';
import { circled, MARK_WORDS, type StepMark } from '../../workflows/compare.ts';
import { CANVAS_COPY, outcomeWords } from '../../workflows/copy.ts';
import type { LayoutDirection } from '../../workflows/layout.ts';
import { Sentence } from '../events/parts.tsx';
import { StepWords } from './StepWords.tsx';

/** What every box reads beside its own data: the workflow, for the gate's sentences, and the accounts' names. */
export const BoxContext = createContext<{ document: JsonObject; names: AccountNames }>({
  document: {},
  names: new Map(),
});

/** The marks a step's title carries: the events it raises, and what the checks found. */
function Marks({ emits, problems }: { emits: number; problems: number }) {
  return (
    <>
      {emits === 0 ? null : (
        <Chip
          tone="accent"
          data-slot="emit-mark"
          aria-label={CANVAS_COPY.emits(emits)}
          title={CANVAS_COPY.emits(emits)}
        >
          <Radio aria-hidden="true" className="size-(--cue-icon-sm)" />
          {emits}
        </Chip>
      )}
      {problems === 0 ? null : (
        <Chip
          tone="warn"
          data-slot="step-problems"
          aria-label={CANVAS_COPY.problems(problems)}
          title={CANVAS_COPY.problems(problems)}
        >
          <TriangleAlert aria-hidden="true" className="size-(--cue-icon-sm)" />
        </Chip>
      )}
    </>
  );
}

const ROW = 'relative flex min-h-0 flex-1 items-center gap-(--cue-space-2) px-(--cue-space-3)';

/** A box's face: the app's sans at the body size, over `NodeCard`'s mono label size. */
const FACE = 'font-sans text-(length:--cue-text-body)';

/** `NodeCard`'s body fills the box, so what is last in it — the outcomes of a box read down — sits on its bottom edge. */
export const FILLED = '[&>[data-slot=node-card-body]]:min-h-0 [&>[data-slot=node-card-body]]:flex-1';

/** Where a box takes its arrow in: its top, the flow read down (the default); its left, read across. */
export function inSide(direction: LayoutDirection | undefined): Position {
  return direction === 'right' ? Position.Left : Position.Top;
}

/** Where a box sends its arrows out: its bottom edge, the flow read down (the default); its right, read across. */
export function outSide(direction: LayoutDirection | undefined): Position {
  return direction === 'right' ? Position.Right : Position.Bottom;
}

/**
 * A box's outcomes along its foot, the flow read down: side by side, each its words — "Stops" over them where no wire
 * leaves it — and its handle under them on the box's bottom edge, so each wire leaves downward from the words that name
 * it. Each takes an equal share of the box, which `boxWidth` makes wide enough for them.
 */
export function OutcomeFoot({
  handles,
  tone,
}: {
  handles: readonly HandleView[];
  tone: (handle: HandleView) => FlowHandleTone;
}) {
  if (handles.length === 0) return null;
  return (
    <div data-slot="step-outcomes" className="flex shrink-0">
      {handles.map((handle) => (
        <div
          key={handle.id}
          data-outcome={handle.id}
          className={`relative flex min-w-0 flex-1 flex-col items-center justify-end gap-(--cue-space-1) px-(--cue-space-1) pb-(--cue-space-2) text-(length:--cue-text-ui) ${handle.wired ? 'text-fg' : 'text-fg-muted'}`}
        >
          {handle.stops ? (
            <Chip tone="neutral" variant="tag" data-slot="stops">
              {CANVAS_COPY.stops}
            </Chip>
          ) : null}
          <span title={handle.words} className="max-w-full truncate">
            {handle.words}
          </span>
          <NodeHandle
            type="source"
            position={Position.Bottom}
            id={handle.id}
            tone={tone(handle)}
            aria-label={handle.words}
          />
        </div>
      ))}
    </div>
  );
}

/** An outcome's handle on the designer's canvas: `otherwise` muted, every other the accent. */
const outcomeTone = (handle: HandleView): FlowHandleTone => (handle.id === 'otherwise' ? 'muted' : 'accent');

/** A step's marks on the draft, in words above its corner: outside the box, so its height is the layout's. */
function DraftMarks({ mark }: { mark: StepMark }) {
  const said: { word: string; tone: 'ok' | 'warn' | 'neutral' | 'accent' | 'info' }[] = [];
  if (mark.change === 'new') said.push({ word: MARK_WORDS.new, tone: 'ok' });
  // A change is no problem: the accent's tone, as the boards draw "changed" (`workflow-review.html`).
  if (mark.change === 'changed') said.push({ word: MARK_WORDS.changed, tone: 'accent' });
  // A step asked about says that alone (board `describe.html`): it is being decided, and shown, because it is asked.
  if (mark.undecided && !mark.asked) said.push({ word: MARK_WORDS.undecided, tone: 'neutral' });
  if (mark.asked) said.push({ word: MARK_WORDS.asked, tone: 'accent' });
  if (mark.shown && !mark.asked) said.push({ word: MARK_WORDS.shown, tone: 'info' });
  if (mark.suggested === true) said.push({ word: MARK_WORDS.suggested, tone: 'accent' });
  if (said.length === 0 && mark.n === null && mark.numbered == null) return null;
  return (
    <span
      data-slot="step-marks"
      className="pointer-events-none absolute right-0 bottom-full mb-(--cue-space-1) flex flex-wrap justify-end gap-(--cue-space-1)"
    >
      {mark.n === null ? null : (
        <Chip tone="accent" data-slot="path-mark" aria-label={MARK_WORDS.step(mark.n)} title={MARK_WORDS.step(mark.n)}>
          {circled(mark.n)}
        </Chip>
      )}
      {mark.numbered == null ? null : (
        <Chip
          tone="warn"
          data-slot="change-mark"
          aria-label={MARK_WORDS.numbered(mark.numbered)}
          title={MARK_WORDS.numbered(mark.numbered)}
        >
          {circled(mark.numbered)}
        </Chip>
      )}
      {mark.n === null || mark.outcome == null ? null : (
        <Chip tone="neutral" variant="tag" data-slot="path-outcome">
          {outcomeWords(mark.outcome)}
        </Chip>
      )}
      {said.map(({ word, tone }) => (
        <Chip key={word} tone={tone} variant="tag" data-mark={word}>
          {word}
        </Chip>
      ))}
    </span>
  );
}

/**
 * A step's outline for its marks: dashed while being decided, ringed while asked about or shown, and ringed dashed in
 * the accent all round while the page beside it is about it (`picked`) — never a stripe down one edge (H1).
 */
function markOutline(mark: StepMark): string {
  // Asked about is ringed as the board draws it: dashed, in the accent, all round.
  const ringed = mark.picked === true || mark.asked;
  const ring = !mark.asked && mark.shown ? 'ring-2 ring-info' : '';
  const picked = ringed ? 'outline-2 outline-accent outline-dashed outline-offset-2' : '';
  return `${mark.undecided && !ringed ? 'outline-dashed' : ''} ${ring} ${picked}`.trim();
}

/** A step's box: its title, its id and label, then each outcome with its handle. */
export function StepNode({ data, selected }: NodeProps<Node<StepBox, 'step'>>) {
  const { names } = useContext(BoxContext);
  const sentence = partsText(data.sentence);
  const { mark } = data;
  const across = data.direction === 'right';
  return (
    <>
      <DraftMarks mark={mark} />
      <NodeCard
        tone={data.tone}
        state={selected ? 'selected' : data.lit ? 'live' : 'idle'}
        data-step={data.stepId}
        data-lit={data.lit ? 'true' : undefined}
        data-change={mark.change ?? undefined}
        data-undecided={mark.undecided ? 'true' : undefined}
        data-asked={mark.asked ? 'true' : undefined}
        data-shown={mark.shown ? 'true' : undefined}
        data-path={mark.n ?? undefined}
        data-picked={mark.picked === true ? 'true' : undefined}
        className={`flex h-full w-full flex-col ${FILLED} ${FACE} ${markOutline(mark)}`}
        // The card paints its frame's colour itself: the accent, for the step the page is about.
        {...(mark.picked === true || mark.asked ? { style: { outlineColor: 'var(--cue-accent)' } } : {})}
      >
        <NodeHandle type="target" position={inSide(data.direction)} id={IN} tone="muted" />
        {/* The title's band (screens rework, board `designer.html`): what the step is, ruled off as `NodeCard`'s header is. */}
        <div
          data-slot="step-title"
          className="flex shrink-0 items-center gap-(--cue-space-2) border-border border-b px-(--cue-space-3) py-(--cue-space-2)"
        >
          <span className="min-w-0 flex-1 truncate font-semibold text-fg">{data.title}</span>
          <Marks emits={data.emits} problems={data.problems} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col py-(--cue-space-1)">
          {/* Its own words, quieter: its label when it has one, else what it does — never its id (W1). */}
          <div data-slot="step-words" className="px-(--cue-space-3) text-(length:--cue-text-ui) text-fg-muted">
            {data.label === null ? (
              <span title={sentence} className="line-clamp-2">
                <StepWords parts={data.sentence} names={names} />
              </span>
            ) : (
              <span title={sentence} className="line-clamp-2">
                <UntrustedText text={data.label} />
              </span>
            )}
          </div>
          {across
            ? data.handles.map((handle) => (
                <div
                  key={handle.id}
                  data-outcome={handle.id}
                  className={`${ROW} justify-end text-(length:--cue-text-ui) ${handle.wired ? 'text-fg' : 'text-fg-muted'}`}
                >
                  {handle.stops ? (
                    <Chip tone="neutral" variant="tag" data-slot="stops">
                      {CANVAS_COPY.stops}
                    </Chip>
                  ) : null}
                  <span className="truncate">{handle.words}</span>
                  <NodeHandle
                    type="source"
                    position={Position.Right}
                    id={handle.id}
                    tone={outcomeTone(handle)}
                    aria-label={handle.words}
                  />
                </div>
              ))
            : null}
        </div>
        {across ? null : <OutcomeFoot handles={data.handles} tone={outcomeTone} />}
      </NodeCard>
    </>
  );
}

/** One of the gate's boxes: its part of the workflow in the rule editor's sentence, and its one way on. */
export function GateNode({ data, selected }: NodeProps<Node<GateBox, 'gate'>>) {
  const { document, names } = useContext(BoxContext);
  const line =
    data.part === 'trigger'
      ? watches(document, (id) => aliasOf(names, id))
      : data.part === 'condition'
        ? whichMessages(document)
        : data.part === 'judge'
          ? judgeLine(document)
          : whatsKept(document);
  return (
    <NodeCard
      tone={data.tone}
      state={selected ? 'selected' : 'idle'}
      data-gate={data.part}
      className={`flex h-full w-full flex-col ${FACE}`}
      header={<span className="truncate font-semibold text-fg">{data.title}</span>}
    >
      {data.part === 'trigger' ? null : (
        <NodeHandle type="target" position={inSide(data.direction)} id={IN} tone="muted" />
      )}
      <div className="flex h-full min-h-0 flex-col justify-center px-(--cue-space-3) py-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted">
        <span className="line-clamp-3">
          <Sentence parts={line.main} names={names} />
        </span>
      </div>
      <NodeHandle type="source" position={outSide(data.direction)} id={OUT} tone={data.wired ? 'accent' : 'muted'} />
    </NodeCard>
  );
}
