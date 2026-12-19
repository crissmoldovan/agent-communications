/**
 * The AI accounts, as a screen reads them (design 2026-11-06-workspaces WS27): `ai list` at once, and with `check` the read
 * that asks each program too, when it has answered, since a program may take some seconds to say. Asking starts each
 * program, up to 15 seconds each, so it isn't `useCall`'s read, which makes one that ran out of time again by itself: it
 * ends, and says so. What it said is kept for this run of the app, and only AI accounts opening, a workspace's page with
 * nothing tried yet, and the person's Check again ask.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import type { Loadable } from '../../data.tsx';
import { useCall } from '../../hooks/use-call.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import type { Bridge, Call } from '../../ipc.ts';
import { AI_LIST as PLAIN_LIST } from '../../screen-reads.ts';
import {
  type AiAccountView,
  aiEnabledIn,
  readAiAccountList,
  type TenantView,
  type TenantViewV1,
} from '../../tenants.ts';

const CHECKED_LIST: Call = { kind: 'eventsAiList', check: true };

/** Asking each program in this run of the app, which has one bridge. */
interface Asking {
  /** What each said the last time one answered; null until then. */
  answers: AiAccountView[] | null;
  /** When one last answered: an account's details say when it was checked. */
  answeredAt: Date | null;
  /** Whether it has been tried in this run, whatever that came to. */
  tried: boolean;
  /** The one running now, which anyone else who wants one joins. */
  running: Promise<AiAccountView[] | null> | null;
}

const ASKING = new WeakMap<Bridge, Asking>();

function askingOf(bridge: Bridge): Asking {
  const found = ASKING.get(bridge);
  if (found !== undefined) return found;
  const fresh: Asking = { answers: null, answeredAt: null, tried: false, running: null };
  ASKING.set(bridge, fresh);
  return fresh;
}

/** What each program said, or null when it couldn't be asked, or its answer can't be read. */
async function readEachProgram(bridge: Bridge): Promise<AiAccountView[] | null> {
  try {
    const answer = await bridge.cli(CHECKED_LIST);
    return answer.status === 'ok' ? readAiAccountList(answer.data) : null;
  } catch {
    return null;
  }
}

export function askEachProgram(bridge: Bridge): Promise<AiAccountView[] | null> {
  const asking = askingOf(bridge);
  asking.tried = true;
  asking.running ??= readEachProgram(bridge).then((list) => {
    if (list !== null) {
      asking.answers = list;
      asking.answeredAt = new Date();
    }
    asking.running = null;
    return list;
  });
  return asking.running;
}

/**
 * The plain read, which says where each may be used as it is now, with each program's answer where it has none: whether
 * it is signed in, and who as (design 2026-11-10-account-names §4), which only the check says.
 */
function withAnswers(plain: AiAccountView[] | null, answers: AiAccountView[] | null): AiAccountView[] | null {
  if (plain === null || answers === null) return plain ?? answers;
  return plain.map((account) => {
    const answer = answers.find(({ id }) => id === account.id);
    const hasCredential = account.hasCredential ?? answer?.hasCredential ?? null;
    // Who it is signed in as holds only while it is signed in: an answer from before a sign-out says nobody.
    const identity = hasCredential === true ? (account.identity ?? answer?.identity ?? null) : null;
    return { ...account, hasCredential, identity };
  });
}

/**
 * `check`, whether this screen wants to know what each program says: `each-open` asks whenever it opens, and `once` asks only
 * if nothing has been tried in this run, and otherwise shows what was last said. A screen with no `check` has the plain read.
 */
