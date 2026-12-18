/**
 * One piece of work, opened beside Active work's list (board `active-work.html`): its header (L3) — what it is about,
 * who and where, when it started and how it stands as a dot and a word, with the actions that fit on the title's row
 * (the Queue's Done, Dismiss, Give to… and I'll handle it; Reopen and the rest behind ⋯) — then its whole journey as
 * plain steps (L5): Arrived, Matched, Judge asked (its ⓘ, I1), Workflow steps, then the session that took it, or that
 * none has, and where it stands now.
 *
 * The session's step holds its area (L5a, `SessionArea`): the app it runs in, its folder and lane, how it stands, and its
 * own last activities — what it was asked, said and ran — from Claude Stream's relay or its own transcript on this Mac
 * (`session-reads.ts`, screens rework design §10), followed while it works; where neither can be read, its last few
 * actions through Agent Comms (`activity show`). Once the work ends, the area keeps the session's last status. Open
 * session sits in the area, for a Claude Code session; nothing opens a relay's or a Codex session from here.
 */
import { Button, Timeline } from '@cueplusplus/ui';
import { Check, ChevronRight, Hand, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import {
  clientLabel,
  journeyOf,
  queueItemOf,
  type RuleNames,
  type Stage,
  type StageTone,
  type StartedByRun,
  sessionTouches,
  type WorkItem,
  workLane,
  workSession,
} from '../active-work.ts';
import { type Part as ActivityPart, type LineView, lineWords, readTimeline, STATUS_WORDS } from '../activity.ts';
import { useBridge } from '../bridge-context.tsx';
import { InfoPopover } from '../components/InfoPopover.tsx';
import { DetailHeader, type MarkTone } from '../components/ListItems.tsx';
import { LoadingLine } from '../components/Loading.tsx';
import { OutsideText, SenderWords } from '../components/OutsideText.tsx';
import { RowMenu, type RowMenuItem, SEPARATOR } from '../components/RowMenu.tsx';
import { SessionArea, type SessionLine } from '../components/SessionArea.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import type { Screen } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { isQueueItemId, isRunId, isSessionKey } from '../grammar.ts';
import { useCall } from '../hooks/use-call.ts';
import { type ActivitySince, type Call, errorMessage } from '../ipc.ts';
import { folderWords, shownFolder } from '../lanes.ts';
import type { JoinedMessage, Touch } from '../messages/join.ts';
import { firstLine, isRawId } from '../messages/list.ts';
import type { Millis } from '../messages/read.ts';
import {
  channelWords,
  judgeName,
  type Part,
  type StoryContext,
  TEXT_COPY,
  UNDELIVERED,
  unknownSender,
  whereWords,
} from '../messages/story.ts';
import { openRunVia, useNavigate } from '../navigation.tsx';
import { openableLink, queueChannelLabel, readStateChange } from '../queue.ts';
import {
  type SessionActivity,
  type SessionLineView,
  type SessionToolVerb,
  useSessionActivity,
} from '../session-reads.ts';
import { Words } from './Activity.tsx';
import { Said } from './MessageParts.tsx';
import { messageLink } from './MessageStory.tsx';
import type { AccountsInfo, MessagesReads } from './Messages.tsx';
import { timeWords } from './Messages.tsx';
import { useMessageText, useOnScreen, useWantsText } from './MessageText.tsx';
import { StartedStageBody, type StartedWork, useStartedWork } from './StartedSession.tsx';
import { GiveTo, TAKE_ACTIONS_COPY, takeTarget } from './TakeActions.tsx';

export const WORK_PAGE_COPY = {
  started: (time: string) => `started ${time}`,
  from: 'from',
  done: 'Done',
  dismiss: 'Dismiss',
  reopen: 'Reopen',
  more: 'More for this work',
  openStory: 'Open its story in Messages',
  openRun: 'Open the workflow run',
  openDelivery: 'Open its delivery',
  seeActivity: 'See in Activity',
  copyId: 'Copy id',
  gone: 'This item is no longer in the queue.',
  unreadable: 'The answer could not be read.',
  approve: 'Review and approve…',
  noSession: 'No session yet',
  noSessionTook: 'No session took it',
  inLane: (lane: string) => `lane ${lane}`,
  waitingIn: (lane: string) => `waiting in lane ${lane}`,
  bind: 'Bind a session…',
  journey: 'Journey',
  working: 'Working',
  since: (time: string) => `since ${time}`,
  judgeWhat: (name: string) => `${name} answers one yes-or-no question about a message, with how sure it is.`,
  judgeRuns: 'It runs on the AI account the workspace chose for Judging.',
  judgeAsked: (question: string) => `It was asked: “${question}”`,
  ended: 'Ended',
  endedAt: (time: string) => `Ended ${time}`,
  failedWord: 'failed',
  turnFailed: 'The turn failed',
  turnStopped: 'Stopped',
  turnInterrupted: 'Interrupted',
  waitsToAllow: 'Waits for you to allow',
} as const;

/** What a session's tool did, in a word: done, and while it runs. */
const VERB_WORDS: Readonly<Record<SessionToolVerb, readonly [string, string]>> = {
  read: ['Read', 'Reading'],
  edited: ['Edited', 'Editing'],
  wrote: ['Wrote', 'Writing'],
  ran: ['Ran', 'Running'],
  searched: ['Searched', 'Searching'],
  fetched: ['Fetched', 'Fetching'],
  planned: ['Planned', 'Planning'],
  delegated: ['Handed to a subagent', 'Handing to a subagent'],
  used: ['Used', 'Using'],
};

/** What the session did last, as its area's state says it once it no longer holds the work. */
const LAST_WORDS: Partial<Record<Touch['kind'], { words: string; tone: 'ok' | 'warn' | 'neutral' }>> = {
  sent: { words: 'Replied', tone: 'ok' },
  'take-done': { words: 'Marked it done', tone: 'ok' },
  done: { words: 'Marked it done', tone: 'ok' },
  'handed-back': { words: 'Handed it back', tone: 'warn' },
  acknowledged: { words: 'Acknowledged it', tone: 'ok' },
  prepared: { words: 'Drafted a reply', tone: 'neutral' },
  drafted: { words: 'Drafted a reply', tone: 'neutral' },
  taken: { words: 'Took it', tone: 'neutral' },
  read: { words: 'Read it', tone: 'neutral' },
  woken: { words: 'Woken for it', tone: 'neutral' },
  dismissed: { words: 'Dismissed it', tone: 'neutral' },
  expired: { words: 'Let it go', tone: 'neutral' },
};

/** What a session's own step on this message says, where its activity could not be read. */
const TOUCH_WORDS: Partial<Record<Touch['kind'], string>> = {
  woken: 'Woken for it',
  read: 'Read it',
  drafted: 'Drafted a reply',
  prepared: 'Asked to send the reply',
  sent: 'Sent the reply',
  acknowledged: 'Acknowledged it',
  taken: 'Took it',
  'handed-back': 'Handed it back',
  'take-done': 'Marked it done',
  done: 'Marked it done',
  dismissed: 'Dismissed it',
  reopened: 'Reopened it',
  expired: 'Its take ran out',
};

/** A stage's marker, in the timeline's tones; a live one pulses. */
const MARKER: Readonly<Record<StageTone, 'idle' | 'busy' | 'warn' | 'ok' | 'danger'>> = {
  idle: 'idle',
  accent: 'busy',
  warn: 'warn',
  ok: 'ok',
  danger: 'danger',
  live: 'busy',
};

/** The exit the event service's queue answers for an item it does not have. */
const NO_SUCH_ITEM = 66;

/** A stage's time: when, a span of the session's, or since when it has waited. */
function stageTime(stage: Stage): string | null {
  if (stage.at === null) return null;
  if (stage.since === true) return WORK_PAGE_COPY.since(timeWords(stage.at));
  if (stage.until != null && stage.until !== stage.at) return `${timeWords(stage.at)} – ${timeWords(stage.until)}`;
  return timeWords(stage.at);
}

/**
 * The actions on a piece of work, one at a time: the queue's Done, Dismiss and Reopen, and the takes' Give to… and I'll
 * handle it, each applied at once (they change only the person's own list and sessions, DA10), with what went wrong.
 */
function useWorkActs(onChanged: () => Promise<void>) {
  const bridge = useBridge();
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (key: string, call: Call, done: string | null) => {
    setBusy(key);
    setSaid(null);
    setProblem(null);
    try {
      const result = await bridge.cli(call);
      const queue = call.kind === 'queueDone' || call.kind === 'queueDismiss' || call.kind === 'queueReopen';
      if (result.status === 'ok') {
        if (queue && readStateChange(result.data) === null) setProblem(WORK_PAGE_COPY.unreadable);
        else setSaid(done);
        await onChanged();
      } else if (result.status === 'failed' && queue && result.exit === NO_SUCH_ITEM) {
        setProblem(WORK_PAGE_COPY.gone);
        await onChanged();
      } else {
        setProblem(result.status === 'failed' ? result.message : WORK_PAGE_COPY.unreadable);
      }
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };
  return { busy, said, problem, run };
}

/** No session Agent Comms started: the list read none. */
const NONE_STARTED: StartedByRun = new Map();

export function WorkPage({
  item,
  names,
  reads,
  context,
  now,
  started = NONE_STARTED,
  onScreen,
  onChanged,
}: {
  item: WorkItem;
  /** The workflows' names by id, as the queue's items say them. */
  names: RuleNames;
  reads: MessagesReads;
  context: StoryContext;
  now: Millis;
  /** The sessions Agent Comms started, by run (`sessions started`): one of them may have this work. */
  started?: StartedByRun | undefined;
  onScreen?: ((screen: Screen) => void) | undefined;
  onChanged: () => Promise<void>;
}) {
  const bridge = useBridge();
  const navigate = useNavigate();
  const acts = useWorkActs(onChanged);
  // A session Agent Comms started for it (native sessions design 2026-11-21 §9.3): its record, its turn and its runs.
  const startedWork = useStartedWork(item, started);
  const stages = useMemo(
    () => journeyOf(item, context, names, startedWork.native),
    [item, context, names, startedWork.native],
  );
  const message = item.message;
  const queued = queueItemOf(item);
  const canQueue = queued !== null && isQueueItemId(queued.id);
  const named = message === null ? null : takeTarget(message);
  const late = message?.notTaken ?? null;
  const waits = item.phase === 'waiting';
  const give = (window: string, who: string) => {
    if (named === null) return;
    void acts.run('give', { kind: 'takesGive', ...named, window }, TAKE_ACTIONS_COPY.given(who));
  };
  const keep = () => {
    if (named === null) return;
    void acts.run('keep', { kind: 'takesKeep', ...named }, TAKE_ACTIONS_COPY.kept);
  };
  const queueAct = (kind: 'queueDone' | 'queueDismiss' | 'queueReopen') => {
    if (queued === null) return;
    void acts.run(kind, { kind, itemId: queued.id }, null);
  };

  // On the title's row (L3): the primary action first, then the next; the rest behind ⋯.
  const takesHere = waits && named !== null && (late !== null || item.item === null);
  const primary: ReactNode[] = [];
  if (takesHere) {
    primary.push(
      <GiveTo key="give" variant="primary" disabled={acts.busy !== null} onGive={give} />,
      <Button
        key="keep"
        size="sm"
        variant="secondary"
        icon={Hand}
        disabled={acts.busy !== null}
        loading={acts.busy === 'keep'}
        onClick={keep}
      >
        {TAKE_ACTIONS_COPY.handle}
      </Button>,
    );
  } else if (waits && canQueue && queued?.state === 'open') {
    primary.push(
      <Button
        key="done"
        size="sm"
        variant="primary"
        icon={Check}
        disabled={acts.busy !== null}
        loading={acts.busy === 'queueDone'}
        onClick={() => queueAct('queueDone')}
      >
        {WORK_PAGE_COPY.done}
      </Button>,
      <Button
        key="dismiss"
        size="sm"
        variant="secondary"
        icon={X}
        disabled={acts.busy !== null}
        loading={acts.busy === 'queueDismiss'}
        onClick={() => queueAct('queueDismiss')}
      >
        {WORK_PAGE_COPY.dismiss}
      </Button>,
    );
  }
  const eventId = message?.event?.openable ? message.event.eventId : null;
  const runId =
    message?.touches.find((touch) => touch.via === 'run' && touch.run !== undefined && isRunId(touch.run.runId))?.run
      ?.runId ?? null;
  const session = message === null ? null : workSession(message);
  const id = eventId ?? queued?.id ?? null;
  const menu: (RowMenuItem | typeof SEPARATOR)[] = [
    // Done and Dismiss stand on the row unless Give to… does; Reopen once it is done or dismissed.
    ...(takesHere && canQueue && queued?.state === 'open'
      ? [
          { label: WORK_PAGE_COPY.done, disabled: acts.busy !== null, onSelect: () => queueAct('queueDone') },
          { label: WORK_PAGE_COPY.dismiss, disabled: acts.busy !== null, onSelect: () => queueAct('queueDismiss') },
        ]
      : []),
    ...(canQueue && queued?.state !== 'open'
      ? [{ label: WORK_PAGE_COPY.reopen, disabled: acts.busy !== null, onSelect: () => queueAct('queueReopen') }]
      : []),
    SEPARATOR,
    ...(navigate === null || eventId === null
      ? []
      : [{ label: WORK_PAGE_COPY.openStory, onSelect: () => navigate({ screen: 'messages', eventId }) }]),
    ...(navigate === null || runId === null
      ? []
      : [{ label: WORK_PAGE_COPY.openRun, onSelect: () => openRunVia(navigate, runId) }]),
    ...(onScreen === undefined || session === null
      ? []
      : [{ label: WORK_PAGE_COPY.seeActivity, onSelect: () => onScreen('activity') }]),
    SEPARATOR,
    ...(id === null
      ? []
      : [{ label: WORK_PAGE_COPY.copyId, onSelect: () => void bridge.copyText(id).catch(() => undefined) }]),
  ];

  return (
    <article
      data-slot="work-page"
      data-work={item.key}
      className="flex w-full min-w-0 max-w-[50rem] flex-col gap-(--cue-space-5)"
    >
      <DetailHeader
        title={<WorkTitle item={item} accounts={reads.accounts} accountsLoading={reads.accountsLoading === true} />}
        meta={<Who item={item} />}
        facts={[WORK_PAGE_COPY.started(timeWords(item.at))]}
        state={{ tone: item.state.tone, words: item.state.words }}
        actions={
          <>
            {primary}
            <RowMenu always label={WORK_PAGE_COPY.more} items={menu} />
          </>
        }
      />
      {acts.said === null ? null : (
        <p role="status" className="m-0 -mt-(--cue-space-3) text-(length:--cue-text-ui) text-fg-muted">
          {acts.said}
        </p>
      )}
      {acts.problem === null ? null : (
        <p role="alert" className="m-0 -mt-(--cue-space-3) text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={acts.problem} />
        </p>
      )}
      <section aria-label={WORK_PAGE_COPY.journey} data-slot="work-journey">
        <Timeline.Root>
          {stages.map((stage, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a journey's stages come in their order and never move.
            <Timeline.Item key={`${stage.kind}-${index}`} data-stage={stage.kind}>
              <Timeline.Marker
                tone={MARKER[stage.tone]}
                pulse={stage.tone === 'live'}
                label={stage.title}
                className="bg-bg"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1) pb-(--cue-space-4)">
                <span className="flex min-w-0 items-baseline gap-(--cue-space-3)">
                  <span className="flex items-center gap-(--cue-space-2) font-semibold text-fg" data-slot="stage-title">
                    {stage.title}
                    {stage.kind === 'judged' ? <JudgeInfo item={item} /> : null}
                  </span>
                  {stageTime(stage) === null ? null : (
                    <span className="ml-auto shrink-0 text-(length:--cue-text-ui) text-fg-subtle tabular-nums">
                      {stageTime(stage)}
                    </span>
                  )}
                </span>
                <StageBody
                  stage={stage}
                  item={item}
                  reads={reads}
                  context={context}
                  now={now}
                  started={startedWork}
                  onScreen={onScreen}
                  named={named !== null}
                  busy={acts.busy !== null}
                  onGive={give}
                />
              </div>
            </Timeline.Item>
          ))}
        </Timeline.Root>
      </section>
    </article>
  );
}

/**
 * A piece of work's name: what its message is about — its subject or how it starts, the sender's words standing on
 * their own (`SenderWords`, screen text T5) — read from its channel once it is on screen when nothing kept it, and kept
 * nowhere; or what it is.
 */
export function WorkTitle({
  item,
  accounts,
  accountsLoading,
  watching = true,
}: {
  item: WorkItem;
  accounts: AccountsInfo;
  accountsLoading: boolean;
  watching?: boolean;
}) {
  const queued = item.item;
  const kept = queued?.subject ?? queued?.text ?? item.message?.sender?.subject ?? null;
  if (kept !== null && firstLine(kept) !== '') return <SenderWords text={firstLine(kept)} />;
  if (item.message === null) return <>{unknownSender(queued?.channel ?? '')}</>;
  return (
    <MessageTitle message={item.message} accounts={accounts} accountsLoading={accountsLoading} watching={watching} />
  );
}

function MessageTitle({
  message,
  accounts,
  accountsLoading,
  watching,
}: {
  message: JoinedMessage;
  accounts: AccountsInfo;
  accountsLoading: boolean;
  watching: boolean;
}) {
  const [watched, onScreen] = useOnScreen<HTMLSpanElement>(useWantsText(message) && watching);
  const text = useMessageText(message, accounts, accountsLoading, onScreen);
  const read = text.state === 'read' ? text.text : null;
  const about = read === null ? null : (read.subject ?? firstLine(read.text));
  if (about !== null && about !== '') {
    return (
      <span ref={watched}>
        <SenderWords text={firstLine(about)} />
      </span>
    );
  }
  if (text.state === 'waiting' || text.state === 'reading') {
    return (
      <span ref={watched}>
        <LoadingLine label={TEXT_COPY.reading(message.channel)} wide />
      </span>
    );
  }
  const from = message.sender?.name ?? read?.name ?? null;
  return (
    <span ref={watched}>{from === null ? unknownSender(message.channel) : <SenderWords text={firstLine(from)} />}</span>
  );
}

/** Who it is from and where it came in, on the header's quiet line: the sender's words, then the channel. */
function Who({ item }: { item: WorkItem }) {
  const message = item.message;
  const from = message?.sender?.name ?? item.item?.from.name ?? null;
  const where = message === null ? queueChannelLabel(item.item?.channel ?? '') : channelWords(message.channel);
  return (
    <>
      {from === null ? null : (
        <>
          <SenderWords text={from} />
          {' · '}
        </>
      )}
      {where}
    </>
  );
}

/** The judge's ⓘ (I1): what a judge is and what it runs on, and the question this workflow asked. */
function JudgeInfo({ item }: { item: WorkItem }) {
  const decision = item.message?.event?.decisions.find((each) => each.judge !== null) ?? null;
  const judge = decision?.judge ?? null;
  const queued = item.item?.judge ?? null;
  const name = judge === null ? (queued?.kind === 'typesafe' ? 'Jev' : 'The judge') : judgeName(judge);
  const question = judge?.question ?? queued?.question ?? null;
  return (
    <InfoPopover
      term={name}
      sentences={[
        WORK_PAGE_COPY.judgeWhat(name),
        ...(question === null ? [] : [WORK_PAGE_COPY.judgeAsked(question)]),
        WORK_PAGE_COPY.judgeRuns,
      ]}
    />
  );
}

/** What a stage holds under its name: its lines, and what only the screen draws for it. */
function StageBody({
  stage,
  item,
  reads,
  context,
  now,
  started,
  onScreen,
  named,
  busy,
  onGive,
}: {
  stage: Stage;
  item: WorkItem;
  reads: MessagesReads;
  context: StoryContext;
  now: Millis;
  started: StartedWork;
  onScreen?: ((screen: Screen) => void) | undefined;
  named: boolean;
  busy: boolean;
  onGive: (window: string, who: string) => void;
}) {
  const navigate = useNavigate();
  const lane = workLane(item);
  const lines =
    stage.lines.length === 0 ? null : (
      <span className="flex flex-col gap-(--cue-space-1) text-(length:--cue-text-body) text-fg-muted">
        {stage.lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a stage's lines come in their order and never move.
          <span key={index}>
            <Said parts={line} />
          </span>
        ))}
      </span>
    );
  const bind =
    lane === null || navigate === null ? null : (
      <Button size="sm" variant="secondary" onClick={() => navigate({ screen: 'agent', part: 'sessions' })}>
        {WORK_PAGE_COPY.bind}
      </Button>
    );
  switch (stage.kind) {
    case 'arrived':
      return <Arrived item={item} reads={reads} />;
    case 'session':
      return item.message === null ? lines : <WorkSessionArea item={item} context={context} now={now} />;
    case 'waiting-session':
      return (
        <div className="mt-(--cue-space-2)">
          <SessionArea
            empty={
              <span>
                {[WORK_PAGE_COPY.noSession, lane === null ? null : WORK_PAGE_COPY.waitingIn(lane)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            }
            actions={
              named || bind !== null ? (
                <>
                  {named ? <GiveTo disabled={busy} onGive={onGive} /> : null}
                  {bind}
                </>
              ) : undefined
            }
          />
        </div>
      );
    case 'waiting':
      return (
        <>
          {lines}
          <SaidText item={item} />
        </>
      );
    case 'nobody':
      return (
        <>
          {lines}
          <SaidText item={item} />
          <div className="mt-(--cue-space-2)">
            <SessionArea
              empty={
                <span>
                  {[WORK_PAGE_COPY.noSessionTook, lane === null ? null : WORK_PAGE_COPY.inLane(lane)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              }
              actions={bind ?? undefined}
            />
          </div>
        </>
      );
    case 'approval':
      return (
        <div className="mt-(--cue-space-1) flex">
          {onScreen === undefined ? null : (
            <Button size="sm" variant="primary" onClick={() => onScreen('approvals')}>
              {WORK_PAGE_COPY.approve}
            </Button>
          )}
        </div>
      );
    case 'failed':
      return <Failed item={item} />;
    case 'session-started':
    case 'session-working':
    case 'turn-ended':
    case 'needs-you':
    case 'turn-failed':
    case 'turn-stopped':
    case 'summary-held':
    case 'start-refused':
      return <StartedStageBody stage={stage} item={item} work={started} context={context} />;
    default:
      return lines;
  }
}

/** Where it came in and who from (board: "Slack · Acme · from David Example · Open in Slack"). */
function Arrived({ item, reads }: { item: WorkItem; reads: MessagesReads }) {
  const bridge = useBridge();
  const [problem, setProblem] = useState<string | null>(null);
  const message = item.message;
  const queued = item.item;
  const alias = queued?.account.alias ?? '';
  const where =
    message !== null
      ? whereWords(message)
      : [queueChannelLabel(queued?.channel ?? ''), alias !== '' && !isRawId(alias) ? alias : null]
          .filter(Boolean)
          .join(' · ');
  const from = message?.sender?.name ?? queued?.from.name ?? null;
  const link = message !== null ? messageLink(message, reads.accounts) : openableLink(queued?.link ?? null);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-(--cue-space-1) text-(length:--cue-text-body) text-fg-muted">
      <span>{where}</span>
      {from === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          <span>
            {WORK_PAGE_COPY.from} <SenderWords text={from} />
          </span>
        </>
      )}
      {link === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent p-0 font-medium text-accent hover:underline"
            onClick={() => {
              setProblem(null);
              bridge.openLink(link.url).catch((error: unknown) => setProblem(errorMessage(error)));
            }}
          >
            {link.label}
          </button>
        </>
      )}
      {problem === null ? null : (
        <span role="alert" className="w-full text-danger">
          <UntrustedText text={problem} />
        </span>
      )}
    </span>
  );
}

