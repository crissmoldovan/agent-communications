// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type FollowOutcome,
  followDelay,
  followSession,
  SESSION_FOLLOW,
  SESSION_FOLLOW_MAX_MS,
} from '../session-reads.ts';

/*
 * How Active work follows a session (security review of phase 8, LOW-3): one read at a time, the next counted from when
 * the last finished, none after a read finds nothing, and longer waits after failures, at most 60 s. On fake timers:
 * nothing is read, run or waited for for real.
 */

beforeEach(() => {
  vi.useFakeTimers();
  SESSION_FOLLOW.ms = 8_000;
});

afterEach(() => {
  vi.useRealTimers();
});

/** A read that answers when the test says, counting how often it was asked. */
function reads() {
  const asked: { answer: (outcome: FollowOutcome) => void }[] = [];
  const read = () =>
    new Promise<FollowOutcome>((resolve) => {
      asked.push({ answer: resolve });
    });
  return { asked, read };
}

describe('following a session', () => {
  it('never starts a read while one is out, and counts the next from when it finished', async () => {
    const { asked, read } = reads();
    const flight = { current: null as Promise<FollowOutcome> | null };
    const stop = followSession({ read, follow: true, flight });
    expect(asked).toHaveLength(1);
    // The page starts another follow while the first read is out (it came into view again): it asks nothing new.
    const again = followSession({ read, follow: true, flight });
    stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked).toHaveLength(1);
    // The read takes its time; the next comes the interval after it finished, not after it started.
    asked[0]?.answer('ready');
    await vi.advanceTimersByTimeAsync(SESSION_FOLLOW.ms - 1);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(2);
    again();
  });

  it('ends once a read finds nothing to read', async () => {
    const { asked, read } = reads();
    followSession({ read, follow: true, flight: { current: null } });
    asked[0]?.answer('ready');
    await vi.advanceTimersByTimeAsync(SESSION_FOLLOW.ms);
    expect(asked).toHaveLength(2);
    asked[1]?.answer('none');
    await vi.advanceTimersByTimeAsync(10 * SESSION_FOLLOW_MAX_MS);
    expect(asked).toHaveLength(2);
  });

  it('waits 8, 16, 32 and then 60 s after failures in a row, and the interval again once a read answers', async () => {
    expect([1, 2, 3, 4, 5, 9].map(followDelay)).toEqual([8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
    expect(followDelay(0)).toBe(8_000);
    const { asked, read } = reads();
    followSession({ read, follow: true, flight: { current: null } });
    const waits: number[] = [];
    for (const outcome of ['failed', 'failed', 'failed', 'failed', 'failed', 'ready', 'ready'] as const) {
      const before = asked.length;
      asked[before - 1]?.answer(outcome);
      let waited = 0;
      while (asked.length === before && waited <= SESSION_FOLLOW_MAX_MS) {
        await vi.advanceTimersByTimeAsync(1_000);
        waited += 1_000;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([8_000, 16_000, 32_000, 60_000, 60_000, 8_000, 8_000]);
  });

  it('a read that throws counts as a failure; one not followed is read once; a stopped one never again', async () => {
    let calls = 0;
    const throwing = async (): Promise<FollowOutcome> => {
      calls += 1;
      throw new Error('the CLI did not answer');
    };
    const stop = followSession({ read: throwing, follow: true, flight: { current: null } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(calls).toBe(2);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(2);
    const { asked, read } = reads();
    followSession({ read, follow: false, flight: { current: null } });
    asked[0]?.answer('ready');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asked).toHaveLength(1);
  });
});
