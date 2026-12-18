import { Button, EmptyState, IconButton } from '@cueplusplus/ui';
import { MessageCircleQuestion, MessagesSquare, RefreshCw, ListTree as ThreadsIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { IconTip } from '../components/IconTip.tsx';
import { ListDetail, ListTree, type ListTreeItem } from '../components/ListDetail.tsx';
import { ChoiceMenu, ListControls, ListIconButton, ListSearch, type WhereGroup } from '../components/ListHeader.tsx';
import { DetailHeader, NothingOpen, RowLines, StatusMark } from '../components/ListItems.tsx';
import { LoadingLine } from '../components/Loading.tsx';
import { NeedsNewerCli } from '../components/NeedsNewerCli.tsx';
import { SenderWords } from '../components/OutsideText.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { DetailSkeleton, PageEmpty, PageError, RowsSkeleton } from '../components/PageStates.tsx';
import { useScreenPart } from '../components/ScreenParts.tsx';
import { BANNER_COPY } from '../components/ServiceBanner.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import type { Screen } from '../copy.ts';
import { type Loadable, useAppData } from '../data.tsx';
import { type RuleRow, readRulesList } from '../events-rules.ts';
import { supports } from '../gates.ts';
import { failedLoadable, keptReading, keptWhenSlow, loadableOf, loadedAs, readKept } from '../hooks/use-call.ts';
import { useReloadOnReturn, useReloadOnServiceTurn } from '../hooks/use-reload-on-return.ts';
import type { Bridge, Call, Product } from '../ipc.ts';
import { type AccountsInfo, keptAccounts, NO_ACCOUNTS, readAccounts } from '../messages/accounts.ts';
import { type Exchange, exchangesOf, knownReplies, repliesOf } from '../messages/exchanges.ts';
import {
  type DryRunGroup,
  filterMessages,
  type JoinedMessage,
  type JoinOptions,
  join,
  SHOWS,
  type Show,
  showCounts,
  TAKING_SHOWS,
  takeContext,
} from '../messages/join.ts';
import {
  ALL_PLACE,
  accountPlace,
  channelPlace,
  type Entry,
  firstLine,
  inAccount,
  inPlace,
  isRawId,
  isSent,
  listEntries,
  matchesWords,
  placeOf,
  railAccounts,
  railChannels,
  type ThreadGroup,
  threadLead,
} from '../messages/list.ts';
import {
  type ActivityItems,
  cursorMillis,
  directConversationOf,
  isEventId,
  type MessageEvent,
  type MessagesPage,
  type Millis,
  readActivityItems,
  readMessagesPage,
  readRunsByEvent,
  type TakesRead,
  type TakingRead,
} from '../messages/read.ts';
import { channelWords, type Part, type StoryContext, TEXT_COPY, unknownSender, whereWords } from '../messages/story.ts';
import { keptTakes, readTakes, readTakingSettings } from '../messages/takes.ts';
import { type MessageText, textBookOf, textTarget } from '../messages/text.ts';
import { takeDestination, useShellNavigate } from '../navigation.tsx';
import {
  activityRead,
  MESSAGES_LIMIT,
  MESSAGES_WINDOW_MS,
  messagesRead,
  RULES_LIST,
  RUNS_LIST,
} from '../screen-reads.ts';
import type { RunListEntryV1 } from '../workflows/types.ts';
import { Problem, Said, StatusWord } from './MessageParts.tsx';
import { MessageByEvent, MessageStory, StoryActions } from './MessageStory.tsx';
import { TextProblem, useMessageText, useOnScreen, useWantsText } from './MessageText.tsx';
import { ScreenFrame } from './Screen.tsx';
import { STORY_HELP_SECTION } from './story-help.ts';
import { useTenantView } from './tenant/TenantProvider.tsx';

/**
 * The screen's words (spec 2026-10-26-owner-feedback-0320 §3.6, prototype row 4; the rail, the search, threads and the
 * help from the board `Messages`, sub-navigation design 2026-11-11).
 */
export const MESSAGES_COPY = {
  title: 'Messages',
  about:
    'Every message your workflows caught or an agent touched, in the workspace you chose, and what happened to each.',
  show: 'Show',
  shows: {
    all: 'Everything',
    waiting: 'Waiting for you',
    handled: 'Handled by an agent',
    unseen: 'No agent has seen',
    'not-taken': 'Nobody took it',
    'handed-back': 'Handed back',
  } satisfies Record<Show, string>,
  all: 'All messages',
  where: 'Where',
  channel: 'Channel',
  account: 'Account',
  /** An account whose name the app hasn't read: its channel's word, never its id (W1). */
  unnamedAccount: (channel: string) => `${channelWords(channel)} account`,
  search: 'Search these messages',
  searchPlaceholder: 'Search',
  threads: 'Group into threads',
  askPast: 'Ask about past messages',
  inThread: 'Messages in this thread',
  inExchange: 'Messages in this exchange',
  aThread: (channel: string) => `A ${channelWords(channel)} thread`,
  threadName: (channel: string, when: string) => `the ${channelWords(channel)} thread of ${when}`,
  exchangeName: (span: string) => `The exchange of ${span}`,
  dryRunName: (channel: string) => `the ${channelWords(channel)} dry runs`,
  dryRun: 'Dry run',
  nothingOpen: 'Nothing open',
  you: 'you',
  refresh: 'Read again',
  older: 'Show older messages',
  moreUnpaged: 'More messages are older than these.',
  nothing: 'No messages yet',
  watchAccount: 'Watch an account…',
  makeWorkflow: 'Make a workflow…',
  noMatch: 'No messages match these filters.',
  noWordsMatch: (words: string) => `No message here matches “${words}”.`,
  unreadableTitle: 'Messages couldn’t be read',
  unreadable: 'The messages could not be read.',
  activityUnreadable: 'What agents did could not be read.',
  takesUnreadable: 'Who has each message could not be read, so the list shows without it.',
  runsUnreadable: 'The workflows’ runs could not be read.',
  noEventService:
    "The event service isn't installed, so only the messages an agent read through Agent Comms are shown.",
  olderEventService:
    'The event service needs 0.32.0 or later to show the messages it saw. Update agent-communications to use this. Until then, only the messages an agent read through Agent Comms are shown.',
} as const;

/** The page's help (0.37 design §1), in the board's words: what it is for, how to use it, and threads. */
export const MESSAGES_HELP: PageHelpContent = {
  what: [MESSAGES_COPY.about],
  steps: [
    'The menu above the list picks where messages came from — a channel (Gmail, Slack) or one account — and what to show: what needs you, what an agent handled, and so on. Each choice says how many it holds.',
    'Group into threads puts one email thread, one Slack thread or one direct message conversation together, split into its exchanges. Open a thread or an exchange to read its messages beside the list, and a message there for what happened to it.',
    'Search finds a name, an address or words in the subject among these messages. To search what Search on this Mac kept, use Ask about past messages, the icon beside the title.',
  ],
  sections: [
    {
      heading: 'Threads',
      lines: [
        'A thread is one email thread, one Slack message with its replies, or one direct message conversation.',
        'An exchange is a part of a thread: a new one starts after 3 hours with no message. A reply that is known stays with what it answers, however late: a Slack thread’s reply, or an agent’s reply to the message it took.',
        'The event service keeps the thread of each message it sees from this update on. A message it saw before shows on its own, and so do WhatsApp and Resend messages.',
      ],
    },
    {
      heading: 'What is shown',
      lines: [
        "Messages in the accounts the event service watches, and any message an agent read through Agent Comms, for 30 days. The message itself stays in Gmail, Slack or WhatsApp. What you did in Gmail or Slack yourself isn't here.",
        'Only the workspace chosen at the top: pick All workspaces for every account.',
        'When a workflow kept no sender or text, the card reads it from its channel while it is on screen, and saves nothing.',
        'A workflow’s dry runs that kept no sender or subject are one row for the workflow; unfold it for its messages.',
        'A message shows here once the event service sees it in an account it watches, or an agent reads it through Agent Comms.',
      ],
    },
    STORY_HELP_SECTION,
  ],
};

/** How far back the screen reads, and how many events one page reads: in `screen-reads.ts`, which the preloading reads. */
export { MESSAGES_LIMIT, MESSAGES_WINDOW_MS } from '../screen-reads.ts';

// ── Times ──────────────────────────────────────────────────────────────────────────────────────────────────────

const FULL = { dateStyle: 'medium', timeStyle: 'short' } as const;
const DAY_MS = 24 * 60 * 60 * 1000;

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** A time of day, today; the day and the time, before. */
export function timeWords(at: Millis): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { timeStyle: 'short' });
  if (sameDay(date, new Date())) return time;
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/** When a card's message came in: the time today, Yesterday, or the day; the whole moment on hover. */
function When({ at }: { at: Millis }) {
  const date = new Date(at);
  const now = new Date();
  const shown = sameDay(date, now)
    ? date.toLocaleTimeString(undefined, { timeStyle: 'short' })
    : sameDay(date, new Date(now.getTime() - DAY_MS))
      ? 'Yesterday'
      : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString(undefined, FULL)}>
      {shown}
    </time>
  );
}

