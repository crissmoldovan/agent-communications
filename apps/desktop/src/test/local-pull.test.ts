import { describe, expect, it } from 'vitest';
import type { CliResult } from '../ipc.ts';
import { pullProgress, pullState, startLocalPull } from '../local-pull.ts';
import { createFakeBridge, failed, ok } from './fake-bridge.ts';

/* Getting a local model from the app (screens rework §9), against a fake bridge: no Ollama, and nothing pulled. */

describe('startLocalPull', () => {
  it('streams judgeLocalPull, hands on each progress step, and says how it ended', async () => {
    const asked: unknown[] = [];
    const bridge = createFakeBridge({
      cliStream(call, onFrame) {
        asked.push(call);
        onFrame({ frame: 'progress', step: 'pulling-manifest', completed: null, total: null });
        onFrame({ frame: 'progress', step: 'downloading', completed: 5, total: 10 });
        onFrame({ frame: 'text', text: 'not a pull frame' });
        return {
          id: 'pull-1',
          result: Promise.resolve(ok({ state: 'pulled', address: 'http://127.0.0.1:11434', model: 'nimble' })),
        };
      },
    });
    const steps: unknown[] = [];
    const { ended } = startLocalPull(bridge, { url: 'http://127.0.0.1:11434', model: 'nimble' }, (step) =>
      steps.push(step),
    );
    expect(await ended).toEqual({ state: 'pulled' });
    expect(asked).toEqual([{ kind: 'judgeLocalPull', url: 'http://127.0.0.1:11434', model: 'nimble' }]);
    expect(steps).toEqual([
      { step: 'pulling-manifest', completed: null, total: null },
      { step: 'downloading', completed: 5, total: 10 },
    ]);
  });

  it('Stop cancels the stream by its id, and a failure of the call is handed back as it is', async () => {
    const cancelled: string[] = [];
    const refused: CliResult = failed('CLI_FAILED', 'unknown command local-pull');
    const bridge = createFakeBridge({
      cliStream() {
        return { id: 'pull-2', result: Promise.resolve(refused) };
      },
      async cliStreamCancel(id) {
        cancelled.push(id);
      },
    });
    const pull = startLocalPull(bridge, { url: 'http://127.0.0.1:11434', model: 'nimble' }, () => undefined);
    await pull.stop();
    expect(cancelled).toEqual(['pull-2']);
    expect(await pull.ended).toEqual({ failed: refused });
  });

  it('reads frames and results strictly', () => {
    for (const frame of [
      null,
      'progress',
      { frame: 'progress', step: 'dancing' },
      { frame: 'stage', step: 'downloading' },
    ]) {
      expect(pullProgress(frame), JSON.stringify(frame)).toBeNull();
    }
    expect(pullProgress({ frame: 'progress', step: 'downloading', completed: -1, total: 1.5 })).toEqual({
      step: 'downloading',
      completed: null,
      total: null,
    });
    expect(pullState(ok({ state: 'model-not-found' }))).toBe('model-not-found');
    expect(pullState(ok({ state: 'something' }))).toBeNull();
    expect(pullState(failed('X', 'y'))).toBeNull();
  });
});
