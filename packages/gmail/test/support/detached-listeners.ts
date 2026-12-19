import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { throwawayVm } from '../../../../test/helpers/throwaway-vm.mjs';

export const LISTENER_REGISTRY_ENV = 'AGENT_COMMS_TEST_LISTENER_REGISTRY';
export const LISTENER_TEST_FILE_ENV = 'AGENT_COMMS_TEST_FILE';
export const LISTENER_TEST_NAME_ENV = 'AGENT_COMMS_TEST_NAME';

export interface RegisteredListener {
  readonly pid: number;
  readonly flowId: string;
  readonly testFile: string;
  readonly testName: string;
  /**
   * The stop file the product's listener watches for its flow (`listenerStopFile`), as its preload recorded it: how a
   * test asks it to end. Absent for a stand-in whose flow id is not one.
   */
  readonly stopFile?: string | undefined;
}

function registryPath(): string {
  const path = process.env[LISTENER_REGISTRY_ENV];
  if (!path) throw new Error(`${LISTENER_REGISTRY_ENV} does not name the Gmail test listener registry`);
  return path;
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const execFileAsync = promisify(execFile);

/** The command line a running process was started with, or null when there is none to read. */
async function commandLineOf(pid: number): Promise<string | null> {
  try {
    const { stdout } =
      process.platform === 'win32'
        ? await execFileAsync(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
            ],
            { windowsHide: true },
          )
        : await execFileAsync('ps', ['-o', 'args=', '-p', String(pid)]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Whether a registered listener is still running: its PID is, and that PID is still `oauth-listen` for its flow. A PID
 * is only a number, and Windows hands a finished process's to the next one quickly, so a PID that answers may be
 * another process's by the end of the suite: neither counted as a leak nor ever stopped in the listener's name.
 */
async function stillListening(entry: Pick<RegisteredListener, 'pid' | 'flowId'>): Promise<boolean> {
  if (!running(entry.pid)) return false;
  const line = (await commandLineOf(entry.pid)) ?? '';
  return line.includes('oauth-listen') && line.includes(entry.flowId);
}

export async function registeredListeners(): Promise<RegisteredListener[]> {
  let text: string;
  try {
    text = await readFile(registryPath(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const listeners = new Map<number, RegisteredListener>();
  for (const line of text.split('\n').filter(Boolean)) {
    const entry = JSON.parse(line) as RegisteredListener;
    if (
      Number.isInteger(entry.pid) &&
      entry.pid > 0 &&
      typeof entry.flowId === 'string' &&
      typeof entry.testFile === 'string' &&
      typeof entry.testName === 'string' &&
      (entry.stopFile === undefined || typeof entry.stopFile === 'string')
    ) {
      listeners.set(entry.pid, entry);
    }
  }
  return [...listeners.values()];
}

export async function liveRegisteredListeners(): Promise<RegisteredListener[]> {
  const listeners = await registeredListeners();
  const live = await Promise.all(listeners.map(stillListening));
  return listeners.filter((_, index) => live[index]);
}

/**
 * Stops listeners by PID and flow, by asking as the product does: each still `oauth-listen` for its flow gets its flow's
 * stop file (`listenerStopFile`, which the product's listener watches), and is waited for. No signal is sent on the
 * owner's Mac (owner's rule, 2026-11-27): these PIDs are read from files, and a PID read from a file is never a signal's
 * target there. A process that holds such a PID and is not the listener reads no stop file, and is left alone. Only on a
 * throwaway VM is a listener still there after five seconds sent SIGKILL, through core's guarded kill, after it is
 * checked once more.
 */
export async function stopRegisteredListeners<
  Listener extends Pick<RegisteredListener, 'pid' | 'flowId'> & { readonly stopFile?: string | undefined },
>(listeners: readonly Listener[]): Promise<void> {
  const listening = (await Promise.all(listeners.map(stillListening))).flatMap((live, index) =>
    live ? [listeners[index] as Listener] : [],
  );
  if (listening.length > 0) {
    // Where each listener's preload recorded its stop file, for a caller that names it by PID and flow only.
    const recorded = new Map(
      (await registeredListeners().catch(() => [])).map((entry) => [`${entry.pid}:${entry.flowId}`, entry]),
    );
    // Loaded here, not at the top: the preload that every process of the suite runs imports this module.
    const { askToStop } = await import('@agentcomms/core');
    for (const { pid, flowId, stopFile } of listening) {
      const asked = stopFile ?? recorded.get(`${pid}:${flowId}`)?.stopFile;
      if (asked !== undefined) await askToStop(asked);
    }
  }
  const deadline = Date.now() + 5_000;
  while (listening.some(({ pid }) => running(pid)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (!throwawayVm()) return;
  const left = (await Promise.all(listening.map(stillListening))).flatMap((live, index) =>
    live ? [listening[index] as Listener] : [],
  );
  // Loaded here, not at the top: the preload that every process of the suite runs imports this module.
  const { signalProcess } = await import('@agentcomms/core');
  for (const { pid } of left) signalProcess(pid, 'SIGKILL');
  const killedDeadline = Date.now() + 1_000;
  while (left.some(({ pid }) => running(pid)) && Date.now() < killedDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
