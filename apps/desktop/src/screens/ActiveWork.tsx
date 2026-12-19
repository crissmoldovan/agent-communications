/**
 * Active work (screens rework design 2026-11-16, §2, §6, phase 4; board `active-work.html`; the owner, 2026-11-16: "a
 * side menu [that] shows what's actually ongoing now and shows a little preview. When I'm selecting, I see full details
 * of what's actually been done … filter work by 'Work in Progress' and 'Work Completed', and then filter by when"): the
 * work in a list beside its detail (L1). The list's top is one row (L2): one menu of what to show and when, labelled by
 * its choice with its count, the workflow and lane filters behind an icon, and search. Each row is calm (L4): its name
 * and when, then one preview line and how it stands as a dot and a word. Opened, an item shows its whole journey
 * (`ActiveWorkPage.tsx`).
 *
 * The Queue folded into it: its open items and the messages nobody took are Waiting for you, with the badge's count
 * (W4), Done, Dismiss, Give to… and I'll handle it on the item's header, Reopen once done. The `queue` link opens here,
 * at Waiting for you.
 *
 * Only what the app reads today (the event service's messages, runs and queue; core's activity, takes and approvals),
 * through the readings the screens keep, so it opens at once from what was read before (the preloads, Messages).
 */
import { AlertDialog, Button, Dialog, Input } from '@cueplusplus/ui';
import { Activity as ActivityIcon, RefreshCw } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  DEFAULT_WHEN,
  dayValue,
  inWhen,
  previewOf,
  type RuleNames,
  rangeOf,
  ruleNamesOf,
  SPAN_WORDS,
  type StartedByRun,
  shownWork,
  startedByRun,
  startedOf,
  WORK_FURTHEST_MS,
  WORK_SHOW_WORDS,
  WORK_SHOWS,
  WORK_SPANS,
  type WorkItem,
  type WorkShow,
  type WorkWhen,
  whenWords,
  workCounts,
  workItems,
  workLane,
  workRule,
  workRuns,
} from '../active-work.ts';
import { useBridge } from '../bridge-context.tsx';
import { ListDetail } from '../components/ListDetail.tsx';
import { FilterMenu, ListControls, ListIconButton, ListSearch } from '../components/ListHeader.tsx';
import { ListItem, ListItems, RowLines, StatusMark } from '../components/ListItems.tsx';
import { MenuButton, type MenuGroup } from '../components/MenuButton.tsx';
import { NeedsNewerCli } from '../components/NeedsNewerCli.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { DetailSkeleton, PageEmpty, PageError, RowsSkeleton } from '../components/PageStates.tsx';
import { RowMenu } from '../components/RowMenu.tsx';
import { BANNER_COPY } from '../components/ServiceBanner.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { useListSlot } from '../components/Workspace.tsx';
import { COPY, type Screen } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { splitEnvelopes } from '../envelope.ts';
import { supports } from '../gates.ts';
import { useCall } from '../hooks/use-call.ts';
import { type Call, errorMessage } from '../ipc.ts';
import { type JoinedMessage, join } from '../messages/join.ts';
import type { MessageEvent, Millis } from '../messages/read.ts';
import type { StoryContext } from '../messages/story.ts';
import { NavigationProvider, takeDestination, useArrival } from '../navigation.tsx';
import { readCleared, readQueueList } from '../queue.ts';
import { QUEUE_OPEN_LIST } from '../screen-reads.ts';
import { readStartedList } from '../started-sessions.ts';
import { WorkPage, WorkTitle } from './ActiveWorkPage.tsx';
import { Said } from './MessageParts.tsx';
import type { AccountsInfo } from './Messages.tsx';
import { joinOptionsOf, type MessagesReads, settlingOf, timeWords, useMessagesReads } from './Messages.tsx';
import { ScreenFrame } from './Screen.tsx';
import { StartedRowLine } from './StartedSession.tsx';
import { useQueueWaiting } from './tenant/queue-in-view.ts';
import { useTenantView } from './tenant/TenantProvider.tsx';

