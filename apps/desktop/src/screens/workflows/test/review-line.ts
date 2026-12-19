/**
 * What the review says of a workflow's test cases (0.37 round 3 §2.5; board `workflow-review.html`): how many pass on
 * the version it would switch on, run with no real judge — "3 of 3 test cases pass" — or "No test cases", which the
 * review offers to add one to. Kept apart from the designer, so the workflow's page can say it without loading the
 * canvas.
 */
import type { Bridge } from '../../../ipc.ts';
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { flowOfDocument } from '../../../workflows/canvas.ts';
import { readCasesRun } from '../conversation/read-case-run.ts';
import { TEST_COPY } from './copy.ts';
import { readCasesList } from './read-cases.ts';
import { runBatched, tooLargeForFrame } from './run-batched.ts';

/** A document as a case runs on it: a straight line written out as the flow it already is (W2). */
export function runnable(document: JsonObject): JsonObject {
  return isObject(document.flow)
    ? document
    : { ...document, flow: flowOfDocument(document).flow as unknown as JsonObject };
}

/**
 * The review's line of the test cases, or null when they could not be run, and the review says nothing of them. All of
 * them at once; when their answer is too large for one frame (hand-over design 2026-11-22 §7), listed and run by id in
 * batches instead.
 */
export async function casesLine(bridge: Bridge, ruleId: string, document: JsonObject): Promise<string | null> {
  const tried = runnable(document);
  try {
    const reply = await bridge.cli({
      kind: 'eventsWorkflowCasesRun',
      ruleId,
      request: { document: tried, caseIds: null, cases: null, realJudges: false, keep: true },
    });
    if (tooLargeForFrame(reply)) return await lineInBatches(bridge, ruleId, tried);
    if (reply.status !== 'ok') return null;
    const run = readCasesRun(reply.data);
    return run.results.length === 0 ? TEST_COPY.reviewNone : TEST_COPY.review(run.passed, run.results.length);
  } catch {
    return null;
  }
}

/** The line from the cases run by id in batches: null unless every one of them ran. */
async function lineInBatches(bridge: Bridge, ruleId: string, tried: JsonObject): Promise<string | null> {
  const listed = await bridge.cli({ kind: 'eventsWorkflowCasesList', ruleId });
  if (listed.status !== 'ok') return null;
  const ids = readCasesList(listed.data).map((each) => each.id);
  if (ids.length === 0) return TEST_COPY.reviewNone;
  const { results, tooBig, problem } = await runBatched(
    bridge,
    (_cases, caseIds) => ({
      kind: 'eventsWorkflowCasesRun',
      ruleId,
      request: { document: tried, caseIds: [...(caseIds ?? [])], cases: null, realJudges: false, keep: true },
    }),
    ids.map((id) => ({ key: id, input: null, caseId: id })),
  );
  if (problem !== null || tooBig.length > 0 || results.size !== ids.length) return null;
  return TEST_COPY.review([...results.values()].filter((result) => result.passed).length, ids.length);
}