/** What the message says, where the queue kept it: the sender's words standing on their own (screen text T5). */
function SaidText({ item }: { item: WorkItem }) {
  const text = item.item?.text ?? null;
  if (text === null) return null;
  return (
    <p
      className="m-0 max-w-(--cue-measure-narrow) whitespace-pre-wrap text-(length:--cue-text-body) text-fg"
      data-slot="work-text"
    >
      <SenderWords text={text} />
    </p>
  );
}

/** Why it failed, in the app's words, and the way to where it is fixed: its run, or its delivery. */
function Failed({ item }: { item: WorkItem }) {
  const navigate = useNavigate();
  const message = item.message;
  const ended = message?.touches.find((touch) => touch.kind === 'run-ended' && touch.run?.outcome === 'failed');
  const delivery = message?.event?.deliveries.find((each) => UNDELIVERED.has(each.state));
  const why: Part[] = ended?.run?.endCode
    ? [{ text: 'The workflow’s run failed: ' }, { untrusted: ended.run.endCode }]
    : delivery !== undefined
      ? [{ text: 'It could not be delivered: ' }, { untrusted: delivery.state }]
      : [{ text: 'The workflow’s run failed' }];
  const runId = ended?.run?.runId ?? null;
  return (
    <span className="flex flex-col gap-(--cue-space-2)">
      <span className="font-medium text-danger">
        <Said parts={why} />
      </span>
      {navigate === null ? null : (
        <span className="flex flex-wrap gap-(--cue-space-2)">
          {runId !== null && isRunId(runId) ? (
            <Button size="sm" variant="ghost" icon={ChevronRight} onClick={() => openRunVia(navigate, runId)}>
              {WORK_PAGE_COPY.openRun}
            </Button>
          ) : null}
          {delivery === undefined ? null : (
            <Button
              size="sm"
              variant="ghost"
              icon={ChevronRight}
              onClick={() => navigate({ screen: 'deliveries', delivery: delivery.deliveryId })}
            >
              {WORK_PAGE_COPY.openDelivery}
            </Button>
          )}
        </span>
      )}
    </span>
  );
}

