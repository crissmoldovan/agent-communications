import { lookup } from 'node:dns/promises';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askToStop, pidOf, signalProcess } from '@agentcomms/core';
import { throwawayVm } from '../../../../test/helpers/throwaway-vm.mjs';
import type { ListenerEntry } from '../../src/operations/signin.ts';

/**
 * Where this test process finds its listeners' stop files: one folder per test process, removed as it exits. A
 * listener's preload (`exit-with-parent.ts`) writes, in a file named by its own pid, where the stop file the product's
 * listener watches is; stopping one asks through it, as the product does, and sends no signal.
 */
const LISTENER_FOLDER = mkdtempSync(join(tmpdir(), 'agentcomms-slack-listeners-'));
process.once('exit', () => rmSync(LISTENER_FOLDER, { recursive: true, force: true }));

/**
 * The detached sign-in listener, as the tests start it: the CLI from source, with a guard preloaded that ends it
 * once the test process that started it has gone.
 *
 * A test file can end without running any of its own cleanup. The runner ends a file that overruns its timeout with
 * SIGTERM, and after that no hook of the file's runs — so every listener it had started stayed up, re-parented,
 * holding its port for the ten minutes a sign-in lasts. `exit-with-parent.ts` is what a killed test process cannot
 * do for itself. A URL rather than a path, because `--import` resolves its argument as a module specifier, and a
 * Windows path is not one.
 */
export const LISTENER_COMMAND: ListenerEntry = {
  command: process.execPath,
  args: [
    '--experimental-strip-types',
    '--disable-warning=ExperimentalWarning',
    '--import',
    `${new URL('./exit-with-parent.ts', import.meta.url).href}?listeners=${encodeURIComponent(LISTENER_FOLDER)}`,
    fileURLToPath(new URL('../../src/cli.ts', import.meta.url)),
  ],
};

/** Whether a process with this id is still running. */
export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A listener a test started: its pid, when `LISTENER_COMMAND` started it, whose preload said where its stop file is; or
 * its pid and its flow's stop file (`listenerStopFile`), for one started without the preload.
 */
export type StartedListener = number | { readonly pid: number; readonly stopFile: string };

/** Where the listener `pid` said its stop file is, when it is one this test process started. */
function stopFileOf(pid: number): string | null {
  try {
    return readFileSync(join(LISTENER_FOLDER, String(pid)), 'utf8') || null;
  } catch {
    return null;
  }
}

/**
 * Stops listeners a test started, and returns only once they have actually gone.
 *
 * Waiting is the point: a stop asked for is not a listener that has stopped, and the next test must not start while
 * this one's still holds a port. Each is asked through its flow's stop file, as the product asks it, never by a signal:
 * the pids come from the flows' files, and on the owner's Mac a pid read from a file is never a signal's target (owner's
 * rule, 2026-11-27). A process that holds such a pid and is not one of these listeners has no stop file here, and is
 * left alone. Only on a throwaway VM is one still there after five seconds sent SIGKILL, through core's guarded kill.
 */
export async function stopListeners(started: readonly StartedListener[]): Promise<void> {
  const asked = started.flatMap((one) => {
    const pid = typeof one === 'number' ? one : one.pid;
    const stopFile = typeof one === 'number' ? stopFileOf(pid) : one.stopFile;
    return typeof pidOf(pid) === 'number' && stopFile !== null ? [{ pid, stopFile }] : [];
  });
  for (const { stopFile } of asked) await askToStop(stopFile);
  const listeners = asked.map(({ pid }) => pid);
  const deadline = Date.now() + 5_000;
  while (listeners.some(running) && Date.now() < deadline) await new Promise((settle) => setTimeout(settle, 50));
  if (!throwawayVm()) return;
  for (const pid of listeners.filter(running)) signalProcess(pid, 'SIGKILL');
}

/**
 * A redirect address with `localhost` replaced by the address the sign-in listener is actually bound to.
 *
 * The listener binds `localhost`, and `server.listen` resolves that name once and binds the first answer alone: `::1`
 * on a Mac, with nothing on `127.0.0.1`. `fetch` asked for `http://localhost:…` resolves both and races them, giving
 * each 250 ms before it moves on to the next. On a busy machine this process can stall for longer than that after
 * the connection to `::1` has been made but before it has noticed, so the attempt is abandoned and `127.0.0.1`
 * refuses: `connect ETIMEDOUT ::1`, then `ECONNREFUSED 127.0.0.1`. A release run failed on it once. A browser has no
 * such budget, which is why sign-in itself was fine and only the tests were not.
 *
 * So the name is resolved here the way the listener resolved it — one lookup, its first answer — and the request goes
 * to that literal address: one connection, with no per-address timer to lose to. Any other host is left alone; the
 * fake Slack, for one, already listens on a literal address.
 */
export async function boundAddress(address: string | URL): Promise<URL> {
  const url = new URL(address);
  if (url.hostname !== 'localhost') return url;
  const found = await lookup(url.hostname);
  url.hostname = found.family === 6 ? `[${found.address}]` : found.address;
  return url;
}

/** The browser's last step: a request to the sign-in listener, at the address it is bound to ({@link boundAddress}). */
export async function fetchListener(address: string | URL, init?: RequestInit): Promise<Response> {
  return fetch(await boundAddress(address), init);
}
