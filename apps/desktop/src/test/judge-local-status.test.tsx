import { describe, expect, it, vi } from 'vitest';
import judgesContract from '../../../../packages/events-daemon/test/fixtures/judges/desktop-contract-judges-v1.json';
import { localStatusWords } from '../components/judges/copy.ts';
import type { Call } from '../ipc.ts';
import { type LocalModelStatus, localJudgeAddress, readLocalModelStatus } from '../providers.ts';
import { createFakeBridge, type FakeBridge, type Fixture } from './fake-bridge.ts';
import layaUnavailable from './fixtures/events-judge-model-status.unavailable-placeholder.json';

/*
 * Whether a local model server is there (0.37, the owner on 2026-11-06: "i see no indication is installed or not"): the
 * dialog says what it finds at the address typed, and the Judges row says it once the judge is on.
 */

vi.mock('../platform.ts', () => ({ isMac: () => true }));

const _SLOW = 30_000;

const status = (over: Partial<LocalModelStatus>): LocalModelStatus => ({
  state: 'ready',
  address: 'http://127.0.0.1:11434',
  model: 'nimble',
  version: '0.35.2',
  minimumVersion: '0.35.0',
  ...over,
});

interface Vector {
  name: string;
  kinds: unknown[];
  judges: { judgeId: string; kind: string; version: number }[];
}

function at(name: string): Vector {
  const found = (judgesContract as unknown as { vectors: Vector[] }).vectors.find((vector) => vector.name === name);
  if (found === undefined) throw new Error(`no judges vector ${name}`);
  return structuredClone(found);
}

function _bridgeFor(found: Fixture, on: boolean): FakeBridge {
  const vector = at(on ? 'both-on-with-local' : 'fresh');
  const local = vector.judges.find((judge) => judge.kind === 'local-endpoint');
  return createFakeBridge(
    {},
    {
      version: () => '0.37.0',
      eventsRules: [],
      eventsDeliveries: [],
      eventsJudgeModelStatus: layaUnavailable,
      judgeKindsList: () => vector.kinds,
      judgesList: () => vector.judges,
      judgeShow: () => ({
        judgeId: local?.judgeId,
        version: local?.version,
        state: 'live',
        digest: 'a'.repeat(64),
        document: { ...local, endpoint: 'http://127.0.0.1:11434/v1/systemone' },
      }),
      providerList: () => ({ providers: [] }),
      judgeSetup: () => ({}),
      judgeLocalStatus: found,
    },
  );
}

const _cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);

describe('what each state says', () => {
  it('nothing answering says Ollama may not be there, where to get it, and that turning it on stays allowed', () => {
    const words = localStatusWords(status({ state: 'nothing-answering', version: null }), 'dialog');
    expect(words.ok).toBe(false);
    expect(words.says).toBe('Nothing is answering at this address.');
    expect(words.todo).toContain('Ollama may not be installed, or may not be running');
    expect(words.todo).toContain('ollama.com');
    expect(words.todo).toContain('You can still turn this on');
  });

  it('on the row, nothing answering says a workflow cannot decide until it does', () => {
    const words = localStatusWords(status({ state: 'nothing-answering', version: null }), 'row');
    expect(words.says).toContain('http://127.0.0.1:11434');
    expect(words.says).toContain('A workflow that needs this judge cannot decide until it does.');
  });

  it('too old names both versions, the way a person reads them', () => {
    const words = localStatusWords(status({ state: 'too-old', version: '0.30.1' }), 'dialog');
    expect(words.says).toBe('This is Ollama 0.30.1. Decision models need Ollama 0.35 or later.');
    expect(words.todo).toContain('ollama.com');
  });

  it('a missing model gives the command, for the model named', () => {
    const words = localStatusWords(status({ state: 'model-missing', model: 'tev1' }), 'dialog');
    expect(words.says).toBe('Ollama is running, but tev1 is not downloaded yet.');
    expect(words.command).toBe('ollama pull tev1');
  });

  it('ready says what it found, with no command and nothing to do', () => {
    const words = localStatusWords(status({}), 'row');
    expect(words).toEqual({
      ok: true,
      says: 'Ollama 0.35.2 is running and nimble is on this Mac.',
      todo: null,
      command: null,
    });
  });

  it('no state says anything about whether this Mac can run the model', () => {
    for (const state of [
      'nothing-answering',
      'unrecognised',
      'too-old',
      'model-missing',
      'model-remote',
      'ready',
    ] as const)
      for (const where of ['dialog', 'row'] as const) {
        const words = localStatusWords(status({ state }), where);
        expect(`${words.says} ${words.todo}`).not.toMatch(/memory|RAM|powerful|enough|GB\b/iu);
      }
  });
});

describe('what the app takes from the read', () => {
  it('an answer outside the closed form is no status at all', () => {
    expect(readLocalModelStatus(status({}))).toEqual(status({}));
    expect(readLocalModelStatus({ ...status({}), state: 'looks-fine' })).toBeNull();
    expect(readLocalModelStatus({ ...status({}), version: 35 })).toBeNull();
    expect(readLocalModelStatus(null)).toBeNull();
    expect(readLocalModelStatus([])).toBeNull();
  });

  it('a judge’s address is read only from a loopback System One URL', () => {
    expect(localJudgeAddress('http://127.0.0.1:11434/v1/systemone')).toBe('http://127.0.0.1:11434');
    expect(localJudgeAddress('http://[::1]:8080/v1/systemone')).toBe('http://[::1]:8080');
    expect(localJudgeAddress('https://api.typesafe.ai/v1/systemone')).toBeNull();
    expect(localJudgeAddress(undefined)).toBeNull();
  });
});