// ── Reading ────────────────────────────────────────────────────────────────────────────────────────────────────

export type { AccountsInfo } from '../messages/accounts.ts';

const LOADING = { state: 'loading' } as const;

/** The event service's page: none, under the screen's banner, when it isn't running (0.37 test round 3, spec §5.3). */
const pageOf = (read: Loadable<unknown>): Loadable<MessagesPage> =>
  loadedAs(read, readMessagesPage, MESSAGES_COPY.unreadable, { messages: [], next: null });

const activityOf = (read: Loadable<unknown>): Loadable<ActivityItems> =>
  loadedAs(read, readActivityItems, MESSAGES_COPY.activityUnreadable);

/** `runs list` (0.36.0): every workflow's newest runs, joined by the event each is about. */
const runsOf = (read: Loadable<unknown>): Loadable<ReadonlyMap<string, readonly RunListEntryV1[]>> =>
  loadedAs(read, readRunsByEvent, MESSAGES_COPY.runsUnreadable);

/** `rules list`: the event service's workflows, each with its versions' states. */
const rulesOf = (read: Loadable<unknown>): Loadable<readonly RuleRow[]> => loadedAs(read, readRulesList, '');

/** An older page of events, read on from the page shown: read as it is asked, and not kept. */
async function readOlderPage(bridge: Bridge, call: Call): Promise<Loadable<MessagesPage>> {
  try {
    return pageOf(loadableOf(await bridge.cli(call)));
  } catch (error) {
    return pageOf(failedLoadable(error));
  }
}

/** What agents did, before core's activity is read: nothing yet, so the list can draw without it. */
const NO_ACTIVITY: ActivityItems = new Map();

/** Every page of events read so far, oldest page last, each event once. */
function withPage(pages: MessagesPage, next: MessagesPage): MessagesPage {
  const have = new Set(pages.messages.map((each) => each.eventId));
  return {
    messages: [...pages.messages, ...next.messages.filter((each) => !have.has(each.eventId))],
    before: next.before,
    more: next.more,
  };
}

export interface MessagesReads {
  /** The window's start: what both reads were asked `--since`. */
  since: Millis;
  /** When they were asked: the moment "nobody took it" is judged at. */
  readAt: Millis;
  /** The events read, page by page; `off` when the event service is not asked. */
  events: Loadable<MessagesPage> | 'off';
  activity: Loadable<ActivityItems>;
  accounts: AccountsInfo;
  /** The accounts' names are still being read (owner feedback 2026-11-08): until then a name's place says so. */
  accountsLoading?: boolean;
  /** Core's takes and each account's taking settings (0.35.0); `off` before core takes messages. */
  takes: Loadable<TakesRead> | 'off';
  taking: Loadable<TakingRead> | 'off';
  /** The workflow runs about each message, by event id (0.36.0); `off` before the event service has workflows. */
  runs: Loadable<ReadonlyMap<string, readonly RunListEntryV1[]>> | 'off';
  /** The event service's workflows, to say whether a dry run's is off or removed; `off` (or none) when it is not asked. */
  rules?: Loadable<readonly RuleRow[]> | 'off';
}

/**
 * Whether how far a message got can't be said yet: what agents did, or who has each message, is still being read. A
 * card's status and its last step wait for them, and so do the filters' counts.
 */
export function settlingOf(reads: MessagesReads): boolean {
  const out = (read: Loadable<unknown> | 'off') => read !== 'off' && read.state === 'loading';
  return out(reads.activity) || out(reads.takes) || out(reads.taking);
}

/**
 * How the reads are joined: the accounts' names, and — once core's takes are read — who has each message and whether
 * nobody took it in time. A takes read that failed joins none, and the screen says so.
 */
export function joinOptionsOf(reads: MessagesReads): JoinOptions {
  const { takes, taking } = reads;
  const runs = reads.runs !== 'off' && reads.runs.state === 'ready' ? { runs: reads.runs.value } : {};
  if (takes === 'off' || takes.state !== 'ready') return { aliases: reads.accounts.aliases, ...runs };
  const settings = taking !== 'off' && taking.state === 'ready' ? taking.value.accounts : [];
  return { aliases: reads.accounts.aliases, takes: takeContext(takes.value.takes, settings, reads.readAt), ...runs };
}

/** Where a dry run's workflow stands, as a group's row says it: removed, off, or nothing to say. */
export type WorkflowStanding = 'removed' | 'off' | null;

/**
 * Where the workflow `ruleId` stands, as far as `rules list` can say. It leaves a removed workflow out, so one it doesn't
 * list is removed; switching one off revokes its live version but keeps it listed, so one listed with no active version
 * is off. Null while one of its versions is live, and when it can't say — the list is not read, or could not be.
 */
export function workflowStanding(rules: MessagesReads['rules'], ruleId: string): WorkflowStanding {
  if (rules === undefined || rules === 'off' || rules.state !== 'ready') return null;
  const rule = rules.value.find((each) => each.id === ruleId);
  if (rule === undefined) return 'removed';
  return rule.versions.some((version) => version.state === 'active') ? null : 'off';
}

/** Which of the screen's things are read: the event service's (its messages, workflows and runs), and core's takes. */
interface ReadsOn {
  eventsOn: boolean;
  takingOn: boolean;
  runsOn: boolean;
}

/**
 * What the screen showed when it was open last in this run of the app, part by part, from the readings the screens keep
 * (`keptReading`), for the window starting `now`: a part with nothing kept is loading. Takes kept are judged at when they
 * were read.
 */
function keptReads(bridge: Bridge, on: ReadsOn, products: readonly Product[], now: Millis): MessagesReads {
  const since = now - MESSAGES_WINDOW_MS;
  const kept = <T,>(call: Call, as: (read: Loadable<unknown>) => Loadable<T>): Loadable<T> => {
    const found = keptReading<unknown>(bridge, call);
    return found === null ? LOADING : as(found.result);
  };
  const accounts = keptAccounts(bridge, products, { resend: on.takingOn });
  const { takes, taking } = keptTakes(bridge);
  return {
    since,
    readAt: (on.takingOn ? takes?.at : undefined) ?? now,
    events: on.eventsOn ? kept(messagesRead(since, MESSAGES_LIMIT), pageOf) : 'off',
    activity: kept(activityRead(since), activityOf),
    accounts: accounts ?? NO_ACCOUNTS,
    accountsLoading: accounts === null,
    takes: on.takingOn ? (takes?.result ?? LOADING) : 'off',
    taking: on.takingOn ? (taking?.result ?? LOADING) : 'off',
    runs: on.runsOn ? kept(RUNS_LIST, runsOf) : 'off',
    rules: on.eventsOn ? kept(RULES_LIST, rulesOf) : 'off',
  };
}

/** The parts read as loadings, which a read that only ran out of time leaves as they were (`keptWhenSlow`). */
type LoadedPart = 'activity' | 'takes' | 'taking' | 'runs' | 'rules';

