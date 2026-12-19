/**
 * Activity (screens rework design 2026-11-16, §6; board `activity-1117.html`, owner-approved 2026-11-17): what agent
 * sessions read, were told about, did and sent through Agent Comms, a list beside the session open (L1). The list's top
 * is its title, the range as a menu and Read again on one row, and under it Group by Project · Day · Tool, the choice
 * kept for this window (L2).
 *
 * By project, a session in a project's folder or inside one — a worktree of it too, where the project names where its
 * worktrees go — sits under the project's name; one in any other folder under that folder, whose ⋯ offers Make it a
 * project… (Projects' Add, that folder already chosen) and Open its folder; then Home, then the event service. Its row
 * is who ran it and when, then what it did, with a dot and a word only where a call failed or was refused (L4). By day,
 * a row is where, then who; by tool, where, then the connection and what it did.
 *
 * A session's page is a header titled by its project, its folder, or Home, with Open project or Make it a project…, Open
 * connection and ⋯ (Copy session id, Open its folder); one quiet line of who ran it, where — inside a project relative to
 * it, else from Home, never `~` — when and what it did (L3); its filters on one row (an account, a kind, Problems only);
 * then its timeline, a line a call by minute, a failure or a refusal leading with its word.
 *
 * It reads only through the allow-listed `activity sessions` and `activity show`, and the event service's projects for
 * their names and folders; Make it a project… is Projects' own journey, which makes nothing until its last button. What
 * a sender wrote stays theirs: drawn as untrusted text, marked From outside once, never read as markup.
 */