export const ACTIVE_WORK_COPY = {
  title: 'Active work',
  show: 'Show',
  when: 'When',
  custom: 'Custom range…',
  customTitle: 'Custom range',
  from: 'From',
  to: 'To',
  apply: 'Show',
  /** The menu's name for a screen reader: what it chooses, and what is chosen. */
  menuLabel: (chosen: string) => `What to show, and when: ${chosen}`,
  workflow: 'Workflow',
  lane: 'Lane',
  allWorkflows: 'All workflows',
  allLanes: 'All lanes',
  search: 'Search active work',
  refresh: 'Read again',
  nothing: {
    progress: 'Nothing in progress',
    waiting: 'Nothing waits for you',
    completed: 'Nothing completed',
    all: 'No work yet',
  } satisfies Record<WorkShow, string>,
  showView: (show: WorkShow) => (show === 'all' ? 'Show all' : `Show ${WORK_SHOW_WORDS[show].toLowerCase()}`),
  lookBack: 'Last 30 days',
  openWorkflows: 'Open Workflows',
  noMatch: 'Nothing matches',
  clear: 'Clear the filters',
  couldNotRead: 'Active work could not be read',
  older: 'Show older',
  more: 'More waits than this list shows',
  /** The list's ⋯ in Completed (the Queue's Clear, brought back): the whole Mac's, so only with All workspaces. */
  moreLabel: 'More for Active work',
  clearDone: 'Clear done and dismissed…',
  clearTitle: 'Clear done and dismissed items?',
  clearBody: 'They are removed from this Mac now, rather than when their retention ends. Open items stay.',
  clearAction: 'Clear',
  cleared: (count: number | null) =>
    count === null ? 'Cleared.' : `Cleared ${count} ${count === 1 ? 'item' : 'items'}.`,
  clearFailed: 'The done and dismissed items could not be cleared.',
} as const;

/** The page's ⓘ (screen text T3): what it is and how to use it, never a line on the page. */
export const ACTIVE_WORK_HELP: PageHelpContent = {
  what: [
    'What your workflows and agent sessions are working on, and what they finished: each message from when it arrived, through its workflow and judge, to the session that took it or to you.',
  ],
  steps: [
    'Choose what to show and when from the menu at the top of the list. Waiting for you is what waits for you, whenever it came; it is the count beside Active work in the sidebar.',
    'Open an item to see its whole journey. A session that took it shows its last few actions through Agent Comms.',
    'On an item that waits for you: Done or Dismiss once you have dealt with it, Give to… a session, or I’ll handle it. Reopen puts one back.',
  ],
};

/** How often the list is read again while the window is visible: as the Queue did. */
export const ACTIVE_WORK_POLL_MS = 30_000;

/** The sessions Agent Comms started (native sessions design 2026-11-21 §10): where each stands says how its work does. */
const SESSIONS_STARTED: Call = { kind: 'eventsSessionsStarted' };

const NOTHING_STARTED: StartedByRun = new Map();

/** When a row's work arrived: the time today, Yesterday, or the day; the whole moment on hover. */
function WhenShort({ at }: { at: Millis }) {
  const date = new Date(at);
  const now = new Date();
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const shown =
    date.toDateString() === now.toDateString()
      ? date.toLocaleTimeString(undefined, { timeStyle: 'short' })
      : date.toDateString() === yesterday.toDateString()
        ? 'Yesterday'
        : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
    >
      {shown}
    </time>
  );
}

/** Whether the event service is asked: on, or why not. */
type Mode = 'on' | 'absent' | 'older' | 'loading';

function useMode(): { mode: Mode; version: string | null } {
  const { installation, eventsVersion } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  if (!present || eventsVersion === 'absent') return { mode: 'absent', version: null };
  if (eventsVersion.state === 'loading') return { mode: 'loading', version: null };
  if (eventsVersion.state === 'error') return { mode: 'absent', version: null };
  return { mode: supports(eventsVersion.value, 'messages') ? 'on' : 'older', version: eventsVersion.value };
}

export function ActiveWork({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined }) {
  const { mode, version } = useMode();
  return (
    <ScreenFrame
      filtered
      title={ACTIVE_WORK_COPY.title}
      help={ACTIVE_WORK_HELP}
      width="full"
      service={BANNER_COPY.consequences['active-work']}
    >
      <NavigationProvider onScreen={onScreen}>
        {mode === 'loading' ? (
          <RowsSkeleton rows={6} />
        ) : mode === 'absent' ? (
          <PageEmpty icon={ActivityIcon} title={COPY.eventsNotInstalled} />
        ) : mode === 'older' ? (
          <NeedsNewerCli feature="messages" installed={version} />
        ) : (
          <WorkView onScreen={onScreen} />
        )}
      </NavigationProvider>
    </ScreenFrame>
  );
}

