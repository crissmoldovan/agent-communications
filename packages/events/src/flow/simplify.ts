/**
 * A simpler version of a workflow (0.37.0 round 3, design 2026-10-29-describe-test-bench §4.1): the changes that cannot
 * change what it does. A step no path reaches; a condition or a judge whose every outcome goes to the same next step,
 * which decides nothing; the second of two steps in a row of the same kind and the same fields, of a kind with no
 * outside effect (a condition, a judge, Which project?, a find); and a split with one branch. Pure: it reads the
 * document and proposes documents, each change on its own and all of them together, every one checked by `checkFlow`.
 * A step whose output another step or a target reads, or that ticks events, is never removed by the last three rules:
 * removing it could change what they read or what is raised. Nothing is saved: a proposal is only a draft (W21).
 */
import type { CanonicalCondition } from '../conditions/types.ts';
import { canonicalJson } from '../json.ts';
import { describeStep } from '../rules/describe-flow.ts';
import type { DescribableRuleDocument, RulePart } from '../rules/describe-rule.ts';
import { checkFlow } from './check.ts';
import { outcomesOf, reachableFrom, stepOrder, successors } from './graph.ts';
import type { FlowDocumentV1, FlowStep, Next, StepId } from './types.ts';

/** The rules a simpler version follows (§4.1). */
export const SIMPLIFY_RULES: readonly ['unreachable', 'decides-nothing', 'repeated', 'one-branch-split'] =
  Object.freeze(['unreachable', 'decides-nothing', 'repeated', 'one-branch-split'] as const);
export type SimplifyRule = (typeof SIMPLIFY_RULES)[number];

/** A workflow document a simpler version can be found for: one that names its targets, with or without a flow. */
export type SimplifiableRule = DescribableRuleDocument & {
  readonly flow?: FlowDocumentV1 | undefined;
  readonly targets: readonly { readonly targetId: string; readonly version: number; readonly kind: string }[];
};

/** One change: the steps it removes, why in plain words, and the whole document with it made. */
export interface SimplifyProposalV1<T> {
  readonly id: string;
  readonly rule: SimplifyRule;
  readonly steps: readonly StepId[];
  readonly why: string;
  readonly document: T;
}

/** Each change on its own, and every one of them made (null when there is none). */
export interface SimplifyResultV1<T> {
  readonly proposals: readonly SimplifyProposalV1<T>[];
  readonly all: T | null;
}

/** The kinds that only read: two of them in a row asking the same thing answer the same. */
const READING_KINDS: ReadonlySet<FlowStep['kind']> = new Set([
  'condition',
  'judge',
  'route',
  'team',
  'find-session',
  'find-issue',
]);

type Steps = Record<StepId, FlowStep>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function arrows(step: FlowStep): Readonly<Record<string, Next>> {
  return step.kind === 'split' ? {} : (step.next as Readonly<Record<string, Next>>);
}

/** Where an outcome goes: its own arrow, else `otherwise`, else the end of the branch (`end`). */
function target(step: FlowStep, outcome: string): Next {
  const next = arrows(step);
  return (Object.hasOwn(next, outcome) ? next[outcome] : next.otherwise) ?? 'end';
}

/** The steps a string names as `/steps/<id>` or `steps.<id>`: a condition's path, a template's slot. */
function namedIn(text: string, into: Set<StepId>): void {
  for (const match of text.matchAll(/(?:\/steps\/|steps\.)([a-z][a-z0-9-]{0,31})/gu)) into.add(match[1] as StepId);
}

/** Every step a value names: in its strings, and in the fields that name a step by its id. */
function namedSteps(value: unknown, into: Set<StepId>): void {
  if (typeof value === 'string') namedIn(value, into);
  else if (Array.isArray(value)) for (const entry of value) namedSteps(entry, into);
  else if (isRecord(value))
    for (const [key, entry] of Object.entries(value)) {
      if (['project', 'worktree', 'turnEnd', 'sessionIdle', 'step', 'issue'].includes(key) && typeof entry === 'string')
        into.add(entry);
      if (key === 'session' && Array.isArray(entry)) for (const id of entry) if (typeof id === 'string') into.add(id);
      namedSteps(entry, into);
    }
}

