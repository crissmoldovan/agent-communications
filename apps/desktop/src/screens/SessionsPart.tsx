/**
 * Settings → Your agents → Sessions (screens rework design 2026-11-16, §4, §6; board `agents.html`, states Sessions, Bind
 * a lane, Unbind and All bound): the agent sessions of the last day in a list beside the one open (L1), each with the
 * lane that wakes it. The lanes moved here out of the Queue when it folded into Active work.
 *
 * A row is the session's name, when it was last seen, its app and the lane bound to it (L4). Above the rows, a lane no
 * session is bound to says so, with Bind…. Opened, a session shows its app, connection and folder (L3), its lane with
 * Unbind… or Bind a lane…, and its calls in the last 24 hours, with See in Activity.
 *
 * Binding is a journey (J1): which session (or which lane), then the approve card (J2), then done. On a Mac, with the
 * events service's 0.37.0, the person binds in the app (screens rework §8, B1's note, desktop design DA18 part 2): Bind
 * has Rust ask macOS for the device's owner — Touch ID or the login password — and only on its yes run `lane bind`, which
 * takes it only from the app it checks started it (the event service trusts that check), with the lane's name on stdin
 * from Rust's own checked argument. While macOS asks, the card says so; a cancelled prompt binds nothing, in one line. On Windows and Linux, or
 * where it refuses the app as unattested, the card's Bind in Terminal opens the bind command there, where they type the
 * lane's name; the journey ends once the lanes, read again as the person comes back, show the binding. Unbind takes away,
 * so the app applies it at once, once the person says so in its card.
 */
import { Button, Dialog, DropdownMenu } from '@cueplusplus/ui';
import { Bot } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { clientLabel } from '../active-work.ts';
import { readSessions, type SessionView } from '../activity.ts';
import { useBridge } from '../bridge-context.tsx';
import { ApproveCard } from '../components/ApproveCard.tsx';
import { refusedAsUnattested, setupsAtTerminal } from '../components/DoInTerminal.tsx';
import { InfoPopover } from '../components/InfoPopover.tsx';
import { JourneyShell } from '../components/Journey.tsx';
import { ListDetail } from '../components/ListDetail.tsx';
import { DetailHeader, ListItem, ListItems, NothingOpen, RowLines, StatusMark } from '../components/ListItems.tsx';
import { NeedsNewerCli } from '../components/NeedsNewerCli.tsx';
import { OwnerConfirming } from '../components/OwnerConfirming.tsx';
import { DetailSkeleton, PageEmpty, PageError, RowsSkeleton } from '../components/PageStates.tsx';
import { RowMenu } from '../components/RowMenu.tsx';
import { TerminalResult } from '../components/TerminalResult.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { useSideBySide } from '../components/Workspace.tsx';
import { COPY, type Screen } from '../copy.ts';
import { type Loadable, useAppData } from '../data.tsx';
import { atLeast, supports } from '../gates.ts';
import { useReloadOnReturn } from '../hooks/use-reload-on-return.ts';
import { errorMessage, type TerminalOutcome } from '../ipc.ts';
import {
  clientWords,
  freeLanes,
  type LaneView,
  readLaneList,
  readUnbound,
  type SessionRow,
  sessionRows,
  sessionTitle,
} from '../lanes.ts';
import { queueChannelLabel } from '../queue.ts';
import { emptyWhenDown } from '../service-down.ts';

