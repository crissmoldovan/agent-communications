/**
 * The reads the screens most often open with, made once after the app starts, so a screen opened for the first time
 * shows them at once (the owner, 2026-11-15: "Why is that information not preloaded?"). Each goes into the readings the
 * screens keep (`readKept`), joining a read a screen already has out, and is the very call the screen makes
 * (`screen-reads.ts`), so the two meet. They run `PRELOAD_AT_ONCE` at a time, `PRELOAD_AFTER_MS` after the app's own
 * first reads are in, only where the installed versions have them, and once in a run of the app; one a screen has read
 * since the start is kept already, and is not read again. Messages' and People's come after the rest (the owner,
 * 2026-11-16: "Messages, People, and so on, take a very long time to load"). The AI programs are asked last, as AI
 * accounts asks them when it opens.
 */
import { useEffect } from 'react';
import { useBridge } from './bridge-context.tsx';
import { useAppData } from './data.tsx';
import { supports } from './gates.ts';
import { keptKey, keptReading, readKept } from './hooks/use-call.ts';
import type { AccountsProduct, Bridge, Call, Product } from './ipc.ts';
import {
  ACCOUNT_NAMES,
  AI_LIST,
  accountsRead,
  activityRead,
  DELIVERIES_LIST,
  JUDGE_KINDS_LIST,
  JUDGES_LIST,
  LINEAR_CONNECTIONS,
  MESSAGES_LIMIT,
  MESSAGES_LIMIT_MAX,
  MESSAGES_WINDOW_MS,
  messagesRead,
  ORG_LIST,
  PROVIDER_LIST,
  QUEUE_OPEN_LIST,
  RULES_LIST,
  RUNS_LIST,
  SEARCH_DAYS,
  SEARCH_PEOPLE,
  SEARCH_STATUS,
  STANDING_LIST,
  TAKES_LIST,
  TAKING_READ,
} from './screen-reads.ts';
import { JUDGE_ROUTES } from './screens/tenant/set-up.ts';
import { askEachProgram } from './screens/tenant/use-ai-accounts.ts';

/** How many preloads are out at once: few, so the screen the person opens is not kept waiting behind them. */
export const PRELOAD_AT_ONCE = 2;

/** How long after the app's first reads are in the preloads start, so the first screen's own reads go first. */
export const PRELOAD_AFTER_MS = 2_000;

/** The event service's reads, in the order the screens are most often opened. */
const EVENTS_READS: readonly Call[] = [
  AI_LIST,
  JUDGE_ROUTES,
  QUEUE_OPEN_LIST,
  RULES_LIST,
  JUDGES_LIST,
  JUDGE_KINDS_LIST,
  LINEAR_CONNECTIONS,
  DELIVERIES_LIST,
  RUNS_LIST,
  PROVIDER_LIST,
];

/** Core's reads. */
const CORE_READS: readonly Call[] = [ACCOUNT_NAMES, ORG_LIST, TAKING_READ, STANDING_LIST];

const ACCOUNT_PRODUCTS: readonly AccountsProduct[] = ['gmail', 'slack', 'resend'];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What Messages and People open with, for windows that start from `now`, each part's own: Messages' first page, what
 * agents did over its 30 days and core's takes; Search's status and its people (the person's own reads, as the screen
 * makes them); and People's Waiting for you over Search's days as they stand until its status is read. A read two of
 * them make is listed once: Search's 30 days are Messages' window, so what agents did is one read.
 * Never the indexer, a search, a fill, nor anything that changes something.
 */
function messagesPeopleReads(core: boolean, events: boolean, now: number): Call[] {
  const since = now - MESSAGES_WINDOW_MS;
  const searchSince = now - SEARCH_DAYS * DAY_MS;
  const reads = [
    ...(events ? [messagesRead(since, MESSAGES_LIMIT)] : []),
    ...(core ? [activityRead(since), TAKES_LIST, SEARCH_STATUS, SEARCH_PEOPLE, activityRead(searchSince)] : []),
    ...(events ? [messagesRead(searchSince, MESSAGES_LIMIT_MAX)] : []),
  ];
  const keys = reads.map(keptKey);
  return reads.filter((_, index) => keys.indexOf(keys[index] as string) === index);
}

/**
 * The calls to preload for these versions and launchers, the windows among them starting from `now`. Only an install
 * that has workspaces (0.37.0), which has every read here, preloads: an older one preloads nothing, each part on its
 * own (core's, the event service's).
 */
export function preloadCalls(
  core: string | null,
  events: string | null,
  present: readonly Product[],
  now: number = Date.now(),
): Call[] {
  const out: Call[] = [];
  const eventsOn = present.includes('events-daemon') && events !== null && supports(events, 'tenants');
  const coreOn = core !== null && supports(core, 'tenants');
  if (eventsOn) out.push(...EVENTS_READS);
  if (coreOn) {
    out.push(...CORE_READS);
    for (const product of ACCOUNT_PRODUCTS) if (present.includes(product)) out.push(accountsRead(product));
  }
  out.push(...messagesPeopleReads(coreOn, eventsOn, now));
  return out;
}

/**
 * Runs `calls` into the kept readings, `PRELOAD_AT_ONCE` at a time, joining a read already out for one; one a screen has
 * read meanwhile is kept already, and is not read again. Resolves when every one has answered.
 */
export async function preload(bridge: Bridge, calls: readonly Call[]): Promise<void> {
  const queue = [...calls];
  const worker = async () => {
    for (let call = queue.shift(); call !== undefined; call = queue.shift()) {
      if (keptReading(bridge, call) !== null) continue;
      await readKept<unknown>(bridge, call, { join: true });
    }
  };
  await Promise.all(Array.from({ length: PRELOAD_AT_ONCE }, worker));
}

const STARTED = new WeakSet<Bridge>();

/** Preloads once, after the installation and the event service's version are read. */
export function usePreload(): void {
  const bridge = useBridge();
  const { installation, eventsVersion } = useAppData();
  const core = installation.state === 'ready' ? installation.value.version : null;
  const present = installation.state === 'ready' ? installation.value.present : [];
  const presentKey = present.join(',');
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const settled = installation.state === 'ready' && (eventsVersion === 'absent' || eventsVersion.state !== 'loading');
  useEffect(() => {
    if (!settled || STARTED.has(bridge)) return;
    const here = presentKey === '' ? [] : (presentKey.split(',') as Product[]);
    const calls = preloadCalls(core, events, here);
    if (calls.length === 0) return;
    const timer = setTimeout(() => {
      if (STARTED.has(bridge)) return;
      STARTED.add(bridge);
      void preload(bridge, calls).then(() => {
        if (calls.includes(AI_LIST)) void askEachProgram(bridge);
      });
    }, PRELOAD_AFTER_MS);
    return () => clearTimeout(timer);
  }, [settled, bridge, core, events, presentKey]);
}