/** The steps whose outputs something else reads: another step's fields (not its arrows), a condition, a target. */
function readSteps(rule: SimplifiableRule, steps: Steps, except: StepId): Set<StepId> {
  const read = new Set<StepId>();
  for (const [id, step] of Object.entries(steps)) {
    if (id === except) continue;
    const { next: _next, branches: _branches, ...fields } = step as FlowStep & { next?: unknown; branches?: unknown };
    namedSteps(fields, read);
    if (step.kind === 'condition') conditionPaths(step.when, read);
  }
  namedSteps(rule.targets, read);
  return read;
}

function conditionPaths(condition: CanonicalCondition, into: Set<StepId>): void {
  if ('all' in condition) for (const child of condition.all) conditionPaths(child, into);
  else if ('any' in condition) for (const child of condition.any) conditionPaths(child, into);
  else if ('not' in condition) conditionPaths(condition.not, into);
  else namedIn(condition.path, into);
}

/** Whether a step may go without anything reading it, raising for it or starting at it as a split's branch. */
function removable(rule: SimplifiableRule, steps: Steps, id: StepId): boolean {
  const step = steps[id] as FlowStep;
  if ((step.emit ?? []).length > 0) return false;
  return !readSteps(rule, steps, id).has(id);
}

/** Every arrow and split branch into `from` leads to `to` instead; a split that would hold `to` twice is refused. */
function repoint(steps: Steps, from: StepId, to: Next): Steps | null {
  const changed: Steps = {};
  for (const [id, step] of Object.entries(steps)) {
    if (step.kind === 'split') {
      if (!step.branches.includes(from)) {
        changed[id] = step;
        continue;
      }
      if (to === 'end' || step.branches.includes(to)) return null;
      changed[id] = { ...step, branches: step.branches.map((branch) => (branch === from ? to : branch)) };
      continue;
    }
    const next = arrows(step);
    if (!Object.values(next).includes(from)) {
      changed[id] = step;
      continue;
    }
    changed[id] = {
      ...step,
      next: Object.fromEntries(Object.entries(next).map(([outcome, at]) => [outcome, at === from ? to : at])),
    } as FlowStep;
  }
  return changed;
}

function without(steps: Steps, id: StepId): Steps {
  const { [id]: _gone, ...rest } = steps;
  return rest;
}

/** The arrows into a step, by the steps they come from; a split's branches count. */
function predecessors(steps: Steps, id: StepId): Set<StepId> {
  const found = new Set<StepId>();
  for (const [from, step] of Object.entries(steps)) if (successors(step).includes(id)) found.add(from);
  return found;
}

/** The fields that make two steps ask the same thing: all but their arrows, label and ticked events. */
function asked(step: FlowStep): string {
  const { next: _next, label: _label, emit: _emit, ...fields } = step as FlowStep & { next?: unknown };
  return canonicalJson(fields);
}

interface Change {
  readonly rule: SimplifyRule;
  readonly steps: readonly StepId[];
  readonly flow: FlowDocumentV1;
  readonly why: (say: (id: StepId) => string) => string;
}