/** A filter beyond what and when: one workflow, one lane. */
interface Filters {
  rule: string | null;
  lane: string | null;
}

const NO_FILTERS: Filters = { rule: null, lane: null };

/** What a sender's field says, as plain words, for search: never for showing. */
const plainOf = (value: string | null | undefined): string =>
  value == null
    ? ''
    : splitEnvelopes(value)
        .map((part) => part.text)
        .join('')
        .toLowerCase();

/** Whether a piece of work has the words asked anywhere a person can see them. */
function matches(item: WorkItem, words: string, names: RuleNames): boolean {
  const wanted = words.trim().toLowerCase();
  if (wanted === '') return true;
  const fields = [
    item.item?.subject,
    item.item?.text,
    item.item?.from.name,
    item.item?.from.address,
    item.message?.sender?.name,
    item.message?.sender?.address,
    item.message?.sender?.subject,
    workRule(item),
    workRule(item) === null ? null : (names.get(workRule(item) as string) ?? null),
    workLane(item),
  ];
  return fields.some((field) => plainOf(field).includes(wanted));
}

/** What Active work reads and shows, joined: Overview's tiles count from the very same (W4). */
export interface ActiveWorkRead {
  readonly reads: MessagesReads;
  /** Every piece of work in view, newest first; null while it is read. */
  readonly items: readonly WorkItem[] | null;
  /** Waiting for you's count, as the sidebar's badge says it (W4); null while it is not known. */
  readonly badge: number | null;
  /** What the read failed with, when it did. */
  readonly failed: string | null;
  readonly context: StoryContext;
  readonly now: Millis;
  /** The sessions Agent Comms started, by the run that started each. */
  readonly started: StartedByRun;
  /** Reads everything again: the messages, the queue's open items and counts, and the messages nobody took. */
  readonly again: () => Promise<void>;
  readonly older: () => Promise<void>;
  readonly olderBusy: boolean;
}

/**
 * Active work's reads, through the readings the screens keep (so it opens at once from what Messages, the preloads or
 * the last visit read): the event service's messages joined with core's activity, takes and the workflows' runs, as
 * Messages reads them; the queue's open items, read again whenever their shared count changes; and the messages nobody
 * took, from the shared reads. While the window can be seen, read again every 30 seconds, as the Queue was.
 */
export function useActiveWork(): ActiveWorkRead {
  const { installation, eventsVersion, notTaken, queueCounts, visible, refresh } = useAppData();
  const core = installation.state === 'ready' ? installation.value.version : null;
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const takingOn = supports(core, 'taking');
  const runsOn = supports(events, 'workflows');
  const queueOn = supports(events, 'queue');
  const { reads, reload, older, olderBusy } = useMessagesReads(true, takingOn, runsOn);
  const { showsAccount } = useTenantView();
  const waiting = useQueueWaiting();

  // The queue's open items, read again whenever the shared count of them changes.
  const openRead = useCall<unknown>(queueOn ? QUEUE_OPEN_LIST : null);
  // The sessions Agent Comms started, with Active work's session reads (0.37.0).
  const startedRead = useCall<unknown>(runsOn && supports(events, 'sessionReads') ? SESSIONS_STARTED : null);
  const reloadStarted = startedRead.reload;
  const openCount = typeof queueCounts === 'string' || queueCounts.state !== 'ready' ? null : queueCounts.value.open;
  const reloadOpen = openRead.reload;
  useEffect(() => {
    if (queueOn && openCount !== null) void reloadOpen();
  }, [queueOn, openCount, reloadOpen]);

  const again = useCallback(async () => {
    await Promise.all([reload(), reloadOpen(), reloadStarted(), refresh('queue'), refresh('notTaken')]);
  }, [reload, reloadOpen, reloadStarted, refresh]);
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => void again().catch(() => undefined), ACTIVE_WORK_POLL_MS);
    return () => clearInterval(timer);
  }, [visible, again]);

  const [now, setNow] = useState(() => Date.now());
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new reading moves "now" on.
  useEffect(() => setNow(Date.now()), [reads, openRead.result]);
  const settling = settlingOf(reads);
  const context: StoryContext = useMemo(() => ({ time: timeWords, home, settling }), [home, settling]);
  const { events: page, activity } = reads;
  const joined = useMemo((): JoinedMessage[] | null => {
    if (page === 'off' || page.state !== 'ready' || activity.state === 'loading') return null;
    const loaded: readonly MessageEvent[] = page.value.messages;
    const done = activity.state === 'ready' ? activity.value : new Map();
    return join(loaded, done, joinOptionsOf(reads)).filter((message) => showsAccount(message.accountId));
  }, [page, activity, reads, showsAccount]);
  const openItems = useMemo(() => {
    if (!queueOn) return [];
    if (openRead.result.state !== 'ready') return null;
    const list = readQueueList(openRead.result.value);
    return list === null ? [] : list.items.filter((item) => showsAccount(item.account.id));
  }, [queueOn, openRead.result, showsAccount]);
  const late = useMemo(
    () =>
      notTaken === 'off' || notTaken.state !== 'ready'
        ? []
        : notTaken.value.filter((message) => showsAccount(message.accountId)),
    [notTaken, showsAccount],
  );
  // The open items count among what waits: until they are read, nothing is listed rather than half of it. A list that
  // could not be read lists what else there is.
  const openOut = queueOn && openItems === null && openRead.result.state === 'loading';
  const started = useMemo(() => {
    if (startedRead.result.state !== 'ready') return NOTHING_STARTED;
    return startedByRun(readStartedList(startedRead.result.value) ?? []);
  }, [startedRead.result]);
  const items = useMemo(
    () =>
      joined === null || openOut ? null : workItems({ messages: joined, open: openItems, notTaken: late, started }),
    [joined, openOut, openItems, late, started],
  );
  // Waiting for you says the badge's count (W4): the open items and the messages nobody took, in view.
  const badge = waiting.open === null ? null : waiting.open + waiting.late;
  const failed =
    page !== 'off' && page.state === 'error' ? page.message : activity.state === 'error' ? activity.message : null;
  return { reads, items, badge, failed, context, now, started, again, older, olderBusy };
}

