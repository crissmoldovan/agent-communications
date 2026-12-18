import { type ReactNode, useContext, useEffect, useMemo, useRef } from 'react';
import type { WorkShow } from './active-work.ts';
import type { Screen } from './copy.ts';
import { keptContext } from './kept-context.ts';
import { guardLeave } from './leave-guard.ts';

/**
 * Where a link inside a screen takes the person (0.32.0): AI accounts, from Judges; Settings at its
 * Integrations, from the rule editor (0.33.0), or at its Event service (0.37 test round 3), from a screen's banner;
 * Judges, from AI accounts; and Messages at one message's story, by its event id, from anywhere — Deliveries' "See
 * everything that happened to this message" calls `navigate({ screen: 'messages', eventId })` from inside its
 * `NavigationProvider`. The screen that opens reads its destination once, as it mounts.
 *
 * Workflows, Judges and Deliveries were tabs of one Events screen until 0.37 test round 3 (spec §5.2); each is a screen
 * of its own, so a link that opened Events on a tab opens the screen: a delivery's page opens its workflow's on
 * Workflows, and a workflow's page its deliveries on Deliveries.
 *
 * Messages opens the story whether or not the event is on the list's first page (it reads `message show` for it); an
 * event the event service no longer keeps says so, and an id that is no event id opens the list. Back goes to the
 * Messages list.
 *
 * An account's page opens in Workspace → Accounts, by its name (sub-navigation design N14: an account is its workspace's,
 * and has no screen of its own), beside its workspace's list, once a list has it; the switcher moves to the account's
 * own workspace first, or to All for one in no workspace. Accounts, the name links used before, still works: `landing`
 * sends it there. Your agents opens as it is, from an account page's line about the exceptions that live there.
 *
 * A screen with parts (sub-navigation design, 2026-11-11) opens at the `part` asked for, and a screen already open
 * takes a destination asked for it too (`useArrival`), so a link from elsewhere lands on the right part either way.
 *
 * Screens that left the sidebar (screens rework design 2026-11-16, §4) keep their names as links: `workspace` is the
 * workspace's settings, behind the cog beside the switcher; `accounts` its Accounts part; `agent`, `updates` and
 * `doctor` are Settings' Your agents, Updates and Health; Deliveries' Who gets events is the workspace's Event
 * subscribers; `queue` is Active work's Waiting for you. `landing` sends each there; a part asked for inside a moved screen (Doctor's Slack, Your agents'
 * Exceptions) rides along as `inside`, which the moved screen takes once its new home has opened it.
 */
export type Destination =
  | {
      readonly screen: 'settings';
      readonly section?: SettingsPart | undefined;
      /** What the part opened takes next: a moved screen's own part (`landing`). */
      readonly inside?: Destination | undefined;
    }
  // AI accounts, from Judges and Analyse (workspaces design §12: AI providers moved out of Settings).
  | { readonly screen: 'ai-accounts' }
  // A workspace's page, as the switcher left it, at one part; with `account`, its Accounts part with that account open, at
  // the account's `accountPart` (N14). An account names no `part`, so the workspace's own parts never take it.
  | {
      readonly screen: 'workspace';
      readonly part?: string | undefined;
      readonly account?: string | undefined;
      readonly accountPart?: string | undefined;
      /** With `account`, one line its page says as it opens: what moving it there did (screens rework §4a). */
      readonly said?: string | undefined;
    }
  // Workflows at one workflow's page, from a delivery's; at one run's page (0.36.0), from a message's story.
  | {
      readonly screen: 'workflows';
      readonly rule?: string | undefined;
      readonly run?: string | undefined;
      readonly part?: string | undefined;
    }
  // Deliveries narrowed to one workflow's, from its page; at one delivery's page.
  | {
      readonly screen: 'deliveries';
      readonly rule?: string | undefined;
      readonly delivery?: string | undefined;
      readonly tab?: 'delivered' | 'who' | undefined;
    }
  // Judges, as links named it before it became the workspace's AI part: `landing` opens that part.
  | { readonly screen: 'judges' }
  // Active work at one of its views (screens rework design §4): Waiting for you from the Queue's links and Overview's
  // tile, In progress from Overview's; at one piece of work (`item`, a message's key or a work item's), from a message's
  // story (its Open in Active work).
  | { readonly screen: 'active-work'; readonly show?: WorkShow | undefined; readonly item?: string | undefined }
  // The Queue, as links named it before it folded into Active work: `landing` opens Active work at Waiting for you.
  | { readonly screen: 'queue' }
  // Updates, as links named it before it became a part of Settings.
  | { readonly screen: 'updates' }
  | { readonly screen: 'messages'; readonly eventId: string }
  // Accounts, as links named it before N14: `landing` opens Workspace → Accounts, with the account named open at `part`.
  | { readonly screen: 'accounts'; readonly account?: string; readonly part?: string | undefined }
  // Your agents as it opens, from an account page's line about what is set there for every account (0.34.0).
  | { readonly screen: 'agent'; readonly part?: string | undefined }
  // People at one person's page (0.35.0), from a message Search found; with no person, the list.
  | { readonly screen: 'people'; readonly person?: string | undefined }
  // Doctor at one part (sub-navigation design): "To look at", or one product's.
  | { readonly screen: 'doctor'; readonly part?: string | undefined }
  // Projects at one project's page, and one part of it.
  | { readonly screen: 'projects'; readonly project?: string | undefined; readonly part?: string | undefined }
  // Tools for agents at one connection's page, and one part of it.
  | { readonly screen: 'connections'; readonly connection?: string | undefined; readonly part?: string | undefined }
  // Activity at one session, from a project's Working now; at a connection's newest session, from its See its activity.
  | { readonly screen: 'activity'; readonly session?: string | undefined; readonly connection?: string | undefined };