/** The changes the rules find in one flow, each made on its own, in the printer's step order. */
function changes(rule: SimplifiableRule, flow: FlowDocumentV1): Change[] {
  const steps = flow.steps as Steps;
  const order = stepOrder(flow);
  const reachable = reachableFrom(steps, [flow.start]);
  // What the steps that can run, and the targets, read: an unreachable step one of them names stays, for checkFlow.
  const readByRunning = readSteps(
    rule,
    Object.fromEntries([...reachable].map((id) => [id, steps[id] as FlowStep])),
    '',
  );
  const found: Change[] = [];
  for (const id of order) {
    const step = steps[id] as FlowStep;
    if (!reachable.has(id)) {
      // A step no path reaches never runs, whatever it is.
      if (readByRunning.has(id)) continue;
      found.push({
        rule: 'unreachable',
        steps: [id],
        flow: { ...flow, steps: without(steps, id) },
        why: (say) => `Nothing leads to "${say(id)}", so it never runs.`,
      });
      continue;
    }
    if (step.kind === 'condition' || step.kind === 'judge') {
      const targets = new Set(outcomesOf(step).map((outcome) => target(step, outcome)));
      const [only] = [...targets];
      if (targets.size !== 1 || only === undefined || only === id || !removable(rule, steps, id)) continue;
      if (only === 'end' && flow.start === id) continue;
      const pointed = repoint(without(steps, id), id, only);
      if (pointed === null) continue;
      found.push({
        rule: 'decides-nothing',
        steps: [id],
        flow: { ...flow, start: flow.start === id ? only : flow.start, steps: pointed },
        why: (say) =>
          `"${say(id)}" ${only === 'end' ? 'ends here' : `goes on to "${say(only)}"`} whatever it answers, so it decides nothing.${
            step.kind === 'judge' ? ' Leaving it out saves a call to the judge on every run.' : ''
          }`,
      });
      continue;
    }
    if (step.kind === 'split' && step.branches.length === 1) {
      const [branch] = step.branches as [StepId];
      if ((step.emit ?? []).length > 0) continue;
      const pointed = repoint(without(steps, id), id, branch);
      if (pointed === null) continue;
      found.push({
        rule: 'one-branch-split',
        steps: [id],
        flow: { ...flow, start: flow.start === id ? branch : flow.start, steps: pointed },
        why: (say) => `"${say(id)}" has one branch, so it can simply go on to "${say(branch)}".`,
      });
    }
  }
  // Two steps in a row asking the same thing: the second answers as the first did, so the first's arrows go past it.
  for (const id of order) {
    const first = steps[id] as FlowStep;
    if (!reachable.has(id) || !READING_KINDS.has(first.kind)) continue;
    for (const secondId of successors(first)) {
      const second = steps[secondId];
      if (second === undefined || secondId === id || secondId === flow.start) continue;
      if (second.kind !== first.kind || asked(second) !== asked(first)) continue;
      if (!removable(rule, steps, secondId)) continue;
      const before = predecessors(steps, secondId);
      if (before.size !== 1 || !before.has(id)) continue;
      const next: Record<string, Next> = { ...arrows(first) };
      for (const outcome of outcomesOf(first))
        if (target(first, outcome) === secondId) next[outcome] = target(second, outcome);
      if (next.otherwise === secondId) delete next.otherwise;
      const changed = without(steps, secondId);
      changed[id] = { ...first, next } as FlowStep;
      found.push({
        rule: 'repeated',
        steps: [secondId],
        flow: { ...flow, steps: changed },
        why: (say) =>
          `"${say(secondId)}" asks the same as "${say(id)}" just before it, so it always answers the same.${
            first.kind === 'judge' || first.kind === 'route' ? ' Leaving it out saves a call on every run.' : ''
          }`,
      });
    }
  }
  return found;
}

/** The flow as `checkFlow` reads it, or null when a change left it one the event service would refuse. */
function checked(rule: SimplifiableRule, flow: FlowDocumentV1): FlowDocumentV1 | null {
  const kinds = Object.fromEntries(rule.targets.map((entry) => [`${entry.targetId}@${entry.version}`, entry.kind]));
  const result = checkFlow(flow, kinds);
  return result.ok ? result.flow : null;
}

function words(parts: readonly RulePart[]): string {
  return parts.map((part) => part.text).join('');
}

/**
 * `simplifyFlow` (§4.1, §4.3): each change the rules find, on its own, as a whole document; and every change made, one
 * after another until none is left, or null when there is none. A workflow without a flow has nothing to simplify.
 */
export function simplifyFlow<T extends SimplifiableRule>(rule: T): SimplifyResultV1<T> {
  const flow = rule.flow;
  if (flow === undefined) return { proposals: [], all: null };
  const say = (id: StepId) => words(describeStep(rule as T & { flow: FlowDocumentV1 }, id));
  const proposals: SimplifyProposalV1<T>[] = [];
  for (const change of changes(rule, flow)) {
    const made = checked(rule, change.flow);
    if (made === null) continue;
    proposals.push({
      id: `p${proposals.length + 1}`,
      rule: change.rule,
      steps: change.steps,
      why: change.why(say),
      document: { ...rule, flow: made },
    });
  }
  if (proposals.length === 0) return { proposals, all: null };
  // Every change made: the first one found, again and again, until the rules find none (at most one a step).
  let current = flow;
  for (let round = 0; round < Object.keys(flow.steps).length; round += 1) {
    const next = changes(rule, current)
      .map((change) => checked(rule, change.flow))
      .find((made) => made !== null);
    if (next === undefined || next === null) break;
    current = next;
  }
  return { proposals, all: { ...rule, flow: current } };
}