export function useAiAccountList(options: { check?: 'each-open' | 'once'; off?: boolean } = {}): {
  accounts: AiAccountView[] | null;
  result: Loadable<unknown>;
  reload: () => Promise<void>;
  /** Whether each program is being asked: a row with no answer once this is over couldn't be checked. */
  checking: boolean;
  /** Asks each program, and says whether it answered. */
  checkAgain: () => Promise<boolean>;
  /** Asks each program and nothing else, joining a check already running: what a sign-in's own checks use. */
  askQuietly: () => Promise<boolean>;
  /** When a program last answered in this run of the app; null until one has. */
  answeredAt: Date | null;
} {
  const bridge = useBridge();
  const asking = askingOf(bridge);
  const plain = useCall<unknown>(options.off === true ? null : PLAIN_LIST);
  const [, show] = useReducer((times: number) => times + 1, 0);
  const ask = useCallback(async () => {
    const running = askEachProgram(bridge);
    show();
    const list = await running;
    show();
    return list !== null;
  }, [bridge]);
  const wants = options.check;
  useEffect(() => {
    // Joining one that's running starts nothing, and is how this screen hears what it says.
    if (wants === 'each-open' || (wants === 'once' && (!asking.tried || asking.running !== null))) void ask();
  }, [wants, asking, ask]);
  const checkAgain = async () => (await Promise.all([ask(), plain.reload()]))[0];
  useReloadOnReturn(plain.reload);
  const listed = plain.result.state === 'ready' ? readAiAccountList(plain.result.value) : null;
  return {
    accounts: withAnswers(listed, wants === undefined ? null : asking.answers),
    result: plain.result,
    reload: plain.reload,
    checking: wants !== undefined && (asking.running !== null || !asking.tried),
    checkAgain,
    askQuietly: ask,
    answeredAt: wants === undefined ? null : asking.answeredAt,
  };
}

/**
 * Why an AI account can't be used in the workspace shown, or null when it can or that can't be read: in All, only when it is
 * enabled nowhere, since All acts on nothing.
 */
export function notEnabledHere(
  account: AiAccountView | undefined,
  view: TenantView,
  tenants: readonly TenantViewV1[],
): { in: string } | { nowhere: true } | null {
  if (account === undefined) return null;
  if (view.kind === 'one') {
    if (aiEnabledIn(account, view.word)) return null;
    return { in: tenants.find((tenant) => tenant.word === view.word)?.label ?? view.word };
  }
  return account.in !== 'all' && account.in.length === 0 ? { nowhere: true } : null;
}

/** How often a subscription's row asks again after Sign in… (design 2026-11-10-account-names A5), and for how long. */
export const SIGN_IN_CHECK_EVERY_MS = 3_000;
export const SIGN_IN_CHECK_FOR_MS = 5 * 60_000;

/**
 * After Sign in… opened the program's own sign-in in Terminal (A5): asks again by itself every 3 seconds, and whenever
 * the app's window has the focus again, until the program says it is signed in, for up to 5 minutes. `startedAt` is when
 * the sign-in opened, null before; a new Sign in… starts it again. Each ask joins a check already running, so a slow one
 * is never stacked. Coming back to the app is when the person is most likely done, so while the check that started
 * then runs the row says it is finding out (`checking`); the quiet asks between say nothing. Once the time is up it
 * stops, and the row offers Check again.
 */
export function useCheckUntilSignedIn(
  startedAt: number | null,
  signedIn: boolean,
  check: () => Promise<unknown>,
): { watching: boolean; timedOut: boolean; checking: boolean } {
  const latest = useRef(check);
  useEffect(() => {
    latest.current = check;
  });
  const [endedFor, setEndedFor] = useState<number | null>(null);
  const [back, setBack] = useState(false);
  const ended = startedAt !== null && endedFor === startedAt;
  const watching = startedAt !== null && !signedIn && !ended;
  useEffect(() => {
    if (!watching || startedAt === null) return;
    let live = true;
    const ask = () => void latest.current().catch(() => undefined);
    const askOnReturn = () => {
      setBack(true);
      void latest
        .current()
        .catch(() => undefined)
        .finally(() => {
          if (live) setBack(false);
        });
    };
    const every = setInterval(ask, SIGN_IN_CHECK_EVERY_MS);
    const over = setTimeout(() => setEndedFor(startedAt), Math.max(0, startedAt + SIGN_IN_CHECK_FOR_MS - Date.now()));
    window.addEventListener('focus', askOnReturn);
    return () => {
      live = false;
      setBack(false);
      clearInterval(every);
      clearTimeout(over);
      window.removeEventListener('focus', askOnReturn);
    };
  }, [watching, startedAt]);
  return { watching, timedOut: ended && !signedIn, checking: watching && back };
}
