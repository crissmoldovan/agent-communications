import { EventControlClient } from '../control/client.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { CasesRunResultV1, WorkflowCasesListResultV1, WorkflowCaseV1 } from '../runtime/workflow/cases.ts';
import type { ExamplesResultV1 } from '../runtime/workflow/examples.ts';

/*
 * A workflow's test cases (0.37.0 round 3, design 2026-10-29-describe-test-bench §2.4): list them, show one, add,
 * replace and remove one, forget the real ones. A case can hold a real message, so every one of these is the person's,
 * from the app or their terminal: the CLI refuses the event service's MCP server, an agent's shell and, on macOS, a
 * process the app did not start, before anything is asked; the owner takes them only from the person's origin; and no
 * MCP tool calls any of them.
 */

interface Options {
  readonly stateDir?: string | undefined;
  /** Who is asking, as the CLI found it: the terminal, or the app. */
  readonly origin: PersonSetupOrigin;
}

function client(options: Options): EventControlClient {
  return new EventControlClient({ stateDir: options.stateDir, clientName: options.origin });
}

/** The workflow's cases, oldest first, each with its last result. */
export async function workflowCasesList(ruleId: string, options: Options): Promise<WorkflowCasesListResultV1> {
  return (await client(options).request('workflow-cases-list', { ruleId })) as WorkflowCasesListResultV1;
}

/** One case. */
export async function workflowCaseShow(caseId: string, options: Options): Promise<WorkflowCaseV1> {
  return (await client(options).request('workflow-case-show', { caseId })) as WorkflowCaseV1;
}

/** Adds a case (`WorkflowCaseInputV1`) to a workflow; at most 200 a workflow. */
export async function workflowCaseAdd(ruleId: string, input: unknown, options: Options): Promise<WorkflowCaseV1> {
  return (await client(options).request('workflow-case-add', { ruleId, input })) as WorkflowCaseV1;
}

/** Replaces a case's fields; its last result goes with them. */
export async function workflowCaseUpdate(caseId: string, input: unknown, options: Options): Promise<WorkflowCaseV1> {
  return (await client(options).request('workflow-case-update', { caseId, input })) as WorkflowCaseV1;
}

/** Removes one case. */
export async function workflowCaseRemove(
  caseId: string,
  options: Options,
): Promise<{ readonly caseId: string; readonly removed: true }> {
  return (await client(options).request('workflow-case-remove', { caseId })) as {
    readonly caseId: string;
    readonly removed: true;
  };
}

/** Removes every case of the workflow copied from a real message (Forget real messages, §2.2). */
export async function workflowCasesForgetReal(
  ruleId: string,
  options: Options,
): Promise<{ readonly ruleId: string; readonly forgotten: number }> {
  return (await client(options).request('workflow-cases-forget-real', { ruleId })) as {
    readonly ruleId: string;
    readonly forgotten: number;
  };
}

/**
 * Runs cases (§2.3): the kept ones by id, all of a workflow's, or cases given inline, on the document given or the
 * workflow's latest version. Nothing is sent, started or written but each kept case's last result, when `keep` says so.
 */
export async function workflowCasesRun(
  ruleId: string | undefined,
  request: unknown,
  options: Options,
): Promise<CasesRunResultV1> {
  return (await client(options).request('workflow-cases-run', {
    ...(ruleId === undefined ? {} : { ruleId }),
    request,
  })) as CasesRunResultV1;
}

/**
 * Real examples (§3.5): the event service's own record of the trigger's accounts (`hits: null`), or the app's search
 * hits, each classified against the workflow's trigger. The event service never talks to Gmail or Slack itself.
 */
export async function workflowExamples(request: unknown, options: Options): Promise<ExamplesResultV1> {
  return (await client(options).request('workflow-examples', { request })) as ExamplesResultV1;
}
