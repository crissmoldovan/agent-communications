import { Button, Timeline } from '@cueplusplus/ui';
import { ChevronLeft, ChevronRight, ExternalLink, History } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { isWork, waitsForYou } from '../active-work.ts';
import { useBridge } from '../bridge-context.tsx';
import { DetailHeader, StatusMark } from '../components/ListItems.tsx';
import { LoadingLine } from '../components/Loading.tsx';
import { SenderWords } from '../components/OutsideText.tsx';
import { DetailSkeleton, RowsSkeleton } from '../components/PageStates.tsx';
import { RowMenu, type RowMenuItem, SEPARATOR } from '../components/RowMenu.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import type { Screen } from '../copy.ts';
import { isRunId } from '../grammar.ts';
import { errorMessage } from '../ipc.ts';
import { type JoinedMessage, join } from '../messages/join.ts';
import { firstLine } from '../messages/list.ts';
import {
  type ActivityItems,
  type MessageEvent,
  type MessageRun,
  type Millis,
  readMessageShow,
  slackParts,
} from '../messages/read.ts';
import { channelWords, type EntryTone, type StoryContext, timeline, whereWords, windowsOf } from '../messages/story.ts';
import { askFor, openRunVia } from '../navigation.tsx';
import { queueLink } from '../queue.ts';
import { RUN_STATE_WORDS, runTone } from '../workflows/runs.ts';
import { readRunShow } from '../workflows/types.ts';
import { PlainSection, Problem, Said, Sender, StatusWord } from './MessageParts.tsx';
import { type AccountsInfo, joinOptionsOf, type MessagesReads, settlingOf } from './Messages.tsx';
import { StoryText, useMessageText } from './MessageText.tsx';
import { PageFrame } from './Screen.tsx';
import { STORY_WORDS } from './story-help.ts';
import { WhoHasIt } from './TakeActions.tsx';

/** The story's words (spec 2026-10-26-owner-feedback-0320 §3.6, prototype "MessageTimeline"). */
export const STORY_COPY = {
  back: 'Messages',
  message: 'The message',
  happened: 'What happened',
  windows: 'Agent sessions that touched it',
  noWindows: 'No agent session touched it through Agent Comms.',
  seeInActivity: 'See in Activity',
  honest: STORY_WORDS.honest,
  gone: 'Details no longer kept',
  goneWhy: STORY_WORDS.goneWhy,
  helpTitle: STORY_WORDS.helpTitle,
  notKept: 'The event service no longer keeps this message.',
  runs: 'Workflows that ran on it',
  run: (ruleId: string, version: number) => `${ruleId}, version ${version}`,
  openRun: 'Open its run',
  more: 'More for this message',
  copyId: 'Copy the message’s id',
  openInWork: 'Open in Active work',
} as const;

/** How many of a message's runs the story reads in full: each starts the events CLI. */
const RUNS_SHOWN = 4;

/**
 * The message's workflow runs (0.36.0), each read in full with `runs show`, so the story says each step they took; the
 * listed run alone where a read fails. Read once for the runs the list named.
 */
function useRunsShown(message: JoinedMessage, reads: MessagesReads): { message: JoinedMessage; runs: MessageRun[] } {
  const bridge = useBridge();
  const eventId = message.event?.eventId ?? null;
  const listed = useMemo(
    () =>
      eventId === null || reads.runs === 'off' || reads.runs.state !== 'ready'
        ? []
        : [...(reads.runs.value.get(eventId) ?? [])],
    [eventId, reads.runs],
  );
  const [shown, setShown] = useState<MessageRun[] | null>(null);
  useEffect(() => {
    if (listed.length === 0) return;
    let current = true;
    void Promise.all(
      listed.slice(0, RUNS_SHOWN).map(async (run): Promise<MessageRun> => {
        if (!isRunId(run.runId)) return run;
        try {
          const result = await bridge.cli({ kind: 'eventsRunShow', runId: run.runId });
          return result.status === 'ok' ? readRunShow(result.data) : run;
        } catch {
          return run;
        }
      }),
    ).then((runs) => {
      if (current) setShown([...runs, ...listed.slice(RUNS_SHOWN)]);
    });
    return () => {
      current = false;
    };
  }, [bridge, listed]);
  return useMemo(() => {
    const event = message.event;
    if (shown === null || event === null || reads.activity.state !== 'ready') return { message, runs: listed };
    const options = joinOptionsOf(reads);
    const runs = new Map(options.runs ?? []);
    runs.set(event.eventId, shown);
    const joined = join([event], reads.activity.value, { ...options, runs }).find((each) => each.key === message.key);
    return { message: joined ?? message, runs: shown };
  }, [shown, listed, message, reads]);
}