/**
 * Reads the screen's things for the same window — the event service's first page (when `eventsOn`), core's activity by
 * message, the accounts' names, and with `takingOn` (core 0.35.0) core's takes and taking settings — when it opens, and
 * again on `reload`. Each read sets its own part as it lands (owner feedback 2026-11-08: the slowest read decided when
 * anything showed), and a part is never overwritten by the answer of a read asked before the one that set it. `older`
 * reads the next page of events and adds it.
 *
 * Opened again in this run of the app, the screen shows at once what it showed last (the owner, 2026-11-16: Messages
 * took "a very long time to load"), and each part is read again behind it: on opening, through the readings the screens
 * keep, joining a read already out for the same call (a preload, Not taken's); on `reload` — Read again, the window's
 * return, the service's turn, a change made here — always anew. A read that only ran out of time leaves its part as it
 * was. Active work reads the very same, so the two share what the screens keep.
 */
export function useMessagesReads(eventsOn: boolean, takingOn: boolean, runsOn = false) {
  const bridge = useBridge();
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const presentKey = present.join(',');
  const [reads, setReads] = useState<MessagesReads>(() =>
    keptReads(bridge, { eventsOn, takingOn, runsOn }, present, Date.now()),
  );
  const [olderBusy, setOlderBusy] = useState(false);
  const [olderProblem, setOlderProblem] = useState<string | null>(null);
  const asked = useRef(0);
  // Which read set each part last: an answer from a read asked before it is dropped.
  const landed = useRef<Partial<Record<keyof MessagesReads, number>>>({});
  // The pages shown and their window, as last set: Show older messages reads on from them.
  const pages = useRef<{ events: MessagesReads['events']; since: Millis }>({
    events: reads.events,
    since: reads.since,
  });
  // The first page's read while it is out: older pages wait for it, and follow the page it brings.
  const firstOut = useRef<Promise<void> | null>(null);
  const read = useCallback(
    async (join: boolean) => {
      const ask = ++asked.current;
      const readAt = Date.now();
      const since = readAt - MESSAGES_WINDOW_MS;
      const products = presentKey === '' ? [] : (presentKey.split(',') as Product[]);
      const landing = (key: keyof MessagesReads): boolean => {
        if ((landed.current[key] ?? 0) > ask) return false;
        landed.current[key] = ask;
        return true;
      };
      const land = (key: LoadedPart, next: Loadable<unknown>, also: Partial<MessagesReads> = {}) => {
        if (!landing(key)) return;
        setReads((before) => {
          const shown = keptWhenSlow(before[key] ?? 'off', next);
          return shown === before[key] ? before : ({ ...before, [key]: shown, ...also } as MessagesReads);
        });
      };
      const first = eventsOn
        ? readKept<unknown>(bridge, messagesRead(since, MESSAGES_LIMIT), { join }).then((answer) => {
            if (!landing('events')) return;
            if (ask === asked.current) setOlderProblem(null);
            const events = keptWhenSlow(pages.current.events, pageOf(answer));
            if (events === pages.current.events) return;
            pages.current = { events, since };
            setReads((before) => ({ ...before, events, since }));
          })
        : undefined;
      firstOut.current = first ?? null;
      await Promise.all([
        first,
        readKept<unknown>(bridge, activityRead(since), { join }).then((answer) => land('activity', activityOf(answer))),
        readAccounts(bridge, products, { resend: takingOn, join }).then((accounts) => {
          if (landing('accounts')) setReads((before) => ({ ...before, accounts, accountsLoading: false }));
        }),
        takingOn ? readTakes(bridge, { join }).then((takes) => land('takes', takes, { readAt })) : undefined,
        takingOn ? readTakingSettings(bridge, { join }).then((taking) => land('taking', taking)) : undefined,
        runsOn
          ? readKept<unknown>(bridge, RUNS_LIST, { join }).then((answer) => land('runs', runsOf(answer)))
          : undefined,
        eventsOn
          ? readKept<unknown>(bridge, RULES_LIST, { join }).then((answer) => land('rules', rulesOf(answer)))
          : undefined,
      ]);
    },
    [bridge, eventsOn, takingOn, runsOn, presentKey],
  );
  const reload = useCallback(() => read(false), [read]);
  useEffect(() => {
    void read(true);
  }, [read]);
  useReloadOnReturn(reload);
  useReloadOnServiceTurn(reload);
  const older = useCallback(async () => {
    const shown = pages.current.events;
    if (shown === 'off' || shown.state !== 'ready' || shown.value.before === null) return;
    setOlderBusy(true);
    setOlderProblem(null);
    // A first page still being read (the one shown was kept from when the screen was open last) is waited for.
    await firstOut.current;
    const { events, since } = pages.current;
    if (events === 'off' || events.state !== 'ready' || events.value.before === null) {
      setOlderBusy(false);
      return;
    }
    const ask = asked.current;
    const next = await readOlderPage(bridge, {
      kind: 'eventsMessagesList',
      since,
      before: events.value.before,
      limit: MESSAGES_LIMIT,
    });
    setOlderBusy(false);
    if (ask !== asked.current) return;
    if (next.state !== 'ready') {
      setOlderProblem(next.state === 'error' ? next.message : MESSAGES_COPY.unreadable);
      return;
    }
    const now = pages.current.events;
    if (now === 'off' || now.state !== 'ready') return;
    const merged: Loadable<MessagesPage> = { state: 'ready', value: withPage(now.value, next.value) };
    pages.current = { ...pages.current, events: merged };
    setReads((before) => ({ ...before, events: merged }));
  }, [bridge]);
  return { reads, reload, older, olderBusy, olderProblem };
}

// ── The screen ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A quiet line of the screen's own. */
function Note({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="text-(length:--cue-text-ui) text-fg-muted">
      {children}
    </p>
  );
}

/** Whether the event service is asked: `on`, or why not. */
type EventsMode = 'on' | 'absent' | 'older' | 'loading' | { problem: string };

function useEventsMode(): EventsMode {
  const { installation, eventsVersion } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  if (!present || eventsVersion === 'absent') return 'absent';
  if (eventsVersion.state === 'loading') return 'loading';
  if (eventsVersion.state === 'error') return { problem: eventsVersion.message };
  return supports(eventsVersion.value, 'messages') ? 'on' : 'older';
}

/**
 * Messages (spec 2026-10-26-owner-feedback-0320 §3.6): each message that came in, as a card saying where it came in,
 * who it is from (the sender's words, From outside), how far it got and the steps on the way. Read from core's
 * `activity items`, and from the event service's `messages list` once it is 0.32.0 or later; joined here, in the app.
 */
export function Messages({ onScreen }: { onScreen?: (screen: Screen) => void }) {
  // A message another screen asked for, by its event id (`navigation.tsx`): read once, as the screen opens.
  const [requested] = useState(() => {
    const eventId = takeDestination('messages')?.eventId ?? null;
    return eventId !== null && isEventId(eventId) ? eventId : null;
  });
  const { installation, eventsVersion } = useAppData();
  const core = installation.state === 'ready' ? installation.value.version : null;
  const mode = useEventsMode();
  // The workflows' runs about each message (0.36.0), from the event service's own version.
  const runsOn =
    eventsVersion !== 'absent' && eventsVersion.state === 'ready' && supports(eventsVersion.value, 'workflows');
  if (!supports(core, 'messages')) {
    return (
      <Frame onScreen={onScreen}>
        <NeedsNewerCli feature="messages" installed={core} />
      </Frame>
    );
  }
  if (mode === 'loading') {
    return (
      <Frame onScreen={onScreen}>
        <RowsSkeleton />
      </Frame>
    );
  }
  return (
    <MessagesView
      key={mode === 'on' ? 'on' : 'off'}
      mode={mode}
      takingOn={supports(core, 'taking')}
      runsOn={mode === 'on' && runsOn}
      onScreen={onScreen}
      requested={mode === 'on' ? requested : null}
    />
  );
}

function Frame({ children, onScreen }: { children: ReactNode; onScreen?: ((screen: Screen) => void) | undefined }) {
  return (
    <ScreenFrame
      filtered
      title={MESSAGES_COPY.title}
      help={MESSAGES_HELP}
      width="full"
      service={BANNER_COPY.consequences.messages}
      beside={
        // Asking about past messages is a mode of Messages' list header (screens rework design 2026-11-16, board `Ask`):
        // an icon beside the title, pressed while asking, named on hover and for a screen reader.
        <AskIcon onScreen={onScreen} asking={false} />
      }
    >
      {children}
    </ScreenFrame>
  );
}

