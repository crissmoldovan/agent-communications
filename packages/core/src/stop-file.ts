import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

/*
 * Asking a helper of this product's to end, without a signal (the owner's decision, 2026-11-28).
 *
 * A helper that outlives the command that started it, such as a sign-in's loopback listener, was ended with SIGTERM to
 * the pid its flow file held. A pid read from a file is never a signal's target (the owner's rule, 2026-11-27): by then
 * the number may be another process's. So the helper watches a file of its own instead, and ends itself when that file
 * appears, or when the record it serves has gone. Whoever is done with it writes the file (`askToStop`). Nothing here
 * sends a signal.
 */

/** How often a helper looks: a stop asked for is seen within this, and what the helper holds is let go just after. */
export const STOP_LOOK_MS = 200;

/** Asks the helper that watches `path` to end, by writing it: empty, and private. Never throws: one gone reads nothing. */
export async function askToStop(path: string): Promise<void> {
  await writeFile(path, '', { mode: 0o600 }).catch(() => undefined);
}

/** Why a watch was asked to stop: its stop file appeared, or the record it serves has gone. */
export type StopAsked = 'stop-file' | 'record-gone';

export interface StopWatchOptions {
  /** The file whose appearing asks the helper to end. */
  readonly stopFile: string;
  /**
   * The record the helper serves, when it has one: its going asks the helper to end too, once it is missing at two
   * looks in a row, so a record being replaced is never taken for one removed.
   */
  readonly record?: string | undefined;
  /** How often to look: {@link STOP_LOOK_MS}, unless a test says otherwise. */
  readonly everyMs?: number | undefined;
  /** Whether a file is there: `existsSync`, unless a test says otherwise. */
  readonly exists?: ((path: string) => boolean) | undefined;
}

export interface StopWatch {
  /** Settles once, when a stop is asked for. Never rejects. */
  readonly asked: Promise<StopAsked>;
  /** Whether a stop has been asked for, as of the last look. */
  stopped(): boolean;
  /** Looks no more. */
  close(): void;
}

/**
 * Watches for a stop asked of a helper: its stop file there, or its record gone. The timer never keeps a process
 * alive, so a helper that has let go of everything else still ends by itself.
 */
export function watchForStop(options: StopWatchOptions): StopWatch {
  const exists = options.exists ?? existsSync;
  let settle: (why: StopAsked) => void = () => undefined;
  const asked = new Promise<StopAsked>((resolve) => {
    settle = resolve;
  });
  let stopped = false;
  let missed = 0;
  const end = (why: StopAsked): void => {
    stopped = true;
    clearInterval(timer);
    settle(why);
  };
  const look = (): void => {
    if (exists(options.stopFile)) {
      end('stop-file');
      return;
    }
    if (options.record === undefined) return;
    missed = exists(options.record) ? 0 : missed + 1;
    if (missed >= 2) end('record-gone');
  };
  const timer = setInterval(look, options.everyMs ?? STOP_LOOK_MS);
  timer.unref();
  // The first look at once: a stop asked before the helper began watching is not waited for.
  look();
  return {
    asked,
    stopped: () => stopped,
    close: () => clearInterval(timer),
  };
}