/** The channels whose messages a session takes (0.35.0): Gmail, Slack and Resend. */
const TAKING_CHANNELS: ReadonlySet<string> = new Set(['gmail', 'slack', 'resend']);

/** The exit the event service answers for an event it does not have. */
const NO_SUCH_EVENT = 66;

const FULL = { dateStyle: 'medium', timeStyle: 'short' } as const;

/** A step's moment, to the second: the time today, the day and the time before. */
function stepTime(at: Millis): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { timeStyle: 'medium' });
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/** A marker's tone, in the status vocabulary the timeline takes. */
const MARKER: Readonly<Record<EntryTone, 'idle' | 'busy' | 'warn' | 'ok'>> = {
  idle: 'idle',
  accent: 'busy',
  warn: 'warn',
  ok: 'ok',
};

/**
 * Where a message opens, by its channel, its account's id and its id there: Gmail at the message, in its account; Slack
 * at its thread, in its workspace. Only in the shapes the app opens a queue item's link in (`queue.ts`, `queueLink`),
 * which Rust checks again before anything opens. A test case kept from a real message opens by it too (hand-over design
 * 2026-11-22 §7).
 */
export function sourceLink(
  channel: 'gmail' | 'slack',
  accountId: string,
  sourceId: string,
  accounts: AccountsInfo,
): { label: string; url: string } | null {
  let url: string | null = null;
  if (channel === 'gmail') {
    const address = accounts.gmailAddresses.get(accountId);
    if (address !== undefined)
      url = `https://mail.google.com/mail/?authuser=${encodeURIComponent(address)}#all/${sourceId}`;
  } else {
    const team = accounts.slackTeams.get(accountId);
    const parts = slackParts(sourceId);
    if (team !== undefined && parts !== null)
      url = `https://app.slack.com/client/${team}/${parts.channelId}/thread/${parts.channelId}-${parts.ts}`;
  }
  if (url === null || !queueLink(url)) return null;
  return { label: `Open in ${channelWords(channel)}`, url };
}

/** Where the message opens (`sourceLink`), for a message of Gmail or Slack whose account and id are known. */
export function messageLink(message: JoinedMessage, accounts: AccountsInfo): { label: string; url: string } | null {
  if (message.sourceId === null || message.accountId === null) return null;
  if (message.channel !== 'gmail' && message.channel !== 'slack') return null;
  return sourceLink(message.channel, message.accountId, message.sourceId, accounts);
}

/**
 * A message's actions on its header's row (L3): Open in Gmail or Slack where the app can open it, then ⋯ with what is
 * not shown on the page, its id among it (W1: the id is behind Copy id, never on screen).
 */
export function StoryActions({
  message,
  accounts,
  toWork,
}: {
  message: JoinedMessage;
  accounts: AccountsInfo;
  /** Opens its work in Active work: first in ⋯, as the story's quiet line has it too. */
  toWork?: (() => void) | undefined;
}) {
  const bridge = useBridge();
  const [problem, setProblem] = useState<string | null>(null);
  const link = messageLink(message, accounts);
  const id = message.event?.eventId ?? null;
  const more: (RowMenuItem | typeof SEPARATOR)[] = [];
  if (toWork !== undefined) more.push({ label: STORY_COPY.openInWork, onSelect: toWork }, SEPARATOR);
  if (id !== null) {
    more.push({ label: STORY_COPY.copyId, onSelect: () => void bridge.copyText(id).catch(() => undefined) });
  }
  return (
    <>
      {problem === null ? null : (
        <span className="max-w-60 truncate text-(length:--cue-text-ui) text-danger" title={problem} role="alert">
          {problem}
        </span>
      )}
      {link === null ? null : (
        <Button
          size="sm"
          variant="secondary"
          icon={ExternalLink}
          onClick={() => {
            setProblem(null);
            bridge.openLink(link.url).catch((error: unknown) => setProblem(errorMessage(error)));
          }}
        >
          {link.label}
        </Button>
      )}
      {more.length === 0 ? null : <RowMenu always label={STORY_COPY.more} items={more} />}
    </>
  );
}