/** The Ask icon beside Messages' title: it turns Ask about past messages on (to Search) and off (back to the list). */
export function AskIcon({ onScreen, asking }: { onScreen?: ((screen: Screen) => void) | undefined; asking: boolean }) {
  return (
    <IconTip label={MESSAGES_COPY.askPast}>
      <IconButton
        aria-label={MESSAGES_COPY.askPast}
        aria-pressed={asking}
        data-slot="ask-icon"
        icon={MessageCircleQuestion}
        size="sm"
        variant="ghost"
        className={`shrink-0 ${asking ? 'bg-(--cue-accent-soft) text-accent' : ''}`}
        disabled={onScreen === undefined}
        onClick={() => onScreen?.(asking ? 'messages' : 'search')}
      />
    </IconTip>
  );
}

/**
 * The words a message has on the screen now, for Search these messages: what its text read gave, once the screen has
 * read it — never a read of its own. While words are asked for, the screen draws again as each text is read.
 */
function useReadTexts(accounts: AccountsInfo, watching: boolean): (message: JoinedMessage) => MessageText | null {
  const bridge = useBridge();
  const book = textBookOf(bridge);
  const [, setRead] = useState(0);
  useEffect(() => (watching ? book.subscribe(() => setRead((count) => count + 1)) : undefined), [book, watching]);
  return (message) => {
    const target = textTarget(message, accounts);
    if (target.kind !== 'read') return null;
    const read = book.read(target.key);
    return read?.state === 'read' ? read.text : null;
  };
}

/** What a key in the list's tree names: a message, a thread, an exchange of one, or a workflow's dry runs. */
type Listed =
  | { kind: 'message'; message: JoinedMessage }
  | { kind: 'thread'; group: ThreadGroup; exchanges: readonly Exchange[] }
  | { kind: 'exchange'; group: ThreadGroup; exchange: Exchange }
  | { kind: 'dry-run'; group: DryRunGroup };

/** Where a key sits: what it names, the rows above it, the row marked while it is open, and a message's transcript. */
interface Placed {
  listed: Listed;
  /** The tree's items above it, unfolded to show where it is. */
  parents: readonly string[];
  /** The row marked while it is open: its own, or — a message of a conversation, not a row — the one holding it. */
  mark: string;
  /** A message of a conversation: the transcript holding it, which its story leads back to. */
  from?: string | undefined;
}

/** The list's tree, and where each key in it sits. */
interface Tree {
  items: ListTreeItem[];
  index: Map<string, Placed>;
}

