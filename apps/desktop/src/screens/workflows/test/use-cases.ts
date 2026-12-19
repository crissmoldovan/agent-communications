/**
 * A workflow's test cases in the editor (0.37 round 3 §2.2–§2.5): the cases the event service keeps for a saved
 * workflow, read when the Test panel first needs them, and the cases held in the editor for one never saved, which
 * its first save stores — a case kept from Describe it's questions (§1.8) and one made in the Test panel alike. Each
 * case is added, changed and removed through the person's own calls (`workflow cases …`, no MCP tool), and run on the
 * draft as it stands with `workflow cases run`: nothing is sent, started or written beyond a kept case's last result.
 *
 * The results of the last runs are the draft's: a run on another draft puts them away, so a mark on a case is always
 * the draft's as the canvas shows it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import { type Bridge, type Call, type CliResult, errorMessage } from '../../../ipc.ts';
import { canonical, type JsonObject } from '../../../rule-editor/model.ts';
import type {
  CaseResultV1,
  CasesRunRequestV1,
  WorkflowCaseInputV1,
  WorkflowCaseV1,
} from '../../../workflows/conversation-types.ts';
import type { KeptCase } from '../conversation/PlayedCase.tsx';
import { TEST_COPY } from './copy.ts';
import { readCase, readCasesList, readForgotten } from './read-cases.ts';
import { runnable } from './review-line.ts';
import { runBatched } from './run-batched.ts';

export { RUN_BATCH_BYTES, RUN_BATCH_CASES, type RunEntry, runBatched } from './run-batched.ts';

/** One case as the panel lists it: kept by the event service, or held for the workflow's first save. */
export interface CaseRow {
  /** The case's id, or `held:<n>` for one held. */
  readonly key: string;
  readonly input: WorkflowCaseInputV1;
  /** As the event service keeps it; null while it is held. */
  readonly kept: WorkflowCaseV1 | null;
}

/** A kept case as it is added or updated: its fields without ids, times or result. */
export function inputOf(kept: WorkflowCaseV1): WorkflowCaseInputV1 {
  const { id: _id, ruleId: _rule, createdAt: _created, updatedAt: _updated, last: _last, ...input } = kept;
  return input;
}

type Reply = CliResult | { status: 'thrown'; message: string };

async function ask(bridge: Bridge, call: Parameters<Bridge['cli']>[0]): Promise<Reply> {
  try {
    return await bridge.cli(call);
  } catch (error) {
    return { status: 'thrown', message: errorMessage(error) };
  }
}

/** Why a call came to nothing, in words. */
function why(reply: Reply): string {
  if (reply.status === 'failed') return [reply.message, reply.hint].filter(Boolean).join(' ');
  if (reply.status === 'thrown') return reply.message;
  return TEST_COPY.unreadable;
}

/** A run of cases given inline on `tried`, kept nowhere. */
const inlineRun =
  (tried: JsonObject) =>
  (cases: readonly WorkflowCaseInputV1[] | null): Call => ({
    kind: 'eventsWorkflowCasesRun',
    ruleId: null,
    request: { document: tried, caseIds: null, cases: cases ?? [], realJudges: false, keep: false },
  });

/**
 * Runs cases given inline on `document`, kept nowhere, in batches: each one's result in the order given, or why one
 * could not run — the event service's words, or that one is too big to run here.
 */
export async function runInline(
  bridge: Bridge,
  document: JsonObject,
  inputs: readonly WorkflowCaseInputV1[],
): Promise<{ results: readonly CaseResultV1[]; problem: string | null }> {
  const { results, tooBig, problem } = await runBatched(
    bridge,
    inlineRun(runnable(document)),
    inputs.map((input, at) => ({ key: String(at), input, caseId: null })),
  );
  return {
    results: inputs.flatMap((_input, at) => {
      const result = results.get(String(at));
      return result === undefined ? [] : [result];
    }),
    problem: problem ?? (tooBig.length > 0 ? TEST_COPY.tooBig : null),
  };
}

export interface CasesOptions {
  /** The workflow: what its cases are kept under. */
  readonly ruleId: string;
  /** Whether a version of it is saved: until then its cases are held in the editor. */
  readonly saved: boolean;
}

