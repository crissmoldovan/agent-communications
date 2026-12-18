/**
 * The parts Search, People and Settings → Search on this Mac share (0.35.0, design 2026-10-26-local-search §8): the
 * Messages tabs, where Search's status is read and the indexer is run when a screen opens (S10), the line that says
 * nothing leaves this Mac, a message's story joined as the Messages screen joins it (S4), and a found message's card.
 */
import { Button, Link } from '@cueplusplus/ui';
import { Hash, Lock, Mail } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { ListItem, RowLines, StatusMark } from '../../components/ListItems.tsx';
import { OutsideText, SenderWords } from '../../components/OutsideText.tsx';
import type { Screen } from '../../copy.ts';
import { type Loadable, useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { keptReading, keptWhenSlow, loadedAs, readKept } from '../../hooks/use-call.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import { type Bridge, type Call, errorMessage, type Product } from '../../ipc.ts';
import { type AccountsInfo, keptAccounts, NO_ACCOUNTS, readAccounts } from '../../messages/accounts.ts';
import { type JoinedMessage, join, takeContext } from '../../messages/join.ts';
import { firstLine } from '../../messages/list.ts';
import {
  type Millis,
  readActivityItems,
  readMessagesPage,
  type TakesRead,
  type TakingRead,
} from '../../messages/read.ts';
import { keptTakes, readTakes, readTakingSettings } from '../../messages/takes.ts';
import { activityRead, MESSAGES_LIMIT_MAX, messagesRead, SEARCH_PEOPLE, SEARCH_STATUS } from '../../screen-reads.ts';
import {
  envelopedText,
  foundBy,
  handleParts,
  type JoinedStories,
  joinStories,
  type PersonView,
  readIndexRun,
  readPeople,
  readSearchStatus,
  type SearchHitView,
  type SearchStatusView,
  type ToJoin,
} from '../../search.ts';
import { Meaning, StatusWord } from '../MessageParts.tsx';
import { MESSAGES_COPY, type MessagesReads } from '../Messages.tsx';
import { MESSAGES_TABS_COPY, PEOPLE_COPY, SEARCH_COPY } from './copy.ts';

export const DAY_MS = 24 * 60 * 60 * 1000;

/** How long the indexer a screen runs as it opens may make vectors for, in seconds (S10). */
export const OPEN_INDEX_BUDGET = 10;

/** Messages' two parts (board `Search`): all messages, and asking about past ones. Each is a screen of its own. */
export function MessagesTabs({
  current,
  onScreen,
}: {
  current: 'messages' | 'search';
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const tab = (target: 'messages' | 'search', label: string) => (
    <Button
      size="sm"
      variant={current === target ? 'secondary' : 'ghost'}
      aria-current={current === target ? 'page' : undefined}
      disabled={onScreen === undefined}
      onClick={() => (current === target ? undefined : onScreen?.(target))}
    >
      {label}
    </Button>
  );
  return (
    <nav aria-label={MESSAGES_TABS_COPY.label} className="flex flex-wrap items-center gap-(--cue-space-1)">
      {tab('messages', MESSAGES_TABS_COPY.all)}
      {tab('search', MESSAGES_TABS_COPY.ask)}
    </nav>
  );
}

/** Whether the installed core has Search (0.35.0). */
export function useSearchSupported(): { supported: boolean; installed: string | null } {
  const { installation } = useAppData();
  const installed = installation.state === 'ready' ? installation.value.version : null;
  return { supported: supports(installed, 'search'), installed };
}

/** Whether the event service is here and keeps the messages it saw (0.32.0): then a found event's story is read too. */
export function useEventsJoin(): boolean {
  const { installation, eventsVersion } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  return (
    present &&
    eventsVersion !== 'absent' &&
    eventsVersion.state === 'ready' &&
    supports(eventsVersion.value, 'messages')
  );
}

const LOADING = { state: 'loading' } as const;

const statusOf = (read: Loadable<unknown>): Loadable<SearchStatusView> =>
  loadedAs(read, readSearchStatus, SEARCH_COPY.unreadable);

const peopleOf = (read: Loadable<unknown>): Loadable<PersonView[]> =>
  loadedAs(read, readPeople, SEARCH_COPY.unreadable);

/**
 * One of Search's fixed reads, as a screen holds it (the owner, 2026-11-16: People took "a very long time to load"):
 * what it said last in this run of the app at once, read again behind it — joining a read already out for the call (a
 * preload, another screen's) as the screen opens, anew on `reload` — and a reading that only ran out of time stays.
 * Nothing runs while not `enabled`. `answered`: a read made since the screen opened has answered.
 */
function useSearchRead<T>(
  call: Call,
  as: (read: Loadable<unknown>) => Loadable<T>,
  enabled: boolean,
): { value: Loadable<T>; answered: boolean; reload: () => Promise<void> } {
  const bridge = useBridge();
  const [value, setValue] = useState<Loadable<T>>(() => {
    const kept = enabled ? keptReading<unknown>(bridge, call) : null;
    return kept === null ? LOADING : as(kept.result);
  });
  const [answered, setAnswered] = useState(false);
  const asked = useRef(0);
  const read = useCallback(
    async (join: boolean) => {
      if (!enabled) return;
      const ask = ++asked.current;
      const next = as(await readKept<unknown>(bridge, call, { join }));
      setAnswered(true);
      if (ask === asked.current) setValue((previous) => keptWhenSlow(previous, next));
    },
    [bridge, call, as, enabled],
  );
  const reload = useCallback(() => read(false), [read]);
  useEffect(() => {
    if (enabled) {
      const kept = keptReading<unknown>(bridge, call);
      if (kept !== null) setValue((previous) => (previous.state === 'loading' ? as(kept.result) : previous));
    }
    void read(true);
  }, [bridge, call, as, enabled, read]);
  return { value, answered, reload };
}

/** `search status`, read when the screen opens, again on `reload` and when the window has the focus again. */
export function useSearchStatus(enabled: boolean): {
  status: Loadable<SearchStatusView>;
  reload: () => Promise<void>;
} {
  const { value, reload } = useSearchRead(SEARCH_STATUS, statusOf, enabled);
  useReloadOnReturn(reload);
  return { status: value, reload };
}

/**
 * Runs the indexer once as the screen opens (S10: when Search, People or Settings → Search opens), for a short budget,
 * and then `after`: what agents read since the last run is kept, and what is past its days goes. A run that finds
 * Search never on, or another run going, changes nothing.
 */
export function useIndexOnOpen(enabled: boolean, after?: () => void): void {
  const bridge = useBridge();
  const latest = useRef(after);
  latest.current = after;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    bridge
      .cli({ kind: 'searchIndex', budget: OPEN_INDEX_BUDGET })
      .then((result) => {
        const run = result.status === 'ok' ? readIndexRun(result.data) : null;
        if (live && run?.ran && !run.busy && run.taken + run.pruned + run.embedded > 0) latest.current?.();
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [bridge, enabled]);
}

/**
 * The people Search keeps, read when the screen opens and again on `reload`; none until a read answers, or what was read
 * when the screen was open last. `answered`: the read made as the screen opened has answered (People runs its indexer
 * after it, so the list is not held back).
 */
export function usePeople(enabled = true): {
  people: PersonView[];
  loaded: Loadable<PersonView[]>;
  answered: boolean;
  reload: () => Promise<void>;
} {
  const { value: loaded, answered, reload } = useSearchRead(SEARCH_PEOPLE, peopleOf, enabled);
  return { people: loaded.state === 'ready' ? loaded.value : [], loaded, answered, reload };
}

/**
 * The accounts the app reads (`accounts`), for the story's link into Gmail or Slack and the accounts' names — and, once
 * core takes messages (`TAKING_VERSION`), Resend's too, as Messages reads them, so a take of a received email is named.
 */
export function useAccountsInfo(): AccountsInfo {
  const bridge = useBridge();
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present.join(',') : '';
  const resend = supports(installation.state === 'ready' ? installation.value.version : null, 'taking');
  // What was read when a screen was open last, at once, while the accounts are read again.
  const [accounts, setAccounts] = useState<AccountsInfo>(
    () => keptAccounts(bridge, present === '' ? [] : (present.split(',') as Product[]), { resend }) ?? NO_ACCOUNTS,
  );
  useEffect(() => {
    let live = true;
    const products = present === '' ? [] : (present.split(',') as Product[]);
    void readAccounts(bridge, products, { resend, join: true }).then((read) => {
      if (live) setAccounts(read);
    });
    return () => {
      live = false;
    };
  }, [bridge, present, resend]);
  return accounts;
}

/** Who has each message, as Messages reads it (0.35.0): core's takes and each account's taking settings. */
export interface StoryTakes {
  readonly takes: Loadable<TakesRead> | 'off';
  readonly taking: Loadable<TakingRead> | 'off';
  /** When they were read: the moment "nobody took it" is judged at. */
  readonly readAt: Millis;
}

/**
 * Core's takes and taking settings for a story opened from Search or People (taking design §9), read as Messages
 * reads them — once `enabled` (a story is open), again on `reload` (after Take back, Give to… or I'll handle it) — and
 * only from a core that takes messages (`TAKING_VERSION`); `off` before it, when nothing of taking is read.
 */
export function useStoryTakes(enabled: boolean): StoryTakes & { reload: () => Promise<void> } {
  const bridge = useBridge();
  const { installation } = useAppData();
  const on = supports(installation.state === 'ready' ? installation.value.version : null, 'taking');
  // What Messages or a story read last, at once, while they are read again.
  const [read, setRead] = useState<StoryTakes>(() => {
    if (!on) return { takes: 'off', taking: 'off', readAt: Date.now() };
    const kept = keptTakes(bridge);
    return {
      takes: kept.takes?.result ?? LOADING,
      taking: kept.taking?.result ?? LOADING,
      readAt: kept.takes?.at ?? Date.now(),
    };
  });
  const asked = useRef(0);
  const load = useCallback(
    async (join: boolean) => {
      const ask = ++asked.current;
      if (!on) {
        setRead({ takes: 'off', taking: 'off', readAt: Date.now() });
        return;
      }
      if (!enabled) return;
      const [takes, taking] = await Promise.all([readTakes(bridge, { join }), readTakingSettings(bridge, { join })]);
      if (ask === asked.current) setRead({ takes, taking, readAt: Date.now() });
    },
    [bridge, on, enabled],
  );
  // After Take back, Give to… or I'll handle it: read anew.
  const reload = useCallback(() => load(false), [load]);
  useEffect(() => {
    void load(true);
  }, [load]);
  return { ...read, reload };
}

/** A Slack user no one named: their handle's ids stay off the screen (W1). */
export const SOMEONE_ON_SLACK = 'Someone on Slack';

/**
 * Who a person is, in the words there are: the name the person gave them (their own words, as text); else the latest
 * name a sender gave; else their first handle — a Slack user by the name they wrote under, or in words, never by the ids
 * in their handle (screens rework design W1). A sender's words stand on their own (`SenderWords`, screen text T5), or,
 * `inLine` — in a line of the app's own words, such as a button's "Only from" — boxed From outside.
 */
export function PersonName({ person, inLine = false }: { person: PersonView; inLine?: boolean }) {
  if (person.label !== null) return <span data-slot="person-label">{person.label}</span>;
  const first = person.handles[0];
  if (person.name === null && first !== undefined && first.handle.startsWith('slack:')) {
    const named = first.name === null ? '' : envelopedText(first.name).trim();
    if (named === '') return <span>{SOMEONE_ON_SLACK}</span>;
    return inLine ? <OutsideText text={named} /> : <SenderWords text={named} />;
  }
  const sender = person.name ?? (first === undefined ? null : handleParts(first.handle).shown);
  if (sender === null) return <span>{PEOPLE_COPY.someone}</span>;
  return inLine ? <OutsideText text={sender} /> : <SenderWords text={sender} />;
}

/** Where the join reads activity from: as far back as Search keeps, Activity's days. */
export function joinSince(days: number, now: number = Date.now()): Millis {
  return now - Math.max(1, days) * DAY_MS;
}

/**
 * The stories of `messages`, joined as the Messages screen joins them (S4), read again whenever the messages change;
 * null while they are read.
 */
export function useStories(
  messages: readonly ToJoin[] | null,
  options: { days: number; aliases: ReadonlyMap<string, string> },
): JoinedStories | null {
  const bridge = useBridge();
  const withEvents = useEventsJoin();
  const [stories, setStories] = useState<JoinedStories | null>(null);
  const key = messages === null ? null : JSON.stringify(messages);
  const { days, aliases } = options;
  useEffect(() => {
    if (key === null) return;
    const wanted = JSON.parse(key) as ToJoin[];
    let live = true;
    setStories(null);
    joinStories(bridge, wanted, { since: joinSince(days), withEvents, aliases })
      .then((joined) => {
        if (live) setStories(joined);
      })
      .catch((error: unknown) => {
        if (live) setStories({ bySource: new Map(), activity: new Map(), events: [], problem: errorMessage(error) });
      });
    return () => {
      live = false;
    };
  }, [bridge, key, days, withEvents, aliases]);
  return stories;
}

/** The most events one `messages list` reads (`allowlist.rs`, `MESSAGES_LIMIT_MAX`). */
export { MESSAGES_LIMIT_MAX } from '../../screen-reads.ts';

/** A message waiting for you: its id, as Search keeps it, and the account it came in to. */
export interface WaitingMessage {
  readonly sourceId: string;
  readonly accountId: string | null;
}

/**
 * The two reads the messages waiting for you since `since` are decided from: the event service's messages (`messages
 * list`, one page of the most it gives) and what agents did (`activity items`). Window reads, kept by the day they start.
 */
function waitingReads(since: Millis): [Call, Call] {
  return [messagesRead(since, MESSAGES_LIMIT_MAX), activityRead(since)];
}

/** The messages waiting for you in what the two reads said, joined as Messages joins them. */
function waitingOf(listed: Loadable<unknown>, done: Loadable<unknown>): Loadable<readonly WaitingMessage[]> {
  // None, when the event service isn't running, as Messages reads it (0.37 test round 3, spec §5.3).
  const page = loadedAs(listed, readMessagesPage, MESSAGES_COPY.unreadable, { messages: [], next: null });
  if (page.state !== 'ready') return page;
  const activity = loadedAs(done, readActivityItems, MESSAGES_COPY.activityUnreadable);
  if (activity.state !== 'ready') return activity;
  return {
    state: 'ready',
    value: join(page.value.messages, activity.value).flatMap((message) =>
      message.status.kind === 'waiting' && message.sourceId !== null
        ? [{ sourceId: message.sourceId, accountId: message.accountId }]
        : [],
    ),
  };
}

/**
 * The messages waiting for you since `since`, as a person's page decides it of each of theirs. Two reads, whoever is
 * listed, through the readings the screens keep: with `join`, reads already out for them are joined.
 */
async function readWaiting(bridge: Bridge, since: Millis, join: boolean): Promise<Loadable<readonly WaitingMessage[]>> {
  const [listed, done] = waitingReads(since);
  const [page, activity] = await Promise.all([
    readKept<unknown>(bridge, listed, { join }),
    readKept<unknown>(bridge, done, { join }),
  ]);
  return waitingOf(page, activity);
}

/** What the kept readings say waits for you since `since`; null unless both reads are kept. */
function keptWaiting(bridge: Bridge, since: Millis): Loadable<readonly WaitingMessage[]> | null {
  const [listed, done] = waitingReads(since);
  const page = keptReading<unknown>(bridge, listed);
  const activity = keptReading<unknown>(bridge, done);
  return page === null || activity === null ? null : waitingOf(page.result, activity.result);
}

const NONE_WAITING: Loadable<readonly WaitingMessage[]> = { state: 'ready', value: [] };

/**
 * The messages waiting for you over Search's days (People's Waiting for you, board `People`), read once for everyone
 * listed — when `enabled`, again when the window has the focus again — and never once a person. Only the event service
 * puts a message in front of you, so with none, or one from before it kept messages, none waits; until it is known
 * whether there is one, nothing is said.
 */
export function useWaiting(enabled: boolean, days: number): Loadable<readonly WaitingMessage[]> {
  const bridge = useBridge();
  const { installation, eventsVersion } = useAppData();
  const withEvents = useEventsJoin();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  const known =
    installation.state === 'ready' && (!present || eventsVersion === 'absent' || eventsVersion.state !== 'loading');
  const asking = enabled && known && withEvents;
  // What was read when the screen was open last, at once, while it is read again (joining a preload's read).
  const [read, setRead] = useState<Loadable<readonly WaitingMessage[]>>(
    () => (asking ? keptWaiting(bridge, joinSince(days)) : null) ?? LOADING,
  );
  const asked = useRef(0);
  const load = useCallback(
    async (join: boolean) => {
      if (!asking) return;
      const ask = ++asked.current;
      const next = await readWaiting(bridge, joinSince(days), join);
      if (ask === asked.current) setRead((previous) => keptWhenSlow(previous, next));
    },
    [bridge, asking, days],
  );
  const reload = useCallback(() => load(false), [load]);
  useEffect(() => {
    const kept = asking ? keptWaiting(bridge, joinSince(days)) : null;
    if (kept !== null) setRead((previous) => (previous.state === 'loading' ? kept : previous));
    void load(true);
  }, [bridge, asking, days, load]);
  useReloadOnReturn(reload);
  if (!known) return { state: 'loading' };
  return withEvents ? read : NONE_WAITING;
}

/**
 * What `MessageStory` reads beside the message: the join's own activity and events, the accounts, and who has each
 * message — the takes and taking settings `useStoryTakes` read, so the story's Who has it is there from Search too.
 */
export function storyReads(
  stories: JoinedStories,
  days: number,
  accounts: AccountsInfo,
  takes: StoryTakes = { takes: 'off', taking: 'off', readAt: Date.now() },
): MessagesReads {
  return {
    since: joinSince(days),
    readAt: takes.readAt,
    events: { state: 'ready', value: { messages: stories.events, before: null, more: false } },
    activity: { state: 'ready', value: stories.activity },
    accounts,
    takes: takes.takes,
    taking: takes.taking,
    // Not which workflows ran on it (0.36.0): Messages reads the runs.
    runs: 'off',
  };
}

/**
 * The found message `sourceId` as its story tells it: joined again with the takes once they are read, as Messages
 * joins it, so it says who has it; the stories' own join until then, and wherever the takes could not be read.
 *
 * A take is found by `<channel>:<accountId>:<id>`, and a message only agents read has its account from its activity
 * lines — which a Slack read does not name. The found message says which account it came in to (`account`, from core's
 * index), so lines that name none are joined with it: otherwise its story would say nobody has it.
 */
export function storyOf(
  stories: JoinedStories,
  sourceId: string,
  reads: MessagesReads,
  account?: { readonly id: string; readonly alias: string } | undefined,
): JoinedMessage | undefined {
  const listed = stories.bySource.get(sourceId);
  const { takes, taking } = reads;
  if (takes === 'off' || takes.state !== 'ready') return listed;
  const lines = stories.activity.get(sourceId);
  const activity =
    account === undefined || lines === undefined || lines.some((line) => line.account !== null)
      ? stories.activity
      : new Map([...stories.activity, [sourceId, lines.map((line) => ({ ...line, account }))]]);
  // As Messages' `joinOptionsOf` joins: settings that could not be read judge no message "nobody took it".
  const settings = taking !== 'off' && taking.state === 'ready' ? taking.value.accounts : [];
  const taken = join(stories.events, activity, {
    aliases: reads.accounts.aliases,
    takes: takeContext(takes.value.takes, settings, reads.readAt),
  }).find((message) => message.sourceId === sourceId);
  return taken ?? listed;
}

/** Searched on this Mac: nothing leaves it (§7) — said where a search ran on the checked local model, or by words. */
export function LocalLine({ why = SEARCH_COPY.localWhy }: { why?: string }) {
  return (
    <p
      className="flex items-start gap-(--cue-space-2) rounded-control bg-(--cue-ok-soft) px-(--cue-space-3) py-(--cue-space-2) text-fg"
      data-slot="search-local"
    >
      <Lock aria-hidden="true" className="mt-(--cue-space-1) size-(--cue-icon-sm) shrink-0 text-ok" />
      <span>
        <span className="font-medium">{SEARCH_COPY.local}</span> <span className="text-fg-muted">{why}</span>
      </span>
    </p>
  );
}

/**
 * That Search is off, as a status, with the way to Settings → Search on this Mac; what that means for what was kept is
 * the page's help (screen text T3).
 */
export function SearchOff({ onSettings }: { onSettings?: (() => void) | undefined }) {
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-(--cue-space-2)" data-slot="search-off">
      <span className="font-medium text-fg">{SEARCH_COPY.off}</span>
      {onSettings === undefined ? null : (
        <Link
          href="#search-settings"
          onClick={(event) => {
            event.preventDefault();
            onSettings();
          }}
        >
          {SEARCH_COPY.settings} ›
        </Link>
      )}
    </p>
  );
}

const FULL = { dateStyle: 'medium', timeStyle: 'short' } as const;

/** When a message was sent: the time today, the day before; the whole moment on hover. */
export function SentAt({ at }: { at: Millis }) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString(undefined, FULL)}>
      {today
        ? date.toLocaleTimeString(undefined, { timeStyle: 'short' })
        : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
    </time>
  );
}

