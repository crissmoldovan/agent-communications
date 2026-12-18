/*
 * Every case run in batches (hand-over design 2026-11-22 §7, plan X2): one after another, at most 5 cases and 48 KiB of
 * request a batch; a batch the event service refuses as too large for one frame (its words, whatever the code) is halved and sent
 * again, down to one case; a case still refused alone is too big to run here. The fake event service here refuses any
 * request over a size the test sets, as the control frame would, and otherwise answers each case with a made-up run.
 * Nothing runs; every case is made up.
 */
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Call, CliResult } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { TEST_COPY } from '../screens/workflows/test/copy.ts';
import { casesLine } from '../screens/workflows/test/review-line.ts';
import { FRAME_TOO_LARGE_WORDS, tooLargeForFrame } from '../screens/workflows/test/run-batched.ts';
import {
  RUN_BATCH_BYTES,
  RUN_BATCH_CASES,
  runBatched,
  runInline,
  useCases,
} from '../screens/workflows/test/use-cases.ts';
import type { CasesRunRequestV1, WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import { casesService, ran, step, written } from './cases-bridge.ts';
import { createFakeBridge, type FakeBridge, failed, ok } from './fake-bridge.ts';
import { renderTestPanel } from './test-panel-harness.tsx';
import { REMINDERS } from './workflow-bridge.ts';

/**
 * The event service's refusal of an answer too large for one frame, as Rust gives it: every events failure is
 * `CLI_FAILED`, exit 65, with the CLI's words — the control server's — as its message.
 */
const TOO_LARGE = failed('CLI_FAILED', 'the answer is too large for one frame', null, 65);

type RunCall = Extract<Call, { kind: 'eventsWorkflowCasesRun' }>;

const ENCODER = new TextEncoder();
const bytes = (value: unknown) => ENCODER.encode(JSON.stringify(value)).length;

/** A made-up case whose message is `length` characters long. */
const sized = (name: string, length: number): WorkflowCaseInputV1 =>
  written(name, 'tell', {
    message: { ...written(name, 'tell').message, text: `${name} ${'x'.repeat(Math.max(0, length - name.length - 1))}` },
  });

/**
 * A bridge whose `workflow cases run` refuses a request over `most` bytes as the app hears it from Rust (`TOO_LARGE`),
 * and otherwise answers each case, kept by id or given inline, with a passing run named after it.
 */
function frameBridge(most: number): { bridge: FakeBridge; sent: { request: CasesRunRequestV1; refused: boolean }[] } {
  const sent: { request: CasesRunRequestV1; refused: boolean }[] = [];
  const bridge = createFakeBridge({
    async cli(call): Promise<CliResult> {
      if (call.kind !== 'eventsWorkflowCasesRun') return failed('APP_NOT_BUILT', `no fixture answers ${call.kind}`);
      const { request } = call as RunCall;
      const refused = bytes(request) > most;
      sent.push({ request: JSON.parse(JSON.stringify(request)), refused });
      if (refused) return TOO_LARGE;
      const results =
        request.cases !== null
          ? request.cases.map((input) => ran(input.name, [step('tell', 'notify', 'sent')]))
          : // By id, answered out of order: the results find their keys by the id.
            [...(request.caseIds ?? [])]
              .reverse()
              .map((caseId) => ({ ...ran(`kept ${caseId}`, [step('tell', 'notify', 'sent')]), caseId }));
      return ok({ results, passed: results.length, failed: 0, realJudgeCalls: 0 });
    },
  });
  return { bridge, sent };
}

const DOCUMENT = REMINDERS as JsonObject;

/** The call for a batch: inline on the draft, or the kept cases by id. */
const callFor = (cases: readonly WorkflowCaseInputV1[] | null, caseIds: readonly string[] | null): Call =>
  cases !== null
    ? {
        kind: 'eventsWorkflowCasesRun',
        ruleId: null,
        request: { document: DOCUMENT, caseIds: null, cases: [...cases], realJudges: false, keep: false },
      }
    : {
        kind: 'eventsWorkflowCasesRun',
        ruleId: 'reminders',
        request: { document: DOCUMENT, caseIds: [...(caseIds ?? [])], cases: null, realJudges: false, keep: true },
      };

const inline = (inputs: readonly WorkflowCaseInputV1[]) =>
  inputs.map((input, at) => ({ key: `case-${at}`, input, caseId: null }));

describe('every case run in batches', () => {
  it('knows the event service’s refusal by its words, whatever the code', () => {
    // The words of packages/events-daemon's control server, pinned.
    expect(FRAME_TOO_LARGE_WORDS).toBe('the answer is too large for one frame');
    expect(tooLargeForFrame(TOO_LARGE)).toBe(true);
    expect(tooLargeForFrame(failed('CLI_FAILED', 'events: the answer is too large for one frame', null, 65))).toBe(
      true,
    );
    expect(tooLargeForFrame(failed('FRAME_TOO_LARGE', 'the request is malformed'))).toBe(false);
    expect(tooLargeForFrame(failed('CLI_FAILED', 'This workflow has no step tell.', null, 65))).toBe(false);
    expect(tooLargeForFrame({ status: 'thrown', message: 'the answer is too large for one frame' })).toBe(false);
  });

  it('12 cases go in three batches of at most 5, one after another, each result under its own key', async () => {
    const { bridge, sent } = frameBridge(64 * 1024);
    const inputs = Array.from({ length: 12 }, (_each, at) => sized(`Case ${at + 1}`, 40));
    const { results, tooBig, problem } = await runBatched(bridge, callFor, inline(inputs));
    expect(RUN_BATCH_CASES).toBe(5);
    expect(sent.map((each) => each.request.cases?.length)).toEqual([5, 5, 2]);
    expect(sent.every((each) => !each.refused)).toBe(true);
    expect(tooBig).toEqual([]);
    expect(problem).toBeNull();
    expect([...results.keys()]).toEqual(inputs.map((_each, at) => `case-${at}`));
    expect(inputs.map((_input, at) => results.get(`case-${at}`)?.name)).toEqual(inputs.map((input) => input.name));
  });

  it('a batch holds at most 48 KiB of request, the document with it', async () => {
    const { bridge, sent } = frameBridge(64 * 1024);
    // Three of these with the document pass 48 KiB; two do not.
    const inputs = Array.from({ length: 6 }, (_each, at) => sized(`Long ${at + 1}`, 20_000));
    const { results } = await runBatched(bridge, callFor, inline(inputs));
    expect(RUN_BATCH_BYTES).toBe(48 * 1024);
    expect(sent.map((each) => each.request.cases?.length)).toEqual([2, 2, 2]);
    expect(
      sent.every(
        (each) => bytes({ kind: 'eventsWorkflowCasesRun', ruleId: null, request: each.request }) <= RUN_BATCH_BYTES,
      ),
    ).toBe(true);
    expect(results.size).toBe(6);
  });

  it('a batch refused as too large is halved and sent again until it fits', async () => {
    // The frame takes two of these at a time, never three.
    const one = bytes(sized('Case 1', 2000));
    const { bridge, sent } = frameBridge(bytes(DOCUMENT) + 2 * one + 400);
    const inputs = Array.from({ length: 6 }, (_each, at) => sized(`Case ${at + 1}`, 2000));
    const { results, tooBig, problem } = await runBatched(bridge, callFor, inline(inputs));
    // 5 refused → 3 refused → 2 and 1; then 2; then the sixth.
    expect(sent.map((each) => [each.request.cases?.length, each.refused])).toEqual([
      [5, true],
      [3, true],
      [2, false],
      [1, false],
      [2, false],
      [1, false],
    ]);
    expect(tooBig).toEqual([]);
    expect(problem).toBeNull();
    expect([...results.keys()].sort()).toEqual(inputs.map((_each, at) => `case-${at}`).sort());
    expect(inputs.map((_input, at) => results.get(`case-${at}`)?.name)).toEqual(inputs.map((input) => input.name));
  });

  it('a case too large alone is too big to run here; the others still run', async () => {
    const { bridge } = frameBridge(bytes(DOCUMENT) + 6000);
    const inputs = [sized('Short 1', 100), sized('Huge', 12_000), sized('Short 2', 100)];
    const { results, tooBig, problem } = await runBatched(bridge, callFor, inline(inputs));
    expect(tooBig).toEqual(['case-1']);
    expect(problem).toBeNull();
    expect([...results.keys()].sort()).toEqual(['case-0', 'case-2']);
  });

  it('kept cases by id: their results come back by id, in any order', async () => {
    const { bridge, sent } = frameBridge(64 * 1024);
    const ids = Array.from({ length: 7 }, (_each, at) => `c_${String(at).padStart(16, '0')}`);
    const { results } = await runBatched(
      bridge,
      callFor,
      ids.map((caseId) => ({ key: caseId, input: null, caseId })),
    );
    expect(sent.map((each) => each.request.caseIds)).toEqual([ids.slice(0, 5), ids.slice(5)]);
    expect(sent.every((each) => each.request.cases === null && each.request.keep)).toBe(true);
    for (const id of ids) expect(results.get(id)?.caseId).toBe(id);
  });

  it('a batch that fails another way says why, and the batches after it still run', async () => {
    let calls = 0;
    const bridge = createFakeBridge({
      async cli(call) {
        calls += 1;
        const { request } = call as RunCall;
        if (calls === 1) return failed('CASE', 'This workflow has no step tell for the case to pass or end at.');
        const results = (request.cases ?? []).map((input) => ran(input.name, []));
        return ok({ results, passed: 0, failed: 0, realJudgeCalls: 0 });
      },
    });
    const inputs = Array.from({ length: 7 }, (_each, at) => sized(`Case ${at + 1}`, 40));
    const { results, problem } = await runBatched(bridge, callFor, inline(inputs));
    expect(calls).toBe(2);
    expect(problem).toBe('This workflow has no step tell for the case to pass or end at.');
    expect([...results.keys()]).toEqual(['case-5', 'case-6']);
  });

  it('runInline runs in batches, its results in the order given; one too big says so', async () => {
    const { bridge, sent } = frameBridge(64 * 1024);
    const inputs = Array.from({ length: 12 }, (_each, at) => sized(`Case ${at + 1}`, 40));
    const { results, problem } = await runInline(bridge, DOCUMENT, inputs);
    expect(sent.map((each) => each.request.cases?.length)).toEqual([5, 5, 2]);
    expect(results.map((each) => each.name)).toEqual(inputs.map((each) => each.name));
    expect(problem).toBeNull();

    const small = frameBridge(bytes(DOCUMENT) + 6000);
    const tooBig = await runInline(small.bridge, DOCUMENT, [sized('Short', 100), sized('Huge', 12_000)]);
    expect(tooBig.results.map((each) => each.name)).toEqual(['Short']);
    expect(tooBig.problem).toBe(TEST_COPY.tooBig);
  });

  it('the Test panel’s run batches kept and held cases alike, and marks one too big to run', async () => {
    const service = casesService(
      Array.from({ length: 7 }, (_each, at) => sized(`Kept ${at + 1}`, at === 3 ? 12_000 : 40)),
    );
    // The frame refuses a request over this: the long one alone.
    const most = bytes(DOCUMENT) + 6000;
    const plain = service.bridge.cli.bind(service.bridge);
    const sizes: number[] = [];
    service.bridge.cli = async (call) => {
      if (call.kind === 'eventsWorkflowCasesRun') {
        const { request } = call as RunCall;
        // A run by id carries no message: it is the answer, with each case's, that would not fit the frame.
        const weight =
          request.cases !== null
            ? bytes(request)
            : bytes(request) +
              service.kept
                .filter((each) => request.caseIds?.includes(each.id))
                .reduce((sum, each) => sum + bytes(each.message), 0);
        sizes.push(request.cases?.length ?? request.caseIds?.length ?? 0);
        if (weight > most) return TOO_LARGE;
      }
      return plain(call);
    };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <BridgeProvider bridge={service.bridge}>{children}</BridgeProvider>
    );
    const { result } = renderHook(() => useCases({ ruleId: 'reminders', saved: true }), { wrapper });
    act(() => result.current.open());
    await waitFor(() => expect(result.current.rows).toHaveLength(7));
    await act(async () => {
      await result.current.run(DOCUMENT, null);
    });
    const long = result.current.rows[3]?.key as string;
    // 5 refused → 3 refused → 2 (the long one among them) refused → 1 and the long one alone; 2; then the last 2.
    expect(sizes.slice(0, 1)).toEqual([5]);
    expect(sizes.every((size) => size <= 5)).toBe(true);
    expect(result.current.tooBigFor(DOCUMENT)).toEqual(new Set([long]));
    const results = result.current.resultsFor(DOCUMENT);
    expect(results.has(long)).toBe(false);
    expect(result.current.rows.filter((row) => row.key !== long).every((row) => results.has(row.key))).toBe(true);
  });

  it('the review’s line: all at once, or, when that answer is too large, listed and run by id in batches', async () => {
    const service = casesService(
      Array.from({ length: 7 }, (_each, at) => sized(`Kept ${at + 1}`, 40)),
      { run: (input) => ran(input.name, [step('tell', 'notify', 'sent')], { passed: input.name !== 'Kept 2' }) },
    );
    // At once, as before: one run of every case.
    expect(await casesLine(service.bridge, 'reminders', DOCUMENT)).toBe(TEST_COPY.review(6, 7));
    expect(service.runs).toHaveLength(1);
    expect(service.runs[0]?.request.caseIds).toBeNull();

    // An answer for all of them too large for one frame: they are listed, then run by id, five at a time.
    const plain = service.bridge.cli.bind(service.bridge);
    service.bridge.cli = async (call) =>
      call.kind === 'eventsWorkflowCasesRun' && (call as RunCall).request.caseIds === null ? TOO_LARGE : plain(call);
    service.runs.length = 0;
    expect(await casesLine(service.bridge, 'reminders', DOCUMENT)).toBe(TEST_COPY.review(6, 7));
    expect(service.runs.map((each) => each.request.caseIds?.length)).toEqual([5, 2]);
    expect(service.runs.every((each) => each.request.keep)).toBe(true);
  });

  it('on the panel, Run all marks the one too big to run on its row, and the rest as they ran', async () => {
    const service = casesService([sized('Short', 40), sized('Huge', 12_000)]);
    const plain = service.bridge.cli.bind(service.bridge);
    service.bridge.cli = async (call) => {
      if (call.kind === 'eventsWorkflowCasesRun') {
        const { request } = call as RunCall;
        const huge = service.kept.find((each) => each.name === 'Huge')?.id;
        if (huge !== undefined && request.caseIds?.includes(huge)) return TOO_LARGE;
      }
      return plain(call);
    };
    const { container } = renderTestPanel(service.bridge, DOCUMENT);
    const rowOf = (name: string) =>
      [...container.querySelectorAll<HTMLElement>('[data-case]')].find(
        (row) => row.querySelector('[data-slot="case-name"]')?.textContent === name,
      );
    await waitFor(() => expect(rowOf('Huge')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: TEST_COPY.runAll }));
    await waitFor(() =>
      expect(rowOf('Huge')?.querySelector('[data-slot="case-mark"]')?.textContent).toBe(TEST_COPY.tooBig),
    );
    expect(rowOf('Huge')?.querySelector('[data-slot="case-mark"]')?.getAttribute('data-verdict')).toBe('error');
    expect(rowOf('Short')?.querySelector('[data-slot="case-mark"]')?.textContent).toBe('Passes');
  });
});