import { Button, SegmentedControl } from '@cueplusplus/ui';
import {
  Activity as ActivityMark,
  Folder,
  FolderGit2,
  FolderMinus,
  History,
  House,
  ListFilter,
  RefreshCw,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ACTIVITY_KINDS,
  channelLabel,
  connectionOfSession,
  type Filters,
  type Fold,
  foldRepeats,
  foldsByMinute,
  KIND_WORDS,
  type LineNames,
  type LineView,
  lineWords,
  NO_FILTERS,
  type Part,
  RANGES,
  type Range,
  readSessions,
  readTimeline,
  type SessionsView,
  type SessionView,
  STATUS_WORDS,
  sinceOf,
  type TimelineView,
} from '../activity.ts';
import { useBridge } from '../bridge-context.tsx';
import { ListDetail } from '../components/ListDetail.tsx';
import { ListIconButton } from '../components/ListHeader.tsx';
import {
  DetailHeader,
  ListGroup,
  ListItem,
  type MarkTone,
  NothingOpen,
  RowLines,
  StatusMark,
} from '../components/ListItems.tsx';
import { MenuButton } from '../components/MenuButton.tsx';
import { Gated } from '../components/NeedsNewerCli.tsx';
import { OutsideName, OutsideText } from '../components/OutsideText.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { DetailSkeleton, PageEmpty, PageError, RowsSkeleton } from '../components/PageStates.tsx';
import { RowMenu, type RowMenuItem } from '../components/RowMenu.tsx';
import { BANNER_COPY } from '../components/ServiceBanner.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { useListSlot } from '../components/Workspace.tsx';
import { useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import { isAccountName } from '../grammar.ts';
import { useCall } from '../hooks/use-call.ts';
import { useReloadOnReturn } from '../hooks/use-reload-on-return.ts';
import { type ActivityKind, type Call, errorMessage } from '../ipc.ts';
import { folderPathWords } from '../lanes.ts';
import { takeDestination, useArrival, useShellNavigate } from '../navigation.tsx';
import { PeopleNamesProvider } from '../people-names.tsx';
import { isMac } from '../platform.ts';
import { type ProjectV1, readProjects } from '../workflows/types.ts';
import { AccountNamesScope, useAccountNames } from './accounts/account-names.tsx';
import { useLineNames } from './activity-names.ts';
import {
  byDay,
  byProject,
  byTool,
  countWords,
  dayOf,
  GROUPINGS,
  type Grouping,
  isService,
  keepGrouping,
  PLACE_WORDS,
  type Place,
  placeOf,
  readGrouping,
  runnerWords,
} from './activity-places.ts';
import { SaidLine } from './agents-parts.tsx';
import { type AddEnded, AddProject } from './projects/AddProject.tsx';
import { ScreenFrame } from './Screen.tsx';
import { useTenantView } from './tenant/TenantProvider.tsx';

/** The screen's words (board `activity-1117.html`): a few each; what explains is the page's help. */
export const ACTIVITY_COPY = {
  title: 'Activity',
  about: [
    'What agent sessions read, were told about, did and sent through Agent Comms: subjects, senders, searches and recipients, never what a message says.',
    'It is kept on this Mac only, for 30 days by default.',
  ],
  rangeIs: (chosen: string) => `Time range: ${chosen}`,
  refresh: 'Read again',
  groupBy: 'Group by',
  sessions: 'Sessions',
  nothingOpen: 'Choose a session',
  noActivity: (range: string) => `No agent activity in ${range}`,
  showMonth: 'Show 30 days',
  couldNotRead: 'Activity couldn’t be read',
  unreadable: 'The activity log could not be read.',
  today: 'Today',
  yesterday: 'Yesterday',
  earlier: 'Earlier',
  eventService: PLACE_WORDS.eventService,
  onItsOwn: PLACE_WORDS.onItsOwn,
  aCommand: PLACE_WORDS.aCommand,
  folderUnknown: PLACE_WORDS.folderUnknown,
  noClient: PLACE_WORDS.noClient,
  failed: (n: number) => `${n} failed`,
  refused: (n: number) => `${n} refused`,
  openProject: 'Open project',
  makeProject: 'Make it a project…',
  openConnection: 'Open connection',
  more: 'More',
  moreFor: (name: string) => `More for ${name}`,
  copyId: 'Copy session id',
  openFolder: 'Open its folder',
  // What a group's caption is, on hover (board).
  projectHint: (name: string) => `Project · ${name}`,
  folderHint: 'A folder in no project',
  homeHint: 'Your home folder',
  serviceHint: 'The event service',
  everyAccount: 'Every account',
  everyKind: 'Every kind',
  account: (chosen: string) => `Account: ${chosen}`,
  kind: (chosen: string) => `Kind: ${chosen}`,
  problemsOnly: 'Problems only',
  filters: 'Filters',
  timeline: 'Timeline',
  nothingInRange: 'Nothing from this session in this range',
  noMatch: 'No calls match these filters',
  moreNotShown: 'More calls not shown',
  clientHint: 'An app names itself: this is what it said, not proof of what it is.',
  repeats: (count: number, span: string) => `${count} times${span === '' ? '' : `, ${span}`}`,
} as const;

/** The page's help (I1): what it shows, and how to read it. */
export const ACTIVITY_HELP: PageHelpContent = {
  what: ACTIVITY_COPY.about,
  steps: [
    'Choose a time range, and group the sessions by project, by day or by tool, newest first.',
    'By project, a session in a project’s folder, or in a folder inside it or one of its worktrees, is listed under the project; one in any other folder under that folder, then your home folder, then the event service.',
    'Make it a project…, in a folder’s ⋯ or on its session’s page, adds that folder as a project to the workspace chosen at the top.',
    'Open a session to see its calls, one line each, grouped by minute. Narrow them by account, kind, or to problems only.',
    'Open project and Open connection go to the session’s project and the connection its calls came through.',
    'Nothing here changes anything but Make it a project…: it only shows what happened. What a sender wrote is outlined, and marked From outside.',
  ],
  sections: [{ heading: 'An app’s name', lines: [ACTIVITY_COPY.clientHint] }],
};

// ── Reading ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a read came to: loading, there, nothing in the range (core's NOT_FOUND), or what went wrong. */
type Read<T> =
  | { state: 'loading' }
  | { state: 'ready'; value: T }
  | { state: 'nothing' }
  | { state: 'error'; message: string };

/**
 * Runs one allow-listed read when its call changes and on `tick`, keeping only the answer of the read asked last — and
 * telling core's NOT_FOUND, which `show` answers for a session with nothing in the range, from a failure.
 */
function useRead<T>(call: Call, parse: (value: unknown) => T | null, tick: number): Read<T> {
  const bridge = useBridge();
  const key = JSON.stringify(call);
  const [shown, setShown] = useState<{ key: string; read: Read<T> } | null>(null);
  const asked = useRef(0);
  const latestParse = useRef(parse);
  latestParse.current = parse;
  const run = useCallback(async () => {
    const ask = ++asked.current;
    let next: Read<T>;
    try {
      const result = await bridge.cli(JSON.parse(key) as Call);
      if (result.status === 'ok') {
        const value = latestParse.current(result.data);
        next = value === null ? { state: 'error', message: ACTIVITY_COPY.unreadable } : { state: 'ready', value };
      } else if (result.status === 'failed' && result.code === 'NOT_FOUND') {
        next = { state: 'nothing' };
      } else if (result.status === 'failed') {
        next = { state: 'error', message: result.message };
      } else {
        next = { state: 'error', message: ACTIVITY_COPY.unreadable };
      }
    } catch (error) {
      next = { state: 'error', message: errorMessage(error) };
    }
    if (ask === asked.current) setShown({ key, read: next });
  }, [bridge, key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the tick is what asks for the read again.
  useEffect(() => {
    void run();
  }, [run, tick]);
  useReloadOnReturn(run);
  return shown === null || shown.key !== key ? { state: 'loading' } : shown.read;
}

/** The event service's projects, for their names and folders. */
interface Projects {
  /** None where there is no event service, or none could be read. */
  readonly projects: readonly ProjectV1[];
  /** Make it a project… can be offered: the event service has projects, and they were read. */
  readonly makes: boolean;
  readonly reload: () => Promise<void>;
}

function useProjects(): Projects {
  const { installation, eventsVersion } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  const { result, reload } = useCall<unknown>(present ? { kind: 'eventsProjectsList' } : null);
  const read = useMemo((): readonly ProjectV1[] | null => {
    if (result.state !== 'ready') return null;
    try {
      return readProjects(result.value).projects;
    } catch {
      return null;
    }
  }, [result]);
  // Projects are the event service's from 0.36.0, as the Projects screen has them.
  const makes =
    present &&
    read !== null &&
    eventsVersion !== 'absent' &&
    eventsVersion.state === 'ready' &&
    supports(eventsVersion.value, 'workflows');
  return { projects: read ?? [], makes, reload };
}

// ── A session, in words ────────────────────────────────────────────────────────────────────────────────────────

/** Failed and refused calls, as one dot and a word: failed first; both, on hover. */
function marksOf(session: SessionView): { tone: MarkTone; words: string; both: string } | null {
  const { failed, refused } = session.outcomes;
  if (failed === 0 && refused === 0) return null;
  const both = [failed > 0 ? ACTIVITY_COPY.failed(failed) : null, refused > 0 ? ACTIVITY_COPY.refused(refused) : null]
    .filter(Boolean)
    .join(', ');
  return failed > 0
    ? { tone: 'danger', words: ACTIVITY_COPY.failed(failed), both }
    : { tone: 'warn', words: ACTIVITY_COPY.refused(refused), both };
}

/**
 * A moment: the time when it is today or yesterday, the day otherwise; with `days`, Yesterday for yesterday's. The whole
 * moment on hover.
 */
function Short({ at, days = false }: { at: string; days?: boolean }) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return <UntrustedText text={at} />;
  const day = dayOf(at);
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
    >
      {day === 'earlier'
        ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
        : day === 'yesterday' && days
          ? ACTIVITY_COPY.yesterday
          : date.toLocaleTimeString(undefined, { timeStyle: 'short' })}
    </time>
  );
}

/** A session's span: "2:16–2:44 AM", or the days where it ran over more than one. */
function spanWords(session: SessionView): string {
  return spanBetween(session.firstSeen, session.lastSeen);
}

/** From one moment to another: "2:16–2:44 AM" on one day, the days where they are not. */
function spanBetween(first: string, last: string): string {
  const from = new Date(first);
  const to = new Date(last);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return '';
  const time = (date: Date) => date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (from.toDateString() === to.toDateString()) return `${time(from)}–${time(to)}`;
  const day = (date: Date) => date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `${day(from)}–${day(to)}`;
}

/** The session's folder in words, for hover: from Home, never `~`. */
function folderHover(session: SessionView): string | undefined {
  return session.folder === null ? undefined : folderPathWords(session.folder);
}

/** The folder Make it a project… takes: the session's own, as core gave it — a full path, never the event service's. */
function makeableFolder(session: SessionView): string | null {
  const path = session.path ?? '';
  return !isService(session) && (path.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(path)) ? path : null;
}

/** The folder Open its folder reveals: on a Mac, the session's own as core gave it, a full path; Rust reveals no other. */
function revealableFolder(session: SessionView): string | null {
  const path = session.path ?? '';
  return isMac() && path.startsWith('/') && !isService(session) ? path : null;
}

/** A group's mark, by what it is (board): a project's, a folder's in no project, the home's, the event service's. */
function PlaceMark({ kind }: { kind: Place['kind'] }) {
  const Icon =
    kind === 'project'
      ? FolderGit2
      : kind === 'folder'
        ? FolderMinus
        : kind === 'home'
          ? House
          : kind === 'service'
            ? ActivityMark
            : Folder;
  return <Icon aria-hidden="true" className="size-icon-sm shrink-0" />;
}

function hintOf(place: Place): string {
  switch (place.kind) {
    case 'project':
      return ACTIVITY_COPY.projectHint(place.name);
    case 'folder':
      return ACTIVITY_COPY.folderHint;
    case 'home':
      return ACTIVITY_COPY.homeHint;
    case 'service':
      return ACTIVITY_COPY.serviceHint;
    default:
      return place.name;
  }
}

// ── The screen ─────────────────────────────────────────────────────────────────────────────────────────────────

export function Activity() {
  return (
    <ScreenFrame
      filtered
      title={ACTIVITY_COPY.title}
      help={ACTIVITY_HELP}
      width="full"
      service={BANNER_COPY.consequences.activity}
    >
      <Gated feature="activity">
        <AccountNamesScope>
          <ActivityViews />
        </AccountNamesScope>
      </Gated>
    </ScreenFrame>
  );
}

/** What a link asked to open: one session, or a connection's newest. */
type Asked = { session?: string | undefined; connection?: string | undefined } | null;

/** Make it a project…, open: the folder it takes, and the session to open once it is a project. */
interface Making {
  readonly path: string;
  readonly session: string;
}

function ActivityViews() {
  const [range, setRange] = useState<Range>('7d');
  const [tick, setTick] = useState(0);
  // Worked out when the range is chosen and again on each Read again, so Today moves on past midnight.
  const [since, setSince] = useState(() => sinceOf('7d'));
  const read = useRead<SessionsView>({ kind: 'activitySessions', since }, readSessions, tick);
  const { view, showsAccountName } = useTenantView();
  const { projects, makes, reload: reloadProjects } = useProjects();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const navigate = useShellNavigate();
  const [grouping, setGrouping] = useState<Grouping>(readGrouping);
  const groupLabel = useId();
  const [making, setMaking] = useState<Making | null>(null);
  const [said, setSaid] = useState<{ session: string; text: string } | null>(null);
  const [asked, setAsked] = useState<Asked>(() => {
    const destination = takeDestination('activity');
    return destination === null ? null : { session: destination.session, connection: destination.connection };
  });
  useArrival('activity', (destination) =>
    setAsked({ session: destination.session, connection: destination.connection }),
  );
  const [open, setOpen] = useState<string | null>(null);
  // A session shows under each workspace it touched; one that touched no account, only in All.
  const sessions = useMemo(
    () =>
      read.state === 'ready'
        ? read.value.sessions.filter(
            (session) => view.kind === 'all' || session.accounts.some((account) => showsAccountName(account)),
          )
        : [],
    [read, view.kind, showsAccountName],
  );
  const placeFor = useCallback((session: SessionView) => placeOf(session, projects, home), [projects, home]);
  // What a link asked for opens once the sessions are read: the session itself, or the connection's newest.
  useEffect(() => {
    if (asked === null || read.state !== 'ready') return;
    const found =
      asked.session !== undefined
        ? sessions.find((session) => session.key === asked.session)
        : sessions.find((session) => session.connection?.id === asked.connection);
    if (found !== undefined) setOpen(found.key);
    setAsked(null);
  }, [asked, read.state, sessions]);
  const beside = useListSlot() !== undefined;
  const shownOpen = open ?? null;
  const none = read.state === 'nothing' || (read.state === 'ready' && sessions.length === 0);
  const rangeLabel = RANGES.find((each) => each.value === range)?.label ?? range;
  const pickRange = (next: Range) => {
    setRange(next);
    setSince(sinceOf(next));
  };
  const pickGrouping = (next: Grouping) => {
    setGrouping(next);
    keepGrouping(next);
  };
  const openSession = (key: string) => {
    setOpen(key);
    if (said?.session !== key) setSaid(null);
  };
  const rangeControl = (
    <MenuButton
      label={rangeLabel}
      ariaLabel={ACTIVITY_COPY.rangeIs(rangeLabel)}
      align="end"
      groups={[{ items: RANGES.map(({ value, label }) => ({ id: value, label, checked: value === range })) }]}
      onPick={(id) => pickRange(id as Range)}
    />
  );
  // On the title's row (board): the range, then Read again.
  const titleActions = (
    <span data-slot="activity-range" className="flex shrink-0 items-center gap-(--cue-space-1)">
      {rangeControl}
      <ListIconButton
        label={ACTIVITY_COPY.refresh}
        icon={RefreshCw}
        onClick={() => {
          setSince(sinceOf(range));
          setTick((n) => n + 1);
        }}
      />
    </span>
  );
  const header = (
    <div data-slot="activity-grouping" className="flex h-control-sm min-w-0 items-center gap-(--cue-space-2)">
      <span id={groupLabel} className="shrink-0 text-(length:--cue-text-label) text-fg-subtle">
        {ACTIVITY_COPY.groupBy}
      </span>
      <SegmentedControl
        indicator
        aria-labelledby={groupLabel}
        size="sm"
        items={GROUPINGS.map(({ value, label }) => ({ value, label }))}
        value={grouping}
        onValueChange={(value) => pickGrouping(value as Grouping)}
      />
    </div>
  );

  const row = (session: SessionView, place: Place) => (
    <SessionRow
      key={session.key}
      session={session}
      place={place}
      grouping={grouping}
      current={session.key === shownOpen}
      onOpen={() => openSession(session.key)}
    />
  );

  let body: ReactNode = null;
  let empty: ReactNode | undefined;
  if (read.state === 'loading') body = <RowsSkeleton rows={6} />;
  else if (read.state === 'error')
    empty = (
      <PageError
        title={ACTIVITY_COPY.couldNotRead}
        reason={<UntrustedText text={read.message} />}
        onRetry={() => setTick((n) => n + 1)}
      />
    );
  else if (none)
    empty = (
      <div data-slot="activity-empty" className="flex min-w-0 flex-col gap-(--cue-space-3)">
        <div>{rangeControl}</div>
        <PageEmpty
          icon={History}
          title={ACTIVITY_COPY.noActivity(rangeLabel.toLowerCase())}
          actions={
            range === '30d' ? null : (
              <Button variant="primary" onClick={() => pickRange('30d')}>
                {ACTIVITY_COPY.showMonth}
              </Button>
            )
          }
        />
      </div>
    );
  else if (grouping === 'day')
    body = byDay(sessions).map((group) => (
      <ListGroup key={group.key} title={ACTIVITY_COPY[group.head]} data-group={group.key}>
        {group.sessions.map((session) => row(session, placeFor(session)))}
      </ListGroup>
    ));
  else if (grouping === 'tool')
    body = byTool(sessions).map((group) => (
      <ListGroup key={group.key} title={<UntrustedText text={group.head} />} data-group={group.key}>
        {group.sessions.map((session) => row(session, placeFor(session)))}
      </ListGroup>
    ));
  else
    body = byProject(sessions, placeFor).map((group) => {
      const place = group.head;
      const newest = group.sessions[0];
      return (
        <ListGroup
          key={group.key}
          title={<UntrustedText text={place.name} />}
          mark={<PlaceMark kind={place.kind} />}
          hint={hintOf(place)}
          data-group={group.key}
          data-place={place.kind}
          action={
            place.kind === 'folder' && newest !== undefined ? (
              <FolderMenu
                name={place.name}
                session={newest}
                makes={makes}
                onMake={(path) => setMaking({ path, session: newest.key })}
              />
            ) : undefined
          }
        >
          {group.sessions.map((session) => row(session, place))}
        </ListGroup>
      );
    });

  /** The journey ended: a project added — the group is now the project's, its session open — or one opened. */
  const ended = async ({ projectId, said: words }: AddEnded) => {
    const from = making;
    setMaking(null);
    if (words === null) {
      navigate?.({ screen: 'projects', project: projectId });
      return;
    }
    await reloadProjects();
    if (from !== null) {
      setOpen(from.session);
      setSaid({ session: from.session, text: words });
    }
  };

  const summary = shownOpen === null ? undefined : sessions.find((session) => session.key === shownOpen);
  const detail =
    summary !== undefined ? (
      // The people a session's lines name by id, by name: read for the session open, and only then.
      <PeopleNamesProvider key={summary.key}>
        <OneSession
          summary={summary}
          since={since}
          tick={tick}
          placeFor={placeFor}
          makes={makes}
          said={said?.session === summary.key ? said.text : null}
          onMake={(path) => setMaking({ path, session: summary.key })}
        />
      </PeopleNamesProvider>
    ) : shownOpen !== null && read.state === 'loading' ? (
      <DetailSkeleton />
    ) : null;

  return (
    <>
      <ListDetail
        label={ACTIVITY_COPY.sessions}
        header={header}
        titleActions={titleActions}
        detail={detail}
        placeholder={beside && read.state === 'loading' ? null : <NothingOpen title={ACTIVITY_COPY.nothingOpen} />}
        onBack={() => setOpen(null)}
        busy={read.state === 'loading'}
        empty={empty}
      >
        {body}
      </ListDetail>
      {making === null ? null : (
        <AddProject
          open
          known={projects}
          home={home}
          folder={making.path}
          onClose={() => setMaking(null)}
          onEnded={ended}
        />
      )}
    </>
  );
}

/**
 * One session's row (board), as the list is grouped: by project, who ran it and when, then what it did; by day, where and
 * when, then who ran it; by tool, where and when, then its connection and what it did. A dot and a word where a call
 * failed or was refused, both on hover.
 */
function SessionRow({
  session,
  place,
  grouping,
  current,
  onOpen,
}: {
  session: SessionView;
  place: Place;
  grouping: Grouping;
  current: boolean;
  onOpen: () => void;
}) {
  const marks = marksOf(session);
  const connection = session.connection ?? null;
  const counts = countWords(session).join(' · ');
  const [title, meta] =
    grouping === 'project'
      ? [runnerWords(session, connection), counts]
      : grouping === 'day'
        ? [place.name, runnerWords(session, connection)]
        : [
            isService(session) ? ACTIVITY_COPY.onItsOwn : place.name,
            [connection?.name ?? null, counts === '' ? null : counts].filter(Boolean).join(' · '),
          ];
  return (
    <ListItem current={current} data-session={session.key} onOpen={onOpen}>
      <RowLines
        title={
          <span title={folderHover(session)}>
            <UntrustedText text={title} />
          </span>
        }
        when={<Short at={session.lastSeen} days={grouping !== 'day'} />}
        meta={meta === '' ? null : <UntrustedText text={meta} />}
        status={
          marks === null ? null : (
            <span data-slot="activity-marks" title={marks.both}>
              <StatusMark tone={marks.tone}>{marks.words}</StatusMark>
            </span>
          )
        }
      />
    </ListItem>
  );
}

/** A folder in no project's ⋯ (board): Make it a project…, and on a Mac Open its folder. */
function FolderMenu({
  name,
  session,
  makes,
  onMake,
}: {
  name: string;
  session: SessionView;
  makes: boolean;
  onMake: (path: string) => void;
}) {
  const bridge = useBridge();
  const makeable = makes ? makeableFolder(session) : null;
  const revealable = revealableFolder(session);
  const items: RowMenuItem[] = [
    ...(makeable === null ? [] : [{ label: ACTIVITY_COPY.makeProject, onSelect: () => onMake(makeable) }]),
    ...(revealable === null
      ? []
      : [
          {
            label: ACTIVITY_COPY.openFolder,
            onSelect: () => void bridge.revealFolder(revealable).catch(() => undefined),
          },
        ]),
  ];
  return <RowMenu always label={ACTIVITY_COPY.moreFor(name)} items={items} />;
}

// ── One session ────────────────────────────────────────────────────────────────────────────────────────────────

/** The call `show` makes for this session, range and filters: only the filters set, each a closed word or a name. */
function showCall(key: string, since: ReturnType<typeof sinceOf>, filters: Filters): Call {
  return {
    kind: 'activityShow',
    session: key,
    since,
    ...(filters.kind === null ? {} : { activityKind: filters.kind }),
    ...(filters.account === null ? {} : { account: filters.account }),
  };
}

function OneSession({
  summary,
  since,
  tick,
  placeFor,
  makes,
  said,
  onMake,
}: {
  summary: SessionView;
  since: ReturnType<typeof sinceOf>;
  tick: number;
  placeFor: (session: SessionView) => Place;
  makes: boolean;
  /** What Make it a project… came to, for this session. */
  said: string | null;
  onMake: (path: string) => void;
}) {
  const titleId = useId();
  const bridge = useBridge();
  const navigate = useShellNavigate();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [problems, setProblems] = useState(false);
  const read = useRead<TimelineView>(showCall(summary.key, since, filters), readTimeline, tick);
  const { showsAccount } = useTenantView();
  const lines = useMemo(
    () =>
      read.state === 'ready'
        ? read.value.lines.filter(
            (line) => showsAccount(line.account.id || null) && (!problems || line.outcome !== 'ok'),
          )
        : [],
    [read, showsAccount, problems],
  );
  const names = useLineNames(lines);
  // The head is the session over the range asked, once it is read; the list's until then.
  const session = read.state === 'ready' ? read.value.session : summary;
  const connection = connectionOfSession(summary, read.state === 'ready' ? read.value.lines : []);
  const place = placeFor(session);
  const marks = marksOf(session);
  // What gives way first, cut with an ellipsis, is who ran it and where: the span and the counts stay whole.
  const where = [runnerWords(session, connection), place.where]
    .filter((each): each is string => each !== null && each !== '')
    .join(' · ');
  const facts = [spanWords(session) || null, ...countWords(session)].filter((each): each is string => each !== null);
  const revealable = revealableFolder(session);
  const makeable = place.kind === 'folder' && makes ? makeableFolder(session) : null;
  return (
    <section
      aria-labelledby={titleId}
      data-slot="activity-session"
      data-session={session.key}
      data-place={place.kind}
      className="flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-4)"
    >
      <DetailHeader
        titleId={titleId}
        title={<UntrustedText text={place.name} />}
        // Plain text on one line: an app's and a folder's names are text, never markup, and never wrap the line.
        meta={<span title={where}>{where}</span>}
        facts={facts}
        state={marks === null ? undefined : { tone: marks.tone, words: marks.both }}
        actions={
          <>
            {place.kind !== 'project' || navigate === null ? null : (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigate({ screen: 'projects', project: place.project.projectId })}
              >
                {ACTIVITY_COPY.openProject}
              </Button>
            )}
            {makeable === null ? null : (
              <Button size="sm" variant="secondary" onClick={() => onMake(makeable)}>
                {ACTIVITY_COPY.makeProject}
              </Button>
            )}
            {connection === null || navigate === null ? null : (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigate({ screen: 'connections', connection: connection.id })}
              >
                {ACTIVITY_COPY.openConnection}
              </Button>
            )}
            <RowMenu
              always
              label={ACTIVITY_COPY.more}
              items={[
                {
                  label: ACTIVITY_COPY.copyId,
                  onSelect: () => void bridge.copyText(session.key).catch(() => undefined),
                },
                // On a Mac, Finder shows the session's folder, as this read gave it: Rust reveals none other.
                ...(revealable === null
                  ? []
                  : [
                      {
                        label: ACTIVITY_COPY.openFolder,
                        onSelect: () => void bridge.revealFolder(revealable).catch(() => undefined),
                      },
                    ]),
              ]}
            />
          </>
        }
      />
      <SaidLine said={said === null ? null : { ok: true, text: <UntrustedText text={said} /> }} />
      <SessionFilters
        session={session}
        filters={filters}
        onChange={setFilters}
        problems={problems}
        onProblems={setProblems}
      />
      <section aria-label={ACTIVITY_COPY.timeline} data-slot="activity-timeline" className="flex min-w-0 flex-col">
        {read.state === 'loading' ? (
          <RowsSkeleton rows={4} />
        ) : read.state === 'error' ? (
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={read.message} />
          </p>
        ) : read.state === 'nothing' ? (
          <p className="m-0 text-fg-muted">{ACTIVITY_COPY.nothingInRange}</p>
        ) : lines.length === 0 ? (
          <p className="m-0 text-fg-muted">{ACTIVITY_COPY.noMatch}</p>
        ) : (
          <Lines lines={lines} names={names} />
        )}
        {read.state === 'ready' && read.value.more ? (
          <p role="status" className="m-0 mt-(--cue-space-3) text-(length:--cue-text-ui) text-fg-muted">
            {ACTIVITY_COPY.moreNotShown}
          </p>
        ) : null}
      </section>
    </section>
  );
}

