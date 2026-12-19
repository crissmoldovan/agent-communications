/**
 * Suggestions in words (board `workflow-tools.html`; W1: steps by their titles, never their ids): each suggestion's
 * row — what it changes, and why — and its Now and After, as the pane shows them. A simpler version's change is said
 * as the wiring it changes ("Find a session → none → Find an idle session", then "… → Make a worktree"); one of
 * Analyse's as the part it rewrites, in the step's words before and after. What a model wrote stays its own: these
 * functions say where a part is, and hand the model's text on to be shown as text.
 */
import { judgeLine, type RulePart, whichMessages } from '../../../events-rules.ts';
import { applySuggestions, isRuleTextPart, partWords, type Suggestion } from '../../../rule-editor/analyse.ts';
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { flowOfDocument, partsText, stepSentence, stepTitle } from '../../../workflows/canvas.ts';
import { outcomeWords } from '../../../workflows/copy.ts';
import type { Proposal } from './use-simpler.ts';

export const SUGGEST_WORDS = {
  remove: (titles: string) => `Remove ${titles}`,
  takenOut: 'Taken out',
  stops: 'it stops',
} as const;

const stepsOf = (document: JsonObject): Readonly<Record<string, JsonObject>> =>
  flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, JsonObject>>;

const titleOf = (document: JsonObject, stepId: string) => {
  const step = stepsOf(document)[stepId];
  return step === undefined ? stepId : stepTitle(document, step);
};

/** A list of titles as a sentence says them: "A", "A and B", "A, B and C". */
function listed(titles: readonly string[]): string {
  if (titles.length <= 1) return titles[0] ?? '';
  return `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}`;
}

/** A simpler version's change, as its row's title: the steps it takes out, by their titles. */
export function proposalTitle(document: JsonObject, proposal: Proposal): string {
  return SUGGEST_WORDS.remove(listed(proposal.steps.map((each) => titleOf(document, each))));
}

/** The first arrow into `stepId`: the step it leaves and the outcome it leaves by; null when nothing leads to it. */
function arrowInto(document: JsonObject, stepId: string): { from: string; outcome: string } | null {
  for (const [from, step] of Object.entries(stepsOf(document))) {
    const next = isObject(step.next) ? step.next : {};
    for (const [outcome, to] of Object.entries(next)) if (to === stepId) return { from, outcome };
  }
  return null;
}

/**
 * A simpler version's change as Now and After: the arrow into the first step it takes out, and where that arrow goes
 * once it is out — "Find a session → none → Find an idle session", then "Find a session → none → Make a worktree". A
 * step nothing leads to is simply taken out.
 */
export function proposalNowAfter(document: JsonObject, proposal: Proposal): { now: string; after: string } {
  const [first] = proposal.steps;
  if (first === undefined) return { now: '', after: SUGGEST_WORDS.takenOut };
  const into = arrowInto(document, first);
  if (into === null)
    return { now: listed(proposal.steps.map((each) => titleOf(document, each))), after: SUGGEST_WORDS.takenOut };
  const way = `${titleOf(document, into.from)} → ${outcomeWords(into.outcome)} → `;
  const after = stepsOf(proposal.document)[into.from];
  const next = isObject(after?.next) ? after.next[into.outcome] : undefined;
  return {
    now: `${way}${titleOf(document, first)}`,
    after:
      typeof next === 'string' && next !== 'end' && stepsOf(proposal.document)[next] !== undefined
        ? `${way}${titleOf(proposal.document, next)}`
        : `${way}${SUGGEST_WORDS.stops}`,
  };
}

/** Where one of Analyse's suggestions is, as its row's title: the step's title, or the part of the workflow it is in. */
export function suggestionTitle(document: JsonObject, suggestion: Suggestion): string {
  const part = partWords(suggestion.part, suggestion.step !== undefined);
  if (suggestion.step === undefined) return part;
  return `${titleOf(document, suggestion.step)}: ${part.charAt(0).toLowerCase()}${part.slice(1)}`;
}

/** The sentence a part of the workflow is said in: the step's own, or the gate's judge or condition. */
function partSentence(document: JsonObject, suggestion: Suggestion): RulePart[] {
  if (suggestion.step !== undefined) return stepSentence(document, suggestion.step);
  return suggestion.part === 'condition' ? whichMessages(document).main : judgeLine(document).main;
}

/**
 * One of Analyse's suggestions as Now and After. A text of its own — a judge's question, a title, what a session is
 * told — is that text, before and after, as written (the model's after is shown as text). A part of the rule text — a
 * condition, a judge's bar, what it looks at — is the part's sentence, before and after it is applied; its rule text
 * is behind Show as text. Null where it is a note, or no longer fits the draft.
 */
export function suggestionNowAfter(
  document: JsonObject,
  suggestion: Suggestion,
):
  | { kind: 'text'; now: string; after: string }
  | { kind: 'words'; now: RulePart[]; after: RulePart[] }
  | { kind: 'rule'; now: string; after: string }
  | null {
  if (suggestion.before === null || suggestion.after === null) return null;
  if (!isRuleTextPart(suggestion.part)) return { kind: 'text', now: suggestion.before, after: suggestion.after };
  const applied = applySuggestions(document, [suggestion]);
  if (applied.notApplied.length > 0) return null;
  const now = partSentence(document, suggestion);
  const after = partSentence(applied.document, suggestion);
  // A sentence that does not say the part (a judge step's says its question, not its bar): the rule text itself.
  if (partsText(now) === partsText(after)) return { kind: 'rule', now: suggestion.before, after: suggestion.after };
  return { kind: 'words', now, after };
}
