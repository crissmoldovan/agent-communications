/**
 * Getting a local model onto this Mac from the app (screens rework §9): the events CLI's `judge local-pull`, which asks
 * the person's own Ollama for the model, as `ollama pull` does, and writes each step as a `progress` frame. It runs as a
 * streaming call (`cliStream`), so it can take as long as the download does and Stop ends it; Ollama keeps what it has
 * for the next pull. Nothing the server says reaches a frame but closed words and two whole numbers.
 */
import type { Bridge, CliResult, LocalPullCall } from './ipc.ts';

/** `cliStream`, as Rust's `cli_stream` takes it: any call whose `stream_words` builds, this one among them. */
type PullStream = (
  call: LocalPullCall,
  onFrame: (frame: unknown) => void,
) => { id: string; result: Promise<CliResult> };

/** One step of a pull, as `judge local-pull` writes it. */
export type LocalPullStep = 'pulling-manifest' | 'downloading' | 'verifying' | 'writing-manifest' | 'other';

export interface LocalPullProgress {
  step: LocalPullStep;
  /** Bytes of the layer being downloaded, when the server says them; null otherwise. */
  completed: number | null;
  total: number | null;
}

/** How a pull ended, as `judge local-pull` says it. */
export type LocalPullState =
  | 'pulled'
  | 'nothing-answering'
  | 'unrecognised'
  | 'model-not-found'
  | 'failed'
  | 'interrupted';

const STEPS: readonly LocalPullStep[] = ['pulling-manifest', 'downloading', 'verifying', 'writing-manifest', 'other'];
const STATES: readonly LocalPullState[] = [
  'pulled',
  'nothing-answering',
  'unrecognised',
  'model-not-found',
  'failed',
  'interrupted',
];

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A frame the stream handed on, read strictly: a progress step, or null for anything else. */
export function pullProgress(frame: unknown): LocalPullProgress | null {
  if (typeof frame !== 'object' || frame === null) return null;
  const { frame: kind, step, completed, total } = frame as Record<string, unknown>;
  if (kind !== 'progress' || !STEPS.includes(step as LocalPullStep)) return null;
  return { step: step as LocalPullStep, completed: count(completed), total: count(total) };
}

/** The pull's end, from the stream's result: its state, or null when the result is not one. */
export function pullState(result: CliResult): LocalPullState | null {
  if (result.status !== 'ok' || typeof result.data !== 'object' || result.data === null) return null;
  const state = (result.data as { state?: unknown }).state;
  return STATES.includes(state as LocalPullState) ? (state as LocalPullState) : null;
}

/**
 * Starts getting `model` onto the server at `url` (`http://127.0.0.1:<port>`), telling `onProgress` each step, and gives
 * back how to stop it and how it ended: its state, or the call's own failure (an older events service, say).
 */
export function startLocalPull(
  bridge: Bridge,
  request: { url: string; model: string },
  onProgress: (progress: LocalPullProgress) => void,
): { stop: () => Promise<void>; ended: Promise<{ state: LocalPullState } | { failed: CliResult }> } {
  const stream = bridge.cliStream.bind(bridge) as unknown as PullStream;
  const { id, result } = stream({ kind: 'judgeLocalPull', url: request.url, model: request.model }, (frame) => {
    const progress = pullProgress(frame);
    if (progress !== null) onProgress(progress);
  });
  return {
    stop: () => bridge.cliStreamCancel(id),
    ended: result.then((answer) => {
      const state = pullState(answer);
      return state === null ? { failed: answer } : { state };
    }),
  };
}