/**
 * Settings' parts (sub-navigation design, 2026-11-11; screens rework design §4), in the rail's order. Taking messages is
 * no part of Settings any more: it lives on each account (S2).
 */
export const SETTINGS_PARTS = [
  'general',
  'appearance',
  'agents',
  'updates',
  'health',
  'event-service',
  'search',
  'integrations',
  'folders',
] as const;
export type SettingsPart = (typeof SETTINGS_PARTS)[number];

/** The workspace settings' part that holds its event subscribers (screens rework design §4). */
export const SUBSCRIBERS_PART = 'subscribers';

/**
 * Where a destination lands: itself, or for a screen that moved (screens rework design §4), its new home — Accounts
 * Workspace → Accounts, with the account named open at the part named (N14); Your agents, Updates and Doctor Settings'
 * parts, carrying the moved screen's own part along (`inside`); Deliveries' Who gets events the workspace's Event
 * subscribers; the Queue Active work at Waiting for you; Judges the workspace's AI part, where judging is set up.
 */
export function landing(to: Destination): Destination {
  switch (to.screen) {
    case 'accounts':
      return to.account === undefined
        ? { screen: 'workspace', part: 'accounts' }
        : { screen: 'workspace', account: to.account, accountPart: to.part };
    case 'agent':
      return { screen: 'settings', section: 'agents', inside: to.part === undefined ? undefined : to };
    case 'updates':
      return { screen: 'settings', section: 'updates' };
    case 'queue':
      return { screen: 'active-work', show: 'waiting' };
    case 'judges':
      return { screen: 'workspace', part: 'ai' };
    case 'doctor':
      return { screen: 'settings', section: 'health', inside: to.part === undefined ? undefined : to };
    case 'deliveries':
      return to.tab === 'who' ? { screen: 'workspace', part: SUBSCRIBERS_PART } : to;
    default:
      return to;
  }
}

/** The destination asked for, until the screen it names reads it. */
let pending: Destination | null = null;

/** What an open screen listens with, to take a destination asked for it while it stays open. */
const arrivals = new Set<() => void>();

/**
 * Asks for `to`, and tells every open screen, so the one it names takes it now if it is already open. A destination
 * taken may leave the one it carries (`inside`) for a screen inside it, so the open screens are told again while one does.
 */
function ask(to: Destination): void {
  pending = landing(to);
  for (let round = 0; round < 3 && pending !== null; round += 1) {
    const before: Destination | null = pending;
    for (const arrive of [...arrivals]) arrive();
    if (pending === before) break;
  }
}

/**
 * Asks for `to` unless a destination on its screen and part is already asked for: what the shell does as it opens a
 * screen that moved, so a link that asked for more (Doctor at Slack) keeps what it asked.
 */
export function askForUnlessAsked(to: Destination): void {
  if (pending !== null && pending.screen === to.screen && partOf(pending) === partOf(to)) return;
  ask(to);
}