function MessagesView({
  mode,
  takingOn = false,
  runsOn = false,
  onScreen,
  requested = null,
}: {
  mode: Exclude<EventsMode, 'loading'>;
  /** Core takes messages (0.35.0): who has each is read, and its two filters are offered. */
  takingOn?: boolean;
  /** The event service has workflows (0.36.0): each message's runs are read and joined. */
  runsOn?: boolean;
  onScreen?: ((screen: Screen) => void) | undefined;
  /** An event whose story opens first, as another screen asked. */
  requested?: string | null;
}) {
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const { reads, reload, older, olderBusy, olderProblem } = useMessagesReads(mode === 'on', takingOn, runsOn);
  const [show, setShow] = useState<Show>('all');
  // Group into threads: on, as the board has it.
  const [threads, setThreads] = useState(true);
  // Search these messages: what is typed, and what was asked with Return.
  const [draft, setDraft] = useState('');
  const [words, setWords] = useState('');
  // What is open beside the list, by its key in the tree; the list keeps its filters and what is expanded while it is.
  const [open, setOpen] = useState<string | null>(requested === null ? null : `event:${requested}`);
  // The conversation or exchange a message's story was opened from, which its story leads back to.
  const [came, setCame] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const settling = settlingOf(reads);
  const context: StoryContext = useMemo(() => ({ time: timeWords, home, settling }), [home, settling]);
  const { events, activity } = reads;
  const views = takingOn ? TAKING_SHOWS : SHOWS;
  const { showsAccount, tenants, accountsInView } = useTenantView();
  // The list draws once the messages are read — the event service's, or with none asked, what agents read — and the
  // rest fills in as each read answers.
  const joined = useMemo(() => {
    if (events === 'off' ? activity.state !== 'ready' : events.state !== 'ready') return null;
    const page = events === 'off' || events.state !== 'ready' ? null : events.value;
    const loaded: readonly MessageEvent[] = page?.messages ?? [];
    const more = page?.more === true;
    // The event service pages by when it observed each event: the oldest observed so far is where this page ends.
    const oldest = loaded.reduce<Millis | null>((least, each) => {
      const at = each.observedAt ?? each.occurredAt;
      return at === null ? least : least === null ? at : Math.min(least, at);
    }, null);
    const done = activity.state === 'ready' ? activity.value : NO_ACTIVITY;
    return join(loaded, done, { ...joinOptionsOf(reads), cutoff: more ? oldest : null }).filter((message) =>
      showsAccount(message.accountId),
    );
  }, [events, activity, reads, showsAccount]);
  // The replies what agents did makes known: an exchange keeps a reply with what it answers.
  const replies = useMemo(() => (activity.state === 'ready' ? knownReplies(activity.value) : new Map()), [activity]);

  const loading = events === 'off' ? activity.state === 'loading' : events.state === 'loading';
  const accountsLoading = reads.accountsLoading === true;
  const navigate = useShellNavigate();
  // Where messages came from (board `Messages`): All messages, each channel, each account, inside the workspace chosen.
  // Until the accounts' names are read, an account is offered by none, unless the workspaces name it.
  const offered = useMemo(
    () =>
      joined === null || (accountsLoading && accountsInView === null && tenants.length === 0)
        ? []
        : railAccounts({ inView: accountsInView, tenants, accounts: reads.accounts, messages: joined }),
    [joined, accountsLoading, accountsInView, tenants, reads.accounts],
  );
  const channels = railChannels(offered);
  const placeIds = [ALL_PLACE, ...channels.map(channelPlace), ...offered.map((account) => accountPlace(account.id))];
  // The place chosen is kept for the next time the screen opens, as the rail kept it.
  const { part, pick } = useScreenPart({ key: 'messages', parts: placeIds, fallback: ALL_PLACE });
  const place = placeOf(part, offered) ?? ({ kind: 'all' } as const);
  // Search these messages: an icon that opens a field over the list's row of controls; open while words are asked.
  const [searching, setSearching] = useState(false);
  const textOf = useReadTexts(reads.accounts, words !== '');
  const problems = [
    events !== 'off' && events.state === 'error' ? events.message : null,
    activity.state === 'error' ? activity.message : null,
    typeof mode === 'object' ? mode.problem : null,
    // Who has each message could not be read: the list shows without it, and says so.
    reads.takes !== 'off' && reads.takes.state === 'error' ? MESSAGES_COPY.takesUnreadable : null,
  ].filter((each): each is string => each !== null);
  // A read that failed shows what went wrong, and no list joined from half of what it needs.
  const failedRead = (events !== 'off' && events.state === 'error') || activity.state === 'error';
  // The messages with the words asked, anywhere; and those where the menu points, what Show narrows and a thread counts.
  const worded = joined === null ? [] : joined.filter((message) => matchesWords(message, words, textOf(message)));
  const members = worded.filter((message) => inPlace(message, place));
  // Until how far each got is known, nothing is counted.
  const counts = joined === null || settling ? null : showCounts(members, null);
  // Show (board `Messages`): Everything, then a state's view only while a message here has that state — and the one
  // chosen, so the choice never goes from under the person. Uncounted, every view is offered.
  const offeredViews =
    counts === null ? views : views.filter((each) => each === 'all' || each === show || counts[each] > 0);
  const shown = filterMessages(members, { show, account: null });
  // How many each place would show with the view chosen, and the menu's own count: what the list shows (W4). A view
  // other than Everything waits for how far each got.
  const countable = joined !== null && (show === 'all' || !settling);
  const counted = (inIt: (message: JoinedMessage) => boolean) =>
    countable ? filterMessages(worded.filter(inIt), { show, account: null }).length : undefined;
  // Dry runs that kept nothing, one quiet row per workflow and channel (owner feedback 2026-11-08); with threads on, one
  // conversation's messages in one row (board `Messages`), split into its exchanges.
  const entries = listEntries(shown, { threads, members });
  const rows: RowContext = { context, accounts: reads.accounts, accountsLoading, rules: reads.rules };
  const tree = treeOf(entries, (message) => repliesOf(message, replies), rows);
  // A view other than Everything waits for what decides it; Everything shows what is read, with more to come.
  const waiting = settling && (show !== 'all' || shown.length === 0);
  const page = events !== 'off' && events.state === 'ready' ? events.value : null;
  const pageable = page?.more === true && page.before !== null && cursorMillis(page.before) > reads.since;
  const toggle = (key: string) =>
    setExpanded((before) => {
      const next = new Set(before);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const reveal = (keys: readonly string[]) =>
    setExpanded((before) => (keys.every((key) => before.has(key)) ? before : new Set([...before, ...keys])));
  // Opening a thread shows its exchanges too; a workflow's dry runs only fold, as they always did.
  const openKey = (key: string) => {
    const found = tree.index.get(key);
    if (found?.listed.kind === 'dry-run') {
      toggle(key);
      return;
    }
    setCame(null);
    setOpen(key);
    if (found !== undefined && found.listed.kind !== 'message') reveal([...found.parents, key]);
  };
  // A message of a conversation, opened from its transcript: its story, which leads back there.
  const openFrom = (from: string) => (key: string) => {
    setCame(from);
    setOpen(key);
  };
  // What another screen asked for, inside a thread: the thread shows the exchange holding it.
  const openParents = open === null ? '' : (tree.index.get(open)?.parents ?? []).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is open, and where it sits, decide it; not each render.
  useEffect(() => {
    if (openParents !== '') reveal(openParents.split('\n'));
  }, [openParents]);

  // The menu's places (L2), each with what it would show: All, each channel, each account.
  const waitsIn = (account: (typeof offered)[number]) =>
    !settling && joined?.some((message) => inAccount(message, account) && message.status.kind === 'waiting') === true;
  const where: WhereGroup[] = [
    { choices: [{ id: ALL_PLACE, label: MESSAGES_COPY.all, count: counted(() => true) }] },
    ...(channels.length === 0
      ? []
      : [
          {
            caption: MESSAGES_COPY.channel,
            choices: channels.map((channel) => ({
              id: channelPlace(channel),
              label: channelWords(channel),
              count: counted((message) => message.channel === channel),
            })),
          },
        ]),
    ...(offered.length === 0
      ? []
      : [
          {
            caption: MESSAGES_COPY.account,
            choices: offered.map((account) => ({
              id: accountPlace(account.id),
              // An account with no name read is said by its channel: never its id (W1).
              label: isRawId(account.name) ? MESSAGES_COPY.unnamedAccount(account.channel) : account.name,
              count: counted((message) => inAccount(message, account)),
              // Tinted while one of its messages waits for you, once how far each got is known.
              warn: waitsIn(account),
            })),
          },
        ]),
  ];
  const showChoices = offeredViews.map((each) => ({
    id: each,
    label: MESSAGES_COPY.shows[each],
    ...(each === 'all' || counts === null ? {} : { count: counts[each] }),
    warn: each === 'waiting' && (counts?.waiting ?? 0) > 0,
  }));

  const placed = open === null ? undefined : tree.index.get(open);
  const opened = placed?.listed;
  const openMessage =
    opened?.kind === 'message' ? opened.message : open === null ? undefined : joined?.find((each) => each.key === open);
  // A message of a conversation leads back to the transcript it was opened from, else to the one that holds it; the row
  // marked in the list is that transcript's, since the list draws no message of a conversation.
  const back = opened?.kind === 'message' ? (came ?? placed?.from ?? null) : null;
  const backTo = back === null ? undefined : tree.index.get(back);
  const marked = back !== null ? (backTo?.mark ?? back) : (placed?.mark ?? open);
  const detail =
    open === null ? null : opened?.kind === 'thread' ? (
      <Transcript group={opened.group} exchanges={opened.exchanges} only={null} rows={rows} onOpen={openFrom(open)} />
    ) : opened?.kind === 'exchange' ? (
      <Transcript
        group={opened.group}
        exchanges={[opened.exchange]}
        only={opened.exchange}
        rows={rows}
        onOpen={openFrom(open)}
      />
    ) : openMessage !== undefined ? (
      <MessageStory
        key={openMessage.key}
        listed={openMessage}
        reads={reads}
        context={context}
        onScreen={onScreen}
        onChanged={reload}
        up={
          back === null || backTo === undefined || backTo.listed.kind === 'message' || backTo.listed.kind === 'dry-run'
            ? undefined
            : {
                name: <ThreadTitle group={backTo.listed.group} rows={rows} onScreen={true} />,
                onUp: () => {
                  setCame(null);
                  setOpen(back);
                },
              }
        }
      />
    ) : open.startsWith('event:') && joined !== null && mode === 'on' ? (
      // An event another screen asked for that the list's page does not hold: its story from `message show` alone.
      <MessageByEvent
        key={open}
        eventId={open.slice('event:'.length)}
        reads={reads}
        context={context}
        onScreen={onScreen}
        onChanged={reload}
      />
    ) : joined === null ? (
      <DetailSkeleton />
    ) : null;

  // The list's one row of controls (L2): search, where and show in one menu, threads, Read again.
  const header = (
    <ListControls
      searching={searching}
      search={
        <ListSearch
          label={MESSAGES_COPY.search}
          placeholder={MESSAGES_COPY.searchPlaceholder}
          value={draft}
          onValueChange={setDraft}
          onSubmit={setWords}
          open={searching}
          onOpenChange={(next) => {
            setSearching(next);
            if (!next) {
              setDraft('');
              setWords('');
            }
          }}
        />
      }
    >
      <ChoiceMenu
        where={where}
        whereCurrent={part}
        onWhere={pick}
        show={showChoices}
        showCurrent={show}
        onShow={(id) => setShow(id as Show)}
        count={countable ? shown.length : null}
      />
      <ListIconButton
        label={MESSAGES_COPY.threads}
        icon={ThreadsIcon}
        pressed={threads}
        onClick={() => setThreads(!threads)}
      />
      <ListIconButton label={MESSAGES_COPY.refresh} icon={RefreshCw} onClick={() => void reload()} />
    </ListControls>
  );
  const notes = (
    <>
      {mode === 'absent' ? <Note>{MESSAGES_COPY.noEventService}</Note> : null}
      {mode === 'older' ? <Note>{MESSAGES_COPY.olderEventService}</Note> : null}
    </>
  );
  // The page's one empty state (L6): nothing in 30 days, with what starts things; and its one error state.
  const nothingAtAll =
    !loading && !failedRead && joined !== null && joined.length === 0 && activity.state !== 'loading';
  const empty = failedRead ? (
    <PageError title={MESSAGES_COPY.unreadableTitle} reason={problems.join(' ')} onRetry={() => void reload()} />
  ) : nothingAtAll ? (
    <div className="flex flex-col gap-(--cue-space-3)">
      {notes}
      <PageEmpty
        icon={MessagesSquare}
        title={MESSAGES_COPY.nothing}
        actions={
          navigate === null ? undefined : (
            <>
              <Button size="sm" variant="primary" onClick={() => navigate({ screen: 'workspace', part: 'accounts' })}>
                {MESSAGES_COPY.watchAccount}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => navigate({ screen: 'workflows' })}>
                {MESSAGES_COPY.makeWorkflow}
              </Button>
            </>
          )
        }
      />
    </div>
  ) : undefined;
  const reading = loading || (!failedRead && waiting);

  return (
    <Frame onScreen={onScreen}>
      <ListDetail
        label={MESSAGES_COPY.title}
        busy={loading}
        detail={detail}
        onBack={() => {
          setCame(null);
          setOpen(null);
        }}
        placeholder={reading ? <DetailSkeleton /> : <NothingOpen title={MESSAGES_COPY.nothingOpen} />}
        header={header}
        {...(empty === undefined ? {} : { empty })}
      >
        {notes}
        {problems.map((problem) => (
          <Problem key={problem} message={problem} />
        ))}
        {reading ? (
          <RowsSkeleton />
        ) : shown.length === 0 ? (
          <EmptyState title={words === '' ? MESSAGES_COPY.noMatch : MESSAGES_COPY.noWordsMatch(words)} />
        ) : (
          <ListTree
            label={MESSAGES_COPY.title}
            items={tree.items}
            open={marked}
            expanded={expanded}
            onOpen={openKey}
            onToggle={toggle}
          />
        )}
        {/* What agents read is still out: a message only an agent read may still join the list. */}
        {!reading && activity.state === 'loading' ? <RowsSkeleton rows={1} /> : null}
        {page === null || !page.more ? null : pageable ? (
          <div className="flex flex-col items-start gap-(--cue-space-2) p-(--cue-space-3)">
            <Button size="sm" variant="secondary" loading={olderBusy} disabled={olderBusy} onClick={() => void older()}>
              {MESSAGES_COPY.older}
            </Button>
          </div>
        ) : (
          <Note>{MESSAGES_COPY.moreUnpaged}</Note>
        )}
        {olderProblem === null ? null : <Problem message={olderProblem} />}
      </ListDetail>
    </Frame>
  );
}

// ── The list's tree ───────────────────────────────────────────────────────────────────────────────────────────

/** What every row reads beside its message: how the story says times, the accounts and their names, the workflows. */
interface RowContext {
  context: StoryContext;
  accounts: AccountsInfo;
  accountsLoading: boolean;
  rules: MessagesReads['rules'];
}

/**
 * The list as a tree of two levels at most (the owner, 2026-11-13: "almost like a tree… I can select the exchanges and
 * the requests"; 2026-11-14: the list is navigation, the item beside it its content): a conversation, and — when it has
 * more than one — its exchanges, newest first; a workflow's dry runs, their messages under them; every other message on
 * its own. A conversation's messages are not rows: a conversation or an exchange opens as a transcript beside the list,
 * and each message there opens its story. A thread counts every message of it in the list; an exchange none of whose
 * messages Show shows is left out.
 */
function treeOf(
  entries: readonly Entry[],
  repliesTo: (message: JoinedMessage) => readonly string[],
  rows: RowContext,
): Tree {
  const index: Tree['index'] = new Map();
  const leaf = (message: JoinedMessage, parents: readonly string[]): ListTreeItem => {
    index.set(message.key, { listed: { kind: 'message', message }, parents, mark: message.key });
    return {
      key: message.key,
      name: unknownSender(message.channel),
      row: <MessageRow message={message} rows={rows} />,
    };
  };
  const items = entries.map((entry): ListTreeItem => {
    if (entry.kind === 'message') return leaf(entry.message, []);
    if (entry.kind === 'dry-run') {
      const { group } = entry;
      index.set(group.key, { listed: { kind: 'dry-run', group }, parents: [], mark: group.key });
      return {
        key: group.key,
        name: MESSAGES_COPY.dryRunName(group.channel),
        row: <DryRunRow group={group} rows={rows} />,
        kids: group.messages.map((message) => leaf(message, [group.key])),
      };
    }
    const { group } = entry;
    const exchanges = exchangesOf(group.members, repliesTo);
    const several = exchanges.length > 1;
    index.set(group.key, { listed: { kind: 'thread', group, exchanges }, parents: [], mark: group.key });
    const showing = new Set(group.messages.map((message) => message.key));
    const kids: ListTreeItem[] = [];
    for (const exchange of exchanges) {
      const listed = several && exchange.messages.some((message) => showing.has(message.key));
      if (listed) {
        index.set(exchange.key, {
          listed: { kind: 'exchange', group, exchange },
          parents: [group.key],
          mark: exchange.key,
        });
        kids.push({
          key: exchange.key,
          name: MESSAGES_COPY.exchangeName(spanWords(exchange.from, exchange.to)),
          row: <ExchangeRow exchange={exchange} rows={rows} />,
        });
      }
      // Each message is the transcript's, beside the list: found by its key, it opens its story there.
      const holder = listed ? exchange.key : group.key;
      for (const message of exchange.messages) {
        index.set(message.key, {
          listed: { kind: 'message', message },
          parents: listed ? [group.key] : [],
          mark: holder,
          from: holder,
        });
      }
    }
    return {
      key: group.key,
      name: MESSAGES_COPY.threadName(group.members[0]?.channel ?? '', spanWords(group.members[0]?.at ?? 0)),
      row: <ThreadRow group={group} rows={rows} />,
      ...(kids.length === 0 ? {} : { kids }),
    };
  });
  return { items, index };
}

// ── Times ──────────────────────────────────────────────────────────────────────────────────────────────────────

const SPAN = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const;

/** When an exchange went on: the moment, or from its first message to its last, as the person's locale writes it. */
export function spanWords(from: Millis, to: Millis = from): string {
  const format = new Intl.DateTimeFormat(undefined, SPAN);
  return from === to ? format.format(new Date(from)) : format.formatRange(new Date(from), new Date(to));
}

// ── Rows ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Parts of a quiet line, each in its own words, with a dot between them; none that is empty. */
function Dotted({ parts }: { parts: readonly ReactNode[] }) {
  const shown = parts.filter((part) => part !== null && part !== undefined && part !== false && part !== '');
  return (
    <>
      {shown.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts come in their order and never move.
        <span key={index}>
          {index === 0 ? null : ' · '}
          {part}
        </span>
      ))}
    </>
  );
}