/** The app a session runs in, as a small mark before its name: C for Claude Code, X for Codex. */
export function AppMark({ client }: { client: string | null }) {
  const label = clientLabel(client);
  const letter = label === 'Claude Code' ? 'C' : label === 'Codex' ? 'X' : (label?.trim()[0] ?? 'A').toUpperCase();
  return (
    <span
      aria-hidden="true"
      data-slot="app-mark"
      className="flex size-5 items-center justify-center rounded-control bg-accent-soft font-semibold text-(length:--cue-text-micro) text-accent"
    >
      {letter}
    </span>
  );
}

/** How far back a session's activity is read: enough to reach when it first acted on this work. */
function sinceFor(from: Millis | null, now: Millis): ActivitySince {
  if (from === null || now - from < 23 * 60 * 60 * 1000) return '24h';
  if (now - from < 6.5 * 24 * 60 * 60 * 1000) return '7d';
  return '30d';
}

/** How often a working session's lines are read again while the window is visible. */
export const SESSION_POLL_MS = 15_000;

/** What the session's record holds, in its own words, standing on their own (screen text T5); a cut start as …. */
function Written({ text, partial = false }: { text: string; partial?: boolean }) {
  return (
    <>
      {partial ? '…' : null}
      <SenderWords text={text} />
    </>
  );
}