export function useCases({ ruleId, saved }: CasesOptions) {
  const bridge = useBridge();
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [kept, setKept] = useState<readonly WorkflowCaseV1[]>([]);
  const [held, setHeldState] = useState<readonly { key: string; input: WorkflowCaseInputV1 }[]>([]);
  const heldNow = useRef(held);
  const setHeld = useCallback((change: (before: typeof held) => typeof held) => {
    heldNow.current = change(heldNow.current);
    setHeldState(heldNow.current);
  }, []);
  const [problem, setProblem] = useState<string | null>(null);
  // The results of the last runs, with the draft they ran on (canonical): another draft's are not this one's. The cases
  // too big to run here, on that draft, beside them.
  const [results, setResults] = useState<{
    ranOn: string;
    byKey: ReadonlyMap<string, CaseResultV1>;
    tooBig: ReadonlySet<string>;
  }>({ ranOn: '', byKey: new Map(), tooBig: new Set() });
  const [running, setRunning] = useState(false);
  const nextHeld = useRef(1);
  // Whether the panel has asked for the cases, and whether the first save is storing the held ones.
  const wanted = useRef(false);
  const storing = useRef(false);

  const load = useCallback(async () => {
    if (!saved) {
      setState('ready');
      return;
    }
    setState('loading');
    const reply = await ask(bridge, { kind: 'eventsWorkflowCasesList', ruleId });
    if (reply.status !== 'ok') {
      setProblem(why(reply));
      setState('failed');
      return;
    }
    try {
      setKept(readCasesList(reply.data));
      setProblem(null);
      setState('ready');
    } catch {
      setProblem(TEST_COPY.unreadable);
      setState('failed');
    }
  }, [bridge, ruleId, saved]);

  /** The panel needs the cases: read them once. */
  const open = useCallback(() => {
    wanted.current = true;
    if (state === 'idle') void load();
  }, [load, state]);

  // A workflow saved for the first time reads its cases again, once its held ones are stored.
  useEffect(() => {
    if (saved && wanted.current && !storing.current) void load();
  }, [saved, load]);

  const rows: readonly CaseRow[] = useMemo(
    () => [
      ...kept.map((each) => ({ key: each.id, input: inputOf(each), kept: each })),
      ...held.map((each) => ({ key: each.key, input: each.input, kept: null })),
    ],
    [kept, held],
  );

  const forget = (key: string) =>
    setResults((before) => {
      if (!before.byKey.has(key) && !before.tooBig.has(key)) return before;
      const byKey = new Map(before.byKey);
      byKey.delete(key);
      const tooBig = new Set(before.tooBig);
      tooBig.delete(key);
      return { ...before, byKey, tooBig };
    });

  /** Adds a case: to the workflow when one is saved, held for its first save until then. */
  const add = async (input: WorkflowCaseInputV1): Promise<KeptCase> => {
    if (!saved) {
      const key = `held:${nextHeld.current++}`;
      setHeld((before) => [...before, { key, input }]);
      return 'held';
    }
    const reply = await ask(bridge, { kind: 'eventsWorkflowCaseAdd', ruleId, input });
    if (reply.status !== 'ok') {
      setProblem(why(reply));
      return 'failed';
    }
    try {
      const added = readCase(reply.data);
      setKept((before) => [...before.filter((each) => each.id !== added.id), added]);
      return 'added';
    } catch {
      // Kept, though its answer could not be read: the list read again shows it.
      if (wanted.current) void load();
      return 'added';
    }
  };

  /** Replaces a case's fields; its last result is put away, as it no longer says what the case does. */
  const update = async (key: string, input: WorkflowCaseInputV1): Promise<boolean> => {
    forget(key);
    if (key.startsWith('held:')) {
      setHeld((before) => before.map((each) => (each.key === key ? { key, input } : each)));
      return true;
    }
    const reply = await ask(bridge, { kind: 'eventsWorkflowCaseUpdate', caseId: key, input });
    if (reply.status !== 'ok') {
      setProblem(why(reply));
      return false;
    }
    try {
      const changed = readCase(reply.data);
      setKept((before) => before.map((each) => (each.id === key ? changed : each)));
    } catch {
      void load();
    }
    return true;
  };

  const remove = async (key: string): Promise<boolean> => {
    forget(key);
    if (key.startsWith('held:')) {
      setHeld((before) => before.filter((each) => each.key !== key));
      return true;
    }
    const reply = await ask(bridge, { kind: 'eventsWorkflowCaseRemove', caseId: key });
    if (reply.status !== 'ok') {
      setProblem(why(reply));
      return false;
    }
    setKept((before) => before.filter((each) => each.id !== key));
    return true;
  };

  /** Forget real messages (§2.2): every case of the workflow made from a real message goes; how many went. */
  const forgetReal = async (): Promise<number | null> => {
    const real = (input: WorkflowCaseInputV1) => input.source.kind === 'real';
    const wasHeld = heldNow.current.filter((each) => real(each.input)).length;
    setHeld((before) => before.filter((each) => !real(each.input)));
    if (!saved) return wasHeld;
    const reply = await ask(bridge, { kind: 'eventsWorkflowCasesForgetReal', ruleId });
    if (reply.status !== 'ok') {
      setProblem(why(reply));
      return null;
    }
    let forgotten = 0;
    try {
      forgotten = readForgotten(reply.data);
    } catch {
      forgotten = kept.filter((each) => real(each)).length;
    }
    setKept((before) => before.filter((each) => !real(each)));
    return forgotten + wasHeld;
  };

  /**
   * Runs `keys` (every case, for null) on `document`, in batches (hand-over design §7): a saved workflow's kept cases by
   * id, each one's last result written; a new one's held cases inline, kept nowhere. No judge is asked for real: in this
   * build the event service cannot charge a judge's call to a test, so each judge answers as the case says.
   */
  const run = async (document: JsonObject, keys: readonly string[] | null): Promise<void> => {
    const chosen = keys === null ? rows : rows.filter((row) => keys.includes(row.key));
    if (chosen.length === 0 || running) return;
    const tried = runnable(document);
    const ranOn = canonical(tried);
    setRunning(true);
    setProblem(null);
    const call = (cases: readonly WorkflowCaseInputV1[] | null, caseIds: readonly string[] | null): Call => {
      const request: CasesRunRequestV1 =
        cases !== null
          ? { document: tried, caseIds: null, cases, realJudges: false, keep: false }
          : { document: tried, caseIds: caseIds ?? [], cases: null, realJudges: false, keep: true };
      return { kind: 'eventsWorkflowCasesRun', ruleId: cases !== null ? null : ruleId, request };
    };
    const found = await runBatched(
      bridge,
      call,
      chosen.map((row) =>
        row.kept !== null
          ? { key: row.key, input: null, caseId: row.key }
          : { key: row.key, input: row.input, caseId: null },
      ),
    );
    if (found.problem !== null) setProblem(found.problem);
    setResults((before) => {
      const same = before.ranOn === ranOn;
      const byKey = new Map(same ? before.byKey : []);
      const tooBig = new Set(same ? before.tooBig : []);
      for (const [key, result] of found.results) {
        byKey.set(key, result);
        tooBig.delete(key);
      }
      for (const key of found.tooBig) {
        byKey.delete(key);
        tooBig.add(key);
      }
      return { ranOn, byKey, tooBig };
    });
    setRunning(false);
  };

  /**
   * Stores the cases held for the first save, now that the workflow is saved — under `savedAs`, the name it was first
   * saved under when it was named only then (round 4 §1.1) — and what each refused one said.
   */
  const storeHeld = async (savedAs: string = ruleId): Promise<string[]> => {
    const waiting = heldNow.current;
    if (waiting.length === 0) return [];
    storing.current = true;
    const refused: string[] = [];
    const stored: string[] = [];
    for (const { key, input } of waiting) {
      const reply = await ask(bridge, { kind: 'eventsWorkflowCaseAdd', ruleId: savedAs, input });
      if (reply.status === 'ok') stored.push(key);
      else refused.push(reply.status === 'failed' || reply.status === 'thrown' ? reply.message : '');
    }
    setHeld((before) => before.filter((each) => !stored.includes(each.key)));
    storing.current = false;
    if (wanted.current) await load();
    return refused;
  };

  /** The results of the last runs, when they ran on `document` as it stands. */
  const resultsFor = useCallback(
    (document: JsonObject): ReadonlyMap<string, CaseResultV1> =>
      results.ranOn !== '' && results.ranOn === canonical(runnable(document)) ? results.byKey : new Map(),
    [results],
  );

  /** The cases the last runs on `document`, as it stands, found too big to run here. */
  const tooBigFor = useCallback(
    (document: JsonObject): ReadonlySet<string> =>
      results.ranOn !== '' && results.ranOn === canonical(runnable(document)) ? results.tooBig : new Set(),
    [results],
  );

  return {
    state,
    rows,
    problem,
    running,
    open,
    load,
    add,
    update,
    remove,
    forgetReal,
    run,
    storeHeld,
    resultsFor,
    tooBigFor,
  };
}

export type Cases = ReturnType<typeof useCases>;
