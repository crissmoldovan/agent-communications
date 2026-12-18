/**
 * A session Agent Comms started, on its work's page in Active work (native sessions design 2026-11-21 §6, §9.3; board
 * `native-sessions.html`, states `#working`, `#ended`, `#needs`, `#held`, `#handover`, `#failed`): its stages' bodies —
 * Session started, Session working, Turn ended with what it changed and the summary it wrote, Needs you, Summary held,
 * Failed, Stopped — and its area: Claude Code's mark, its worktree, a chip, then Stop or Open session and ⋯ (Copy the
 * command, Open its folder); its transcript's last lines, followed while it works, and Show all.
 *
 * What the session wrote, what a sender steered and its transcript are the session's words: each drawn as plain text
 * through the untrusted-text components, never as markup or a link. Open session and Copy the command show the
 * hand-over card first (§6.1); either hands the session over in Rust, which builds the command from the hand-over's own
 * answer (`resumeSession`). Stop and Drop take away, and apply at once; Release is the person's act, behind macOS.
 */
import { Button, Dialog } from '@cueplusplus/ui';
import { ChevronRight, ExternalLink, Square } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Stage, type StartedByRun, type StartedJourney, startedOf, type WorkItem } from '../active-work.ts';
import { useBridge } from '../bridge-context.tsx';
import { DoInTerminal, setupsAtTerminal } from '../components/DoInTerminal.tsx';
import { StatusMark } from '../components/ListItems.tsx';
import { OutsideText, SenderWords } from '../components/OutsideText.tsx';
import { RowMenu } from '../components/RowMenu.tsx';
import { SessionArea, type SessionLine } from '../components/SessionArea.tsx';
import { TerminalResult } from '../components/TerminalResult.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { COPY } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { readRuleShow } from '../events-rules.ts';
import { supports } from '../gates.ts';
import { isRunId } from '../grammar.ts';
import { useCall } from '../hooks/use-call.ts';
import { errorMessage, type TerminalOutcome } from '../ipc.ts';
import { folderWords, shownFolder } from '../lanes.ts';
import type { JoinedMessage } from '../messages/join.ts';
import { channelWords, type StoryContext } from '../messages/story.ts';
import { openRunVia, useNavigate } from '../navigation.tsx';
import type { JsonObject } from '../rule-editor/model.ts';
import { followSession, type SessionActivity } from '../session-reads.ts';
import {
  CHANGE_WORDS,
  EDITING,
  filesHeading,
  filesInOrder,
  holdsForRuns,
  lastRanTurn,
  MODE_WORDS,
  NO_RUN_FACTS,
  readStartedShow,
  reasonWords,
  STARTED_AREA_WORDS,
  type StartedFile,
  type StartedRefusal,
  type StartedRunFacts,
  type StartedSession,
  type StartedShow,
  standingOf,
  startedRowWords,
  startedRunFacts,
  wantedRowWords,
  wantedWords,
} from '../started-sessions.ts';
import { flowOfDocument, stepTitle } from '../workflows/canvas.ts';
import { type RunShowResultV1, readRunShow } from '../workflows/types.ts';
import { AppMark, endedLine, recordLine } from './ActiveWorkPage.tsx';
import { Said } from './MessageParts.tsx';

export const STARTED_COPY = {
  claudeCode: 'Claude Code',
  stop: 'Stop',
  stopTitle: 'Stops this turn',
  open: 'Open session',
  openTitle: 'Hands it to you, in Terminal',
  more: 'More: copy the command, open its folder',
  copyCommand: 'Copy the command',
  openFolder: 'Open its folder',
  writtenBy: 'Written by Claude Code, steered by ',
  onChannel: (channel: string) => ` on ${channel}`,
  aSender: 'the sender',
  notAllowed: (what: string) => `Not allowed to ${what} `,
  change: 'change',
  use: 'use',
  // The hand-over card (§6.1, `#handover`): a question in a dialog, its facts and what Terminal gives it.
  handoverTitle: 'Open this session in Terminal?',
  files: 'Files',
  wanted: 'It wanted',
  steeredBy: 'Steered by',
  verified: 'Verified',
  notVerified: 'Not verified',
  inTerminal: 'In Terminal your allowed tools and hooks run without asking',
  planMode: 'It starts in Plan mode',
  noMoreWork: 'Agent Comms gives it no more work',
  copyTitle: 'claude --resume, in Plan mode',
  openInTerminal: 'Open in Terminal',
  close: 'Close',
  // Open its folder (§6.1): the changes first.
  folderTitle: 'Open its folder?',
  // A held summary (§5.3, `#held`).
  held: (step: string) => `It may hold a secret, so ${step} waits.`,
  theNextStep: 'the next step',
  showIt: 'Show it',
  hideIt: 'Hide it',
  release: 'Release',
  drop: 'Drop',
  heldUnread: 'Its text couldn’t be read, so it can only be dropped here.',
  // What it changed, before the show is read: never "No files changed" for changes not yet seen (§6.1).
  readingChanges: 'Reading what it changed…',
  changesUnread: 'What it changed couldn’t be read',
  // Failed (`#failed`): the reason, and its fix.
  signIn: 'Sign in…',
  tryAgain: 'Try again',
  openRun: 'Open the workflow run',
  agentSessions: 'Agent sessions',
  unread: 'The answer could not be read.',
} as const;