/**
 * One line of the session's own record (§10): what it was asked and said as its own words, what it ran as a verb and
 * what it ran it on, a request that waits for the person, and a turn that did not end well. A turn that ended well says
 * nothing of its own: the area's state does. Null for a line there is nothing to show of.
 */
export function recordLine(line: SessionLineView, working: boolean): SessionLine | null {
  if (line.kind === 'asked' || line.kind === 'said') {
    if (line.text === null) return null;
    return { key: line.key, kind: line.kind, text: <Written text={line.text} partial={line.partial} /> };
  }
  if (line.kind === 'did') {
    const running = working && line.running;
    const [done, now] = VERB_WORDS[line.verb ?? 'used'];
    return {
      key: line.key,
      kind: 'did',
      running,
      text: (
        <>
          {running ? now : done}
          {line.text === null ? null : (
            <>
              {' '}
              <span className="font-mono text-(length:--cue-text-label) text-fg-muted">
                <OutsideText text={line.text} oneLine={IN_LINE_MAX} />
              </span>
            </>
          )}
          {running ? '…' : null}
          {line.failed ? <span className="text-danger">{` · ${WORK_PAGE_COPY.failedWord}`}</span> : null}
        </>
      ),
    };
  }
  if (line.kind === 'waiting')
    return {
      key: line.key,
      kind: 'did',
      text: (
        <span className="text-warn">
          {WORK_PAGE_COPY.waitsToAllow}
          {line.text === null ? null : (
            <>
              {' '}
              <OutsideText text={line.text} oneLine={IN_LINE_MAX} />
            </>
          )}
        </span>
      ),
    };
  if (line.outcome === null || line.outcome === 'completed') return null;
  const words =
    line.outcome === 'failed'
      ? WORK_PAGE_COPY.turnFailed
      : line.outcome === 'cancelled'
        ? WORK_PAGE_COPY.turnStopped
        : WORK_PAGE_COPY.turnInterrupted;
  return { key: line.key, kind: 'did', text: <span className="text-danger">{words}</span> };
}

