/**
 * Taking messages' reads (0.35.0, design 2026-10-26-taking-messages §8, §9): core's `takes list` and `taking`, each the
 * person's read through the allow-list, and the messages nobody took in time — the Queue's Not taken, which counts
 * toward the Queue's badge — joined in the app from the event service's `messages list` and core's takes, as §8 says:
 * no queue item is made for one.
 */
import type { Loadable } from '../data.tsx';
import { keptReading, loadedAs, readKept } from '../hooks/use-call.ts';
import type { ActivitySince, Bridge, Call, Product } from '../ipc.ts';
import { MESSAGES_LIMIT, MESSAGES_WINDOW_MS, messagesRead, TAKES_LIST, TAKING_READ } from '../screen-reads.ts';
import { readAccounts } from './accounts.ts';
import { type JoinedMessage, join, takeContext } from './join.ts';
import { readMessagesPage, readTakesList, readTaking, type TakesRead, type TakingRead } from './read.ts';

/** How far back the takes are read: their own retention, 30 days, as Messages reads. */
export const TAKES_SINCE: ActivitySince = '30d';

/**
 * How far back, and how many, events Not taken reads: the newest page of the last 30 days, as Messages reads first — the
 * very call, so each joins the other's read and finds what it kept.
 */
export const NOT_TAKEN_WINDOW_MS: number = MESSAGES_WINDOW_MS;
export const NOT_TAKEN_LIMIT = MESSAGES_LIMIT;

export const TAKES_COPY = {
  takesUnreadable: 'Who has each message could not be read.',
  takingUnreadable: 'The taking settings could not be read.',
  messagesUnreadable: 'The messages could not be read.',
} as const;

/**
 * Reads `call` through the readings the screens keep (`readKept`): with `join`, a read already out for it is joined;
 * without, a new one starts.
 */
async function readWith<T>(
  bridge: Bridge,
  call: Call,
  reader: (value: unknown) => T | null,
  unreadable: string,
  options: { join?: boolean; whenDown?: unknown } = {},
): Promise<Loadable<T>> {
  const read = await readKept<unknown>(bridge, call, { join: options.join === true });
  return loadedAs(read, reader, unreadable, options.whenDown);
}

/** Core's `takes list --since 30d`: every take, with its holder's folder and client and its notes enveloped. */
export function readTakes(bridge: Bridge, options: { join?: boolean } = {}): Promise<Loadable<TakesRead>> {
  return readWith(bridge, TAKES_LIST, readTakesList, TAKES_COPY.takesUnreadable, options);
}

/** Core's `taking`: each account's settings. */
export function readTakingSettings(bridge: Bridge, options: { join?: boolean } = {}): Promise<Loadable<TakingRead>> {
  return readWith(bridge, TAKING_READ, readTaking, TAKES_COPY.takingUnreadable, options);
}

/** What is kept of the takes and of the taking settings, and when each was read; null for one that is not. */
export function keptTakes(bridge: Bridge): {
  takes: { result: Loadable<TakesRead>; at: number } | null;
  taking: { result: Loadable<TakingRead>; at: number } | null;
} {
  const takes = keptReading<unknown>(bridge, TAKES_LIST);
  const taking = keptReading<unknown>(bridge, TAKING_READ);
  return {
    takes:
      takes === null
        ? null
        : { result: loadedAs(takes.result, readTakesList, TAKES_COPY.takesUnreadable), at: takes.at },
    taking:
      taking === null
        ? null
        : { result: loadedAs(taking.result, readTaking, TAKES_COPY.takingUnreadable), at: taking.at },
  };
}

/**
 * The messages nobody took in time, newest first (§8): read only where taking is required for an account — otherwise
 * none, and nothing more is asked than `taking`. Each comes from the newest page of the event service's messages,
 * joined with core's takes and each account's settings at `now`.
 */
export async function readNotTaken(
  bridge: Bridge,
  present: readonly Product[],
  now: number = Date.now(),
): Promise<Loadable<JoinedMessage[]>> {
  const taking = await readTakingSettings(bridge);
  if (taking.state !== 'ready') return taking;
  if (!taking.value.accounts.some((account) => account.required)) return { state: 'ready', value: [] };
  const [takes, page, accounts] = await Promise.all([
    readTakes(bridge),
    readWith(
      bridge,
      messagesRead(now - NOT_TAKEN_WINDOW_MS, NOT_TAKEN_LIMIT),
      readMessagesPage,
      TAKES_COPY.messagesUnreadable,
      {
        // None, under the screen's banner, when the event service isn't running (0.37 test round 3, spec §5.3).
        whenDown: { messages: [], next: null },
      },
    ),
    readAccounts(bridge, present, { resend: true }),
  ]);
  if (takes.state !== 'ready') return takes;
  if (page.state !== 'ready') return page;
  const joined = join(page.value.messages, new Map(), {
    aliases: accounts.aliases,
    takes: takeContext(takes.value.takes, taking.value.accounts, now),
  });
  return { state: 'ready', value: joined.filter((message) => message.notTaken !== null) };
}