/** How many of the work's runs are read in full for its session (`runs show`), newest kept. */
const RUNS_READ = 2;

/** The runs of a message's work, oldest first, each once. */
function runIdsOf(message: JoinedMessage | null): string[] {
  if (message === null) return [];
  const ids: string[] = [];
  for (const touch of message.touches) {
    const id = touch.via === 'run' ? touch.run?.runId : undefined;
    if (id !== undefined && isRunId(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Whether the work has a session Agent Comms may have started: one the list names, or a run that may have tried. */
export function mayHaveStarted(item: WorkItem, started: StartedByRun): boolean {
  return item.message !== null && (startedOf(item.message, started) !== null || runIdsOf(item.message).length > 0);
}

/** What the page reads of a work's started session, and how to read it again. */
export interface StartedWork {
  readonly native: StartedJourney | null;
  /** The show could not be read, in its own words. */
  readonly failed: string | null;
  readonly reload: () => void;
}

/**
 * A work's started session (§9.3): the work's newest runs read in full (`runs show`), for the session they started or
 * found, a Start a session refused, a summary held and a delivery that gave up; then the session's own `session show`,
 * followed while it works and the page can be seen — one read at a time, backing off after failures — and the runs
 * again every fourth look. Stored nowhere: gone when the page closes.
 */
export function useStartedWork(item: WorkItem, started: StartedByRun): StartedWork {
  const bridge = useBridge();
  const { eventsVersion, visible } = useAppData();
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  // Started sessions are the event service's 0.37.0's, as Active work's session reads are.
  const on = supports(events, 'sessionReads') && supports(events, 'workflows');
  const listed = item.message === null ? null : startedOf(item.message, started);
  const runIds = useMemo(() => runIdsOf(item.message).slice(-RUNS_READ), [item.message]);
  const runsKey = runIds.join(' ');
  const known = useMemo(() => new Set([...started.values()].map((session) => session.id)), [started]);
  const [native, setNative] = useState<StartedJourney | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const flight = useRef<Promise<'ready' | 'none' | 'failed'> | null>(null);
  const facts = useRef<StartedRunFacts>(NO_RUN_FACTS);
  const looks = useRef(0);
  const running = native?.show?.session.running ?? listed?.running ?? false;
  const live = visible && (running || item.state.live === true || (native?.facts.held.length ?? 0) > 0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `runsKey` stands for the runs; `attempt` asks again.
  useEffect(() => {
    void attempt;
    if (!on || (listed === null && runIds.length === 0)) {
      setNative(null);
      return;
    }
    let current = true;
    const readRuns = async (): Promise<StartedRunFacts> => {
      const runs = await Promise.all(
        runIds.map(async (runId): Promise<RunShowResultV1 | null> => {
          try {
            const result = await bridge.cli({ kind: 'eventsRunShow', runId });
            return result.status === 'ok' ? readRunShow(result.data) : null;
          } catch {
            return null;
          }
        }),
      );
      return startedRunFacts(
        runs.filter((run): run is RunShowResultV1 => run !== null),
        known,
      );
    };
    const once = async (): Promise<'ready' | 'none' | 'failed'> => {
      if (looks.current % 4 === 0) facts.current = await readRuns();
      looks.current += 1;
      const id = listed?.id ?? facts.current.session;
      let show: StartedShow | null = null;
      if (id !== null) {
        try {
          const result = await bridge.cli({ kind: 'eventsSessionShow', session: id });
          if (result.status === 'ok') show = readStartedShow(result.data);
          if (current)
            setFailed(
              result.status === 'ok'
                ? show === null
                  ? STARTED_COPY.unread
                  : null
                : result.status === 'failed'
                  ? result.message
                  : STARTED_COPY.unread,
            );
        } catch (error) {
          if (current) setFailed(errorMessage(error));
        }
      }
      if (!current) return 'none';
      const session = show?.session ?? listed;
      setNative(session === null && facts.current.refused === null ? null : { session, show, facts: facts.current });
      return session === null && facts.current.refused === null ? 'none' : 'ready';
    };
    const stop = followSession({ read: once, follow: live, flight });
    return () => {
      current = false;
      stop();
    };
  }, [bridge, on, listed?.id, runsKey, known, live, attempt]);

  const reload = useCallback(() => {
    looks.current = 0;
    setAttempt((count) => count + 1);
  }, []);
  return { native, failed, reload };
}

// ── The row's third line ───────────────────────────────────────────────────────────────────────────────────────────

/** What a working session did last, from its transcript: "Claude Code is editing …", or the last thing it said. */
function latestLine(show: StartedShow | null): ReactNode {
  const line = show?.transcript.lines.at(-1);
  if (line === undefined) return null;
  if (line.kind === 'did') {
    const verb = { read: 'reading', edited: 'editing', wrote: 'writing', searched: 'searching' }[
      line.verb as 'read' | 'edited' | 'wrote' | 'searched'
    ];
    return (
      <>
        {`Claude Code is ${verb ?? 'working'}`}
        {line.text === null ? null : (
          <>
            {' '}
            <OutsideText text={line.text} oneLine={80} />
          </>
        )}
      </>
    );
  }
  return line.text === null ? null : <SenderWords text={line.text} />;
}

/**
 * A row's third line for work a started session has (board: "C · Claude Code is editing scripts/env.ts"): Claude Code's
 * mark and the session's latest line — while it works, its transcript's last line, read with the list's reads; when it
 * wanted something it was refused, what it wanted; else where it stands, in the app's words.
 */
export function StartedRowLine({
  session,
  runs,
  read,
}: {
  session: StartedSession;
  /** The work's own runs: a summary another run holds is not this row's. */
  runs: readonly string[];
  read: number;
}) {
  const standing = standingOf(session, runs);
  const asks = standing === 'working' || standing === 'needs';
  const { result, reload } = useCall<unknown>(asks ? { kind: 'eventsSessionShow', session: session.id } : null);
  // Read again with each of the list's reads, while it works: its latest line moves on.
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new reading of the list asks again.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (standing === 'working') void reload();
  }, [read]);
  const show = result.state === 'ready' ? readStartedShow(result.value) : null;
  const latest =
    standing === 'working'
      ? latestLine(show)
      : standing === 'needs' && show !== null && show.refused.length > 0
        ? wantedRowWords(show.refused)
        : null;
  return (
    <span
      data-slot="started-row-line"
      className="flex min-w-0 items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
    >
      <span className="flex shrink-0 items-center" title={STARTED_COPY.claudeCode}>
        <AppMark client="claude-code" />
      </span>
      <span className="min-w-0 flex-1 truncate [&_*]:whitespace-nowrap">
        {latest ?? startedRowWords(session, runs)}
      </span>
    </span>
  );
}

// ── The stages' bodies ─────────────────────────────────────────────────────────────────────────────────────────────

/** Who steered it, as its summary's line names them: the sender's address, or their name and where they wrote. */
function Steerer({ message }: { message: JoinedMessage | null }) {
  const address = message?.sender?.address ?? null;
  const name = message?.sender?.name ?? null;
  if (address !== null && address !== '') return <OutsideText text={address} oneLine={120} />;
  if (name !== null && name !== '')
    return (
      <>
        <OutsideText text={name} oneLine={80} />
        {message === null ? null : STARTED_COPY.onChannel(channelWords(message.channel))}
      </>
    );
  return <>{STARTED_COPY.aSender}</>;
}

/** The summary its turn wrote (§9.3): marked as Claude Code's, steered by the sender, then its words, as plain text. */
function Summary({ summary, message }: { summary: string; message: JoinedMessage | null }) {
  return (
    <span data-slot="started-summary" className="flex flex-col gap-(--cue-space-1)">
      <span className="text-(length:--cue-text-ui) text-fg-subtle">
        {STARTED_COPY.writtenBy}
        <Steerer message={message} />
      </span>
      <span className="max-w-[40rem] whitespace-pre-wrap text-(length:--cue-text-body) text-fg">
        <SenderWords text={summary} />
      </span>
    </span>
  );
}

/**
 * What a turn changed, from the session's show: its files, or — while the show is read, or when it could not be —
 * that, never "No files changed" for changes not seen (§6.1). Null once the show is read.
 */
function changesUnread(show: StartedShow | null, failed: string | null): 'reading' | 'unread' | null {
  if (show !== null) return null;
  return failed === null ? 'reading' : 'unread';
}

/** The files its last turn that ran changed or made, as its show says them; or that they are not read yet. */
function TurnFiles({ show, failed }: { show: StartedShow | null; failed: string | null }) {
  const unread = changesUnread(show, failed);
  if (unread !== null)
    return (
      <span data-slot="started-files-unread" className={unread === 'unread' ? 'text-danger' : 'text-fg-muted'}>
        {unread === 'unread' ? STARTED_COPY.changesUnread : STARTED_COPY.readingChanges}
      </span>
    );
  const last = show === null ? null : lastRanTurn(show.turns);
  return <Files files={show?.changed ?? []} total={last?.changedCount ?? show?.changed.length ?? 0} />;
}

/** The files a turn changed or made (§7.2): guarded first, then those that run, then CI; or "No files changed". */
function Files({ files, total }: { files: readonly StartedFile[]; total: number }) {
  if (total === 0) return <span className="text-fg-muted">{filesHeading([], 0)}</span>;
  return (
    <span data-slot="started-files" className="flex flex-col gap-(--cue-space-1)">
      <span className="font-medium text-fg">{filesHeading(files, total)}</span>
      {filesInOrder(files)
        // A turn's files come in their order and never move: their place is their key.
        .map((file, at) => ({ file, place: `file-${at}` }))
        .map(({ file, place }) => (
          <span
            key={place}
            data-change={file.change}
            data-kind={file.kind}
            className="flex min-w-0 items-baseline gap-(--cue-space-2)"
          >
            <span className="w-16 shrink-0 text-(length:--cue-text-ui) text-fg-muted">{CHANGE_WORDS[file.change]}</span>
            <span className="min-w-0 font-mono text-(length:--cue-text-label) text-fg-muted">
              {file.path === null ? '…' : <OutsideText text={file.path} oneLine={160} />}
            </span>
          </span>
        ))}
    </span>
  );
}

/** What it wanted and was refused, each as a line: "Change invoices/…" (the hand-over card's It wanted). */
function Wanted({ refused }: { refused: readonly StartedRefusal[] }) {
  return (
    <span className="flex flex-col gap-(--cue-space-1)">
      {refused.map((use, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a turn's refused uses come in their order and never move.
        <span key={index} data-slot="started-wanted">
          {EDITING.has(use.tool) ? 'Change ' : `${use.tool} `}
          {use.path === null ? null : (
            <span className="font-mono text-(length:--cue-text-label)">
              <OutsideText text={use.path} oneLine={160} />
            </span>
          )}
        </span>
      ))}
    </span>
  );
}

/** A turn's failure in the app's words, and its fix: Sign in…, Try again on a delivery that gave up, the run. */
function Failure({
  code,
  runId,
  facts,
  onChanged,
}: {
  code: string | null;
  runId: string | null;
  facts: StartedRunFacts;
  onChanged: () => void;
}) {
  const bridge = useBridge();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const said = reasonWords(code);
  const retry = async () => {
    if (facts.undelivered === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsDeliveryRetry', deliveryId: facts.undelivered.deliveryId });
      if (result.status !== 'ok') setProblem(result.status === 'failed' ? result.message : STARTED_COPY.unread);
      onChanged();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex flex-col gap-(--cue-space-2)">
      <span data-slot="started-failure" className="font-medium text-danger">
        {said.known ? `${said.words}.` : <UntrustedText text={said.words} />}
      </span>
      {navigate === null ? null : (
        <span className="flex flex-wrap gap-(--cue-space-2)">
          {said.fix === 'sign-in' ? (
            <Button size="sm" variant="primary" onClick={() => navigate({ screen: 'ai-accounts' })}>
              {STARTED_COPY.signIn}
            </Button>
          ) : null}
          {said.fix === 'settings' ? (
            <Button
              size="sm"
              variant="primary"
              onClick={() => navigate({ screen: 'settings', section: 'integrations' })}
            >
              {STARTED_COPY.agentSessions}
            </Button>
          ) : null}
          {facts.undelivered === null ? null : (
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void retry()}>
              {STARTED_COPY.tryAgain}
            </Button>
          )}
          {runId === null ? null : (
            <Button size="sm" variant="ghost" icon={ChevronRight} onClick={() => openRunVia(navigate, runId)}>
              {STARTED_COPY.openRun}
            </Button>
          )}
        </span>
      )}
      {problem === null ? null : (
        <span role="alert" className="text-danger">
          <UntrustedText text={problem} />
        </span>
      )}
    </span>
  );
}

/**
 * A summary held (§5.3, `#held`): which step waits, Show it, and the person's Release or Drop. What Show it shows is the
 * text the hold holds, by its own run and step, from the session's show — exactly what Release sends — never the
 * session's latest summary. Release is offered only once that text is read; off a Mac, where nothing attests the app,
 * it is Do it in Terminal with the same run and step, built in Rust.
 */
function Held({
  stage,
  show,
  message,
  onChanged,
}: {
  stage: Stage;
  show: StartedShow | null;
  message: JoinedMessage | null;
  onChanged: () => void;
}) {
  const bridge = useBridge();
  const hold = stage.hold;
  const version = useCall<unknown>(
    hold === undefined ? null : { kind: 'eventsRuleShowVersion', ruleId: hold.ruleId, version: hold.ruleVersion },
  );
  const step = useMemo(() => {
    if (hold === undefined || version.result.state !== 'ready') return STARTED_COPY.theNextStep;
    const document = readRuleShow(version.result.value)?.find((each) => each.version === hold.ruleVersion)?.document;
    if (document === undefined || document === null) return STARTED_COPY.theNextStep;
    const steps = flowOfDocument(document as JsonObject).flow.steps as unknown as Readonly<Record<string, JsonObject>>;
    return stepTitle(document as JsonObject, steps[hold.stepId]);
  }, [hold, version.result]);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState<'release' | 'drop' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [atTerminal, setAtTerminal] = useState(false);
  if (hold === undefined) return null;
  // This hold's own text: its run and step, as the show names them.
  const text = show?.held.find((each) => each.run === hold.runId && each.step === hold.stepId)?.summary ?? null;
  const answer = async (which: 'release' | 'drop') => {
    setProblem(null);
    if (which === 'release' && setupsAtTerminal()) {
      setAtTerminal(true);
      return;
    }
    setBusy(which);
    try {
      // Release sends on what looked like a secret: the person's act, behind macOS. Drop takes away, at once.
      const result =
        which === 'release'
          ? await bridge.summaryRelease(hold.runId, hold.stepId)
          : await bridge.cli({ kind: 'eventsSessionSummary', answer: 'drop', runId: hold.runId, stepId: hold.stepId });
      if (result.status !== 'ok') setProblem(result.status === 'failed' ? result.message : STARTED_COPY.unread);
      onChanged();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <span data-slot="started-held" className="flex flex-col gap-(--cue-space-2)">
      <span className="text-fg-muted">{STARTED_COPY.held(step)}</span>
      {shown && text !== null ? <Summary summary={text} message={message} /> : null}
      {show !== null && text === null ? (
        <span data-slot="held-unread" className="text-fg-muted">
          {STARTED_COPY.heldUnread}
        </span>
      ) : null}
      <span className="flex flex-wrap gap-(--cue-space-2)">
        {text === null ? null : (
          <Button size="sm" variant="secondary" onClick={() => setShown(!shown)}>
            {shown ? STARTED_COPY.hideIt : STARTED_COPY.showIt}
          </Button>
        )}
        {text === null ? null : (
          <Button size="sm" variant="secondary" loading={busy === 'release'} onClick={() => void answer('release')}>
            {STARTED_COPY.release}
          </Button>
        )}
        <Button size="sm" variant="secondary" loading={busy === 'drop'} onClick={() => void answer('drop')}>
          {STARTED_COPY.drop}
        </Button>
      </span>
      {atTerminal ? (
        <DoInTerminal
          command={{
            kind: 'atTerminal',
            call: { kind: 'eventsSessionSummary', answer: 'release', runId: hold.runId, stepId: hold.stepId },
          }}
          onCancel={() => setAtTerminal(false)}
          onDone={() => {
            setAtTerminal(false);
            onChanged();
          }}
        />
      ) : null}
      {problem === null ? null : (
        <span role="alert" className="text-danger">
          <UntrustedText text={problem} />
        </span>
      )}
    </span>
  );
}

/** What a started session's stage holds under its name (board: `#working`, `#ended`, `#needs`, `#held`, `#failed`). */
export function StartedStageBody({
  stage,
  item,
  work,
  context,
}: {
  stage: Stage;
  item: WorkItem;
  work: StartedWork;
  context: StoryContext;
}) {
  const native = work.native;
  if (native === null) return null;
  const show = native.show;
  const session = show?.session ?? native.session;
  const last = show === null ? null : lastRanTurn(show.turns);
  // A summary held counts here only when this work's own run holds it.
  const runs = runIdsOf(item.message);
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
  const area =
    stage.area === true && session !== null ? (
      <StartedArea session={session} show={show} work={work} item={item} context={context} />
    ) : null;
  const summary = show?.summary ?? null;
  switch (stage.kind) {
    case 'start-refused':
      return (
        <Failure
          code={native.facts.refused?.reason ?? null}
          runId={native.facts.refused?.runId ?? null}
          facts={native.facts}
          onChanged={work.reload}
        />
      );
    case 'session-started':
    case 'session-working':
      return (
        <>
          {lines}
          {area}
        </>
      );
    case 'turn-ended':
      return (
        <span className="mt-(--cue-space-1) flex flex-col gap-(--cue-space-3)">
          <TurnFiles show={show} failed={work.failed} />
          {summary === null || (session !== null && holdsForRuns(session, runs)) ? null : (
            <Summary summary={summary} message={item.message} />
          )}
          {area}
        </span>
      );
    case 'needs-you':
      return (
        <span className="mt-(--cue-space-1) flex flex-col gap-(--cue-space-3)">
          {show !== null && show.refused.length > 0 ? (
            <span className="text-fg">{wantedWords(show.refused, last?.refusedCount ?? show.refused.length)}</span>
          ) : null}
          {summary === null ? null : <Summary summary={summary} message={item.message} />}
          {area}
        </span>
      );
    case 'turn-failed':
      return (
        <span className="mt-(--cue-space-1) flex flex-col gap-(--cue-space-3)">
          <Failure
            code={session?.lastOutcome === 'failed' ? (last?.reason ?? null) : (session?.lastOutcome ?? null)}
            runId={session?.run ?? null}
            facts={native.facts}
            onChanged={work.reload}
          />
          {area}
        </span>
      );
    case 'turn-stopped':
      return (
        <span className="mt-(--cue-space-1) flex flex-col gap-(--cue-space-3)">
          {session?.lastOutcome === 'STOPPED_BY_YOU' || session?.lastOutcome === 'stopped' ? null : (
            <span className="text-fg-muted">{reasonWords(session?.lastOutcome ?? null).words}</span>
          )}
          {area}
        </span>
      );
    case 'summary-held':
      return <Held stage={stage} show={show} message={item.message} onChanged={work.reload} />;
    default:
      return null;
  }
}

// ── The session's area ─────────────────────────────────────────────────────────────────────────────────────────────

/** The longest a path stands in a line of the app's own words. */
const IN_LINE_MAX = 120;

/** What it wanted and was refused, as its area's last lines (board: "Not allowed to change … · Ask first"). */
function refusedLines(refused: readonly StartedRefusal[], mode: string): SessionLine[] {
  return refused.map((use, index) => ({
    key: `refused-${index}`,
    kind: 'did' as const,
    text: (
      <span className="text-warn">
        {STARTED_COPY.notAllowed(EDITING.has(use.tool) ? STARTED_COPY.change : `${STARTED_COPY.use} ${use.tool}`)}
        {use.path === null ? null : (
          <span className="font-mono text-(length:--cue-text-label)">
            <OutsideText text={use.path} oneLine={IN_LINE_MAX} />
          </span>
        )}
        {` · ${mode}`}
      </span>
    ),
  }));
}

/**
 * The session's area (§9.3; board's `.aw-sx`): Claude Code's mark, its worktree and a chip, then Stop while a turn runs
 * or Open session between turns, and ⋯; its transcript's last lines, newest last, Live while it works, and Show all.
 */
function StartedArea({
  session,
  show,
  work,
  item,
  context,
}: {
  session: StartedSession;
  show: StartedShow | null;
  work: StartedWork;
  item: WorkItem;
  context: StoryContext;
}) {
  const bridge = useBridge();
  const standing = standingOf(session, runIdsOf(item.message));
  const working = standing === 'working';
  const [all, setAll] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [card, setCard] = useState<'handover' | 'folder' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const mode = MODE_WORDS[session.mode];
  const transcript = show?.transcript.lines ?? [];
  const lines = [
    ...transcript.flatMap((line) => recordLine(line, working) ?? []),
    ...(working || show === null ? [] : refusedLines(show.refused, mode)),
  ];
  const last = show === null ? null : lastRanTurn(show.turns);
  // Once it has ended: when, and what it said last, as the transcript's own area says it.
  const activity: SessionActivity = {
    source: 'transcript',
    app: 'claude-code',
    lines: transcript,
    partial: show?.transcript.partial ?? false,
    busy: working,
    endedAt: last?.endedAt ?? null,
    open: null,
  };
  const stop = async () => {
    setStopping(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsSessionStop', session: session.id });
      if (result.status !== 'ok') setProblem(result.status === 'failed' ? result.message : STARTED_COPY.unread);
      work.reload();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setStopping(false);
    }
  };
  const chip = STARTED_AREA_WORDS[standing];
  const folder = folderWords(shownFolder(session.worktree, context.home));
  const actions = (
    <span className="ml-auto flex shrink-0 items-center gap-(--cue-space-1)">
      {working ? (
        <Button
          size="sm"
          variant="secondary"
          icon={Square}
          title={STARTED_COPY.stopTitle}
          loading={stopping}
          onClick={() => void stop()}
        >
          {STARTED_COPY.stop}
        </Button>
      ) : (
        <Button
          size="sm"
          variant={standing === 'needs' ? 'primary' : 'secondary'}
          icon={ExternalLink}
          title={STARTED_COPY.openTitle}
          onClick={() => setCard('handover')}
        >
          {STARTED_COPY.open}
        </Button>
      )}
      <RowMenu
        always
        label={STARTED_COPY.more}
        items={[
          // Only between turns, through the same card (§6.1).
          { label: STARTED_COPY.copyCommand, disabled: working, onSelect: () => setCard('handover') },
          { label: STARTED_COPY.openFolder, onSelect: () => setCard('folder') },
        ]}
      />
    </span>
  );
  return (
    <div
      className="mt-(--cue-space-2) flex flex-col gap-(--cue-space-2)"
      data-slot="started-session"
      data-standing={standing}
    >
      <SessionArea
        app={<AppMark client="claude-code" />}
        who={
          <>
            {STARTED_COPY.claudeCode}
            {' · '}
            <UntrustedText text={folder} />
          </>
        }
        state={chip}
        lines={lines}
        working={working}
        all={all}
        total={lines.length}
        onShowAll={setAll}
        ended={working || last === null ? null : endedLine(activity)}
        loading={show === null && work.failed === null}
        failed={
          show === null && work.failed !== null
            ? { message: <UntrustedText text={work.failed} />, onRetry: work.reload }
            : undefined
        }
        headerActions={actions}
      />
      {problem === null ? null : (
        <p role="alert" className="m-0 text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
      {card === 'handover' ? (
        <HandOverCard
          session={session}
          show={show}
          work={work}
          message={item.message}
          context={context}
          onClose={() => {
            setCard(null);
            work.reload();
          }}
        />
      ) : null}
      {card === 'folder' ? (
        <FolderCard session={session} show={show} work={work} context={context} onClose={() => setCard(null)} />
      ) : null}
    </div>
  );
}

/** The card's head: Claude Code's mark and name, and the worktree it works in. */
function CardHead({ session, context }: { session: StartedSession; context: StoryContext }) {
  return (
    <span className="flex min-w-0 items-center gap-(--cue-space-2)">
      <AppMark client="claude-code" />
      <span className="font-semibold text-fg">{STARTED_COPY.claudeCode}</span>
      <span className="min-w-0 truncate font-mono text-(length:--cue-text-label) text-fg-muted">
        <UntrustedText text={shownFolder(session.worktree, context.home)} />
      </span>
    </span>
  );
}

/** One fact of the card: its term, and what it is. */
function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-(length:--cue-text-ui) text-fg-muted">{term}</dt>
      <dd className="m-0 flex min-w-0 flex-wrap items-center gap-(--cue-space-2)">{children}</dd>
    </>
  );
}

/**
 * Open session's card (§6.1, `#handover`), in the design's order: the files it changed or made, what it wanted and was
 * refused, who steered it and whether the channel vouched for them, what Terminal gives it; then Cancel, Copy the
 * command and Open in Terminal. Either of the last two hands the session over first, in Rust (`resumeSession`), which
 * builds the command from the hand-over's own answer; this window sends only the session's id.
 */
function HandOverCard({
  session,
  show,
  work,
  message,
  context,
  onClose,
}: {
  session: StartedSession;
  show: StartedShow | null;
  work: StartedWork;
  message: JoinedMessage | null;
  context: StoryContext;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState<'copy' | 'open' | null>(null);
  const [outcome, setOutcome] = useState<TerminalOutcome | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Nothing is handed over before the person has seen what it changed: until the show is read, neither is offered.
  const unread = changesUnread(show, work.failed);
  const hand = async (copy: boolean) => {
    setBusy(copy ? 'copy' : 'open');
    setProblem(null);
    try {
      setOutcome(await bridge.openInTerminal({ kind: 'resumeSession', session: session.id, copy }));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(next: boolean) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Content width="md" closeLabel={STARTED_COPY.close} data-slot="handover-card">
        <Dialog.Title>{STARTED_COPY.handoverTitle}</Dialog.Title>
        <div className="flex flex-col gap-(--cue-space-3)">
          <CardHead session={session} context={context} />
          <dl className="m-0 grid grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-x-(--cue-space-3) gap-y-(--cue-space-2)">
            <Fact term={STARTED_COPY.files}>
              <TurnFiles show={show} failed={work.failed} />
              {unread === 'unread' ? (
                <Button size="sm" variant="ghost" onClick={work.reload}>
                  {STARTED_COPY.tryAgain}
                </Button>
              ) : null}
            </Fact>
            {show === null || show.refused.length === 0 ? null : (
              <Fact term={STARTED_COPY.wanted}>
                <Wanted refused={show.refused} />
              </Fact>
            )}
            <Fact term={STARTED_COPY.steeredBy}>
              <span>
                <Steerer message={message} />
              </span>
              <StatusMark tone={session.senderVerified ? 'ok' : 'neutral'}>
                {session.senderVerified ? STARTED_COPY.verified : STARTED_COPY.notVerified}
              </StatusMark>
            </Fact>
          </dl>
          <ul className="m-0 flex list-disc flex-col gap-(--cue-space-1) ps-(--cue-space-5) text-(length:--cue-text-ui) text-fg-muted">
            <li>{STARTED_COPY.inTerminal}</li>
            <li>{STARTED_COPY.planMode}</li>
            <li>{STARTED_COPY.noMoreWork}</li>
          </ul>
          {outcome === null ? null : <TerminalResult outcome={outcome} />}
          {problem === null ? null : (
            <p role="alert" className="m-0 text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
        </div>
        <Dialog.Footer>
          <Button variant="ghost" onClick={onClose}>
            {outcome === null ? COPY.cancel : STARTED_COPY.close}
          </Button>
          {outcome === null ? (
            <>
              <Button
                variant="secondary"
                title={STARTED_COPY.copyTitle}
                loading={busy === 'copy'}
                disabled={unread !== null}
                onClick={() => void hand(true)}
              >
                {STARTED_COPY.copyCommand}
              </Button>
              <Button
                variant="primary"
                loading={busy === 'open'}
                disabled={unread !== null}
                onClick={() => void hand(false)}
              >
                {STARTED_COPY.openInTerminal}
              </Button>
            </>
          ) : null}
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** Open its folder (§6.1): the changes first, then Finder — the worktree as the app's own read of the session gave it. */
function FolderCard({
  session,
  show,
  work,
  context,
  onClose,
}: {
  session: StartedSession;
  show: StartedShow | null;
  work: StartedWork;
  context: StoryContext;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The changes first (§6.1): until they are read, the folder is not opened from here.
  const unread = changesUnread(show, work.failed);
  const reveal = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await bridge.revealFolder(session.worktree);
      onClose();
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
      <Dialog.Content width="md" closeLabel={STARTED_COPY.close} data-slot="folder-card">
        <Dialog.Title>{STARTED_COPY.folderTitle}</Dialog.Title>
        <div className="flex flex-col gap-(--cue-space-3)">
          <CardHead session={session} context={context} />
          <span className="flex flex-wrap items-center gap-(--cue-space-2)">
            <TurnFiles show={show} failed={work.failed} />
            {unread === 'unread' ? (
              <Button size="sm" variant="ghost" onClick={work.reload}>
                {STARTED_COPY.tryAgain}
              </Button>
            ) : null}
          </span>
          {problem === null ? null : (
            <p role="alert" className="m-0 text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
        </div>
        <Dialog.Footer>
          <Button variant="ghost" onClick={onClose}>
            {COPY.cancel}
          </Button>
          <Button variant="primary" loading={busy} disabled={unread !== null} onClick={() => void reveal()}>
            {STARTED_COPY.openFolder}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
