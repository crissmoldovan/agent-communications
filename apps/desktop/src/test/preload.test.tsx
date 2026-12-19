/**
 * What the screens open with most is read once after the start (the owner, 2026-11-15: "Why is that information not
 * preloaded?"): only on an install that has every read (0.37.0), each part on its own; a few at a time; into the readings
 * the screens keep, so a screen opened later shows them at once.
 */
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keptReading } from '../hooks/use-call.ts';
import type { Call, CliResult } from '../ipc.ts';
import { PRELOAD_AFTER_MS, PRELOAD_AT_ONCE, preload, preloadCalls } from '../preload.ts';
import { ACCOUNT_NAMES, AI_LIST, accountsRead, JUDGES_LIST, RULES_LIST } from '../screen-reads.ts';
import { JUDGE_ROUTES } from '../screens/tenant/set-up.ts';
import { cliKinds, createFakeBridge, EXAMPLE_INSTALLATION } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

describe('which reads are preloaded', () => {
  it('none on an install from before workspaces', () => {
    expect(preloadCalls('0.36.0', '0.36.0', ['core', 'events-daemon', 'gmail'])).toEqual([]);
  });

  it("the event service's and core's on a 0.37.0 install, with each channel's accounts that is here", () => {
    const calls = preloadCalls('0.37.0', '0.37.0', ['core', 'events-daemon', 'gmail', 'slack']);
    for (const call of [AI_LIST, JUDGE_ROUTES, RULES_LIST, JUDGES_LIST, ACCOUNT_NAMES])
      expect(calls).toContainEqual(call);
    expect(calls).toContainEqual(accountsRead('gmail'));
    expect(calls).toContainEqual(accountsRead('slack'));
    expect(calls).not.toContainEqual(accountsRead('resend'));
  });

  it("each part on its own: an older event service preloads none of its reads, and core's still are", () => {
    const calls = preloadCalls('0.37.0', '0.36.0', ['core', 'events-daemon']);
    expect(calls).not.toContainEqual(AI_LIST);
    expect(calls).toContainEqual(ACCOUNT_NAMES);
    expect(preloadCalls('0.37.0', null, ['core'])).not.toContainEqual(AI_LIST);
  });
});

describe('preloading', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it(`reads each call once, never more than ${PRELOAD_AT_ONCE} at a time, and keeps what they said`, async () => {
    let out = 0;
    let most = 0;
    const asked: Call[] = [];
    const bridge = createFakeBridge({
      cli: async (call: Call): Promise<CliResult> => {
        asked.push(call);
        out += 1;
        most = Math.max(most, out);
        await new Promise((resolve) => setTimeout(resolve, 100));
        out -= 1;
        return { status: 'ok', exit: 0, data: { read: call.kind } };
      },
    });
    const calls = preloadCalls('0.37.0', '0.37.0', ['core', 'events-daemon', 'gmail']);
    const done = preload(bridge, calls);
    await vi.advanceTimersByTimeAsync(100 * calls.length);
    await done;
    expect(asked).toEqual(calls);
    expect(most).toBe(PRELOAD_AT_ONCE);
    expect(keptReading(bridge, AI_LIST)?.result).toEqual({ state: 'ready', value: { read: 'eventsAiList' } });
  });

  it('starts by itself after the app opens on a 0.37.0 install, and asks the AI programs last', async () => {
    const bridge = createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) }, {
      version: '0.37.0',
      eventsAiList: { accounts: [] },
    } as Parameters<typeof createFakeBridge>[1]);
    renderApp(bridge);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(cliKinds(bridge)).not.toContain('judgeRoutes');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRELOAD_AFTER_MS + 1_000);
    });
    const kinds = cliKinds(bridge);
    for (const kind of ['eventsAiList', 'judgeRoutes', 'eventsRules', 'judgesList', 'accountNames'] as const)
      expect(kinds).toContain(kind);
    expect(keptReading(bridge, AI_LIST)).not.toBeNull();
    const checks = bridge.calls.filter(
      (call) =>
        call.command === 'cli' && (call.args as Call).kind === 'eventsAiList' && 'check' in (call.args as object),
    );
    expect(checks.length).toBeGreaterThan(0);
  });

  it('preloads nothing on an older install', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRELOAD_AFTER_MS + 5_000);
    });
    expect(cliKinds(bridge)).not.toContain('judgeRoutes');
    expect(cliKinds(bridge)).not.toContain('eventsAiList');
  });
});