/**
 * How a message starts, in its sender's words standing on their own: the subject a workflow kept (or a Slack message's
 * kept text); else what its text read says — Gmail's subject, or the first line — once it is on screen; else what it is.
 */
function Opening({
  message,
  kept = message.sender?.subject ?? null,
  rows,
  onScreen,
}: {
  message: JoinedMessage;
  kept?: string | null;
  rows: RowContext;
  onScreen: boolean | null;
}) {
  const read = useMessageText(message, rows.accounts, rows.accountsLoading, kept === null ? onScreen : false);
  if (kept !== null) return <SenderWords text={firstLine(kept)} />;
  if (read.state === 'waiting' || read.state === 'reading')
    return <LoadingLine label={TEXT_COPY.reading(message.channel)} wide />;
  if (read.state === 'read') return <SenderWords text={firstLine(read.text.subject ?? read.text.text)} />;
  return <span className="text-fg-muted">{unknownSender(message.channel)}</span>;
}

/**
 * Whether a conversation is named by who wrote it: a Slack direct message conversation, as Slack names one (its first
 * message would name only its first exchange), once a workflow kept anyone's name.
 */
function namedByPeople(group: ThreadGroup): boolean {
  const oldest = group.members.at(-1) as JoinedMessage;
  return directConversationOf(oldest) !== null && group.members.some((message) => message.sender?.name != null);
}

/**
 * A thread's name: a direct message conversation's, who wrote; else the subject a workflow kept for any of its messages,
 * oldest first; else how its first message starts. Every word of it is the sender's, standing on its own (`SenderWords`).
 */
function ThreadTitle({ group, rows, onScreen }: { group: ThreadGroup; rows: RowContext; onScreen: boolean | null }) {
  const oldest = group.members.at(-1) as JoinedMessage;
  if (namedByPeople(group)) return <People messages={[...group.members].reverse()} />;
  const kept = [...group.members].reverse().find((message) => message.sender?.subject != null)?.sender?.subject ?? null;
  if (kept === null && oldest.sender === null) {
    return <Opening message={oldest} kept={null} rows={rows} onScreen={onScreen} />;
  }
  return kept === null ? <span>{MESSAGES_COPY.aThread(oldest.channel)}</span> : <SenderWords text={firstLine(kept)} />;
}

