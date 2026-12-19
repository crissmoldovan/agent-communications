/**
 * A simpler version is offered only when the test cases still give the same result (0.37 round 3 §4.2): each case is
 * run on the person's version and on the proposal — inline, kept nowhere, no judge asked for real — and the two runs
 * compared case by case: started or not, the same end step (by its id, or, for a rule's change, the step the change
 * removed counting as the one it led to), and the same "would" lines of every step that does something. Nothing here
 * is saved or sent: `workflow cases run` makes no outside call.
 */
import type { Bridge } from '../../../ipc.ts';
import type { JsonObject } from '../../../rule-editor/model.ts';
import type { CaseResultV1, WorkflowCaseInputV1 } from '../../../workflows/conversation-types.ts';
import { runInline } from '../test/use-cases.ts';

/** What checking a proposal came to: how many cases give the same result, how many pass on it, and which differ. */
export interface ProposalCheck {
  readonly same: number;
  readonly total: number;
  /** How many pass on the proposal. */
  readonly passed: number;
  /** The names of the cases whose result differs. */
  readonly differs: readonly string[];
  /** Why the cases could not be run, in words; null when they ran. */
  readonly problem: string | null;
}

/** The kinds that only read or decide: their lines are no part of what a workflow does, and a rule may remove them. */
const READING: ReadonlySet<string> = new Set([
  'condition',
  'judge',
  'route',
  'team',
  'find-session',
  'find-issue',
  'split',
]);

/** What a run does, in words: each step's "would" lines, of the steps that do something, in order. */
function doings(result: CaseResultV1): string[] {
  return result.steps
    .filter((step) => !READING.has(step.kind))
    .map((step) => `${step.stepId}\u0000${step.would.map((part) => part.text).join('')}`);
}

/**
 * Whether `after` (a proposal's run) gives the same result as `before` (the person's version's) — `removed`, the steps
 * a rule's change takes out, or null for a proposal of the agent's, which is compared by id alone.
 */
export function sameResult(before: CaseResultV1, after: CaseResultV1, removed: readonly string[] | null): boolean {
  if (before.error !== null || after.error !== null) return false;
  if (before.started !== after.started) return false;
  if (!before.started) return true;
  const gone = new Set(removed ?? []);
  const endOf = (path: readonly string[]) => path.filter((step) => !gone.has(step)).at(-1) ?? null;
  if (endOf(before.path) !== endOf(after.path)) return false;
  return doings(before).join('\u0001') === doings(after).join('\u0001');
}

/** Each case's runs on both, compared. */
export function compareRuns(
  inputs: readonly WorkflowCaseInputV1[],
  before: readonly CaseResultV1[],
  after: readonly CaseResultV1[],
  removed: readonly string[] | null,
): ProposalCheck {
  const differs: string[] = [];
  let same = 0;
  let passed = 0;
  inputs.forEach((input, index) => {
    const was = before[index];
    const now = after[index];
    if (now?.passed === true && now.error === null) passed += 1;
    if (was !== undefined && now !== undefined && sameResult(was, now, removed)) same += 1;
    else differs.push(input.name);
  });
  return { same, total: inputs.length, passed, differs, problem: null };
}

/** Runs `cases` on `current` and on `proposal`, and compares them (§4.2). */
export async function checkProposal(
  bridge: Bridge,
  current: JsonObject,
  proposal: JsonObject,
  cases: readonly WorkflowCaseInputV1[],
  removed: readonly string[] | null = null,
): Promise<ProposalCheck> {
  const before = await runInline(bridge, current, cases);
  if (before.problem !== null)
    return {
      same: 0,
      total: cases.length,
      passed: 0,
      differs: cases.map((each) => each.name),
      problem: before.problem,
    };
  return checkAgainst(bridge, before.results, proposal, cases, removed);
}

/** Runs `cases` on `proposal` and compares them with the person's version's runs, `before`, already made. */
export async function checkAgainst(
  bridge: Bridge,
  before: readonly CaseResultV1[],
  proposal: JsonObject,
  cases: readonly WorkflowCaseInputV1[],
  removed: readonly string[] | null,
): Promise<ProposalCheck> {
  const after = await runInline(bridge, proposal, cases);
  if (after.problem !== null)
    return { same: 0, total: cases.length, passed: 0, differs: cases.map((each) => each.name), problem: after.problem };
  return compareRuns(cases, before, after.results, removed);
}