function WorkView({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined }) {
  const { reads, items, badge, failed, context, now, started, again, older, olderBusy } = useActiveWork();
  const page = reads.events;

  // What to show, and when: Waiting for you when a link asked for it (the Queue's), In progress otherwise; or the view
  // that holds the piece of work a link asked for (a message's story's Open in Active work), once it is read.
  const [asked] = useState(() => takeDestination('active-work'));
  const [show, setShow] = useState<WorkShow>(asked?.show ?? 'progress');
  const [wanted, setWanted] = useState<string | null>(asked?.item ?? null);
  const [when, setWhen] = useState<WorkWhen>(DEFAULT_WHEN);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [searching, setSearching] = useState(false);
  const [draft, setDraft] = useState('');
  const [words, setWords] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [ranging, setRanging] = useState(false);
  useArrival('active-work', (to) => {
    if (to.item !== undefined) setWanted(to.item);
    else if (to.show !== undefined) {
      setShow(to.show);
      setOpen(null);
    }
  });
  // The piece of work a link asked for, by its key or its message's: opened in the view that holds it, over a span
  // that shows it, with no filter hiding it. One the list does not hold opens nothing.
  useEffect(() => {
    if (wanted === null || items === null) return;
    setWanted(null);
    const found = items.find((item) => item.key === wanted || item.message?.key === wanted);
    if (found === undefined) return;
    setShow(found.phase);
    setWhen((current) => (inWhen(found.at, current, now) ? current : spanFor(found.at, now)));
    setFilters(NO_FILTERS);
    setWords('');
    setDraft('');
    setSearching(false);
    setOpen(found.key);
  }, [wanted, items, now]);
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState<{ text: string; failed: boolean } | null>(null);

  // The workflows' names, as the queue's items carry them: what the list, its filter and an item's journey call them.
  const names = useMemo(() => ruleNamesOf(items ?? []), [items]);
  const filtered = useMemo(
    () =>
      items === null
        ? null
        : items.filter(
            (item) =>
              (filters.rule === null || workRule(item) === filters.rule) &&
              (filters.lane === null || workLane(item) === filters.lane) &&
              matches(item, words, names),
          ),
    [items, filters, words, names],
  );
  const narrowed = filters.rule !== null || filters.lane !== null || words !== '';
  const counts = filtered === null ? null : workCounts(filtered, when, now, narrowed ? null : badge);
  const rows = filtered === null ? null : shownWork(filtered, show, when, now);

  // Beside the list, the first item is open until another is picked, as the board draws it.
  const beside = useListSlot() !== undefined;
  const known = open !== null && (items?.some((item) => item.key === open) ?? false);
  const shownOpen = known ? open : beside ? (rows?.[0]?.key ?? null) : null;
  const opened = rows?.find((item) => item.key === shownOpen) ?? items?.find((item) => item.key === shownOpen) ?? null;

  const pickShow = (next: WorkShow) => {
    setShow(next);
    setOpen(null);
  };

  const header = (
    <Header
      show={show}
      when={when}
      counts={counts}
      onShow={pickShow}
      onWhen={(next) => {
        setWhen(next);
        setOpen(null);
      }}
      onRange={() => setRanging(true)}
      filters={filters}
      onFilters={setFilters}
      items={items ?? []}
      searching={searching}
      onSearching={setSearching}
      draft={draft}
      onDraft={setDraft}
      onWords={setWords}
      onRefresh={() => void again()}
      onClear={() => setClearing(true)}
    />
  );

  let body: ReactNode = null;
  let empty: ReactNode | undefined;
  let detail: ReactNode | null = null;
  if (failed !== null) {
    empty = (
      <PageError
        title={ACTIVE_WORK_COPY.couldNotRead}
        reason={<UntrustedText text={failed} />}
        onRetry={() => void again()}
      />
    );
  } else if (rows === null || counts === null) {
    body = <RowsSkeleton rows={6} />;
    detail = beside ? <DetailSkeleton /> : null;
  } else if (rows.length === 0 && !narrowed) {
    empty = (
      <NothingHere
        show={show}
        when={when}
        counts={counts}
        wider={filtered === null ? 0 : shownWork(filtered, show, { kind: 'last', span: '30d' }, now).length}
        onShow={pickShow}
        onWhen={setWhen}
        onScreen={onScreen}
      />
    );
  } else if (rows.length === 0) {
    body = (
      <div className="flex flex-col items-start gap-(--cue-space-2) px-(--cue-space-3) py-(--cue-space-4)">
        <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{ACTIVE_WORK_COPY.noMatch}</p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setFilters(NO_FILTERS);
            setWords('');
            setDraft('');
            setSearching(false);
          }}
        >
          {ACTIVE_WORK_COPY.clear}
        </Button>
      </div>
    );
  } else {
    const more = page !== 'off' && page.state === 'ready' && page.value.more && show !== 'waiting';
    body = (
      <>
        {cleared === null ? null : <ClearedLine said={cleared} />}
        <ListItems label={ACTIVE_WORK_COPY.title}>
          {rows.map((item) => (
            <WorkRow
              key={item.key}
              item={item}
              context={context}
              now={now}
              accounts={reads.accounts}
              accountsLoading={reads.accountsLoading === true}
              names={names}
              started={started}
              current={item.key === shownOpen}
              onOpen={() => setOpen(item.key)}
            />
          ))}
        </ListItems>
        {more ? (
          <div className="px-(--cue-space-3) py-(--cue-space-2)">
            <Button size="sm" variant="ghost" loading={olderBusy} disabled={olderBusy} onClick={() => void older()}>
              {ACTIVE_WORK_COPY.older}
            </Button>
          </div>
        ) : null}
        {show === 'waiting' && badge !== null && badge > rows.length && !narrowed ? (
          <p
            role="status"
            className="m-0 px-(--cue-space-3) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
          >
            {ACTIVE_WORK_COPY.more}
          </p>
        ) : null}
      </>
    );
    detail =
      opened === null ? null : (
        <WorkPage
          key={opened.key}
          item={opened}
          names={names}
          reads={reads}
          context={context}
          now={now}
          started={started}
          onScreen={onScreen}
          onChanged={again}
        />
      );
  }

  return (
    <>
      <ListDetail
        label={ACTIVE_WORK_COPY.title}
        header={header}
        busy={rows === null}
        detail={detail}
        onBack={() => setOpen(null)}
        empty={empty}
      >
        {body}
      </ListDetail>
      <ClearDialog
        open={clearing}
        onOpenChange={setClearing}
        onCleared={(said) => {
          setCleared(said);
          if (!said.failed) void again();
        }}
      />
      <RangeDialog
        open={ranging}
        when={when}
        now={now}
        onOpenChange={setRanging}
        onPick={(range) => {
          setWhen(range);
          setRanging(false);
          setOpen(null);
        }}
      />
    </>
  );
}