/**
 * When the person approved each reply, by the draft it sent, from the approvals they used: read only when a reply was
 * sent, and nothing when the read fails — the send then says it came after their approval.
 */
function useApprovedAt(message: JoinedMessage): ReadonlyMap<string, Millis> {
  const bridge = useBridge();
  const drafts = message.touches.flatMap((touch) =>
    touch.kind === 'sent' && touch.draftId !== null ? [touch.draftId] : [],
  );
  const wanted = drafts.join(',');
  const [approved, setApproved] = useState<ReadonlyMap<string, Millis>>(new Map());
  useEffect(() => {
    if (wanted === '') return;
    let current = true;
    bridge
      .cli({ kind: 'approvalsFinished', state: 'used' })
      .then((result) => {
        if (!current || result.status !== 'ok' || !Array.isArray(result.data)) return;
        const found = new Map<string, Millis>();
        const want = new Set(wanted.split(','));
        for (const approval of result.data as unknown[]) {
          if (typeof approval !== 'object' || approval === null) continue;
          const { draftId, approvedAt } = approval as { draftId?: unknown; approvedAt?: unknown };
          if (typeof draftId !== 'string' || !want.has(draftId) || typeof approvedAt !== 'string') continue;
          const at = Date.parse(approvedAt);
          if (!Number.isNaN(at)) found.set(draftId, at);
        }
        setApproved(found);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [bridge, wanted]);
  return approved;
}

type Shown =
  | { state: 'list' }
  | { state: 'shown'; message: JoinedMessage }
  | { state: 'gone' }
  | { state: 'failed'; problem: string };

/** What `message show` answered for an event: the event, that the service no longer keeps it, or what went wrong. */
type Fetched =
  | { state: 'waiting' }
  | { state: 'event'; event: MessageEvent | null }
  | { state: 'gone' }
  | { state: 'failed'; problem: string };

/** The activity the list read, or none yet: a story is joined with what is there, and again when the rest lands. */
const activityOf = (reads: MessagesReads): ActivityItems =>
  reads.activity.state === 'ready' ? reads.activity.value : new Map();

/**
 * `message show` for `eventId`, asked once as the story opens — not after the list's other reads (owner feedback
 * 2026-11-08: the story waited for core's activity before it asked).
 */
function useMessageShow(eventId: string | null): Fetched {
  const bridge = useBridge();
  const [fetched, setFetched] = useState<Fetched>({ state: 'waiting' });
  useEffect(() => {
    if (eventId === null) return;
    let current = true;
    bridge
      .cli({ kind: 'eventsMessageShow', eventId })
      .then((result) => {
        if (!current) return;
        if (result.status === 'failed') {
          setFetched(result.exit === NO_SUCH_EVENT ? { state: 'gone' } : { state: 'failed', problem: result.message });
          return;
        }
        setFetched({ state: 'event', event: result.status === 'ok' ? readMessageShow(result.data) : null });
      })
      .catch((error: unknown) => {
        if (current) setFetched({ state: 'failed', problem: errorMessage(error) });
      });
    return () => {
      current = false;
    };
  }, [bridge, eventId]);
  return fetched;
}

/**
 * The message with its event as `message show` gives it — every line of its queue item's history — joined again with
 * the activity the list read, as far as it has; the list's own while it reads, and when it cannot.
 */
function useShown(listed: JoinedMessage, reads: MessagesReads, read: boolean): Shown {
  const event = listed.event;
  const fetched = useMessageShow(!read && event?.openable ? event.eventId : null);
  return useMemo((): Shown => {
    if (fetched.state === 'waiting') return { state: 'list' };
    if (fetched.state !== 'event') return fetched;
    const joined =
      fetched.event === null
        ? undefined
        : join([fetched.event], activityOf(reads), joinOptionsOf(reads)).find((each) => each.key === listed.key);
    return joined === undefined ? { state: 'list' } : { state: 'shown', message: joined };
  }, [fetched, reads, listed.key]);
}

/** The way back from a message's story to the conversation it was opened from: its name, and what goes there. */
export interface StoryUp {
  readonly name: ReactNode;
  readonly onUp: () => void;
}

/**
 * Where a story stands: on a page of its own, under its title with the way back (`onBack`); or, with none, as the item
 * open beside a list (`ListDetail`, the owner, 2026-11-13: a message "took me out of this shell into a single page"),
 * under the screen's title, its header the next level down (`DetailHeader`), with a small way back to the conversation
 * it was opened from (`up`). Its way back to the list is the list's, when only one shows.
 */
function StoryFrame({
  title,
  meta,
  status,
  actions,
  aside,
  onBack,
  up,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  /** At the quiet line's far end: Open in Active work. */
  aside?: ReactNode;
  onBack?: (() => void) | undefined;
  up?: StoryUp | undefined;
  children: ReactNode;
}) {
  const heading = useId();
  if (onBack !== undefined) {
    return (
      <PageFrame
        width="reading"
        eyebrow={
          <Button variant="ghost" size="sm" icon={ChevronLeft} onClick={onBack} className="self-start">
            {STORY_COPY.back}
          </Button>
        }
        title={title}
        actions={
          <span className="flex items-center gap-(--cue-space-2)">
            {status}
            {actions}
          </span>
        }
      >
        {meta == null && aside == null ? null : (
          <p className="m-0 flex flex-wrap items-center gap-x-(--cue-space-3) text-(length:--cue-text-label) text-fg-muted">
            {meta}
            {aside == null ? null : <span className="ml-auto">{aside}</span>}
          </p>
        )}
        {children}
      </PageFrame>
    );
  }
  return (
    <article
      aria-labelledby={heading}
      data-slot="message-story"
      className="flex w-full min-w-0 max-w-(--cue-measure-narrow) flex-col gap-(--cue-space-5)"
    >
      <DetailHeader
        title={<span id={heading}>{title}</span>}
        meta={meta}
        status={status}
        actions={actions}
        aside={aside}
        up={
          up === undefined ? undefined : (
            <button
              type="button"
              data-slot="story-up"
              onClick={up.onUp}
              className="flex min-w-0 max-w-full cursor-pointer items-center gap-(--cue-space-1) self-start rounded-control border-0 bg-transparent p-0 text-(length:--cue-text-ui) text-fg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <ChevronLeft aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{up.name}</span>
            </button>
          )
        }
      />
      {children}
    </article>
  );
}

/**
 * One message's story (prototype "MessageTimeline"): who it is from, and its status chip; what happened, step by step;
 * the agent windows that touched it. That it is built only from what Agent Comms saw is its help's (screen text T3).
 */
export function MessageStory({
  listed,
  reads,
  context,
  onBack,
  onScreen,
  onChanged,
  read = false,
  up,
  more,
}: {
  listed: JoinedMessage;
  reads: MessagesReads;
  context: StoryContext;
  /** On a page of its own: the way back to the list. Beside the list (`ListDetail`), none. */
  onBack?: (() => void) | undefined;
  onScreen?: ((screen: Screen) => void) | undefined;
  /** Reads the list again, after Take back, Give to… or I'll handle it changed who has the message (0.35.0). */
  onChanged?: (() => Promise<void>) | undefined;
  /** The message is already `message show`'s: it is not asked for again. */
  read?: boolean;
  /** Beside the list, opened from a conversation: the small way back to it. */
  up?: StoryUp | undefined;
  /** What the screen it opens in offers for it, after its own actions: Search's way to everything its sender asked. */
  more?: ReactNode;
}) {
  const shown = useShown(listed, reads, read);
  const { message, runs } = useRunsShown(shown.state === 'shown' ? shown.message : listed, reads);
  const approvedAt = useApprovedAt(message);
  // What agents did, and who has it, may still be out (owner feedback 2026-11-08): what only they can say waits.
  const settling = settlingOf(reads);
  const activityOut = reads.activity.state === 'loading';
  const takesOut =
    (reads.takes !== 'off' && reads.takes.state === 'loading') ||
    (reads.taking !== 'off' && reads.taking.state === 'loading');
  const storyContext = useMemo(() => ({ ...context, approvedAt, settling }), [context, approvedAt, settling]);
  const entries = timeline(message, storyContext);
  const windows = windowsOf(message, storyContext);
  // Nothing kept who it is from: its text is read from its channel, for this screen, and kept nowhere (2026-11-11).
  const text = useMessageText(message, reads.accounts, reads.accountsLoading === true, true);
  // Its header names who sent it, the sender's words standing on their own (screen text T5); where and when under it.
  const name = message.sender?.name ?? (text.state === 'read' ? text.text.name : null);
  const title = name !== null ? <SenderWords text={firstLine(name)} /> : `A ${channelWords(message.channel)} message`;
  const when = new Date(message.at);
  // A kept sender with no address and no subject leaves nothing to say under the header.
  const said = message.sender === null || message.sender.address !== null || message.sender.subject !== null;
  // Its work in Active work, while it is going or once done (screens rework design §2): the item there, opened.
  const openWork =
    onScreen === undefined || !(isWork(message) || waitsForYou(message))
      ? undefined
      : () => {
          askFor({ screen: 'active-work', item: message.key });
          onScreen('active-work');
        };
  const toWork =
    openWork === undefined ? undefined : (
      <button
        type="button"
        data-slot="story-to-work"
        onClick={openWork}
        className="flex shrink-0 cursor-pointer items-center gap-(--cue-space-1) border-0 bg-transparent p-0 text-(length:--cue-text-ui) text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {STORY_COPY.openInWork}
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </button>
    );
  const toActivity =
    onScreen === undefined || activityOut || windows.length === 0 ? undefined : (
      <Button size="sm" variant="ghost" icon={History} onClick={() => onScreen('activity')}>
        {STORY_COPY.seeInActivity}
      </Button>
    );
  return (
    <StoryFrame
      onBack={onBack}
      up={up}
      title={title}
      meta={
        <>
          {whereWords(message)} · <time dateTime={when.toISOString()}>{when.toLocaleString(undefined, FULL)}</time>
        </>
      }
      // Its state once, as a dot and a word on the quiet line (L3).
      status={settling ? <LoadingLine /> : <StatusWord message={message} />}
      actions={<StoryActions message={message} accounts={reads.accounts} toWork={openWork} />}
      aside={toWork}
    >
      {shown.state === 'gone' ? (
        <p role="status" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
          {STORY_COPY.gone}
        </p>
      ) : null}
      {shown.state === 'failed' ? <Problem message={shown.problem} /> : null}
      {/* What it says, under who sent it, as plain lines: no box (L5). */}
      {said ? (
        <section
          aria-label={STORY_COPY.message}
          data-slot="story-message"
          className="flex flex-col gap-(--cue-space-2)"
        >
          {message.sender === null ? (
            <StoryText message={message} read={text} />
          ) : (
            <Sender sender={{ ...message.sender, name: null }} channel={message.channel} />
          )}
          {more == null ? null : <div className="-ml-(--cue-space-2) flex">{more}</div>}
        </section>
      ) : more == null ? null : (
        <div className="-ml-(--cue-space-2) flex">{more}</div>
      )}
      {/* Who has it (0.35.0): once core takes messages, with Take back, Give to… and I'll handle it. WhatsApp's
          messages are never taken (T11). */}
      {reads.takes === 'off' || !TAKING_CHANNELS.has(message.channel) ? null : (
        <WhoHasIt
          message={message}
          context={storyContext}
          loading={takesOut}
          onChanged={onChanged ?? (async () => undefined)}
        />
      )}
      {runs.length === 0 ? null : (
        <PlainSection title={STORY_COPY.runs}>
          <ul className="m-0 flex list-none flex-col gap-(--cue-space-2) p-0">
            {runs.map((run) => (
              <li
                key={run.runId}
                data-story-run={run.runId}
                className="flex flex-wrap items-center gap-(--cue-space-3)"
              >
                <span className="font-medium text-fg">
                  <UntrustedText text={STORY_COPY.run(run.ruleId, run.ruleVersion)} />
                </span>
                <StatusMark tone={runTone(run.state)}>{RUN_STATE_WORDS[run.state]}</StatusMark>
                {onScreen === undefined || !isRunId(run.runId) ? null : (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={ChevronRight}
                    className="ml-auto"
                    onClick={() =>
                      openRunVia((to) => {
                        askFor(to);
                        onScreen(to.screen);
                      }, run.runId)
                    }
                  >
                    {STORY_COPY.openRun}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </PlainSection>
      )}
      {/* What happened, as plain lines; See in Activity at its heading's end (board `Messages`). */}
      <PlainSection title={STORY_COPY.happened} actions={toActivity}>
        <Timeline.Root>
          {entries.map((entry, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the entries come in their order and never move.
            <Timeline.Item key={index}>
              {/* The marker's disc is the page's ground, which it sits on, so the rail runs behind it unbroken. */}
              <Timeline.Marker tone={MARKER[entry.tone]} className="bg-bg" />
              <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1) pb-(--cue-space-2)">
                <span className="flex flex-wrap items-baseline gap-x-(--cue-space-3)">
                  <span className="font-medium text-fg" data-slot="story-what">
                    <Said parts={entry.what} />
                  </span>
                  {entry.at === null ? null : (
                    <time
                      dateTime={new Date(entry.at).toISOString()}
                      className="ml-auto text-(length:--cue-text-ui) text-fg-subtle tabular-nums"
                    >
                      {stepTime(entry.at)}
                    </time>
                  )}
                </span>
                {entry.sub === null ? null : (
                  <span className="text-(length:--cue-text-ui) text-fg-muted">
                    <Said parts={entry.sub} />
                  </span>
                )}
              </div>
            </Timeline.Item>
          ))}
        </Timeline.Root>
        {/* What agents did is still out: their steps join the timeline when it lands. */}
        {activityOut ? <RowsSkeleton rows={1} /> : null}
      </PlainSection>
      {/* The sessions that touched it, plain lines; their way to Activity is What happened's. */}
      <PlainSection title={STORY_COPY.windows}>
        {activityOut ? (
          <RowsSkeleton rows={1} />
        ) : windows.length === 0 ? (
          <p className="m-0 text-fg-muted">{STORY_COPY.noWindows}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-(--cue-space-3) p-0">
            {windows.map((window) => (
              <li key={window.key} className="flex items-center gap-(--cue-space-3)" data-window={window.key}>
                <span
                  aria-hidden="true"
                  className="flex size-chip shrink-0 items-center justify-center rounded-control bg-accent-soft font-semibold text-(length:--cue-text-ui) text-accent"
                >
                  {window.initial}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="break-all font-medium text-fg">{window.folder ?? 'An agent session'}</span>
                  <span className="text-(length:--cue-text-ui) text-fg-muted">{window.line}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </PlainSection>
    </StoryFrame>
  );
}

type ByEvent =
  | { state: 'loading' }
  | { state: 'ready'; message: JoinedMessage }
  | { state: 'gone' }
  | { state: 'failed'; problem: string };

/**
 * One message's story by its event id alone (`navigation.tsx`, a destination another screen asked for), when the list's
 * page does not hold it: read with `message show` once, and joined with the activity the list read, as far as it has. An
 * event the event service no longer keeps says so; Back goes to the list either way.
 */
export function MessageByEvent({
  eventId,
  reads,
  context,
  onBack,
  onScreen,
  onChanged,
}: {
  eventId: string;
  reads: MessagesReads;
  context: StoryContext;
  onBack?: (() => void) | undefined;
  onScreen?: ((screen: Screen) => void) | undefined;
  onChanged?: (() => Promise<void>) | undefined;
}) {
  const fetched = useMessageShow(eventId);
  const found = useMemo((): ByEvent => {
    if (fetched.state === 'waiting') return { state: 'loading' };
    if (fetched.state !== 'event') return fetched;
    const event = fetched.event;
    const message =
      event === null
        ? undefined
        : join([event], activityOf(reads), joinOptionsOf(reads)).find((each) => each.key === `event:${event.eventId}`);
    return message === undefined ? { state: 'gone' } : { state: 'ready', message };
  }, [fetched, reads]);
  if (found.state === 'ready') {
    return (
      <MessageStory
        listed={found.message}
        reads={reads}
        context={context}
        onBack={onBack}
        onScreen={onScreen}
        onChanged={onChanged}
        read
      />
    );
  }
  // Beside the list, while it is read: the item's placeholder, in the shape of its header and parts.
  if (found.state === 'loading' && onBack === undefined) return <DetailSkeleton />;
  return (
    <StoryFrame onBack={onBack} title={STORY_COPY.message}>
      {found.state === 'loading' ? (
        <RowsSkeleton rows={3} />
      ) : found.state === 'gone' ? (
        <p role="status" className="text-fg-muted">
          {STORY_COPY.notKept}
        </p>
      ) : (
        <Problem message={found.problem} />
      )}
    </StoryFrame>
  );
}