/** The part a destination names, as a screen's parts take it: its `part`, Settings' `section`, or Active work's `show`. */
function partOf(destination: Destination): string | undefined {
  const asked = destination as {
    readonly part?: string | undefined;
    readonly section?: string | undefined;
    readonly show?: string | undefined;
  };
  return asked.part ?? asked.section ?? asked.show;
}

const NavigateContext = keptContext<((to: Destination) => void) | null>('Navigate', null);

/** Gives a screen's parts a way to open another screen at one of its places, through the shell's `onScreen`. */
export function NavigationProvider({
  onScreen,
  children,
}: {
  onScreen?: ((screen: Screen) => void) | undefined;
  children: ReactNode;
}) {
  const navigate = useMemo(
    () =>
      onScreen === undefined
        ? null
        : (to: Destination) =>
            guardLeave(() => {
              onScreen(landing(to).screen);
              ask(to);
            }),
    [onScreen],
  );
  return <NavigateContext.Provider value={navigate}>{children}</NavigateContext.Provider>;
}

const ShellNavigateContext = keptContext<((to: Destination) => void) | null>('ShellNavigate', null);

/**
 * The shell's own way to open a screen at one of its places, for a part every screen draws — the banner a screen shows
 * while the event service is stopped (0.37 test round 3, spec §5.3), whose Details opens Settings → Event service. A
 * screen's own links still go through the `NavigationProvider` it chose, so this changes none of them.
 */
export function ShellNavigationProvider({
  onScreen,
  children,
}: {
  onScreen: (screen: Screen) => void;
  children: ReactNode;
}) {
  const navigate = useMemo(
    () => (to: Destination) =>
      guardLeave(() => {
        onScreen(landing(to).screen);
        ask(to);
      }),
    [onScreen],
  );
  return <ShellNavigateContext.Provider value={navigate}>{children}</ShellNavigateContext.Provider>;
}

/** The shell's way to open a destination; `null` outside the shell. */
export function useShellNavigate(): ((to: Destination) => void) | null {
  return useContext(ShellNavigateContext);
}

/**
 * Asks for `to` without changing the screen: for a part that changes the screen itself, through the shell's
 * `onScreen`, as a message's story opens a run's page on Workflows.
 */
export function askFor(to: Destination): void {
  ask(to);
}

/**
 * Opens one run's view (0.36.0, workflows design §11.2) from another screen — a message's story — through `navigate`:
 * Workflows opens at that run's page, which it reads once, as it mounts.
 */
export function openRunVia(navigate: (to: Destination) => void, runId: string): void {
  navigate({ screen: 'workflows', run: runId });
}

/** Opens a destination; `null` where the screen was shown without the shell (Settings before an install). */
export function useNavigate(): ((to: Destination) => void) | null {
  return useContext(NavigateContext);
}

/**
 * The destination asked for on `screen`, once: a second read finds none. With `match`, only a destination it accepts is
 * taken, so two parts of one screen — Settings' Integrations and its Event service — each take only their own.
 */
export function takeDestination<S extends Destination['screen']>(
  screen: S,
  match?: (destination: Extract<Destination, { screen: S }>) => boolean,
): Extract<Destination, { screen: S }> | null {
  if (pending?.screen !== screen) return null;
  const found = pending as Extract<Destination, { screen: S }>;
  if (match !== undefined && !match(found)) return null;
  // What it carries is asked for next: a moved screen's own part, for that screen to take once it opens.
  pending = (found as { readonly inside?: Destination | undefined }).inside ?? null;
  return found;
}

/**
 * Takes a destination asked for `screen` while it is open (sub-navigation design): `arrive` gets each one `match`
 * accepts, as it is asked for. What was asked before the screen opened is read as it mounts, with `takeDestination`.
 */
export function useArrival<S extends Destination['screen']>(
  screen: S,
  arrive: (destination: Extract<Destination, { screen: S }>) => void,
  match?: (destination: Extract<Destination, { screen: S }>) => boolean,
): void {
  const latest = useRef({ arrive, match });
  latest.current = { arrive, match };
  useEffect(() => {
    const listen = () => {
      const found = takeDestination(screen, latest.current.match);
      if (found !== null) latest.current.arrive(found);
    };
    arrivals.add(listen);
    return () => {
      arrivals.delete(listen);
    };
  }, [screen]);
}