const ALL = 'all';

/** The account's name as the person gave it, else its name for agents. */
function useAccountWords(): (account: string) => string {
  const { entries } = useAccountNames();
  return (account) => entries.find((entry) => entry.id === account)?.label ?? account;
}

/**
 * The filters on one row (board): which account — the session's own, by name — which kind, and Problems only. A
 * session with one account has nothing to narrow it to: that menu is not drawn, unless one is chosen.
 */
function SessionFilters({
  session,
  filters,
  onChange,
  problems,
  onProblems,
}: {
  session: SessionView;
  filters: Filters;
  onChange: (filters: Filters) => void;
  problems: boolean;
  onProblems: (on: boolean) => void;
}) {
  const named = useAccountWords();
  // Only a name the allow-list takes is offered: the account is passed on, and Rust refuses any other.
  const accounts = session.accounts.filter(isAccountName);
  const accountLabel = filters.account === null ? ACTIVITY_COPY.everyAccount : named(filters.account);
  const kindLabel = filters.kind === null ? ACTIVITY_COPY.everyKind : KIND_WORDS[filters.kind];
  return (
    <fieldset
      aria-label={ACTIVITY_COPY.filters}
      data-slot="activity-filters"
      className="m-0 flex min-w-0 flex-nowrap items-center gap-(--cue-space-2) border-0 p-0"
    >
      {accounts.length < 2 && filters.account === null ? null : (
        <span
          data-set={filters.account === null ? undefined : ''}
          className="flex min-w-0 shrink data-set:[&_[data-slot=menu-button]]:border-accent data-set:[&_[data-slot=menu-button]]:text-accent"
        >
          <MenuButton
            label={accountLabel}
            ariaLabel={ACTIVITY_COPY.account(accountLabel)}
            groups={[
              {
                items: [
                  { id: ALL, label: ACTIVITY_COPY.everyAccount, checked: filters.account === null },
                  ...accounts.map((account) => ({
                    id: account,
                    label: named(account),
                    checked: filters.account === account,
                  })),
                ],
              },
            ]}
            onPick={(id) => onChange({ ...filters, account: id === ALL ? null : id })}
          />
        </span>
      )}
      <span
        data-set={filters.kind === null ? undefined : ''}
        className="flex min-w-0 shrink data-set:[&_[data-slot=menu-button]]:border-accent data-set:[&_[data-slot=menu-button]]:text-accent"
      >
        <MenuButton
          label={kindLabel}
          ariaLabel={ACTIVITY_COPY.kind(kindLabel)}
          groups={[
            {
              items: [
                { id: ALL, label: ACTIVITY_COPY.everyKind, checked: filters.kind === null },
                ...ACTIVITY_KINDS.map((kind) => ({
                  id: kind,
                  label: KIND_WORDS[kind],
                  checked: filters.kind === kind,
                })),
              ],
            },
          ]}
          onPick={(id) => onChange({ ...filters, kind: id === ALL ? null : (id as ActivityKind) })}
        />
      </span>
      <Button
        size="sm"
        variant="secondary"
        icon={ListFilter}
        aria-pressed={problems}
        className={`shrink-0 ${problems ? 'bg-(--cue-accent-soft) text-accent' : ''}`}
        onClick={() => onProblems(!problems)}
      >
        {ACTIVITY_COPY.problemsOnly}
      </Button>
    </fieldset>
  );
}

