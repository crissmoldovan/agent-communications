/**
 * Describe it's streaming call, for the conversation's tests (0.37 round 3 §1.11): `cliStream` replaced on a fake
 * bridge, so a test sends each frame itself and settles the turn when it chooses — or answers at once, as the CLI
 * would after a turn with no frames. Every call and every cancel is recorded; nothing runs, and no model is asked.
 */
import { act, waitFor } from '@testing-library/react';
import type { CliResult, StreamCall } from '../ipc.ts';
import type { DescribeRequestV2 } from '../workflows/conversation-types.ts';
import { type FakeBridge, failed, ok } from './fake-bridge.ts';

/** One streaming call the window made, held open until the test settles it. */
export interface HeldTurn {
  readonly id: string;
  readonly call: StreamCall;
  readonly request: DescribeRequestV2;
  /** Sends `frame` to the window, as Rust forwards a line of the CLI's. */
  frame(frame: unknown): Promise<void>;
  /** Settles the turn with `result`, as the CLI's exit and last line do. */
  answer(result: CliResult): Promise<void>;
  /** Settles the turn as the CLI does once Stop ended it. */
  stopped(): Promise<void>;
}

export interface Streams {
  readonly turns: HeldTurn[];
  readonly cancelled: string[];
  /** The `n`th turn (from 1), once the window has made it. */
  turn(n: number): Promise<HeldTurn>;
}

/**
 * `bridge`'s `cliStream`, held: each call waits for the test, unless `answer` gives what the turn answers at once (a
 * function of the turn's number and request), as the default fake does.
 */
export function holdStreams(
  bridge: FakeBridge,
  answer?: (n: number, request: DescribeRequestV2) => CliResult | null,
): Streams {
  const turns: HeldTurn[] = [];
  const cancelled: string[] = [];
  bridge.cliStream = (call, onFrame) => {
    bridge.calls.push({ command: 'cliStream', args: call });
    const id = `stream-${turns.length + 1}`;
    let settle: (result: CliResult) => void = () => undefined;
    const result = new Promise<CliResult>((resolve) => {
      settle = resolve;
    });
    const request = call.request as DescribeRequestV2;
    turns.push({
      id,
      call,
      request,
      frame: (frame) => act(async () => onFrame(frame)),
      answer: (given) =>
        act(async () => {
          settle(given);
          await result;
        }),
      stopped: () =>
        act(async () => {
          settle(failed('DESCRIBE_STOPPED', 'Stopped. Send a message to carry on.', null, 130));
          await result;
        }),
    });
    const now = answer?.(turns.length, request) ?? null;
    if (now !== null) settle(now);
    return { id, result };
  };
  bridge.cliStreamCancel = async (id) => {
    bridge.calls.push({ command: 'cliStreamCancel', args: id });
    cancelled.push(id);
  };
  return {
    turns,
    cancelled,
    turn: (n) =>
      waitFor(() => {
        const found = turns[n - 1];
        if (found === undefined) throw new Error(`turn ${n} has not been asked yet`);
        return found;
      }),
  };
}

export { ok };