/** The part's words (board `agents.html`): a few each; what a lane is and why binding is at the terminal are the help's. */
export const SESSIONS_COPY = {
  label: 'Sessions',
  about:
    'A lane is a queue with a name. The agent session bound to it is woken for each new item, and may read it. Other agent sessions never see its items; you see them all, in Active work.',
  noLanesHint: 'A lane is made in a workflow: give its queue step a lane.',
  bindHint: 'You bind it yourself, in the app or at the terminal, so an agent can never bind itself.',
  laneTerm: 'Lane',
  laneInfo: [
    'A queue with a name, which a workflow sends some messages to.',
    'The session bound to it is woken for each new item, and only that session may read its items.',
    'You bind one yourself, so an agent can never bind itself.',
  ],
  laneOf: (lane: string) => `Lane ${lane}`,
  noLane: 'No lane',
  noLaneWakes: 'No lane wakes this session',
  noLanesYet: 'No lanes yet',
  bindALane: 'Bind a lane…',
  bind: 'Bind…',
  unbind: 'Unbind…',
  hasNoSession: 'has no session',
  lanesHaveNoSession: (count: number) => `${count} lanes have no session`,
  openWords: (open: number) => `${open} open`,
  lastDay: 'Last 24 hours',
  calls: 'Calls',
  noCalls: 'None',
  started: 'Started',
  boundSince: 'Bound since',
  seen: (ago: string) => `seen ${ago}`,
  seeInActivity: 'See in Activity',
  more: (title: string) => `More for ${title}`,
  copyId: 'Copy the session’s id',
  noSessions: 'No agent sessions in the last 24 hours',
  couldNotRead: 'Sessions could not be read',
  unreadable: 'The lanes could not be read.',
  sessionsUnreadable: 'Recent sessions could not be read.',
  nothingOpen: 'Pick a session',
  anAgentSession: 'An agent session',
  folderUnknown: 'its folder',
  aClient: 'an agent',
  // Binding (J1, J2)
  bindTitle: (lane: string) => `Bind a session to ${lane}`,
  bindForTitle: (session: string) => `Bind a lane to ${session}`,
  whichSession: (lane: string) => `Which session should ${lane} wake?`,
  whichLane: (session: string) => `Which lane should wake ${session}?`,
  sessionStep: 'Session',
  laneStep: 'Lane',
  allBound: 'Every session has a lane already.',
  openProjects: 'Open Projects',
  unbindLane: (lane: string) => `Unbind ${lane}…`,
  continue: 'Continue',
  wakes: (lane: string, session: string) => `${lane} wakes ${session}`,
  woken: (lane: string, open: number) =>
    `It is woken for each new ${lane} item: ${open === 1 ? '1 is' : `${open} are`} open now.`,
  reads: (lane: string) => `It may read ${lane}’s items. Other sessions never see them.`,
  bindExact: (lane: string, folder: string, client: string) =>
    `Bind the lane “${lane}” to the agent session in ${folder} (${client}).`,
  bindInTerminal: 'Bind in Terminal',
  bindHere: 'Bind',
  afterTerminal: (lane: string) => `Type ${lane} in Terminal to confirm, then come back here.`,
  openSession: 'Open the session',
  openNow: (open: number) => `${open} open now`,
  bound: (lane: string) => `${lane} is bound.`,
  // Unbinding (J2)
  unbindTitle: (lane: string) => `Unbind ${lane}`,
  stopsWaking: (lane: string, session: string) => `${lane} stops waking ${session}`,
  noLongerWoken: (lane: string) => `It is no longer woken for new ${lane} items, and can no longer read them.`,
  itemsStay: (open: number) =>
    open === 0
      ? 'Nothing in it is open now.'
      : open === 1
        ? 'The open item stays in Active work, for you or another session.'
        : `The ${open} open items stay in Active work, for you or another session.`,
  unbindExact: (lane: string, folder: string, client: string) =>
    `Unbind the lane “${lane}” from the agent session in ${folder} (${client}).`,
  unbindAction: 'Unbind',
  unbound: (lane: string) => `Unbound ${lane}.`,
  gone: 'This lane is no longer there.',
  close: 'Close',
} as const;

/** The exit the event service's `lane` commands answer for a lane it does not have (§6). */
const NO_SUCH_LANE = 66;

/** How long ago, short, as a row says it: `3 min`, `3 h`, `2 d`; `now` under a minute. */
export function shortAgo(at: string | null, now: number): string | null {
  if (at === null) return null;
  const then = Date.parse(at);
  if (Number.isNaN(then)) return null;
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** A session's name: from its folder, or its app's, or "An agent session". */
export function rowTitle(row: SessionRow): string {
  return sessionTitle(row.folder) ?? clientName(row) ?? SESSIONS_COPY.anAgentSession;
}

/** Its app, as people call it: Claude Code, Codex, or the name the client gave itself, with a capital. */
function clientName(row: SessionRow): string | null {
  const said = clientLabel(row.client?.name ?? null);
  return said === null ? null : said.charAt(0).toUpperCase() + said.slice(1);
}

/** `Read 14 · Wrote 2 · 1 approval asked`: what it did, each kind it did any of. */
export function callsWords(calls: NonNullable<SessionRow['calls']>): string {
  const parts = [
    ...(calls.read > 0 ? [`Read ${calls.read}`] : []),
    ...(calls.write > 0 ? [`Wrote ${calls.write}`] : []),
    ...(calls.approval > 0 ? [`${calls.approval} ${calls.approval === 1 ? 'approval' : 'approvals'} asked`] : []),
  ];
  return parts.length === 0 ? SESSIONS_COPY.noCalls : parts.join(' · ');
}

/** What a lane is fed by, in words: its rules by name, then its channels. */
function laneFrom(lane: LaneView, names: RuleNames): string {
  // Rules by the names the queue's counts give them: an id with no name is not shown (W1).
  const rules = lane.rules.flatMap((id) => names.get(id) ?? []);
  const channels = lane.channels.map((channel) => queueChannelLabel(channel));
  return [rules.join(', '), channels.join(', ')].filter(Boolean).join(' · ');
}

/** The workflows' names by rule id, as the queue's counts give them. */
type RuleNames = ReadonlyMap<string, string>;

function useRuleNames(): RuleNames {
  const { queueCounts } = useAppData();
  const counts = typeof queueCounts === 'string' || queueCounts.state !== 'ready' ? null : queueCounts.value;
  return useMemo(
    () =>
      new Map(
        (counts?.byRule ?? []).flatMap((rule): [string, string][] =>
          rule.name === null || rule.name === '' ? [] : [[rule.ruleId, rule.name]],
        ),
      ),
    [counts],
  );
}

/** A moment, short: the time today, the day and time before; the whole moment on hover. */
function Moment({ at }: { at: string }) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return <UntrustedText text={at} />;
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
    >
      {today
        ? date.toLocaleTimeString(undefined, { timeStyle: 'short' })
        : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
    </time>
  );
}

/**
 * Reads the events service's `lane list` (0.31.0) when it has lanes, and again whenever `reload` is called, keeping
 * only the answer of the read asked last; `unsupported`, and nothing is asked, before it.
 */
