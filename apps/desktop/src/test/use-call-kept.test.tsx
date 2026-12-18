/**
 * What a screen read last is kept for this run of the app (the owner, 2026-11-15: "Why is that information not
 * preloaded?"): opened again, a screen shows it at once and reads again behind it; two readers of one call start one
 * read; a failed read forgets it; an older reply never replaces a newer reading.
 */
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { keptReading, readKept, useCall } from '../hooks/use-call.ts';
import type { Call, CliResult } from '../ipc.ts';
import { createFakeBridge, type FakeBridge, failed } from './fake-bridge.ts';

const LIST: Call = { kind: 'eventsAiList' };

/** A bridge whose `cli` reads stay out until the test answers one: the oldest still out, or the `which`th of them. */
function bridgeAnswering(): {
  bridge: FakeBridge;
  reads: () => number;
  answer: (result: CliResult, which?: number) => void;
} {
  const waiting: ((result: CliResult) => void)[] = [];
  let reads = 0;
  const bridge = createFakeBridge({
    cli: (_call: Call) => {
      reads += 1;
      return new Promise<CliResult>((resolve) => {
        waiting.push(resolve);
      });
    },
  });
  return {
    bridge,
    reads: () => reads,
    answer: (result, which = 0) => {
      const [next] = waiting.splice(which, 1);
      if (next === undefined) throw new Error('no such read is out');
      next(result);
    },
  };
}

const ok = (data: unknown): CliResult => ({ status: 'ok', exit: 0, data });

function wrapper(bridge: FakeBridge) {
  return ({ children }: { children: ReactNode }) => <BridgeProvider bridge={bridge}>{children}</BridgeProvider>;
}

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe('readings kept for this run of the app', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a screen opened again shows its last reading at once, and reads again behind it', async () => {
    const { bridge, reads, answer } = bridgeAnswering();
    const first = renderHook(() => useCall<unknown>(LIST), { wrapper: wrapper(bridge) });
    expect(first.result.current.result.state).toBe('loading');
    answer(ok({ accounts: ['first'] }));
    await settle();
    expect(first.result.current.result).toEqual({ state: 'ready', value: { accounts: ['first'] } });
    first.unmount();

    const again = renderHook(() => useCall<unknown>(LIST), { wrapper: wrapper(bridge) });
    // At once, with nothing read yet: what it showed last.
    expect(again.result.current.result).toEqual({ state: 'ready', value: { accounts: ['first'] } });
    await settle();
    expect(reads()).toBe(2);
    answer(ok({ accounts: ['second'] }));
    await settle();
    expect(again.result.current.result).toEqual({ state: 'ready', value: { accounts: ['second'] } });
  });

  it('two screens asking for one call at once start one read', async () => {
    const { bridge, reads, answer } = bridgeAnswering();
    const one = renderHook(() => useCall<unknown>(LIST), { wrapper: wrapper(bridge) });
    const two = renderHook(() => useCall<unknown>(LIST), { wrapper: wrapper(bridge) });
    await settle();
    expect(reads()).toBe(1);
    answer(ok({ accounts: ['both'] }));
    await settle();
    expect(one.result.current.result).toEqual({ state: 'ready', value: { accounts: ['both'] } });
    expect(two.result.current.result).toEqual({ state: 'ready', value: { accounts: ['both'] } });
  });

  it('a read that fails forgets the reading; one that only ran out of time keeps it', async () => {
    const { bridge, answer } = bridgeAnswering();
    const read = readKept<unknown>(bridge, LIST, { join: false });
    answer(ok({ accounts: ['kept'] }));
    await read;
    expect(keptReading(bridge, LIST)?.result).toEqual({ state: 'ready', value: { accounts: ['kept'] } });

    const slow = readKept<unknown>(bridge, LIST, { join: false });
    answer(failed('APP_TIMEOUT', 'ran out of time'));
    await slow;
    expect(keptReading(bridge, LIST)?.result).toEqual({ state: 'ready', value: { accounts: ['kept'] } });

    const broken = readKept<unknown>(bridge, LIST, { join: false });
    answer(failed('EVENTS_UNAVAILABLE', 'the store could not be opened'));
    await broken;
    expect(keptReading(bridge, LIST)).toBeNull();
  });

  it('an older reply that comes after a newer one does not replace its reading', async () => {
    const { bridge, answer } = bridgeAnswering();
    const older = readKept<unknown>(bridge, LIST, { join: false });
    const newer = readKept<unknown>(bridge, LIST, { join: false });
    // The newer read answers first; the older one's reply comes after it.
    answer(ok({ accounts: ['newer'] }), 1);
    await newer;
    answer(ok({ accounts: ['older'] }), 0);
    await older;
    expect(keptReading(bridge, LIST)?.result).toEqual({ state: 'ready', value: { accounts: ['newer'] } });
  });

  it('a reload joins nothing: a read after a change is a new read', async () => {
    const { bridge, reads, answer } = bridgeAnswering();
    const hook = renderHook(() => useCall<unknown>(LIST), { wrapper: wrapper(bridge) });
    await settle();
    expect(reads()).toBe(1);
    void hook.result.current.reload();
    await settle();
    expect(reads()).toBe(2);
    answer(ok({ accounts: ['before the change'] }));
    answer(ok({ accounts: ['after the change'] }));
    await settle();
    expect(hook.result.current.result).toEqual({ state: 'ready', value: { accounts: ['after the change'] } });
  });
});