/** Who wrote among `messages`, each once, as a workflow kept them: each a sender's name, and you for what was sent. */
function People({ messages }: { messages: readonly JoinedMessage[] }) {
  const names: { key: string; text: string; outside: boolean }[] = [];
  for (const message of messages) {
    const you = isSent(message);
    const name = you ? MESSAGES_COPY.you : (message.sender?.name ?? null);
    if (name === null) continue;
    const key = you ? '\u0000you' : firstLine(name).toLocaleLowerCase();
    if (key === '' || names.some((each) => each.key === key)) continue;
    names.push({ key, text: name, outside: !you });
  }
  if (names.length === 0) return null;
  return (
    <>
      {names.map((each, index) => (
        <span key={each.key}>
          {index === 0 ? null : ', '}
          {each.outside ? <SenderWords text={each.text} /> : each.text}
        </span>
      ))}
    </>
  );
}

/** Whether `messages` name anyone who wrote: what `People` would draw. */
const namesAnyone = (messages: readonly JoinedMessage[]) =>
  messages.some((message) => isSent(message) || message.sender?.name != null);

/** A sender as a row names them: their name or address, never an id where a name should be (W1). */
function shownSender(from: string | null): string | null {
  return from === null || isRawId(firstLine(from)) ? null : from;
}

/** The accounts' names among `accounts`, without the ids of those whose name isn't read (W1). */
const named = (accounts: readonly string[]) => accounts.filter((account) => !isRawId(account));

/** Where a message came in, while its account's name may still be out: the channel and a placeholder until it is read. */
function Where({ message, rows }: { message: JoinedMessage; rows: RowContext }) {
  const nameOut = rows.accountsLoading && message.accountAlias === null && message.accountId !== null;
  if (!nameOut) return <>{whereWords(message)}</>;
  return (
    <span className="inline-flex items-center gap-(--cue-space-1)">
      {channelWords(message.channel)} · <LoadingLine />
    </span>
  );
}

/** A row's status: its word, or a placeholder while how far it got is still being read. */
function RowStatus({ message, rows }: { message: JoinedMessage; rows: RowContext }) {
  return rows.context.settling === true ? <LoadingLine /> : <StatusWord message={message} />;
}

/**
 * One conversation as a row (board `Messages`): its name, how many messages, when its newest came; who wrote and where
 * under it, with what most needs you. Its exchanges, when it has more than one, are the tree's level under it.
 */
function ThreadRow({ group, rows }: { group: ThreadGroup; rows: RowContext }) {
  const newest = group.members[0] as JoinedMessage;
  const lead = threadLead(group);
  const oldestFirst = [...group.members].reverse();
  const [watched, onScreen] = useOnScreen<HTMLSpanElement>(true);
  return (
    <span
      ref={watched}
      data-thread={group.key}
      data-count={group.members.length}
      data-status={lead.status.kind}
      className="flex min-w-0 flex-col"
    >
      <RowLines
        title={
          <span data-slot="thread-title">
            <ThreadTitle group={group} rows={rows} onScreen={onScreen} />
          </span>
        }
        count={group.members.length}
        countLabel={MESSAGES_COPY.inThread}
        when={<When at={newest.at} />}
        meta={
          <span data-slot="thread-where">
            <Dotted
              parts={[
                namesAnyone(oldestFirst) && !namedByPeople(group) ? (
                  <People key="people" messages={oldestFirst} />
                ) : null,
                <Where key="where" message={newest} rows={rows} />,
              ]}
            />
          </span>
        }
        status={<RowStatus message={lead} rows={rows} />}
      />
    </span>
  );
}

/**
 * One exchange as a row: how its first request starts, how many messages, when its newest came; who wrote under it,
 * with its latest message's status. It opens as a transcript beside the list.
 */
function ExchangeRow({ exchange, rows }: { exchange: Exchange; rows: RowContext }) {
  const [watched, onScreen] = useOnScreen<HTMLSpanElement>(true);
  return (
    <span
      ref={watched}
      data-exchange={exchange.key}
      data-count={exchange.messages.length}
      data-status={exchange.latest.status.kind}
      className="flex min-w-0 flex-col"
    >
      <RowLines
        title={
          <span data-slot="exchange-title">
            <Opening message={exchange.first} rows={rows} onScreen={onScreen} />
          </span>
        }
        count={exchange.messages.length}
        countLabel={MESSAGES_COPY.inExchange}
        when={<When at={exchange.to} />}
        meta={
          <span data-slot="exchange-who">
            <People messages={exchange.messages} />
          </span>
        }
        status={<RowStatus message={exchange.latest} rows={rows} />}
      />
    </span>
  );
}

/**
 * One message on its own as a row that opens its story (the owner, 2026-11-13: the card said too much): what it is about
 * — its subject or how it starts, the sender's words standing on their own — and when; who sent it and where it came
 * in, with how far it got. When nothing kept who it is from, its text is read from its channel once the row is on
 * screen, and kept nowhere (owner feedback 2026-11-11); why a read failed is its story's.
 */
function MessageRow({ message, rows }: { message: JoinedMessage; rows: RowContext }) {
  const [watched, onScreen] = useOnScreen<HTMLSpanElement>(useWantsText(message));
  const text = useMessageText(message, rows.accounts, rows.accountsLoading, onScreen);
  const read = text.state === 'read' ? text.text : null;
  const who = message.sender ?? read;
  const from = shownSender(who?.name ?? who?.address ?? null);
  const about = who?.subject ?? (read === null ? null : firstLine(read.text));
  const reading = message.sender === null && (text.state === 'waiting' || text.state === 'reading');
  return (
    <span
      ref={watched}
      data-message={message.key}
      data-status={message.status.kind}
      data-channel={message.channel}
      data-text={text.state}
      className="flex min-w-0 flex-col"
    >
      <RowLines
        muted={about === null && !reading}
        title={
          about !== null ? (
            <span data-slot="message-subject">
              <SenderWords text={firstLine(about)} />
            </span>
          ) : reading ? (
            <span data-slot="message-text-loading">
              <LoadingLine label={TEXT_COPY.reading(message.channel)} wide />
            </span>
          ) : (
            unknownSender(message.channel)
          )
        }
        when={<When at={message.at} />}
        meta={
          <Dotted
            parts={[
              from === null ? null : (
                <span key="from" data-slot="message-from">
                  <SenderWords text={from} />
                </span>
              ),
              <span key="where" data-slot="message-where">
                <Where message={message} rows={rows} />
              </span>,
            ]}
          />
        }
        status={<RowStatus message={message} rows={rows} />}
      />
    </span>
  );
}

// ── Dry runs that kept nothing ────────────────────────────────────────────────────────────────────────────────

const RANGE = { month: 'short', day: 'numeric' } as const;

/** The days a group's messages came in: one day, or from the first to the last, as the person's locale writes them. */
function daysWords(from: Millis, to: Millis): string {
  const format = new Intl.DateTimeFormat(undefined, RANGE);
  const first = new Date(from);
  const last = new Date(to);
  return first.toDateString() === last.toDateString() ? format.format(last) : format.formatRange(first, last);
}

/**
 * "83 Gmail messages in acme/gmail, 14–30 Oct: caught by mail-subjects (off) in a dry run, which kept no sender or
 * subject." The workflow's id is its author's words; "(off)" or "(removed)" only where the workflows read say so; the
 * accounts once their names are read. The row's whole meaning, said to a screen reader and on hover.
 */
export function dryRunWords(group: DryRunGroup, standing: WorkflowStanding, namesOut: boolean): Part[] {
  const count = group.messages.length;
  const where = namesOut || group.accounts.length === 0 ? '' : ` in ${group.accounts.join(' and ')}`;
  return [
    {
      text: `${count} ${channelWords(group.channel)} ${count === 1 ? 'message' : 'messages'}${where}, ${daysWords(group.from, group.to)}: caught by `,
    },
    { untrusted: group.ruleId },
    { text: `${standing === null ? '' : ` (${standing})`} in a dry run, which kept no sender or subject.` },
  ];
}

/** The words of `parts` as plain text, for a hover. */
const plainParts = (parts: readonly Part[]) =>
  parts.map((part) => ('untrusted' in part ? part.untrusted : part.text)).join('');

