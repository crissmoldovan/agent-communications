/**
 * What the draft's marks say (0.37 round 3 §1.1, board 1): each step of the draft against the version saved — new, or
 * changed, by its id and its canonical JSON — and what the conversation says of it: still being decided (a question is
 * about it), asked about (the question showing names it), shown (the agent's reply names it), and its place on a case's
 * path. A mark is said in words in the step's corner as well as by its outline, never by colour alone.
 *
 * Pure: the documents are compared as drawn, a straight line as the graph it already is (W2), so moving a box or a
 * straight line written out as a flow changes nothing.
 */
import type { JsonDocument } from '../ipc.ts';
import { canonical, type JsonObject } from '../rule-editor/model.ts';
import { flowOfDocument } from './canvas.ts';

export type StepChange = 'new' | 'changed' | 'same';

/** Each of the draft's steps against `now`'s: all new when nothing is saved. */
export function compareDrafts(now: JsonDocument | null, draft: JsonDocument): Map<string, StepChange> {
  const steps = (document: JsonDocument) =>
    (flowOfDocument(document as JsonObject).flow.steps ?? {}) as unknown as Readonly<Record<string, unknown>>;
  const before = now === null ? {} : steps(now);
  const after = steps(draft);
  return new Map(
    Object.keys(after).map((id): [string, StepChange] => [
      id,
      !Object.hasOwn(before, id)
        ? 'new'
        : canonical(before[id] as JsonObject) === canonical(after[id] as JsonObject)
          ? 'same'
          : 'changed',
    ]),
  );
}

/** The marks the conversation puts on the draft (the split canvas's `marks`). */
export interface DraftMarks {
  /** Steps an open question is about: drawn dashed. */
  readonly undecided: readonly string[];
  /** The step the question showing is about: highlighted. */
  readonly asked: string | null;
  /** The steps the agent's last reply names (§1.5). */
  readonly highlight: readonly string[];
  /**
   * A case played out (§1.8), or a test case's run (§2.5): each step on its path, numbered from 1, with the outcome it
   * answered when the run says.
   */
  readonly path?: readonly { readonly step: string; readonly n: number; readonly outcome?: string | null }[];
  /** A simpler version's changes (§4.2): each step a change removes, re-points or keeps, by the change's number. */
  readonly numbered?: readonly { readonly step: string; readonly n: number }[];
}

/** One step's marks, as its box draws them. */
export interface StepMark {
  readonly change: 'new' | 'changed' | null;
  readonly undecided: boolean;
  readonly asked: boolean;
  readonly shown: boolean;
  /** Its place on a case's path, or null. */
  readonly n: number | null;
  /** The outcome it answered there, when the run says (a test case's run, §2.5). */
  readonly outcome?: string | null;
  /** The number of the simpler version's change that is about it (§4.2), or null. */
  readonly numbered?: number | null;
  /**
   * The step the page beside the canvas is about — the change the review shows, the suggestion picked — ringed, dashed,
   * all round (boards `workflow-review.html`, `workflow-tools.html`; H1: never a stripe down one edge).
   */
  readonly picked?: boolean;
  /** The step a suggestion is about (board `workflow-tools.html`): "Suggested" above its corner. */
  readonly suggested?: boolean;
}

export const NO_MARK: StepMark = { change: null, undecided: false, asked: false, shown: false, n: null };

/** Every step's marks, by id: those of the comparison and the conversation together. */
export function stepMarks(
  changes: ReadonlyMap<string, StepChange> | null,
  marks: DraftMarks | null,
): Map<string, StepMark> {
  const all = new Map<string, StepMark>();
  const mark = (id: string, change: Partial<StepMark>) => all.set(id, { ...(all.get(id) ?? NO_MARK), ...change });
  for (const [id, change] of changes ?? []) if (change !== 'same') mark(id, { change });
  for (const id of marks?.undecided ?? []) mark(id, { undecided: true });
  if (marks?.asked != null) mark(marks.asked, { asked: true });
  for (const id of marks?.highlight ?? []) mark(id, { shown: true });
  for (const { step, n, outcome } of marks?.path ?? [])
    if (all.get(step)?.n == null) mark(step, { n, outcome: outcome ?? null });
  for (const { step, n } of marks?.numbered ?? []) if (all.get(step)?.numbered == null) mark(step, { numbered: n });
  return all;
}

/** A mark, in words: what a box's corner says. */
export const MARK_WORDS = {
  new: 'New',
  changed: 'Changed',
  undecided: 'Being decided',
  asked: 'Asked about',
  shown: 'It’s showing this',
  suggested: 'Suggested',
  step: (n: number) => `Step ${n} of the case`,
  numbered: (n: number) => `Change ${n}`,
} as const;

/** A path's number as a circled numeral, ① to ⑳, and in brackets past that. */
export function circled(n: number): string {
  return n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : `(${n})`;
}