/**
 * The most characters of a session's words that stand inside a line of the app's own — its last words after "Ended",
 * a tool's name after "Waits for you to allow", what a tool acted on: boxed, one line, cut (security review of phase 8,
 * LOW-2), so they can never read as the app's status.
 */
const IN_LINE_MAX = 120;

/** Once it ended: when, and the last thing it said, in its own words, boxed on one line. */
export function endedLine(activity: SessionActivity): ReactNode {
  const said = [...activity.lines].reverse().find((line) => line.kind === 'said' && line.text !== null);
  const when = activity.endedAt === null ? WORK_PAGE_COPY.ended : WORK_PAGE_COPY.endedAt(timeWords(activity.endedAt));
  if (said?.text == null) return when;
  return (
    <>
      {when} · “{said.partial ? '…' : null}
      <OutsideText text={said.text} oneLine={IN_LINE_MAX} />”
    </>
  );
}

/** An activity line's words, without an id where a name should be (W1). */
function shownParts(parts: readonly ActivityPart[]): ActivityPart[] {
  return parts.filter((part) => !('literal' in part && isRawId(part.literal)));
}

/** One line of the session's area: what it did, in Activity's words, and when. */
function lineOf(line: LineView, index: number): SessionLine {
  const words = lineWords(line);
  const at = Date.parse(line.at);
  return {
    key: `${line.at}-${index}`,
    kind: 'did',
    text: (
      <span className="flex min-w-0 items-baseline gap-(--cue-space-3)">
        <span className="min-w-0 flex-1">
          {words.status === null ? null : (
            <span className={words.status === 'failed' ? 'font-medium text-danger' : 'font-medium text-warn'}>
              {STATUS_WORDS[words.status]}
              {words.headline.length === 0 ? '' : ': '}
            </span>
          )}
          <Words parts={shownParts(words.headline)} />
        </span>
        {Number.isNaN(at) ? null : (
          <time
            dateTime={new Date(at).toISOString()}
            className="shrink-0 text-(length:--cue-text-label) text-fg-subtle tabular-nums"
          >
            {timeWords(at)}
          </time>
        )}
      </span>
    ),
  };
}