/**
 * The list's one row of controls (L2): one menu of what to show and when, labelled by its choice ("In progress · 24
 * hours") with how many it holds; the workflow and lane filters behind an icon, dotted while one is set, offered only
 * when there is more than one of either; search; and Read again.
 */
function Header({
  show,
  when,
  counts,
  onShow,
  onWhen,
  onRange,
  filters,
  onFilters,
  items,
  searching,
  onSearching,
  draft,
  onDraft,
  onWords,
  onRefresh,
  onClear,
}: {
  show: WorkShow;
  when: WorkWhen;
  counts: Record<WorkShow, number> | null;
  onShow: (show: WorkShow) => void;
  onWhen: (when: WorkWhen) => void;
  onRange: () => void;
  filters: Filters;
  onFilters: (filters: Filters) => void;
  items: readonly WorkItem[];
  searching: boolean;
  onSearching: (open: boolean) => void;
  draft: string;
  onDraft: (words: string) => void;
  onWords: (words: string) => void;
  onRefresh: () => void;
  /** Clear done and dismissed…, offered in Completed with All workspaces chosen. */
  onClear: () => void;
}) {
  const { queueCounts } = useAppData();
  const { view } = useTenantView();
  // The Queue's Clear is the whole Mac's (workspaces design §12), so it waits for All, and for something to clear.
  const queueCount = typeof queueCounts === 'string' || queueCounts.state !== 'ready' ? null : queueCounts.value;
  const clearable =
    show === 'completed' && view.kind === 'all' && queueCount !== null && queueCount.done + queueCount.dismissed > 0;
  // What waits is what waits, whenever it came: its view names no time (W4).
  const label = show === 'waiting' ? WORK_SHOW_WORDS.waiting : `${WORK_SHOW_WORDS[show]} · ${whenWords(when)}`;
  const groups: MenuGroup[] = [
    {
      caption: ACTIVE_WORK_COPY.show,
      items: WORK_SHOWS.map((each) => ({
        id: `show:${each}`,
        label: WORK_SHOW_WORDS[each],
        count: counts?.[each],
        warn: each === 'waiting' && (counts?.waiting ?? 0) > 0,
        checked: each === show,
      })),
    },
    ...(show === 'waiting'
      ? []
      : [
          {
            caption: ACTIVE_WORK_COPY.when,
            items: [
              ...WORK_SPANS.map((span) => ({
                id: `when:${span}`,
                label: SPAN_WORDS[span].long,
                checked: when.kind === 'last' && when.span === span,
              })),
              { id: 'when:range', label: ACTIVE_WORK_COPY.custom, checked: when.kind === 'range' },
            ],
          },
        ]),
  ];
  const names = ruleNamesOf(items);
  const nameOf = (rule: string) => names.get(rule) ?? rule;
  const rules = [...new Set(items.flatMap((item) => workRule(item) ?? []))].sort((a, b) =>
    nameOf(a).localeCompare(nameOf(b)),
  );
  const lanes = [...new Set(items.flatMap((item) => workLane(item) ?? []))].sort((a, b) => a.localeCompare(b));
  const filterGroups: MenuGroup[] = [
    ...(rules.length < 2 && filters.rule === null
      ? []
      : [
          {
            caption: ACTIVE_WORK_COPY.workflow,
            items: [
              { id: 'workflow:', label: ACTIVE_WORK_COPY.allWorkflows, checked: filters.rule === null },
              ...rules.map((rule) => ({ id: `workflow:${rule}`, label: nameOf(rule), checked: filters.rule === rule })),
            ],
          },
        ]),
    ...(lanes.length === 0 && filters.lane === null
      ? []
      : [
          {
            caption: ACTIVE_WORK_COPY.lane,
            items: [
              { id: 'lane:', label: ACTIVE_WORK_COPY.allLanes, checked: filters.lane === null },
              ...lanes.map((lane) => ({ id: `lane:${lane}`, label: lane, checked: filters.lane === lane })),
            ],
          },
        ]),
  ];
  return (
    <ListControls
      searching={searching}
      search={
        <ListSearch
          label={ACTIVE_WORK_COPY.search}
          placeholder={ACTIVE_WORK_COPY.search}
          value={draft}
          onValueChange={onDraft}
          onSubmit={onWords}
          open={searching}
          onOpenChange={onSearching}
        />
      }
    >
      <MenuButton
        fill
        label={label}
        count={counts?.[show]}
        ariaLabel={ACTIVE_WORK_COPY.menuLabel(label)}
        groups={groups}
        onPick={(id) => {
          if (id.startsWith('show:')) onShow(id.slice('show:'.length) as WorkShow);
          else if (id === 'when:range') onRange();
          else if (id.startsWith('when:'))
            onWhen({ kind: 'last', span: id.slice('when:'.length) as '24h' | '7d' | '30d' });
        }}
      />
      {filterGroups.length === 0 ? null : (
        <FilterMenu
          groups={filterGroups}
          set={filters.rule !== null || filters.lane !== null}
          onPick={(id) => {
            if (id.startsWith('workflow:'))
              onFilters({ ...filters, rule: id === 'workflow:' ? null : id.slice('workflow:'.length) });
            else if (id.startsWith('lane:'))
              onFilters({ ...filters, lane: id === 'lane:' ? null : id.slice('lane:'.length) });
          }}
        />
      )}
      <ListIconButton label={ACTIVE_WORK_COPY.refresh} icon={RefreshCw} onClick={onRefresh} />
      {clearable ? (
        <RowMenu
          always
          label={ACTIVE_WORK_COPY.moreLabel}
          items={[{ label: ACTIVE_WORK_COPY.clearDone, onSelect: onClear }]}
        />
      ) : null}
    </ListControls>
  );
}

