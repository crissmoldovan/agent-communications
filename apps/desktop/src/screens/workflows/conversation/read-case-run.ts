/**
 * `workflow cases run`'s answer (0.37 round 3 §2.3), read at the window's edge: each case's run — whether the trigger
 * matched, the path, each step's outcome and "would" lines, whether it passed, where it went another way, and the
 * error of a case that could not run. A field of the wrong type is a shape the app does not know.
 */
import type { CaseResultV1, CasesRunResultV1 } from '../../../workflows/conversation-types.ts';
import { readTestStep, UnknownShapeError } from '../../../workflows/types.ts';

type Fields = Record<string, unknown>;

function refuse(what: string): never {
  throw new UnknownShapeError(`${what} is not a shape the app knows`);
}

function object(value: unknown, what: string): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : refuse(what);
}

function text(value: unknown, what: string): string {
  return typeof value === 'string' ? value : refuse(what);
}

function textOrNull(value: unknown, what: string): string | null {
  return value === null ? null : text(value, what);
}

function whole(value: unknown, what: string): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : refuse(what);
}

function flag(value: unknown, what: string): boolean {
  return typeof value === 'boolean' ? value : refuse(what);
}

function items(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : refuse(what);
}

/** One case's run. */
export function readCaseResult(value: unknown, what = 'case result'): CaseResultV1 {
  const fields = object(value, what);
  const ranOn = object(fields.ranOn, `${what}.ranOn`);
  // The trigger's clauses a case that didn't start missed: absent from a result kept before them.
  const unmet =
    fields.unmet === undefined
      ? []
      : items(fields.unmet, `${what}.unmet`)
          .slice(0, 10)
          .map((clause) => object(clause, `${what}.unmet`));
  return {
    caseId: textOrNull(fields.caseId ?? null, `${what}.caseId`),
    name: text(fields.name, `${what}.name`),
    ranOn: {
      version: ranOn.version === null ? null : whole(ranOn.version, `${what}.ranOn.version`),
      digest: text(ranOn.digest, `${what}.ranOn.digest`),
    },
    started: flag(fields.started, `${what}.started`),
    path: items(fields.path, `${what}.path`).map((step) => text(step, `${what}.path`)),
    steps: items(fields.steps, `${what}.steps`).map((step, at) => readTestStep(step, `${what}.steps[${at}]`)),
    passed: flag(fields.passed, `${what}.passed`),
    wentWrongAt: textOrNull(fields.wentWrongAt ?? null, `${what}.wentWrongAt`),
    error: textOrNull(fields.error ?? null, `${what}.error`),
    realJudgeCalls: whole(fields.realJudgeCalls ?? 0, `${what}.realJudgeCalls`),
    ...(unmet.length === 0 ? {} : { unmet }),
  };
}

/** `workflow cases run --json`. */
export function readCasesRun(data: unknown): CasesRunResultV1 {
  const fields = object(data, 'workflow cases run');
  return {
    results: items(fields.results, 'workflow cases run.results').map((result, at) =>
      readCaseResult(result, `workflow cases run.results[${at}]`),
    ),
    passed: whole(fields.passed, 'workflow cases run.passed'),
    failed: whole(fields.failed, 'workflow cases run.failed'),
    realJudgeCalls: whole(fields.realJudgeCalls, 'workflow cases run.realJudgeCalls'),
  };
}