export function useLanes(supported: boolean): {
  lanes: Loadable<LaneView[]> | 'unsupported';
  reload: () => Promise<void>;
} {
  const bridge = useBridge();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const [read, setRead] = useState<Loadable<LaneView[]>>({ state: 'loading' });
  const asked = useRef(0);
  const reload = useCallback(async () => {
    if (!supported) return;
    const ask = ++asked.current;
    let next: Loadable<LaneView[]>;
    try {
      const result = emptyWhenDown(await bridge.cli({ kind: 'laneList' }), { lanes: [] });
      if (result.status === 'ok') {
        const value = readLaneList(result.data, home);
        next = value === null ? { state: 'error', message: SESSIONS_COPY.unreadable } : { state: 'ready', value };
      } else {
        next = { state: 'error', message: result.status === 'failed' ? result.message : SESSIONS_COPY.unreadable };
      }
    } catch (error) {
      next = { state: 'error', message: errorMessage(error) };
    }
    if (ask === asked.current) setRead(next);
  }, [bridge, supported, home]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { lanes: supported ? read : 'unsupported', reload };
}

/** Reads core's `activity sessions --since 24h`, and again whenever `reload` is called: only once core has the log. */
function useRecentSessions(supported: boolean): { sessions: Loadable<SessionView[]>; reload: () => Promise<void> } {
  const bridge = useBridge();
  const [read, setRead] = useState<Loadable<SessionView[]>>({ state: 'loading' });
  const asked = useRef(0);
  const reload = useCallback(async () => {
    if (!supported) return;
    const ask = ++asked.current;
    let next: Loadable<SessionView[]>;
    try {
      const result = await bridge.cli({ kind: 'activitySessions', since: '24h' });
      if (result.status === 'ok') {
        const value = readSessions(result.data);
        next =
          value === null
            ? { state: 'error', message: SESSIONS_COPY.sessionsUnreadable }
            : { state: 'ready', value: value.sessions };
      } else {
        next = {
          state: 'error',
          message: result.status === 'failed' ? result.message : SESSIONS_COPY.sessionsUnreadable,
        };
      }
    } catch (error) {
      next = { state: 'error', message: errorMessage(error) };
    }
    if (ask === asked.current) setRead(next);
  }, [bridge, supported]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { sessions: read, reload };
}

/** What the part shows: its sessions with their lanes, or why it can't, and how to read them again. */
export type SessionsRead =
  | { readonly state: 'absent' }
  | { readonly state: 'loading' }
  | { readonly state: 'older'; readonly feature: 'lanes' | 'activity'; readonly installed: string | null }
  | { readonly state: 'error'; readonly message: string }
  | { readonly state: 'ready'; readonly rows: readonly SessionRow[]; readonly lanes: readonly LaneView[] };

/**
 * The part's reads: the events service's lanes and core's sessions of the last day, joined (`sessionRows`); read again
 * when the person comes back to the window, as a binding is made at a terminal. Your agents counts its rows with it.
 */
export function useSessions(): { read: SessionsRead; reload: () => Promise<void> } {
  const { installation, eventsVersion } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  const core = installation.state === 'ready' ? installation.value.version : null;
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const lanesOn = supports(events, 'lanes');
  const activityOn = supports(core, 'activity');
  const { lanes, reload: reloadLanes } = useLanes(present && lanesOn);
  const { sessions, reload: reloadSessions } = useRecentSessions(present && lanesOn && activityOn);
  const reload = useCallback(async () => {
    await Promise.all([reloadLanes(), reloadSessions()]);
  }, [reloadLanes, reloadSessions]);
  useReloadOnReturn(reload);
  const read = useMemo((): SessionsRead => {
    if (!present || eventsVersion === 'absent' || eventsVersion.state === 'error') return { state: 'absent' };
    if (eventsVersion.state === 'loading' || installation.state !== 'ready') return { state: 'loading' };
    if (!lanesOn) return { state: 'older', feature: 'lanes', installed: events };
    if (!activityOn) return { state: 'older', feature: 'activity', installed: core };
    if (lanes === 'unsupported' || lanes.state === 'loading' || sessions.state === 'loading')
      return { state: 'loading' };
    if (lanes.state === 'error') return { state: 'error', message: lanes.message };
    if (sessions.state === 'error') return { state: 'error', message: sessions.message };
    return { state: 'ready', rows: sessionRows(sessions.value, lanes.value), lanes: lanes.value };
  }, [present, eventsVersion, installation.state, lanesOn, activityOn, events, core, lanes, sessions]);
  return { read, reload };
}

/** The first events service that binds a lane from the attested app (`allowlist.rs`, `LANE_BIND_APP_VERSION`). */
export const LANE_BIND_APP_VERSION = '0.37.0';

/** What a binding journey starts from: a lane that has no session, or a session that has no lane. */
type BindStart = { readonly lane: string } | { readonly session: string };

/**
 * The part, under Your agents' own heading (its name, its ⓘ and the switch between its parts), which stays where How
 * agents sign has it: the list and the session open split the content under it (`ListDetail`'s `inPage`).
 */
export function SessionsPart({
  sessions,
  onScreen,
}: {
  sessions: { read: SessionsRead; reload: () => Promise<void> };
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const { read, reload } = sessions;
  const { eventsVersion } = useAppData();
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  // On a Mac, from the events service's 0.37.0, the person binds in the app; elsewhere at a terminal (B1's note).
  const bindsHere = !setupsAtTerminal() && events !== null && atLeast(events, LANE_BIND_APP_VERSION);
  const [open, setOpen] = useState<string | null>(null);
  const [binding, setBinding] = useState<BindStart | null>(null);
  const [unbinding, setUnbinding] = useState<string | null>(null);
  const [said, setSaid] = useState<{ key: string; text: string } | null>(null);
  const now = Date.now();

  let empty: ReactNode | undefined;
  let rows: readonly SessionRow[] = [];
  let lanes: readonly LaneView[] = [];
  if (read.state === 'absent') empty = <PageEmpty icon={Bot} title={COPY.eventsNotInstalled} />;
  else if (read.state === 'older') empty = <NeedsNewerCli feature={read.feature} installed={read.installed} />;
  else if (read.state === 'error')
    empty = (
      <PageError
        title={SESSIONS_COPY.couldNotRead}
        reason={<UntrustedText text={read.message} />}
        onRetry={() => void reload()}
      />
    );
  else if (read.state === 'ready') {
    rows = read.rows;
    lanes = read.lanes;
    if (rows.length === 0) empty = <PageEmpty icon={Bot} title={SESSIONS_COPY.noSessions} />;
  }
  const free = freeLanes(lanes);
  const known = open !== null && rows.some((row) => row.key === open);
  const beside = useSideBySide();
  const shownOpen = known ? open : beside ? (rows[0]?.key ?? null) : null;
  const opened = rows.find((row) => row.key === shownOpen) ?? null;

  const detail =
    read.state === 'loading' ? (
      beside ? (
        <DetailSkeleton />
      ) : null
    ) : opened === null ? null : (
      <SessionPage
        key={opened.key}
        row={opened}
        free={free}
        now={now}
        said={said?.key === opened.key ? said.text : null}
        onBind={() => setBinding({ session: opened.key })}
        onUnbind={() => setUnbinding(opened.key)}
        onScreen={onScreen}
      />
    );

  return (
    <>
      <ListDetail
        label={SESSIONS_COPY.label}
        inPage
        busy={read.state === 'loading'}
        detail={detail}
        placeholder={<NothingOpen title={SESSIONS_COPY.nothingOpen} />}
        onBack={() => setOpen(null)}
        empty={empty}
      >
        {read.state === 'loading' ? (
          <RowsSkeleton rows={4} />
        ) : (
          <>
            {free.length === 0 ? null : <Unbound free={free} onBind={(lane) => setBinding({ lane })} />}
            <ListItems label={SESSIONS_COPY.label}>
              {rows.map((row) => (
                <ListItem
                  key={row.key}
                  current={row.key === shownOpen}
                  onOpen={() => setOpen(row.key)}
                  item={{ 'data-session': row.key, 'data-lane': row.lane?.name }}
                >
                  <RowLines
                    title={<UntrustedText text={rowTitle(row)} />}
                    when={shortAgo(row.lastSeen ?? row.firstSeen, now)}
                    meta={
                      <UntrustedText
                        text={[clientName(row), row.connection].filter((each) => each !== null).join(' · ')}
                      />
                    }
                    status={
                      row.lane === null ? (
                        <StatusMark tone="neutral">{SESSIONS_COPY.noLane}</StatusMark>
                      ) : (
                        <StatusMark tone="accent">
                          <UntrustedText text={SESSIONS_COPY.laneOf(row.lane.name)} />
                        </StatusMark>
                      )
                    }
                  />
                </ListItem>
              ))}
            </ListItems>
          </>
        )}
      </ListDetail>
      {binding === null ? null : (
        <BindJourney
          start={binding}
          rows={rows}
          lanes={lanes}
          bindsHere={bindsHere}
          onReload={reload}
          onClose={() => setBinding(null)}
          onBound={(lane, session) => {
            setBinding(null);
            setOpen(session);
            setSaid({ key: session, text: SESSIONS_COPY.bound(lane) });
          }}
          onUnbind={(session) => {
            setBinding(null);
            setUnbinding(session);
          }}
          onScreen={onScreen}
        />
      )}
      {unbinding === null ? null : (
        <UnbindDialog
          row={rows.find((row) => row.key === unbinding) ?? null}
          onClose={() => setUnbinding(null)}
          onDone={async (text) => {
            setSaid({ key: unbinding, text });
            setUnbinding(null);
            await reload();
          }}
          onGone={async () => {
            setSaid({ key: unbinding, text: SESSIONS_COPY.gone });
            setUnbinding(null);
            await reload();
          }}
        />
      )}
    </>
  );
}

/**
 * Above the rows, the lanes no session is bound to (board: "billing has no session · Bind…"): one by its name, several
 * counted, with Bind… choosing which. Its own tint and a dot say it, never a stripe (H1).
 */
function Unbound({ free, onBind }: { free: readonly LaneView[]; onBind: (lane: string) => void }) {
  const [first] = free;
  return (
    <div
      data-slot="sessions-unbound"
      className="mb-(--cue-space-1) flex min-w-0 items-center gap-(--cue-space-2) rounded-control bg-(--cue-warn-soft) px-(--cue-space-3) py-(--cue-space-2)"
    >
      <span aria-hidden="true" className="size-[0.4375rem] shrink-0 rounded-full bg-warn" />
      <span className="min-w-0 flex-1 truncate text-(length:--cue-text-ui) text-fg">
        {free.length === 1 && first !== undefined ? (
          <>
            <span className="font-semibold">
              <UntrustedText text={first.name} />
            </span>{' '}
            {SESSIONS_COPY.hasNoSession}
          </>
        ) : (
          SESSIONS_COPY.lanesHaveNoSession(free.length)
        )}
      </span>
      {free.length === 1 && first !== undefined ? (
        <Button size="sm" variant="secondary" onClick={() => onBind(first.name)}>
          {SESSIONS_COPY.bind}
        </Button>
      ) : (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger render={<Button size="sm" variant="secondary" />}>
            {SESSIONS_COPY.bind}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            {free.map((lane) => (
              <DropdownMenu.Item key={lane.name} onClick={() => onBind(lane.name)}>
                {lane.name}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      )}
    </div>
  );
}

/** A section of the session's page: its heading, with an ⓘ beside it when it names a term, and its rows. */
function Section({ title, info, children }: { title: string; info?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col">
      <div className="flex min-h-control-sm items-center gap-(--cue-space-2) pb-(--cue-space-1)">
        <h3 id={id} className="m-0 font-semibold text-(length:--cue-text-ui) text-fg">
          {title}
        </h3>
        {info}
      </div>
      {children}
    </section>
  );
}

/** One plain row of a section: its term, what it is (with a quieter line under it), and an action at its end. */
function FactRow({
  term,
  children,
  sub,
  end,
  slot,
}: {
  term?: ReactNode;
  children: ReactNode;
  sub?: ReactNode;
  end?: ReactNode;
  slot?: string;
}) {
  return (
    <div
      data-slot={slot}
      className="flex min-h-control-md min-w-0 items-center gap-(--cue-space-4) border-border border-t py-(--cue-space-2)"
    >
      {term == null ? null : <span className="w-36 shrink-0 text-(length:--cue-text-ui) text-fg-muted">{term}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="min-w-0 text-(length:--cue-text-body) text-fg">{children}</span>
        {sub == null ? null : <span className="min-w-0 text-(length:--cue-text-ui) text-fg-muted">{sub}</span>}
      </span>
      {end == null ? null : <span className="flex shrink-0 items-center">{end}</span>}
    </div>
  );
}

/** One session, opened beside the list: its header (L3), its lane, and what it did in the last 24 hours. */
function SessionPage({
  row,
  free,
  now,
  said,
  onBind,
  onUnbind,
  onScreen,
}: {
  row: SessionRow;
  free: readonly LaneView[];
  now: number;
  said: string | null;
  onBind: () => void;
  onUnbind: () => void;
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const bridge = useBridge();
  const names = useRuleNames();
  const title = rowTitle(row);
  const ago = shortAgo(row.lastSeen, now);
  const toActivity =
    onScreen === undefined ? null : (
      <Button size="sm" variant="secondary" onClick={() => onScreen('activity')}>
        {SESSIONS_COPY.seeInActivity}
      </Button>
    );
  const copyable = row.key.startsWith('lane:') ? null : row.key;
  return (
    <article
      data-slot="session-page"
      className="flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-5)"
    >
      <DetailHeader
        title={<UntrustedText text={title} />}
        actions={
          toActivity === null && copyable === null ? undefined : (
            <>
              {toActivity}
              {copyable === null ? null : (
                <RowMenu
                  always
                  label={SESSIONS_COPY.more(title)}
                  items={[
                    {
                      label: SESSIONS_COPY.copyId,
                      onSelect: () => void bridge.copyText(copyable).catch(() => undefined),
                    },
                  ]}
                />
              )}
            </>
          )
        }
        meta={<UntrustedText text={clientName(row) ?? SESSIONS_COPY.anAgentSession} />}
        facts={[
          ...(row.connection === null ? [] : [<UntrustedText key="connection" text={row.connection} />]),
          ...(row.folder === null ? [] : [<UntrustedText key="folder" text={row.folder} />]),
          ...(ago === null ? [] : [SESSIONS_COPY.seen(ago === 'now' ? 'just now' : `${ago} ago`)]),
        ]}
      />
      <Section
        title={SESSIONS_COPY.laneTerm}
        info={<InfoPopover term={SESSIONS_COPY.laneTerm} sentences={SESSIONS_COPY.laneInfo} />}
      >
        {row.lane === null ? (
          <FactRow
            slot="session-lane"
            end={
              row.bindable && free.length > 0 ? (
                <Button size="sm" variant="secondary" onClick={onBind}>
                  {SESSIONS_COPY.bindALane}
                </Button>
              ) : null
            }
          >
            <span className="text-fg-muted">{SESSIONS_COPY.noLaneWakes}</span>
          </FactRow>
        ) : (
          <FactRow
            slot="session-lane"
            term={<UntrustedText text={row.lane.name} />}
            sub={laneFrom(row.lane, names) === '' ? undefined : <UntrustedText text={laneFrom(row.lane, names)} />}
            end={
              row.lane.actionable ? (
                <Button size="sm" variant="secondary" onClick={onUnbind}>
                  {SESSIONS_COPY.unbind}
                </Button>
              ) : null
            }
          >
            {SESSIONS_COPY.openWords(row.lane.open)}
          </FactRow>
        )}
        {said === null ? null : (
          <p role="status" className="m-0 flex items-center gap-(--cue-space-2) pt-(--cue-space-2) text-fg-muted">
            <span aria-hidden="true" className="size-[0.4375rem] shrink-0 rounded-full bg-ok" />
            <UntrustedText text={said} />
          </p>
        )}
      </Section>
      <Section title={SESSIONS_COPY.lastDay}>
        {row.calls === null ? null : (
          <FactRow term={SESSIONS_COPY.calls} slot="session-calls">
            {callsWords(row.calls)}
          </FactRow>
        )}
        {row.lastSeen === null ? (
          row.firstSeen === null ? null : (
            <FactRow term={SESSIONS_COPY.boundSince}>
              <Moment at={row.firstSeen} />
            </FactRow>
          )
        ) : row.firstSeen === null ? null : (
          <FactRow term={SESSIONS_COPY.started}>
            <Moment at={row.firstSeen} />
          </FactRow>
        )}
      </Section>
    </article>
  );
}

/** One choice of the journey's question: its name, a quieter line, and a tag at its end (Lane david). */
interface Option {
  readonly value: string;
  readonly title: string;
  readonly sub: string;
  readonly tag: string | null;
  readonly disabled: boolean;
}

/**
 * The journey's choices, one of them chosen (board's Bind a lane): each a row of its own with its round mark, its name
 * and a quieter line; one that cannot be chosen (a session with a lane already) is shown, dimmed, with its tag.
 */
function Options({
  label,
  options,
  chosen,
  onChoose,
}: {
  label: string;
  options: readonly Option[];
  chosen: string | null;
  onChoose: (value: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-(--cue-space-2)">
      {options.map((option) => {
        const on = option.value === chosen;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a row of the journey's choices, drawn as the board draws it.
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled={option.disabled || undefined}
            data-choice={option.value}
            onClick={() => {
              if (!option.disabled) onChoose(option.value);
            }}
            className={`flex min-w-0 items-center gap-(--cue-space-3) rounded-control border px-(--cue-space-3) py-(--cue-space-2) text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
              option.disabled
                ? 'cursor-default border-border bg-transparent opacity-55'
                : on
                  ? 'cursor-pointer border-accent bg-(--cue-accent-soft)'
                  : 'cursor-pointer border-border bg-surface-1 hover:bg-surface-2'
            }`}
          >
            <span
              aria-hidden="true"
              className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${on ? 'border-accent' : 'border-border-strong'}`}
            >
              {on ? <span className="size-2 rounded-full bg-accent" /> : null}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium text-(length:--cue-text-body) text-fg">
                <UntrustedText text={option.title} />
              </span>
              <span className="truncate text-(length:--cue-text-ui) text-fg-muted">
                <UntrustedText text={option.sub} />
              </span>
            </span>
            {option.tag === null ? null : (
              <span className="shrink-0 rounded-full bg-surface-3 px-(--cue-space-2) text-(length:--cue-text-label) text-fg-muted">
                <UntrustedText text={option.tag} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** A session in the picker, under its name: its app, and when it was last seen. */
function pickWords(row: SessionRow): string {
  const ago = shortAgo(row.lastSeen, Date.now());
  return [clientName(row), ago === null ? null : ago === 'now' ? 'just now' : `${ago} ago`]
    .filter((part) => part !== null)
    .join(' · ');
}

/** What the exact change names a session by: its folder, and its app as it says. */
function sessionWords(row: SessionRow): { folder: string; client: string } {
  return {
    folder: row.folder ?? SESSIONS_COPY.folderUnknown,
    client: clientWords(row.client) ?? SESSIONS_COPY.aClient,
  };
}

/**
 * Binding a lane, as a journey (J1, J2; board's Bind a lane): which session the lane should wake — or, started from a
 * session, which lane — then the approve card, whose Bind in Terminal opens the bind command there (B1); done once the
 * lanes, read again, show the binding, with Open the session.
 */
function BindJourney({
  start,
  rows,
  lanes,
  bindsHere,
  onReload,
  onClose,
  onBound,
  onUnbind,
  onScreen,
}: {
  start: BindStart;
  rows: readonly SessionRow[];
  lanes: readonly LaneView[];
  /** Whether the person binds in the app (a Mac, the events service's 0.37.0), or at a terminal. */
  bindsHere: boolean;
  /** Reads the lanes again, once a binding is made in the app. */
  onReload: () => Promise<void>;
  onClose: () => void;
  onBound: (lane: string, session: string) => void;
  onUnbind: (session: string) => void;
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const bridge = useBridge();
  const names = useRuleNames();
  const free = freeLanes(lanes);
  const fromSession = 'session' in start;
  // From a session with one lane free, the lane is that one: the journey opens at its card.
  const only = fromSession && free.length === 1 ? (free[0]?.name ?? null) : null;
  const [lane, setLane] = useState<string | null>('lane' in start ? start.lane : only);
  const [session, setSession] = useState<string | null>(fromSession ? start.session : null);
  const [step, setStep] = useState<1 | 2 | 3>(only === null ? 1 : 2);
  const [pick, setPick] = useState<string | null>(null);
  const [opened, setOpened] = useState<TerminalOutcome | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Refused as unattested, the card falls back to the terminal, as it does off a Mac.
  const [refused, setRefused] = useState(false);
  const inApp = bindsHere && !refused;

  const laneView = lanes.find((each) => each.name === lane) ?? null;
  const row = rows.find((each) => each.key === session) ?? null;
  // Done once the lanes, read again as the person comes back from Terminal, show this binding.
  const boundNow = laneView !== null && session !== null && laneView.binding?.window.activityKey === session;
  useEffect(() => {
    if (step === 2 && opened !== null && boundNow) setStep(3);
  }, [step, opened, boundNow]);

  const title =
    lane !== null && !fromSession
      ? SESSIONS_COPY.bindTitle(lane)
      : SESSIONS_COPY.bindForTitle(row === null ? SESSIONS_COPY.anAgentSession : rowTitle(row));
  const back = () => {
    setStep(1);
    setOpened(null);
    setProblem(null);
  };
  const done = [
    ...(step > 1 && row !== null && !fromSession
      ? [
          {
            id: 'session',
            label: SESSIONS_COPY.sessionStep,
            value: (
              <UntrustedText text={[rowTitle(row), clientName(row)].filter((each) => each !== null).join(' · ')} />
            ),
            onChange: step === 2 ? back : undefined,
          },
        ]
      : []),
    ...(step > 1 && fromSession && lane !== null
      ? [
          {
            id: 'lane',
            label: SESSIONS_COPY.laneStep,
            value: <UntrustedText text={lane} />,
            onChange: step === 2 && only === null ? back : undefined,
          },
        ]
      : []),
  ];

  const bind = async () => {
    if (lane === null || session === null) return;
    setBusy(true);
    setProblem(null);
    try {
      if (inApp) {
        // Rust asks macOS for the device's owner first, and hands the CLI the lane's name itself (DA18 part 2).
        const result = await bridge.laneBind(lane, session);
        if (result.status === 'ok') {
          await onReload();
          setStep(3);
        } else if (result.status === 'failed' && refusedAsUnattested(result.code)) setRefused(true);
        else setProblem(result.status === 'failed' ? result.message : SESSIONS_COPY.unreadable);
      } else setOpened(await bridge.openInTerminal({ kind: 'laneBind', lane, window: session }));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  let body: ReactNode = null;
  let actions: ReactNode = null;
  let end: ReactNode;
  if (step === 1 && !fromSession && lane !== null) {
    const choices = rows.filter((each) => each.bindable);
    const everyone = choices.length === 0;
    // The least recently seen session's lane: the one most likely free to give up, for All bound's Unbind….
    const oldest = [...rows].filter((each) => each.lane?.actionable === true).at(-1) ?? null;
    body = (
      <div className="flex flex-col gap-(--cue-space-3)">
        <h3 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">
          <UntrustedText text={SESSIONS_COPY.whichSession(lane)} />
        </h3>
        <Options
          label={SESSIONS_COPY.whichSession(lane)}
          chosen={pick}
          onChoose={setPick}
          options={rows.map((each) => ({
            value: each.key,
            title: rowTitle(each),
            sub: pickWords(each),
            tag: each.lane === null ? null : SESSIONS_COPY.laneOf(each.lane.name),
            disabled: !each.bindable,
          }))}
        />
        {everyone ? (
          <div
            data-slot="sessions-all-bound"
            className="flex flex-wrap items-center gap-(--cue-space-2) rounded-control bg-surface-2 px-(--cue-space-3) py-(--cue-space-2)"
          >
            <span className="min-w-[12rem] flex-1 text-(length:--cue-text-ui) text-fg">{SESSIONS_COPY.allBound}</span>
            <span className="ml-auto flex shrink-0 items-center gap-(--cue-space-1)">
              {onScreen === undefined ? null : (
                <Button size="sm" variant="ghost" onClick={() => onScreen('projects')}>
                  {SESSIONS_COPY.openProjects}
                </Button>
              )}
              {oldest?.lane == null ? null : (
                <Button size="sm" variant="ghost" onClick={() => onUnbind(oldest.key)}>
                  <UntrustedText text={SESSIONS_COPY.unbindLane(oldest.lane.name)} />
                </Button>
              )}
            </span>
          </div>
        ) : null}
      </div>
    );
    actions = (
      <>
        <Button variant="secondary" size="sm" onClick={onClose}>
          {COPY.cancel}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={pick === null || pick === ''}
          onClick={() => {
            setSession(pick);
            setStep(2);
          }}
        >
          {SESSIONS_COPY.continue}
        </Button>
      </>
    );
  } else if (step === 1 && fromSession && row !== null) {
    body = (
      <div className="flex flex-col gap-(--cue-space-3)">
        <h3 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">
          <UntrustedText text={SESSIONS_COPY.whichLane(rowTitle(row))} />
        </h3>
        <Options
          label={SESSIONS_COPY.whichLane(rowTitle(row))}
          chosen={pick}
          onChoose={setPick}
          options={free.map((each) => ({
            value: each.name,
            title: each.name,
            sub: [SESSIONS_COPY.openWords(each.open), laneFrom(each, names)].filter(Boolean).join(' · '),
            tag: null,
            disabled: false,
          }))}
        />
      </div>
    );
    actions = (
      <>
        <Button variant="secondary" size="sm" onClick={onClose}>
          {COPY.cancel}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={pick === null || pick === ''}
          onClick={() => {
            setLane(pick);
            setStep(2);
          }}
        >
          {SESSIONS_COPY.continue}
        </Button>
      </>
    );
  } else if (step === 2 && lane !== null && row !== null) {
    const words = sessionWords(row);
    const open = laneView?.open ?? 0;
    body = (
      <ApproveCard
        what={SESSIONS_COPY.wakes(lane, rowTitle(row))}
        body={
          <ul className="m-0 flex list-disc flex-col gap-(--cue-space-1) ps-(--cue-space-5)">
            <li>{SESSIONS_COPY.woken(lane, open)}</li>
            <li>{SESSIONS_COPY.reads(lane)}</li>
          </ul>
        }
        exact={<UntrustedText text={SESSIONS_COPY.bindExact(lane, words.folder, words.client)} />}
        onCancel={onClose}
        cancelLabel={opened === null ? COPY.cancel : SESSIONS_COPY.close}
        onApprove={opened === null ? () => void bind() : undefined}
        approveLabel={inApp ? SESSIONS_COPY.bindHere : SESSIONS_COPY.bindInTerminal}
        busy={busy ? 'approve' : null}
        // While macOS asks: one line above the buttons, which keep their row.
        confirm={busy && inApp ? <OwnerConfirming /> : undefined}
        result={
          opened === null && problem === null ? undefined : (
            <>
              {opened === null ? null : (
                <>
                  <TerminalResult outcome={opened} />
                  <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{SESSIONS_COPY.afterTerminal(lane)}</p>
                </>
              )}
              {problem === null ? null : (
                <p role="alert" className="m-0 text-danger">
                  <UntrustedText text={problem} />
                </p>
              )}
            </>
          )
        }
      />
    );
  } else if (step === 3 && lane !== null && row !== null) {
    end = (
      <p data-slot="bind-done" className="m-0 font-medium text-(length:--cue-text-emphasis) text-fg">
        <UntrustedText text={SESSIONS_COPY.wakes(lane, rowTitle(row))} />{' '}
        <span className="font-normal text-fg-muted">· {SESSIONS_COPY.openNow(laneView?.open ?? 0)}</span>
      </p>
    );
    actions = (
      <Button variant="primary" size="sm" onClick={() => onBound(lane, row.key)}>
        {SESSIONS_COPY.openSession}
      </Button>
    );
  }

  return (
    <JourneyShell
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={<UntrustedText text={title} />}
      step={step}
      of={3}
      done={done}
      actions={actions}
      end={end}
    >
      {body}
    </JourneyShell>
  );
}

/**
 * Unbind, in its approve card (J2; board's Unbind): what stops, and that the lane's open items stay. Only its own Unbind
 * runs `lane unbind <lane>`; Cancel, Escape or closing it runs nothing. It takes away, so the app applies it at once.
 */
function UnbindDialog({
  row,
  onClose,
  onDone,
  onGone,
}: {
  row: SessionRow | null;
  onClose: () => void;
  onDone: (said: string) => Promise<void>;
  onGone: () => Promise<void>;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lane = row?.lane ?? null;
  if (row === null || lane === null) return null;
  const words = sessionWords(row);
  const unbind = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'laneUnbind', lane: lane.name });
      if (result.status === 'ok') {
        const unbound = readUnbound(result.data);
        if (unbound === null) setProblem(SESSIONS_COPY.unreadable);
        else await onDone(SESSIONS_COPY.unbound(unbound));
      } else if (result.status === 'failed' && result.exit === NO_SUCH_LANE) {
        await onGone();
      } else {
        setProblem(result.status === 'failed' ? result.message : SESSIONS_COPY.unreadable);
      }
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(next: boolean) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Content width="md" closeLabel={SESSIONS_COPY.close} data-slot="unbind-dialog">
        <Dialog.Title>
          <UntrustedText text={SESSIONS_COPY.unbindTitle(lane.name)} />
        </Dialog.Title>
        <ApproveCard
          what={SESSIONS_COPY.stopsWaking(lane.name, rowTitle(row))}
          body={
            <ul className="m-0 flex list-disc flex-col gap-(--cue-space-1) ps-(--cue-space-5)">
              <li>{SESSIONS_COPY.noLongerWoken(lane.name)}</li>
              <li>{SESSIONS_COPY.itemsStay(lane.open)}</li>
            </ul>
          }
          exact={<UntrustedText text={SESSIONS_COPY.unbindExact(lane.name, words.folder, words.client)} />}
          onCancel={onClose}
          onApprove={() => void unbind()}
          approveLabel={SESSIONS_COPY.unbindAction}
          busy={busy ? 'approve' : null}
          result={
            problem === null ? undefined : (
              <p role="alert" className="m-0 text-danger">
                <UntrustedText text={problem} />
              </p>
            )
          }
        />
      </Dialog.Content>
    </Dialog.Root>
  );
}