/**
 * The session's area (L5a): the session that has the work or last acted on it — its app, folder and lane, how it stands
 * — and its own last activities (§10): from Claude Stream's relay, or its own transcript on this Mac, newest last, with
 * Show all, followed while it works; Open session at the area's top for a Claude Code session. Where neither can be
 * read (an older CLI, no session id recorded), its last few actions through Agent Comms, as core's activity records them
 * (`activity show`); and where that cannot be read either, what it did to this message, from the join.
 */
function WorkSessionArea({ item, context, now }: { item: WorkItem; context: StoryContext; now: Millis }) {
  const { visible } = useAppData();
  const bridge = useBridge();
  const message = item.message;
  const session = message === null ? null : workSession(message);
  const key = session?.key != null && isSessionKey(session.key) ? session.key : null;
  const holds = item.state.live === true && session?.holds !== false;
  // The session's own record (§10), followed while it works; core's activity only where that cannot be read.
  const own = useSessionActivity({ key, sessionId: session?.sessionId ?? null, live: holds });
  const fallback = key !== null && own.read.state === 'none';
  const since = sinceFor(session?.from ?? null, now);
  const call: Call | null = fallback && key !== null ? { kind: 'activityShow', session: key, since } : null;
  const { result, reload } = useCall<unknown>(call);
  useEffect(() => {
    if (!holds || !visible || !fallback) return;
    const timer = setInterval(() => void reload(), SESSION_POLL_MS);
    return () => clearInterval(timer);
  }, [holds, visible, fallback, reload]);
  const [all, setAll] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (message === null || session === null) return null;
  const activity = own.read.state === 'ready' ? own.read.activity : null;
  // The relay says whether it works now; else the work does.
  const working = activity?.busy ?? holds;
  const lane = workLane(item);
  const label = clientLabel(session.client);
  const folder = session.folder === null ? null : folderWords(shownFolder(session.folder, context.home));
  const last = sessionTouches(message)
    .reverse()
    .find((touch) => LAST_WORDS[touch.kind] !== undefined);
  let lines: SessionLine[];
  let state: { tone: MarkTone; words: string } | undefined;
  let ended: ReactNode = null;
  if (activity !== null) {
    lines = activity.lines.flatMap((line) => recordLine(line, working) ?? []);
    state = working
      ? { tone: 'accent', words: WORK_PAGE_COPY.working }
      : { tone: 'neutral', words: WORK_PAGE_COPY.ended };
    if (!working) ended = endedLine(activity);
  } else {
    lines = activityLines(result.state === 'ready' ? result.value : null, message, working ? null : session.to);
    state = working
      ? { tone: 'accent', words: WORK_PAGE_COPY.working }
      : last === undefined
        ? undefined
        : { tone: LAST_WORDS[last.kind]?.tone ?? 'neutral', words: LAST_WORDS[last.kind]?.words ?? '' };
  }
  const open = activity?.open ?? null;
  return (
    <div className="mt-(--cue-space-2) flex flex-col gap-(--cue-space-2)" data-slot="work-session">
      <SessionArea
        app={<AppMark client={session.client} />}
        who={
          <>
            {label === null ? null : label === 'Claude Code' || label === 'Codex' ? (
              label
            ) : (
              <UntrustedText text={label} />
            )}
            {[folder, lane === null ? null : WORK_PAGE_COPY.inLane(lane)]
              .filter((each): each is string => each !== null)
              .map((each) => ` · ${each}`)
              .join('')}
          </>
        }
        state={state}
        lines={lines}
        working={working}
        all={all}
        total={lines.length}
        onShowAll={setAll}
        ended={ended}
        loading={own.read.state === 'loading'}
        failed={
          own.read.state === 'failed'
            ? { message: <UntrustedText text={own.read.message} />, onRetry: own.retry }
            : undefined
        }
        onOpen={
          open === null
            ? undefined
            : () => {
                setProblem(null);
                bridge.openLink(open).catch((error: unknown) => setProblem(errorMessage(error)));
              }
        }
      />
      {problem === null ? null : (
        <p role="alert" className="m-0 text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
    </div>
  );
}

/**
 * The session's last actions through Agent Comms, as core's activity records them, newest last — while it works its
 * newest, and once it no longer has the work its lines up to its last act on it (`until`), so the area keeps where it
 * ended rather than what it did next; where none can be read, what it did to this message, from the join.
 */
function activityLines(value: unknown, message: JoinedMessage, to: Millis | null): SessionLine[] {
  const timelineRead = value === null ? null : readTimeline(value);
  const until = to === null ? null : to + 60_000;
  const own =
    timelineRead === null ? [] : timelineRead.lines.filter((line) => until === null || Date.parse(line.at) <= until);
  if (own.length > 0) return [...own].sort((a, b) => a.at.localeCompare(b.at)).map(lineOf);
  return sessionTouches(message).flatMap((touch, index) => {
    const said = TOUCH_WORDS[touch.kind];
    return said === undefined
      ? []
      : [
          {
            key: `touch-${index}`,
            kind: 'did' as const,
            text: (
              <span className="flex min-w-0 items-baseline gap-(--cue-space-3)">
                <span className="min-w-0 flex-1">{said}</span>
                <time
                  dateTime={new Date(touch.at).toISOString()}
                  className="shrink-0 text-(length:--cue-text-label) text-fg-subtle tabular-nums"
                >
                  {timeWords(touch.at)}
                </time>
              </span>
            ),
          },
        ];
  });
}