// ── The timeline ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The lines, newest first, under the minute they fall in: the time beside them, a line a call — and a run of lines that
 * say the same thing one line, under its newest's minute (owner, 2026-11-17).
 */
function Lines({ lines, names }: { lines: readonly LineView[]; names: LineNames }) {
  const minutes = useMemo(() => foldsByMinute(foldRepeats(lines)), [lines]);
  return (
    <ol className="m-0 flex list-none flex-col gap-(--cue-space-4) p-0">
      {minutes.map((minute) => (
        <li key={minute.at} data-minute={minute.at} className="flex min-w-0 items-start gap-(--cue-space-4)">
          <span className="w-16 shrink-0 pt-px text-(length:--cue-text-ui) text-fg-muted tabular-nums">
            <Short at={minute.at} />
          </span>
          <ul className="m-0 flex min-w-0 flex-1 list-none flex-col gap-(--cue-space-3) p-0">
            {minute.folds.map((fold, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two calls can share a moment; the list never moves.
              <FoldRow key={`${fold.lines[0]?.at ?? ''}-${index}`} fold={fold} names={names} />
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

/**
 * A run of calls that said the same thing, as one line: its newest's words, a quiet `×4` and when it ran from and to;
 * pressed, each call under it, by its time. A run of one is its line.
 */
function FoldRow({ fold, names }: { fold: Fold; names: LineNames }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const newest = fold.lines[0];
  if (newest === undefined) return null;
  if (fold.lines.length === 1) return <LineRow line={newest} names={names} />;
  const span = spanBetween(fold.lines.at(-1)?.at ?? newest.at, newest.at);
  const count = fold.lines.length;
  return (
    <LineRow
      line={newest}
      names={names}
      repeats={
        <button
          type="button"
          data-slot="line-repeats"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={ACTIVITY_COPY.repeats(count, span)}
          onClick={() => setOpen((was) => !was)}
          className="ml-(--cue-space-1) cursor-pointer whitespace-nowrap rounded-control border-0 bg-transparent p-0 text-(length:--cue-text-ui) text-fg-muted tabular-nums hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {`×${count}`}
          {span === '' ? null : ` · ${span}`}
        </button>
      }
    >
      {open ? (
        <ul id={listId} data-slot="line-repeated" className="m-0 flex list-none flex-col gap-(--cue-space-1) p-0">
          {fold.lines.map((line, index) => {
            const words = lineWords(line, names);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the calls are never reordered.
              <li key={`${line.at}-${index}`} className="flex min-w-0 items-start gap-(--cue-space-3)">
                <span className="shrink-0 text-(length:--cue-text-ui) text-fg-muted tabular-nums">
                  <Short at={line.at} />
                </span>
                <span className="min-w-0 break-words text-(length:--cue-text-ui) text-fg-muted">
                  <Words parts={words.status === null ? words.headline : (words.detail ?? words.headline)} />
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </LineRow>
  );
}

/** A run of a line's words: the app's as text, an id in mono, a sender's outlined and marked. Active work's too. */
export function Words({ parts }: { parts: readonly Part[] }) {
  return (
    <>
      {parts.map((part, index) =>
        'outside' in part ? (
          part.box ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts are never reordered.
            <OutsideName key={index} text={part.outside} />
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts are never reordered.
            <OutsideText key={index} text={part.outside} />
          )
        ) : 'literal' in part ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are never reordered.
          <span key={index} className="font-mono">
            {part.literal}
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are never reordered.
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

/**
 * One call: its channel's mark (its account on hover), what it did in a few words — a refusal or a failure leading with
 * its word — and what it was about under it. A sender's words are outlined and marked From outside, once each.
 */
function LineRow({
  line,
  names,
  repeats,
  children,
}: {
  line: LineView;
  names: LineNames;
  /** A run's `×4` and its span, after its words. */
  repeats?: ReactNode;
  /** A run's calls, under its words. */
  children?: ReactNode;
}) {
  const named = useAccountWords();
  const words = lineWords(line, names);
  const status = words.status;
  const account = line.account.alias || line.account.id;
  const channel = channelLabel(line.channel);
  return (
    <li
      className="flex min-w-0 items-start gap-(--cue-space-3)"
      data-kind={line.kind}
      data-outcome={line.outcome}
      data-repeats={repeats === undefined ? undefined : ''}
    >
      <span
        aria-hidden="true"
        title={[channel, account === '' ? null : named(account)].filter(Boolean).join(' · ')}
        data-slot="line-channel"
        className="mt-px flex size-5 shrink-0 items-center justify-center rounded-control bg-surface-3 font-semibold text-(length:--cue-text-label) text-fg-muted"
      >
        {channel.charAt(0).toUpperCase()}
      </span>
      <span className="sr-only">{`${channel}${account === '' ? '' : ` · ${named(account)}`}: `}</span>
      {/* A block, since a run's calls are a list under its words. */}
      <div data-slot="line-words" className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
        <span className="min-w-0 break-words text-(length:--cue-text-body) text-fg">
          {status === null ? null : (
            <span className={status === 'failed' ? 'font-medium text-danger' : 'font-medium text-warn'}>
              {STATUS_WORDS[status]}
              {words.headline.length === 0 ? '' : ': '}
            </span>
          )}
          <Words parts={words.headline} />
          {repeats === undefined ? null : <> {repeats}</>}
        </span>
        {words.detail === null ? null : (
          <span className="min-w-0 break-words text-(length:--cue-text-ui) text-fg-muted">
            <Words parts={words.detail} />
          </span>
        )}
        {children}
      </div>
    </li>
  );
}