/**
 * One workflow's dry runs that kept nothing, as one quiet row in the list's shape: the workflow and how many, the days;
 * the channel and accounts under it, marked a dry run. Its messages show under it once unfolded.
 */
function DryRunRow({ group, rows }: { group: DryRunGroup; rows: RowContext }) {
  const standing = workflowStanding(rows.rules, group.ruleId);
  const words = dryRunWords(group, standing, rows.accountsLoading);
  return (
    <span
      data-group={group.key}
      data-count={group.messages.length}
      title={plainParts(words)}
      className="flex min-w-0 flex-col"
    >
      <span data-slot="dry-run-words" className="sr-only">
        <Said parts={words} />
      </span>
      <RowLines
        muted
        title={
          <span aria-hidden="true">
            <UntrustedText text={group.ruleId} />
            {standing === null ? null : ` (${standing})`}
          </span>
        }
        count={group.messages.length}
        when={<span aria-hidden="true">{daysWords(group.from, group.to)}</span>}
        meta={
          <span aria-hidden="true">
            <Dotted
              parts={[
                channelWords(group.channel),
                rows.accountsLoading || named(group.accounts).length === 0 ? null : named(group.accounts).join(', '),
              ]}
            />
          </span>
        }
        status={
          <span aria-hidden="true" className="inline-flex">
            <StatusMark tone="neutral">{MESSAGES_COPY.dryRun}</StatusMark>
          </span>
        }
      />
    </span>
  );
}

// ── What is open: a conversation, an exchange ─────────────────────────────────────────────────────────────────

/**
 * One message of a transcript, as a chat shows it: who wrote and when, how far it got, quiet; then what it says, the
 * sender's words standing on their own and wrapping as they were written — read from its channel once it is on screen
 * when nothing kept them, a placeholder meanwhile. It opens its story.
 */
function TranscriptMessage({
  message,
  rows,
  onOpen,
}: {
  message: JoinedMessage;
  rows: RowContext;
  onOpen: (key: string) => void;
}) {
  const [watched, onScreen] = useOnScreen<HTMLLIElement>(useWantsText(message));
  const text = useMessageText(message, rows.accounts, rows.accountsLoading, onScreen);
  const read = text.state === 'read' ? text.text : null;
  const who = message.sender ?? read;
  const from = shownSender(who?.name ?? who?.address ?? null);
  const subject = who?.subject ?? null;
  const said = read?.text ?? null;
  // A Slack or WhatsApp message's kept text is its subject; a Gmail message read has its subject over its words.
  const body = said ?? subject;
  const over = said !== null ? subject : null;
  const reading = text.state === 'waiting' || text.state === 'reading';
  return (
    <li ref={watched} data-conversation-message={message.key} data-status={message.status.kind} data-text={text.state}>
      <button
        type="button"
        onClick={() => onOpen(message.key)}
        className="flex w-full min-w-0 cursor-pointer flex-col gap-(--cue-space-1) rounded-control border-0 bg-transparent px-(--cue-space-4) py-(--cue-space-3) text-left text-fg transition-colors duration-fast hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span className="flex w-full min-w-0 items-baseline gap-(--cue-space-3)">
          <span className="min-w-0 truncate font-semibold text-fg">
            {from !== null ? (
              <SenderWords text={firstLine(from)} />
            ) : isSent(message) ? (
              MESSAGES_COPY.you
            ) : message.sender === null && reading ? (
              <LoadingLine label={TEXT_COPY.reading(message.channel)} />
            ) : (
              <span className="font-normal text-fg-muted">{unknownSender(message.channel)}</span>
            )}
          </span>
          <time
            dateTime={new Date(message.at).toISOString()}
            className="shrink-0 text-(length:--cue-text-ui) text-fg-subtle tabular-nums"
          >
            {timeWords(message.at)}
          </time>
          <span className="ml-auto flex shrink-0 self-center">
            <RowStatus message={message} rows={rows} />
          </span>
        </span>
        {over === null ? null : (
          <span data-slot="message-subject" className="font-medium text-fg">
            <SenderWords text={over} />
          </span>
        )}
        {body !== null ? (
          <span data-slot="message-text" className="text-fg leading-normal">
            <SenderWords text={body} />
          </span>
        ) : message.sender === null && reading ? (
          <LoadingLine label={TEXT_COPY.reading(message.channel)} wide />
        ) : (
          <TextProblem message={message} read={text} />
        )}
      </button>
    </li>
  );
}

/**
 * An exchange's messages in time order, each opening its story; when the transcript holds more than one exchange, or
 * shows one of several, a quiet line above them says when it went on (how it stands is its messages' to say).
 */
function ExchangeMessages({
  exchange,
  heading,
  highlighted = false,
  rows,
  onOpen,
}: {
  exchange: Exchange;
  heading: boolean;
  highlighted?: boolean;
  rows: RowContext;
  onOpen: (key: string) => void;
}) {
  const span = spanWords(exchange.from, exchange.to);
  return (
    <section
      aria-label={MESSAGES_COPY.exchangeName(span)}
      data-exchange={exchange.key}
      data-highlighted={highlighted || undefined}
      className="flex min-w-0 flex-col gap-(--cue-space-1)"
    >
      {heading ? (
        <div className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t px-(--cue-space-4) pt-(--cue-space-4) pb-(--cue-space-1)">
          <h3
            className={`m-0 min-w-0 truncate font-semibold text-(length:--cue-text-ui) tabular-nums ${highlighted ? 'text-fg' : 'text-fg-subtle'}`}
          >
            {span}
          </h3>
        </div>
      ) : null}
      <ul className="flex flex-col gap-(--cue-space-1)">
        {exchange.messages.map((message) => (
          <TranscriptMessage key={message.key} message={message} rows={rows} onOpen={onOpen} />
        ))}
      </ul>
    </section>
  );
}

/**
 * A conversation or one of its exchanges open beside the list, as a transcript (the owner, 2026-11-13: "select the
 * exchanges and the requests and switch to see how they went"): its name, who wrote and where; then every message in
 * time order, under its exchange's line when there are several, the exchange that most needs you marked. Each message
 * opens its story.
 */
function Transcript({
  group,
  exchanges,
  only,
  rows,
  onOpen,
}: {
  group: ThreadGroup;
  exchanges: readonly Exchange[];
  /** The one exchange shown, or null for the whole conversation. */
  only: Exchange | null;
  rows: RowContext;
  onOpen: (key: string) => void;
}) {
  const heading = useId();
  const [watched, onScreen] = useOnScreen<HTMLElement>(true);
  const newest = group.members[0] as JoinedMessage;
  const lead = threadLead(group);
  const oldestFirst = [...group.members].reverse();
  const shown = only === null ? [...exchanges].reverse() : [only];
  const lines = only !== null || exchanges.length > 1;
  return (
    <article
      ref={watched}
      aria-labelledby={heading}
      data-slot="conversation"
      data-thread={group.key}
      className="flex w-full min-w-0 max-w-(--cue-measure-narrow) flex-col gap-(--cue-space-4)"
    >
      <DetailHeader
        title={
          <span id={heading}>
            <ThreadTitle group={group} rows={rows} onScreen={onScreen} />
          </span>
        }
        meta={
          <Dotted
            parts={[
              namesAnyone(oldestFirst) && !namedByPeople(group) ? <People key="people" messages={oldestFirst} /> : null,
              <Where key="where" message={newest} rows={rows} />,
            ]}
          />
        }
        status={rows.context.settling === true ? <LoadingLine /> : <StatusWord message={only?.latest ?? lead} />}
        actions={<StoryActions message={only?.latest ?? newest} accounts={rows.accounts} />}
      />
      <div className="-mx-(--cue-space-4) flex flex-col gap-(--cue-space-3)">
        {shown.map((exchange) => (
          <ExchangeMessages
            key={exchange.key}
            exchange={exchange}
            heading={lines}
            highlighted={only === null && lines && exchange.messages.includes(lead)}
            rows={rows}
            onOpen={onOpen}
          />
        ))}
      </div>
    </article>
  );
}
