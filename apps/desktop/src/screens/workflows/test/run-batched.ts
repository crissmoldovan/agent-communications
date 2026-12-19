/**
 * Every case run in batches (hand-over design 2026-11-22 §7): at most 5 cases and 48 KiB of request a batch, one after
 * another; a batch the event service refuses as too large for one control frame is halved and sent again, down to one
 * case, and one still refused alone is too big to run here. The Test panel's runs, the runs inline (a case form's try,
 * a simpler version's check, keeping Discover's messages) and the review's line all go through it.
 */
import { type Bridge, type Call, type CliResult, errorMessage } from '../../../ipc.ts';
import type { CaseResultV1, WorkflowCaseInputV1 } from '../../../workflows/conversation-types.ts';
import { readCasesRun } from '../conversation/read-case-run.ts';
import { TEST_COPY } from './copy.ts';

type Reply = CliResult | { status: 'thrown'; message: string };

async function ask(bridge: Bridge, call: Call): Promise<Reply> {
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

/**
 * The most cases a run sends at once, and the most bytes of request JSON, the document with them (hand-over design
 * 2026-11-22 §7): well inside the control frame's 64 KiB either way, for a request and for what comes back.
 */
export const RUN_BATCH_CASES = 5;
export const RUN_BATCH_BYTES = 48 * 1024;

/**
 * What the event service says of an answer too large for one control frame: packages/events-daemon's control server
 * (`src/control/server.ts`) answers `FRAME_TOO_LARGE` with these words. The events CLI prints no error JSON, and Rust
 * reads every events failure as `CLI_FAILED` (exit 65) with the CLI's words as its message, so the app knows it by these
 * words, whatever the code.
 */
export const FRAME_TOO_LARGE_WORDS = 'the answer is too large for one frame';

/** Whether a reply is the event service's refusal of an answer too large for one frame. */
export function tooLargeForFrame(reply: CliResult | { status: 'thrown'; message: string }): boolean {
  return reply.status === 'failed' && reply.message.includes(FRAME_TOO_LARGE_WORDS);
}

const ENCODER = new TextEncoder();
const bytesOf = (value: unknown) => ENCODER.encode(JSON.stringify(value)).length;

/** One case to run: given inline (`input`), or kept and run by its id (`caseId`); `key` is what its result is kept by. */
export interface RunEntry {
  readonly key: string;
  readonly input: WorkflowCaseInputV1 | null;
  readonly caseId: string | null;
}

/**
 * The entries in batches of at most `RUN_BATCH_CASES` and `RUN_BATCH_BYTES`, in their order: the kept ones by id, then
 * the ones given inline, never both in one batch. A single entry over the bytes is a batch of its own.
 */
function batchesOf(
  call: (cases: readonly WorkflowCaseInputV1[] | null, caseIds: readonly string[] | null) => Call,
  entries: readonly RunEntry[],
): RunEntry[][] {
  const byId = entries.filter((entry) => entry.caseId !== null);
  const given = entries.filter((entry) => entry.caseId === null && entry.input !== null);
  const batches: RunEntry[][] = [];
  for (const [group, base, weigh] of [
    [byId, bytesOf(call(null, [])), (entry: RunEntry) => bytesOf(entry.caseId)],
    [given, bytesOf(call([], null)), (entry: RunEntry) => bytesOf(entry.input)],
  ] as const) {
    let batch: RunEntry[] = [];
    let size = base;
    for (const entry of group) {
      // Each one after the first adds a comma, counted with it.
      const more = weigh(entry) + 1;
      if (batch.length > 0 && (batch.length >= RUN_BATCH_CASES || size + more > RUN_BATCH_BYTES)) {
        batches.push(batch);
        batch = [];
        size = base;
      }
      batch.push(entry);
      size += more;
    }
    if (batch.length > 0) batches.push(batch);
  }
  return batches;
}

/**
 * Runs `entries` in batches, one after another (hand-over design §7): at most 5 cases and 48 KiB of request each, the
 * call for each built by `call` — inline cases, or kept ones by id. A batch the event service refuses as too large for
 * one frame (its words, `FRAME_TOO_LARGE_WORDS`) is split in half and sent again, down to one case; one still refused alone is too big
 * to run here (`tooBig`). Every other refusal is said (`problem`, the last one), and the batches after it still run.
 * Each result is kept under its entry's key: by its case's id, or, given inline, by its place in the batch.
 */
export async function runBatched(
  bridge: Bridge,
  call: (cases: readonly WorkflowCaseInputV1[] | null, caseIds: readonly string[] | null) => Call,
  entries: readonly RunEntry[],
): Promise<{ results: ReadonlyMap<string, CaseResultV1>; tooBig: readonly string[]; problem: string | null }> {
  const results = new Map<string, CaseResultV1>();
  const tooBig: string[] = [];
  let problem: string | null = null;
  const callFor = (batch: readonly RunEntry[]): Call =>
    batch[0]?.caseId === null
      ? call(
          batch.flatMap((entry) => (entry.input === null ? [] : [entry.input])),
          null,
        )
      : call(
          null,
          batch.flatMap((entry) => (entry.caseId === null ? [] : [entry.caseId])),
        );
  const send = async (batch: readonly RunEntry[]): Promise<void> => {
    const reply = await ask(bridge, callFor(batch));
    if (tooLargeForFrame(reply)) {
      if (batch.length === 1) {
        tooBig.push((batch[0] as RunEntry).key);
        return;
      }
      const half = Math.ceil(batch.length / 2);
      await send(batch.slice(0, half));
      await send(batch.slice(half));
      return;
    }
    if (reply.status !== 'ok') {
      problem = why(reply);
      return;
    }
    try {
      readCasesRun(reply.data).results.forEach((result, index) => {
        // Kept cases come back by id; cases given inline, in the order they were given.
        const entry = result.caseId === null ? batch[index] : batch.find((each) => each.caseId === result.caseId);
        if (entry !== undefined) results.set(entry.key, result);
      });
    } catch {
      problem = TEST_COPY.unreadable;
    }
  };
  for (const batch of batchesOf(call, entries)) await send(batch);
  return { results, tooBig, problem };
}