/** The shortest span back from now that holds `at`: 24 hours, 7 days, else 30 days. */
function spanFor(at: Millis, now: Millis): WorkWhen {
  for (const span of WORK_SPANS) {
    const when: WorkWhen = { kind: 'last', span };
    if (inWhen(at, when, now)) return when;
  }
  return { kind: 'last', span: '30d' };
}

/** What Clear said, at the list's top: how many it cleared, or why it could not. */
function ClearedLine({ said }: { said: { text: string; failed: boolean } }) {
  return (
    <p
      role={said.failed ? 'alert' : 'status'}
      className={`m-0 px-(--cue-space-3) py-(--cue-space-2) text-(length:--cue-text-ui) ${said.failed ? 'text-danger' : 'text-fg-muted'}`}
    >
      <UntrustedText text={said.text} />
    </p>
  );
}

/**
 * Clear done and dismissed, which asks first (the Queue's, brought back): only its own Clear runs `queue clear`;
 * Cancel, Escape or closing it runs nothing. Open items stay.
 */
function ClearDialog({
  open,
  onOpenChange,
  onCleared,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCleared: (said: { text: string; failed: boolean }) => void;
}) {
  const bridge = useBridge();
  const clear = async () => {
    try {
      const result = await bridge.cli({ kind: 'queueClear' });
      onCleared(
        result.status === 'ok'
          ? { text: ACTIVE_WORK_COPY.cleared(readCleared(result.data)), failed: false }
          : { text: result.status === 'failed' ? result.message : ACTIVE_WORK_COPY.clearFailed, failed: true },
      );
    } catch (error) {
      onCleared({ text: errorMessage(error), failed: true });
    }
  };
  return (
    <AlertDialog.Root open={open} onOpenChange={(next: boolean) => onOpenChange(next)}>
      <AlertDialog.Content>
        <AlertDialog.Title>{ACTIVE_WORK_COPY.clearTitle}</AlertDialog.Title>
        <AlertDialog.Description>{ACTIVE_WORK_COPY.clearBody}</AlertDialog.Description>
        <AlertDialog.Footer>
          <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
          <AlertDialog.Action tone="danger" onClick={() => void clear()}>
            {ACTIVE_WORK_COPY.clearAction}
          </AlertDialog.Action>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}

/** A custom range of days (board `active-work.html`, Custom): from and to, within the last 30 days. */
function RangeDialog({
  open,
  when,
  now,
  onOpenChange,
  onPick,
}: {
  open: boolean;
  when: WorkWhen;
  now: Millis;
  onOpenChange: (open: boolean) => void;
  onPick: (when: WorkWhen) => void;
}) {
  const ids = useId();
  const earliest = dayValue(now - WORK_FURTHEST_MS);
  const today = dayValue(now);
  const [from, setFrom] = useState(() =>
    when.kind === 'range' ? dayValue(when.from) : dayValue(now - 6 * 86_400_000),
  );
  const [to, setTo] = useState(() => (when.kind === 'range' ? dayValue(when.to - 1) : today));
  const range = rangeOf(from < earliest ? earliest : from, to > today ? today : to);
  return (
    <Dialog.Root open={open} onOpenChange={(next: boolean) => onOpenChange(next)}>
      <Dialog.Content width="sm" closeLabel={COPY.cancel}>
        <Dialog.Title>{ACTIVE_WORK_COPY.customTitle}</Dialog.Title>
        <div className="grid grid-cols-2 gap-(--cue-space-3)">
          <span className="flex flex-col gap-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted">
            <label htmlFor={`${ids}-from`}>{ACTIVE_WORK_COPY.from}</label>
            <Input
              id={`${ids}-from`}
              type="date"
              size="sm"
              min={earliest}
              max={today}
              value={from}
              onValueChange={setFrom}
            />
          </span>
          <span className="flex flex-col gap-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted">
            <label htmlFor={`${ids}-to`}>{ACTIVE_WORK_COPY.to}</label>
            <Input id={`${ids}-to`} type="date" size="sm" min={earliest} max={today} value={to} onValueChange={setTo} />
          </span>
        </div>
        <Dialog.Footer>
          <Dialog.Close render={<Button variant="ghost">{COPY.cancel}</Button>} />
          <Button variant="primary" disabled={range === null} onClick={() => range !== null && onPick(range)}>
            {ACTIVE_WORK_COPY.apply}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/**
 * The page's one empty state (L6): what is missing in the view chosen, and what shows something — a view that holds
 * work, the last 30 days where they would show more, or, with no work at all, Workflows, where work starts.
 */
function NothingHere({
  show,
  when,
  counts,
  wider,
  onShow,
  onWhen,
  onScreen,
}: {
  show: WorkShow;
  when: WorkWhen;
  counts: Record<WorkShow, number>;
  wider: number;
  onShow: (show: WorkShow) => void;
  onWhen: (when: WorkWhen) => void;
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const other = (['waiting', 'progress', 'completed'] as const).find((each) => each !== show && counts[each] > 0);
  const longer = show !== 'waiting' && !(when.kind === 'last' && when.span === '30d') && wider > 0;
  const any = other !== undefined || longer;
  return (
    <PageEmpty
      icon={RefreshCw}
      title={ACTIVE_WORK_COPY.nothing[show]}
      actions={
        <>
          {other === undefined ? null : (
            <Button size="sm" variant="secondary" onClick={() => onShow(other)}>
              {ACTIVE_WORK_COPY.showView(other)}
            </Button>
          )}
          {longer ? (
            <Button size="sm" variant="secondary" onClick={() => onWhen({ kind: 'last', span: '30d' })}>
              {ACTIVE_WORK_COPY.lookBack}
            </Button>
          ) : null}
          {any || onScreen === undefined ? null : (
            <Button size="sm" variant="secondary" onClick={() => onScreen('workflows')}>
              {ACTIVE_WORK_COPY.openWorkflows}
            </Button>
          )}
        </>
      }
    />
  );
}

/**
 * One piece of work as a calm row (L4; board `active-work.html`): its name and when it arrived; one preview line — its
 * workflow and lane, or its latest step — and how it stands as a dot and a word. Work a session Agent Comms started has
 * a third line (board `native-sessions.html`): Claude Code's mark and the session's latest line.
 */
function WorkRow({
  item,
  names,
  context,
  now,
  accounts,
  accountsLoading,
  started,
  current,
  onOpen,
}: {
  item: WorkItem;
  names: RuleNames;
  context: StoryContext;
  now: Millis;
  accounts: AccountsInfo;
  accountsLoading: boolean;
  started: StartedByRun;
  current: boolean;
  onOpen: () => void;
}) {
  const session = item.message === null ? null : startedOf(item.message, started);
  return (
    <ListItem current={current} onOpen={onOpen} item={{ 'data-work': item.key, 'data-phase': item.phase }}>
      <RowLines
        title={<WorkTitle item={item} accounts={accounts} accountsLoading={accountsLoading} />}
        when={<WhenShort at={item.at} />}
        meta={
          <span data-slot="work-preview">
            <Said parts={previewOf(item, context, now, names)} />
          </span>
        }
        status={<StatusMark tone={item.state.tone}>{item.state.words}</StatusMark>}
      />
      {session === null ? null : <StartedRowLine session={session} runs={workRuns(item.message)} read={now} />}
    </ListItem>
  );
}
