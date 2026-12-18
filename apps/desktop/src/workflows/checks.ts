/**
 * What the designer finds wrong with a workflow before it may be saved (workflows design §11.3): the event service's own
 * `checkFlow` over its flow — a step no arrow reaches, a cycle, a split whose branches meet, an event a step cannot
 * raise, a field missing — and what the designer knows beside it: a condition that looks for nothing, a step that
 * delivers to a target the workflow does not hold, a Linear team or state not chosen. Each names its step. A straight
 * line, with no flow, is checked as the rule editor checks it (`draftChecks`), not here.
 *
 * None of this is the event service's last word: it checks the version again when it is saved and enabled.
 *
 * While Claude Stream is off (design 2026-11-19-no-claude-stream-for-now §4), each step that works only through it is
 * marked "Needs Claude Stream": the event service refuses to approve or turn on a workflow that holds one. The mark keeps
 * the workflow from Review and approve, not from Save draft. Native sessions (design 2026-11-21 §5, §7.10) made Start a
 * session, Find a session, a wait on one and a delivery to the session the steps found Agent Comms' own: only a delivery
 * to a session found by its folder still needs Claude Stream. Edit files outside a worktree this run makes is one more
 * problem, which keeps it from Save too, as the event service refuses it at approval (`ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE`).
 *
 * A Linear step's value its team no longer has (design 2026-11-22-describe-linear §12) — a status, a project, a label or
 * an assignee, from what the editor read of the team (`linear-gone.ts`) — is one more problem, marked `gone`: it keeps
 * the workflow from Review and approve, as activation would refuse it, and not from Save draft.
 */
import { CLAUDE_STREAM_COPY } from '../claude-stream.ts';
import { isObject, type Json, type JsonObject, targetsIn } from '../rule-editor/model.ts';
import { targetKinds, targetOf } from './canvas.ts';
import { SETTINGS_COPY } from './copy.ts';
import { checkFlow } from './flow.ts';
import { goneByStep, type LinearReads } from './linear-gone.ts';

export interface DesignerProblem {
  readonly stepId: string | null;
  readonly message: string;
  /**
   * The event service's own check said it (`checkFlow`), in its words: the workflow's settings leave its lines about
   * the workflow out while it has no steps, and say how to add one instead (round 3, the owner's second look).
   */
  readonly checker?: true;
  /** It needs Claude Stream, which is off: approving is refused for it, saving is not. */
  readonly stream?: true;
  /** A value its Linear team no longer has: approving is refused for it, saving is not. */
  readonly gone?: true;
}

/**
 * Whether a step works only through Claude Stream (§4): delivering into a session it finds by its folder. Finding or
 * starting a session, waiting on one, and delivering to the session the flow found or to a lane's session are native
 * sessions' (design 2026-11-21 §5), as the event service now has them.
 */
export function needsClaudeStream(document: JsonObject, step: JsonObject): boolean {
  if (step.kind !== 'deliver') return false;
  const target = targetOf(document, step);
  if (target?.kind !== 'session' || !isObject(target.find)) return false;
  return typeof target.find.lane !== 'string' && target.find.flow !== true;
}

/** The words of the one session problem the designer knows before approval (design 2026-11-21 §9.1, `#step-fix`). */
export const SESSION_CHECK_COPY = {
  editNeedsWorktree: 'Edit files needs a worktree this run makes',
} as const;

/** Whether a Start a session step may edit files where no Make a worktree step of this run made the worktree (W6). */
export function editsOutsideRunWorktree(step: JsonObject): boolean {
  return (
    step.kind === 'start-session' &&
    step.mode === 'acceptEdits' &&
    !(isObject(step.in) && Object.hasOwn(step.in, 'worktree'))
  );
}

