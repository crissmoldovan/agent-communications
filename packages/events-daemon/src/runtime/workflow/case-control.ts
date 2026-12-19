import { CommsError } from '@agentcomms/core';
import { personSetupApprover } from '../../domain/judge-setup.ts';
import { type CaseCipher, WorkflowCaseStore } from '../../store/workflow-cases.ts';
import type { WorkspaceOfAccount } from '../workspace-of.ts';
import { type CaseJudgeFor, runCases } from './case-run.ts';
import {
  caseIdOf,
  parseCaseInput,
  parseCasesRunRequest,
  type WorkflowCasesListResultV1,
  workflowIdOf,
} from './cases.ts';
import { type ExampleDeps, findExamples, parseExamplesRequest } from './examples.ts';

/*
 * The owner's one call for every test-case wire (0.37.0 round 3 §2.4): the person's alone. A case can hold a real
 * message, so a window's call (`caller`) is refused, and so is any client that is not the person's — the terminal, or
 * the app — as runs and projects are; and no MCP tool reaches any of them (§6).
 */

/** The wires this control answers, in the registry's order. */
export const CASE_CONTROL_WIRES: readonly [
  'workflow-cases-list',
  'workflow-case-show',
  'workflow-case-add',
  'workflow-case-update',
  'workflow-case-remove',
  'workflow-cases-forget-real',
  'workflow-cases-run',
  'workflow-examples',
] = Object.freeze([
  'workflow-cases-list',
  'workflow-case-show',
  'workflow-case-add',
  'workflow-case-update',
  'workflow-case-remove',
  'workflow-cases-forget-real',
  'workflow-cases-run',
  'workflow-examples',
] as const);

export interface CaseControlDeps extends Omit<ExampleDeps, 'now'> {
  readonly now?: (() => number) | undefined;
  /** A case's real judges (§2.3): the flow's own judge call on the workflow's budget; none, and they answer as asked. */
  readonly judge?: CaseJudgeFor | null | undefined;
  /** The owner's record cipher (§2.2): a case copied from a real message is kept sealed with it. */
  readonly cipher?: CaseCipher | undefined;
  /** The workspace an account belongs to, for a prompt's frame (WS35). */
  readonly workspaceOf?: WorkspaceOfAccount | undefined;
}

export async function caseControl(
  deps: CaseControlDeps,
  request: {
    readonly operation: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly origin?: string | undefined;
  },
): Promise<unknown> {
  if (Object.hasOwn(request.args, 'caller'))
    throw new CommsError(
      'APPROVAL_REQUIRED',
      "a workflow's test cases are for a person, at a terminal or in the app, not an agent window",
    );
  if (personSetupApprover(request.origin) === null)
    throw new CommsError('APPROVAL_REQUIRED', "a workflow's test cases are your own, from the app or your terminal", {
      details: { reason: 'PERSON_SETUP_ONLY' },
    });
  const args = request.args;
  const only = (...keys: string[]) => {
    for (const key of Object.keys(args))
      if (!keys.includes(key)) throw new CommsError('USAGE', `${request.operation} takes no ${key}`);
  };
  const cases = new WorkflowCaseStore(deps.store, deps.now, deps.cipher);
  switch (request.operation) {
    case 'workflow-cases-list': {
      only('ruleId');
      const ruleId = workflowIdOf(args.ruleId);
      return { ruleId, cases: await cases.list(ruleId) } satisfies WorkflowCasesListResultV1;
    }
    case 'workflow-case-show': {
      only('caseId');
      const caseId = caseIdOf(args.caseId);
      const found = await cases.get(caseId);
      if (found === null) throw new CommsError('NOT_FOUND', `there is no test case ${caseId}`);
      return found;
    }
    case 'workflow-case-add':
      only('ruleId', 'input');
      return cases.add(workflowIdOf(args.ruleId), parseCaseInput(args.input));
    case 'workflow-case-update':
      only('caseId', 'input');
      return cases.update(caseIdOf(args.caseId), parseCaseInput(args.input));
    case 'workflow-case-remove':
      only('caseId');
      return cases.remove(caseIdOf(args.caseId));
    case 'workflow-cases-forget-real': {
      only('ruleId');
      const ruleId = workflowIdOf(args.ruleId);
      return { ruleId, forgotten: cases.forgetReal(ruleId) };
    }
    case 'workflow-cases-run': {
      only('ruleId', 'request');
      const ruleId = args.ruleId === undefined || args.ruleId === null ? null : workflowIdOf(args.ruleId);
      return runCases({
        store: deps.store,
        request: parseCasesRunRequest(args.request),
        ruleId,
        judge: deps.judge ?? null,
        now: deps.now ?? Date.now,
        cipher: deps.cipher,
        workspaceOf: deps.workspaceOf,
      });
    }
    // Real examples (§3.5): the record's messages for the trigger's accounts, or the app's search hits, classified.
    case 'workflow-examples':
      only('request');
      return findExamples({ ...deps, now: deps.now ?? Date.now }, parseExamplesRequest(args.request));
    default:
      throw new CommsError('USAGE', 'the local event control operation is not recognised');
  }
}