/** Gmail's or Slack's mark, beside where a message came in. */
export function ChannelMark({ channel }: { channel: 'gmail' | 'slack' }) {
  const Icon = channel === 'gmail' ? Mail : Hash;
  return <Icon aria-hidden="true" className="size-(--cue-icon-sm) shrink-0 text-fg-subtle" />;
}

/** Where a message came in, in words: `Gmail · acme/gmail`. */
export function whereLine(channel: 'gmail' | 'slack', alias: string): string {
  return `${channel === 'gmail' ? 'Gmail' : 'Slack'} · ${alias}`;
}

/**
 * One message Search found (board `Search`), as a row of its list in the list's shape (`RowLines`), the whole row opening
 * its story beside it: what was said, and when; who and where, with its state from the join — each the sender's words
 * standing on their own (`SenderWords`, screen text T5) — then the words around what was asked, when they say more.
 * Under the row, outside its button: a preview only, or a hit found by meaning alone, each a quiet word whose hover says
 * why (T2); and Slack's mismatch and unrenderable, as the Slack server says them (§7).
 */
export function HitCard({
  hit,
  joined,
  current = false,
  onOpen,
}: {
  hit: SearchHitView;
  /** Its story, once the join has read it; null when nothing recorded it, undefined while it is read. */
  joined: JoinedMessage | null | undefined;
  /** Its story is the one open beside the list. */
  current?: boolean;
  onOpen?: (() => void) | undefined;
}) {
  const byMeaning = foundBy(hit.rank) === 'meaning';
  const line = firstLine(hit.line);
  const excerpt = hit.excerpt === '' || firstLine(hit.excerpt) === line ? null : hit.excerpt;
  const warnings: string[] = [
    ...(hit.flags.includes('mismatch') ? [SEARCH_COPY.mismatch] : []),
    ...(hit.flags.includes('unrenderable') ? [SEARCH_COPY.unrenderable] : []),
  ];
  const marks = hit.partial || byMeaning;
  return (
    <ListItem
      current={current}
      onOpen={onOpen ?? (() => undefined)}
      disabled={onOpen === undefined}
      item={{ 'data-hit': hit.sourceId, 'data-channel': hit.channel }}
      data-slot="hit-open"
      below={
        !marks && warnings.length === 0 ? undefined : (
          <span className="flex min-w-0 flex-col gap-(--cue-space-1) px-(--cue-space-2)">
            {marks ? (
              <span className="flex flex-wrap items-center gap-x-(--cue-space-3)">
                {hit.partial ? (
                  <Meaning meaning={SEARCH_COPY.partial} slot="hit-partial">
                    <StatusMark tone="neutral">{SEARCH_COPY.partialChip}</StatusMark>
                  </Meaning>
                ) : null}
                {byMeaning ? (
                  <Meaning meaning={SEARCH_COPY.byMeaning} slot="hit-by-meaning">
                    <StatusMark tone="info">{SEARCH_COPY.byMeaningChip}</StatusMark>
                  </Meaning>
                ) : null}
              </span>
            ) : null}
            {warnings.map((warning) => (
              <span key={warning} className="text-(length:--cue-text-label) text-warn">
                {warning}
              </span>
            ))}
          </span>
        )
      }
    >
      <RowLines
        title={
          <span data-slot="hit-line">
            <SenderWords text={line} />
          </span>
        }
        when={<SentAt at={hit.at} />}
        meta={
          <>
            {hit.from === null ? null : (
              <>
                <span data-slot="hit-from">
                  <SenderWords text={firstLine(hit.from)} />
                </span>
                {' · '}
              </>
            )}
            {whereLine(hit.channel, hit.account.alias)}
            {hit.direction === 'out' ? ` · ${SEARCH_COPY.sent}` : ''}
          </>
        }
        status={joined === null || joined === undefined ? null : <StatusWord message={joined} />}
      />
      {excerpt === null ? null : (
        <span
          data-slot="hit-excerpt"
          className="line-clamp-2 text-(length:--cue-text-label) text-fg-muted leading-normal"
        >
          <SenderWords text={excerpt} />
        </span>
      )}
    </ListItem>
  );
}
