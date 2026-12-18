import { useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import type { Loadable } from '../data.tsx';
import { type Bridge, type Call, type CliResult, errorMessage } from '../ipc.ts';
import { loadedEmptyWhenDown } from '../service-down.ts';

/** How soon a read that ran out of time is made again: as often as the shared reads are. */
export const SLOW_AGAIN_MS = 15_000;

/** The most readings kept; the one used longest ago goes first. */
export const KEPT_MOST = 300;

/**
 * The last reading of each read the screens make, kept for this run of the app (the owner, 2026-11-15: "Why is that
 * information not preloaded?"). A screen opened again shows at once what it showed last, and reads again behind it; a read
 * already out for the same call is joined rather than started twice. Only readings are kept, in memory, never on disk:
 * a read that failed forgets the call's reading, unless it only ran out of time (`keptWhenSlow`). One store a bridge.
 */
interface Store {
  kept: Map<string, { value: unknown; at: number; seq: number }>;
  out: Map<string, { read: Promise<Loadable<unknown>>; seq: number }>;
  seq: number;
}

const STORES = new WeakMap<Bridge, Store>();

function storeOf(bridge: Bridge): Store {
  const found = STORES.get(bridge);
  if (found !== undefined) return found;
  const fresh: Store = { kept: new Map(), out: new Map(), seq: 0 };
  STORES.set(bridge, fresh);
  return fresh;
}

/**
 * The reads whose `since` is where a window starts (the last 30 days of Messages, Search's days of what agents did), not
 * a point read on from. Such a `since` moves on with the clock, so these are kept and joined by the day their window
 * starts: a screen opened again that day finds what it showed, and a preload made a moment before joins it. Windows of
 * different lengths start on different days and stay apart; the call itself is made with its own `since`.
 */
const WINDOW_READS: ReadonlySet<Call['kind']> = new Set<Call['kind']>(['eventsMessagesList', 'activityItems']);

/** The local day `at` falls on. */
function dayOf(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/** What `call` is kept and joined by: the call itself, a window read's `since` as the day it falls on. */
export function keptKey(call: Call): string {
  if (WINDOW_READS.has(call.kind) && 'since' in call && typeof call.since === 'number') {
    return JSON.stringify({ ...call, since: `day ${dayOf(call.since)}` });
  }
  return JSON.stringify(call);
}

/** What is kept of `call`, and when it was read; null when nothing is. */
export function keptReading<T>(bridge: Bridge, call: Call): { result: Loadable<T>; at: number } | null {
  const found = storeOf(bridge).kept.get(keptKey(call));
  return found === undefined ? null : { result: { state: 'ready', value: found.value as T }, at: found.at };
}

async function readNow<T>(bridge: Bridge, call: Call): Promise<Loadable<T>> {
  try {
    return loadableOf<T>(await bridge.cli(call));
  } catch (error) {
    return failedLoadable<T>(error);
  }
}

/**
 * Reads `call` and keeps what it said. With `join`, a read already out for it is joined (a screen opening, a preload);
 * without, a new one starts, as a reload after a change wants what is there now. A reading older than one already kept is
 * not kept over it.
 */
export function readKept<T>(bridge: Bridge, call: Call, options: { join: boolean }): Promise<Loadable<T>> {
  const store = storeOf(bridge);
  const key = keptKey(call);
  const running = store.out.get(key);
  if (options.join && running !== undefined) return running.read as Promise<Loadable<T>>;
  const seq = ++store.seq;
  const read = readNow<T>(bridge, call).then((next) => {
    if (store.out.get(key)?.seq === seq) store.out.delete(key);
    const kept = store.kept.get(key);
    if (kept === undefined || kept.seq < seq) {
      if (next.state === 'ready') {
        store.kept.delete(key);
        store.kept.set(key, { value: next.value, at: Date.now(), seq });
        if (store.kept.size > KEPT_MOST) {
          const oldest = store.kept.keys().next();
          if (oldest.done !== true) store.kept.delete(oldest.value);
        }
      } else if (next.state === 'error' && next.code !== 'APP_TIMEOUT') {
        store.kept.delete(key);
      }
    }
    return next;
  });
  store.out.set(key, { read, seq });
  return read;
}

/** A call's result as something a screen can show: its data, or what went wrong. */
export function loadableOf<T>(result: CliResult): Loadable<T> {
  switch (result.status) {
    case 'ok':
      return { state: 'ready', value: result.data as T };
    case 'version':
      return { state: 'ready', value: result.version as T };
    case 'failed':
      return { state: 'error', message: result.message, code: result.code };
    case 'approvalPending':
      return { state: 'error', message: 'This needs approval first.' };
  }
}

/** What a call that threw came to, with the app's own code when it gave one (`APP_TIMEOUT`, say). */
export function failedLoadable<T>(error: unknown): Loadable<T> {
  const code =
    typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
  return { state: 'error', message: errorMessage(error), ...(code === undefined ? {} : { code }) };
}

/**
 * What a read came to, as `reader` reads its value: the value, or why not — `unreadable` when the value is not what was
 * asked for; a failure as the read said it, with its code. With `whenDown`, a failure that means only that the event
 * service isn't running reads as that (`loadedEmptyWhenDown`).
 */
export function loadedAs<T>(
  read: Loadable<unknown>,
  reader: (value: unknown) => T | null,
  unreadable: string,
  whenDown?: unknown,
): Loadable<T> {
  const result = whenDown === undefined ? read : loadedEmptyWhenDown(read, whenDown);
  if (result.state !== 'ready') return result;
  const value = reader(result.value);
  return value === null ? { state: 'error', message: unreadable } : { state: 'ready', value };
}

/**
 * The next reading to show: `next`, unless it only ran out of time and a reading was there before, which then stays
 * (owner feedback 2026-11-02: a Mac short of memory turned the readings it had into problems).
 */
export function keptWhenSlow<S, T>(previous: S | Loadable<T>, next: Loadable<T>): S | Loadable<T> {
  const ready = typeof previous === 'object' && previous !== null && (previous as Loadable<T>).state === 'ready';
  return ready && next.state === 'error' && next.code === 'APP_TIMEOUT' ? previous : next;
}

/** What is kept of `call` if anything is, else what a read says, joining one already out. */
export async function keptOrRead<T>(bridge: Bridge, call: Call): Promise<Loadable<T>> {
  return keptReading<T>(bridge, call)?.result ?? readKept<T>(bridge, call, { join: true });
}

const LOADING = { state: 'loading' } as const;

/**
 * Runs one read from the allow-list when the screen opens, and again on `reload`. `null` runs nothing: a gated section
 * passes it when the CLI is too old. A reply to an earlier call that comes after a later one is dropped. A read that
 * ran out of time is made again every `SLOW_AGAIN_MS` while the screen is open, and a reading it had stays meanwhile.
 *
 * What the read last said in this run of the app shows at once (`readKept`), and the read is made behind it; a read
 * already out for the same call (a preload, another screen's) is joined rather than started again.
 */
export function useCall<T>(call: Call | null): { result: Loadable<T>; reload(): Promise<void> } {
  const bridge = useBridge();
  const key = call === null ? null : JSON.stringify(call);
  const [result, setResult] = useState<Loadable<T>>(() =>
    key === null ? LOADING : (keptReading<T>(bridge, JSON.parse(key) as Call)?.result ?? LOADING),
  );
  const [slow, setSlow] = useState(0);
  const asked = useRef(0);
  const read = useCallback(
    async (join: boolean) => {
      if (key === null) return;
      const ask = ++asked.current;
      const next = await readKept<T>(bridge, JSON.parse(key) as Call, { join });
      if (ask === asked.current) {
        setResult((previous) => keptWhenSlow(previous, next));
        // Each read that runs out of time counts, so each asks for the next.
        setSlow((times) => (next.state === 'error' && next.code === 'APP_TIMEOUT' ? times + 1 : 0));
      }
    },
    [bridge, key],
  );
  const reload = useCallback(() => read(false), [read]);
  useEffect(() => {
    const kept = key === null ? null : keptReading<T>(bridge, JSON.parse(key) as Call);
    setResult(kept?.result ?? LOADING);
    setSlow(0);
    void read(true);
  }, [bridge, key, read]);
  useEffect(() => {
    if (slow === 0) return;
    const again = setTimeout(() => void reload(), SLOW_AGAIN_MS);
    return () => clearTimeout(again);
  }, [slow, reload]);
  return { result, reload };
}
