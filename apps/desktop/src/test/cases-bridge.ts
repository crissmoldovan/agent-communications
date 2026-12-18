/**
 * A fake event service that keeps a workflow's test cases (0.37 round 3 §2.2–§2.4), for the Test panel's, real
 * examples' and the simpler version's tests: `workflow cases list|show|add|update|remove|forget-real` over cases held in
 * memory, and `workflow cases run` answered by the test — by default, every case ends where it expects, on the path
 * `run` gives. Every call is recorded; nothing runs, and no model is asked.
 */
import type { Call } from '../ipc.ts';
import type {
  CaseResultV1,
  CasesRunRequestV1,
  WorkflowCaseInputV1,
  WorkflowCaseV1,
} from '../workflows/conversation-types.ts';
import type { Fixture } from './fake-bridge.ts';
import type { EditorService } from './rule-editor-bridge.ts';
import { workflowService } from './workflow-bridge.ts';

type Of<K extends Call['kind']> = Extract<Call, { kind: K }>;

/** A step of a run, as `workflow cases run` gives it. */
export const step = (stepId: string, kind: string, outcome: string, would = `Would ${stepId}`) => ({
  stepId,
  kind,
  outcome,
  would: [{ text: would, kind: 'plain' as const }],
  events: [],
});

/** A case's run, from its path: started, passing or not, with where it went another way. */
export function ran(
  name: string,
  path: readonly ReturnType<typeof step>[],
  fields: Partial<CaseResultV1> = {},
): CaseResultV1 {
  return {
    caseId: null,
    name,
    ranOn: { version: null, digest: 'a'.repeat(64) },
    started: path.length > 0,
    path: path.map((each) => each.stepId),
    steps: path as unknown as CaseResultV1['steps'],
    passed: true,
    wentWrongAt: null,
    error: null,
    realJudgeCalls: 0,
    ...fields,
  };
}

/** A case written by the person: a Slack message from Sam in #reports, ending at `end`. */
export function written(
  name: string,
  end: string | null,
  fields: Partial<WorkflowCaseInputV1> = {},
): WorkflowCaseInputV1 {
  return {
    name,
    message: {
      type: 'slack.message.posted',
      from: 'Sam',
      where: 'reports',
      subject: null,
      text: `${name}\nSecond line`,
      attachments: [],
      account: null,
    },
    answers: {},
    realJudges: false,
    expect: end === null ? { kind: 'not-started' } : { kind: 'ends-at', step: end, through: [] },
    source: { kind: 'written' },
    ...fields,
  };
}

export interface CasesService extends EditorService {
  /** The cases kept, by workflow, as the event service holds them now. */
  readonly kept: WorkflowCaseV1[];
  /** Each `workflow cases run` request, with the workflow it named. */
  readonly runs: { ruleId: string | null; request: CasesRunRequestV1 }[];
}

let counter = 0;

/**
 * The designer's fake service with `cases` kept for their workflows, and `run` answering each case of a run: its input,
 * and the id it is kept under (null for one given inline). Without `run`, every case passes with no steps.
 */
export function casesService(
  cases: readonly (WorkflowCaseInputV1 & { ruleId?: string })[] = [],
  options: {
    workflows?: readonly Record<string, unknown>[];
    run?: (input: WorkflowCaseInputV1, caseId: string | null, request: CasesRunRequestV1) => CaseResultV1;
    fixtures?: Partial<Record<Call['kind'], Fixture>>;
  } = {},
): CasesService {
  const kept: WorkflowCaseV1[] = cases.map(({ ruleId, ...input }) => ({
    ...input,
    id: `c_${(counter++).toString(16).padStart(16, '0')}`,
    ruleId: ruleId ?? 'reminders',
    createdAt: '2026-10-29T10:00:00.000Z',
    updatedAt: '2026-10-29T10:00:00.000Z',
    last: null,
  }));
  const runs: CasesService['runs'] = [];
  const answer = options.run ?? ((input) => ran(input.name, []));
  const service = workflowService(options.workflows, {
    eventsWorkflowCasesList: (call: Call) => {
      const { ruleId } = call as Of<'eventsWorkflowCasesList'>;
      return { ruleId, cases: kept.filter((each) => each.ruleId === ruleId) };
    },
    eventsWorkflowCaseShow: (call: Call) =>
      kept.find((each) => each.id === (call as Of<'eventsWorkflowCaseShow'>).caseId),
    eventsWorkflowCaseAdd: (call: Call) => {
      const { ruleId, input } = call as Of<'eventsWorkflowCaseAdd'>;
      const added: WorkflowCaseV1 = {
        ...input,
        id: `c_${(counter++).toString(16).padStart(16, '0')}`,
        ruleId,
        createdAt: '2026-10-29T11:00:00.000Z',
        updatedAt: '2026-10-29T11:00:00.000Z',
        last: null,
      };
      kept.push(added);
      return added;
    },
    eventsWorkflowCaseUpdate: (call: Call) => {
      const { caseId, input } = call as Of<'eventsWorkflowCaseUpdate'>;
      const at = kept.findIndex((each) => each.id === caseId);
      const before = kept[at] as WorkflowCaseV1;
      const changed = { ...before, ...input, updatedAt: '2026-10-29T12:00:00.000Z' };
      kept.splice(at, 1, changed);
      return changed;
    },
    eventsWorkflowCaseRemove: (call: Call) => {
      const { caseId } = call as Of<'eventsWorkflowCaseRemove'>;
      kept.splice(
        kept.findIndex((each) => each.id === caseId),
        1,
      );
      return { caseId, removed: true };
    },
    eventsWorkflowCasesForgetReal: (call: Call) => {
      const { ruleId } = call as Of<'eventsWorkflowCasesForgetReal'>;
      const before = kept.length;
      for (let at = kept.length - 1; at >= 0; at -= 1)
        if (kept[at]?.ruleId === ruleId && kept[at]?.source.kind === 'real') kept.splice(at, 1);
      return { ruleId, forgotten: before - kept.length };
    },
    eventsWorkflowCasesRun: (call: Call) => {
      const { ruleId, request } = call as Of<'eventsWorkflowCasesRun'>;
      runs.push({ ruleId, request: JSON.parse(JSON.stringify(request)) });
      const asked: { input: WorkflowCaseInputV1; caseId: string | null }[] =
        request.cases !== null
          ? request.cases.map((input) => ({ input, caseId: null }))
          : kept
              .filter((each) => each.ruleId === ruleId && (request.caseIds?.includes(each.id) ?? true))
              .map(({ id, ruleId: _rule, createdAt: _c, updatedAt: _u, last: _l, ...input }) => ({
                input,
                caseId: id,
              }));
      const results = asked.map(({ input, caseId }) => ({ ...answer(input, caseId, request), caseId }));
      return {
        results,
        passed: results.filter((each) => each.passed).length,
        failed: results.filter((each) => !each.passed).length,
        realJudgeCalls: 0,
      };
    },
    ...options.fixtures,
  });
  return { ...service, kept, runs };
}