/** The leaves of a condition, each a test of a field. */
function leaves(condition: Json | undefined): JsonObject[] {
  if (!isObject(condition)) return [];
  if (Array.isArray(condition.all)) return condition.all.flatMap(leaves);
  if (Array.isArray(condition.any)) return condition.any.flatMap(leaves);
  if (condition.not !== undefined) return leaves(condition.not);
  return [condition];
}

const VALUED = new Set(['contains', 'equals', 'notEquals', 'startsWith', 'endsWith', 'domainIs']);

/** The designer's own checks of one step, beside `checkFlow`'s. */
function stepChecks(document: JsonObject, stepId: string, step: JsonObject): DesignerProblem[] {
  const problems: DesignerProblem[] = [];
  const say = (message: string) => problems.push({ stepId, message });
  if (step.kind === 'condition')
    for (const leaf of leaves(step.when))
      if (typeof leaf.op === 'string' && VALUED.has(leaf.op) && leaf.value === '')
        say('Say what the condition looks for.');
  if (editsOutsideRunWorktree(step)) say(SESSION_CHECK_COPY.editNeedsWorktree);
  if (step.kind === 'deliver' && isObject(step.target) && step.target.targetId !== '') {
    const target = targetOf(document, step);
    if (target === null) say('It delivers to a target this workflow does not hold.');
    else if (target.kind === 'linear' || target.kind === 'linear-change') {
      const team = isObject(target.team) ? target.team : {};
      if (team.id === '' || team.key === '') say('Choose the Linear team.');
      if (isObject(target.state) && target.state.id === '') say('Choose the Linear state it moves the issue to.');
      if (isObject(target.comment) && target.comment.text === '') say('Write the comment.');
      const rules = isObject(target.priority) && Array.isArray(target.priority.rules) ? target.priority.rules : [];
      if (
        rules.some(
          (rule) =>
            isObject(rule) && leaves(rule.when).some((leaf) => VALUED.has(String(leaf.op)) && leaf.value === ''),
        )
      )
        say(SETTINGS_COPY.linear.ruleEmpty);
    }
  }
  return problems;
}

/**
 * Everything wrong with `document`'s flow, each with its step; empty for a straight line, or a flow that passes. With
 * `streamOff`, each step that needs Claude Stream is one more.
 */
export function designerChecks(
  document: JsonObject,
  options: { readonly streamOff?: boolean; readonly linear?: LinearReads | null } = {},
): DesignerProblem[] {
  if (!isObject(document.flow)) return [];
  const problems: DesignerProblem[] = [];
  const checked = checkFlow(document.flow, targetKinds(document));
  if (!checked.ok)
    for (const problem of checked.problems)
      problems.push({ stepId: problem.stepId, message: problem.message, checker: true });
  const steps = isObject(document.flow.steps) ? document.flow.steps : {};
  for (const [stepId, step] of Object.entries(steps))
    if (isObject(step)) {
      problems.push(...stepChecks(document, stepId, step));
      if (options.streamOff === true && needsClaudeStream(document, step))
        problems.push({ stepId, message: CLAUDE_STREAM_COPY.needs, stream: true });
    }
  if (options.linear != null)
    for (const [stepId, { key, gone }] of goneByStep(document, options.linear))
      for (const part of gone)
        problems.push({ stepId, message: SETTINGS_COPY.linear.goneNamed(part.name, key), gone: true });
  const source = isObject(document.source) ? document.source : {};
  if (!Array.isArray(source.accountIds) || source.accountIds.length === 0)
    problems.push({ stepId: null, message: 'Name the account it watches.' });
  if (targetsIn(document).some((target) => typeof target.targetId !== 'string' || target.targetId === ''))
    problems.push({ stepId: null, message: 'A target has no id.' });
  return problems;
}

/** How many problems each step has, by its id. */
export function problemsByStep(problems: readonly DesignerProblem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const problem of problems)
    if (problem.stepId !== null) counts.set(problem.stepId, (counts.get(problem.stepId) ?? 0) + 1);
  return counts;
}
