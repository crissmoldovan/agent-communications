/**
 * One run of a workflow, in the editor's frame (screens rework design 2026-11-16, L7; board `workflow-run.html`): the
 * toolbar — back, "client-asks · run of 15 Nov, 22:17", where it stands as a dot and a word and the version it ran, which
 * way the graph reads, The message, and Cancel run… while it is live — then its steps down the left, each with its time
 * and what it came to; the canvas of the version it ran (`workflow show <id> --version <its version>`, never the newest
 * draft) at a readable zoom on the path it took; and the step selected down the right, in plain sections: what it waits
 * for and until when, the runs ahead of it, the session, what happens if it times out; or why it failed, after how many
 * tries, its delivery and what came next. The path is said once, on the canvas; no step's id is on the page (W1).
 *
 * While the run is live its record is read again every 2 seconds: the app opens no socket or stream. A run's records
 * carry no sender text; every line is the app's own words, a closed word the event service wrote, or the person's own (a
 * project's name, a step's label).
 */
import { AlertDialog, Button, Checkbox } from '@cueplusplus/ui';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { aliasOf, useAccountNames } from '../../account-aliases.ts';
import { useBridge } from '../../bridge-context.tsx';
import { CLAUDE_STREAM_COPY, isStreamOff, readSaysOff } from '../../claude-stream.ts';
import { StatusMark } from '../../components/ListItems.tsx';
import { LoadingSections } from '../../components/Loading.tsx';
import { RowMenu } from '../../components/RowMenu.tsx';
import { SessionArea } from '../../components/SessionArea.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { isLinearIssueLink } from '../../events-deliveries.ts';
import { judgeLine, readRuleShow, watches, whichMessages } from '../../events-rules.ts';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { errorMessage } from '../../ipc.ts';
import { useNavigate } from '../../navigation.tsx';
import { isObject, type Json, type JsonObject } from '../../rule-editor/model.ts';
import { useSessionActivity } from '../../session-reads.ts';
import { flowOfDocument, gateParts, partsText, stepSentence, stepTitle } from '../../workflows/canvas.ts';
import { GATE_TITLES, outcomeWords } from '../../workflows/copy.ts';
import { notTaken, type RunContext, type RunMark, runSteps, sessionOf } from '../../workflows/run-graph.ts';
import { isLive, NEEDS_YOU_IN_CLAUDE_STREAM, sessionWords } from '../../workflows/runs.ts';
import { type Output, type RunShowResultV1, type RunStepV1, readRunShow } from '../../workflows/types.ts';
import { AppMark, endedLine, recordLine, WORK_PAGE_COPY } from '../ActiveWorkPage.tsx';
import { messageStoryOpener } from '../events/DeliveryDetail.tsx';
import { Problem, Sentence } from '../events/parts.tsx';
import { DirectionSwitch } from './DirectionSwitch.tsx';
import { EditorFrame, FrameSection, StepHead } from './EditorFrame.tsx';
import { runStateWords, runWhen } from './page/facts.ts';
import { RunGraph } from './RunGraph.tsx';
import { StepWords } from './StepWords.tsx';
import { StepIcon } from './step-look.tsx';

/** How often a live run's record is read again (spec §11.2). */
export const RUN_POLL_MS = 2_000;

export const RUN_COPY = {
  title: (ruleId: string) => `A run of ${ruleId}`,
  heading: (ruleId: string, when: string) => `${ruleId} · run of ${when}`,
  aRun: 'A run',
  version: (version: number) => `version ${version}`,
  failedAt: (step: string) => `Failed at ${step}`,
  shadow: 'Shadow run',
  chained: 'Chained',
  steps: 'Its steps',
  theStep: 'The step',
  message: 'The message',
  more: 'More for this run',
  copyId: 'Copy the run’s id',
  cancel: 'Cancel run…',
  cancelTitle: 'Cancel this run?',
  cancelBody:
    'It stops here. Deliveries still waiting are cancelled, and so are the events it raised that have not been delivered. Nothing it already did is undone.',
  interrupt: 'Also stop the session’s turn now',
  cancelAction: 'Cancel the run',
  keep: 'Keep it running',
  cancelled: (deliveries: number, events: number) =>
    `Cancelled. ${deliveries === 1 ? '1 delivery' : `${deliveries} deliveries`} and ${events === 1 ? '1 event' : `${events} events`} were cancelled.`,
  interrupted: 'The session’s turn was stopped too.',
  unreadable: 'This run could not be read.',
  versionUnreadable: 'The version it ran could not be read, so its graph is not drawn.',
  notReached: 'not reached',
  waitingLine: (ahead: number | null) =>
    ahead === null || ahead === 0 ? 'waiting' : `waiting · ${ahead} run${ahead === 1 ? '' : 's'} ahead`,
  failedLine: (tries: number) => (tries > 1 ? `failed after ${tries} tries` : 'failed'),
  badgeNow: (ahead: number | null) => (ahead === null || ahead === 0 ? 'now' : `now · ${ahead} ahead`),
  badgeFailed: 'failed',
  sections: {
    waiting: 'Waiting',
    ahead: 'Ahead of it',
    session: 'The session',
    timesOut: 'If it times out',
    failed: 'Failed',
    lastAnswer: 'Its last answer',
    delivery: 'Its delivery',
    next: 'Then',
    done: 'Done',
    cameOut: 'Came out',
    notReached: 'Not reached',
    notTaken: 'Not taken',
  },
  since: (since: string, until: string | null) =>
    until === null ? `Since ${since}` : `Since ${since}, until ${until} at the latest`,
  ahead: (count: number) => (count === 1 ? '1 other run' : `${count} other runs`),
  tries: (at: string, tries: number) => (tries > 1 ? `${at}, after ${tries} tries` : `${at}, on the first try`),
  failedAfter: (tries: number, at: string) => (tries > 1 ? `After ${tries} tries, at ${at}` : `At ${at}`),
  openDelivery: 'Open in Deliveries ›',
  openSession: 'Open the session ›',
  closeSession: 'Hide the session',
  openLinear: 'Open in Linear ↗',
  issue: 'The issue',
  stopsHere: 'Stops here',
  notYet: 'This run hasn’t come to it.',
} as const;

/** A step's moment, to the second, as the steps' list says it. */
function stepTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** A moment to the minute, as the sections say it. */
function minuteTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** A step's last answer in words; its code only on hover (W1). */
function answerWords(code: string): string {
  if (isStreamOff(code)) return CLAUDE_STREAM_COPY.off;
  if (/RATE_LIMIT/u.test(code)) return 'Too many requests: it asked to wait before trying again.';
  if (code === 'SESSION_BUSY') return 'The session was busy.';
  if (code === 'NETWORK') return 'It could not be reached.';
  if (/AUTH|UNAUTHORI[SZ]ED|FORBIDDEN/u.test(code)) return 'It refused the sign-in.';
  if (/NOT_FOUND/u.test(code)) return 'What it was asked for wasn’t there.';
  return 'It didn’t work.';
}

/** What a run says of the gate it passed: it started, so each part let it through. */
const GATE_LINES = { condition: 'matched', judge: 'yes' } as const;

const MARK_TONE = {
  taken: 'ok',
  now: 'warn',
  failed: 'danger',
  'not-taken': 'neutral',
  'not-yet': 'neutral',
} as const satisfies Record<RunMark, string>;

/** A run's record, read again on `reload`; `null` when it is not a shape the app knows. */
function useRun(runId: string) {
  const call = useCall<unknown>({ kind: 'eventsRunShow', runId });
  const run = useMemo(():
    | { state: 'loading' }
    | { state: 'error'; message: string }
    | { state: 'ready'; run: RunShowResultV1 } => {
    if (call.result.state === 'loading') return { state: 'loading' };
    if (call.result.state === 'error') return { state: 'error', message: call.result.message };
    try {
      return { state: 'ready', run: readRunShow(call.result.value) };
    } catch {
      return { state: 'error', message: RUN_COPY.unreadable };
    }
  }, [call.result]);
  return { run, reload: call.reload };
}

/**
 * Reads the run again every 2 seconds while `live`, never two reads at a time, and stops when it is not: a run that
 * ended is read no more.
 */
function usePollWhileLive(reload: () => Promise<void>, live: boolean): void {
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  });
  useEffect(() => {
    if (!live) return;
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void latest.current().finally(() => {
        busy = false;
      });
    }, RUN_POLL_MS);
    return () => clearInterval(timer);
  }, [live]);
}

/** The version the run ran: its document, from `workflow show <id> --version <n>`. */
function useVersionDocument(run: RunShowResultV1 | null) {
  const call = useCall<unknown>(
    run === null ? null : { kind: 'eventsRuleShowVersion', ruleId: run.ruleId, version: run.ruleVersion },
  );
  return useMemo(():
    | { state: 'loading' }
    | { state: 'error'; message: string }
    | { state: 'ready'; document: JsonObject } => {
    if (call.result.state === 'loading') return { state: 'loading' };
    if (call.result.state === 'error') return { state: 'error', message: call.result.message };
    const versions = readRuleShow(call.result.value);
    const document = versions?.find((each) => each.version === run?.ruleVersion)?.document ?? null;
    return document === null
      ? { state: 'error', message: RUN_COPY.versionUnreadable }
      : { state: 'ready', document: document as JsonObject };
  }, [call.result, run?.ruleVersion]);
}

/** Cancel run…: asks first, and offers to stop the session's turn when one is running for it. */
function Cancel({ run, onCancelled }: { run: RunShowResultV1; onCancelled: (line: string) => Promise<void> }) {
  const bridge = useBridge();
  const [interrupt, setInterrupt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const turn = run.waiting?.kind === 'turn-end';
  const cancel = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsRunCancel', runId: run.runId, interrupt: turn && interrupt });
      if (result.status !== 'ok') {
        setProblem(result.status === 'failed' ? result.message : RUN_COPY.unreadable);
        return;
      }
      const data = (result.data ?? {}) as Record<string, unknown>;
      const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) ? value : 0);
      const line = [
        RUN_COPY.cancelled(count(data.cancelledDeliveries), count(data.cancelledEvents)),
        data.interrupted === true ? RUN_COPY.interrupted : null,
      ]
        .filter(Boolean)
        .join(' ');
      await onCancelled(line);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <AlertDialog.Root>
        <AlertDialog.Trigger
          render={
            <Button size="sm" variant="danger-outline" disabled={busy}>
              {RUN_COPY.cancel}
            </Button>
          }
        />
        <AlertDialog.Content>
          <AlertDialog.Title>{RUN_COPY.cancelTitle}</AlertDialog.Title>
          <AlertDialog.Description>{RUN_COPY.cancelBody}</AlertDialog.Description>
          {turn ? (
            <Checkbox
              label={RUN_COPY.interrupt}
              checked={interrupt}
              onCheckedChange={(checked: boolean) => setInterrupt(checked)}
            />
          ) : null}
          <AlertDialog.Footer>
            <AlertDialog.Cancel>{RUN_COPY.keep}</AlertDialog.Cancel>
            <AlertDialog.Action tone="danger" onClick={() => void cancel()}>
              {RUN_COPY.cancelAction}
            </AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
      {problem === null ? null : <Problem message={problem} />}
    </>
  );
}

/** The step a run stands at: the one it waits at or failed at, else the last it reached. */
function standingStep(run: RunShowResultV1): string | null {
  if (run.waiting !== null) return run.waiting.stepId;
  const failed = run.steps.find((step) => step.state === 'failed');
  if (failed !== undefined) return failed.stepId;
  const live = run.steps.find((step) => step.state === 'running' || step.state === 'waiting');
  if (live !== undefined) return live.stepId;
  return run.path.at(-1) ?? null;
}

/** Where a step's outcome leads, by the step's title, or that the run stops there. */
function leadsTo(document: JsonObject, step: JsonObject | undefined, outcome: string): string | null {
  if (step === undefined || !isObject(step.next)) return null;
  const next = step.next[outcome] ?? step.next.otherwise;
  if (typeof next !== 'string') return null;
  if (next === 'end') return RUN_COPY.stopsHere;
  const steps = flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, JsonObject>>;
  return stepTitle(document, steps[next]);
}

/** `sessions list`: the relay's entry for `relay` (a run's `sess_…`), its own session id and state; null when not there. */
function relayEntry(value: unknown, relay: string): { native: string | null; state: string | null } | null {
  if (typeof value !== 'object' || value === null || !Array.isArray((value as { sessions?: unknown }).sessions))
    return null;
  for (const each of (value as { sessions: unknown[] }).sessions) {
    if (typeof each !== 'object' || each === null) continue;
    const entry = each as Record<string, unknown>;
    if (entry.session !== relay) continue;
    return {
      native: typeof entry.nativeSession === 'string' && entry.nativeSession !== '' ? entry.nativeSession : null,
      state: typeof entry.state === 'string' ? entry.state : null,
    };
  }
  return null;
}

/**
 * The session's own area, opened from the run (screens rework §10, L5a): its last lines from Claude Stream's relay,
 * read by phase 8's reads (`useSessionActivity`, by the session's own id), followed while the run is live — on screen
 * only, never kept — and Open session where a read gives the link that opens it.
 */
function RunSessionArea({ native, live, who }: { native: string; live: boolean; who: string }) {
  const bridge = useBridge();
  const own = useSessionActivity({ key: null, sessionId: native, live });
  const [all, setAll] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const activity = own.read.state === 'ready' ? own.read.activity : null;
  const working = activity?.busy ?? live;
  const lines = (activity?.lines ?? []).flatMap((line) => recordLine(line, working) ?? []);
  const open = activity?.open ?? null;
  return (
    <div data-slot="run-session" className="flex flex-col gap-(--cue-space-2)">
      <SessionArea
        app={<AppMark client={activity?.app ?? null} />}
        who={<UntrustedText text={who} />}
        state={
          activity === null
            ? undefined
            : working
              ? { tone: 'accent', words: WORK_PAGE_COPY.working }
              : { tone: 'neutral', words: WORK_PAGE_COPY.ended }
        }
        lines={lines}
        working={working}
        all={all}
        total={lines.length}
        onShowAll={setAll}
        ended={activity === null || working ? null : endedLine(activity)}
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
      {problem === null ? null : <Problem message={problem} />}
    </div>
  );
}

/**
 * The session a step ran in (board `workflow-run.html`): its project, app and how it stands, and Open the session ›,
 * which opens its own area under it. Shown only where the relay still has that session — none found, no link — and
 * only from an event service with phase 8's reads; its list is read once, here, and kept nowhere. While Claude Stream is
 * off, the list says so, and the section says it in one line instead (design 2026-11-19-no-claude-stream-for-now §4).
 */
function SessionSection({
  project,
  provider,
  relay,
  live,
  needsYou,
}: {
  project: string | null;
  provider: Json | null;
  relay: string | null;
  live: boolean;
  needsYou: boolean;
}) {
  const bridge = useBridge();
  const { eventsVersion } = useAppData();
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const reads = relay !== null && supports(events, 'sessionReads');
  const [entry, setEntry] = useState<{ native: string | null; state: string | null } | null>(null);
  const [off, setOff] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setEntry(null);
    setOff(false);
    setOpen(false);
    if (!reads || relay === null) return;
    let alive = true;
    bridge.cli({ kind: 'eventsSessionsList' }).then(
      (result) => {
        if (!alive) return;
        if (readSaysOff(result)) setOff(true);
        else if (result.status === 'ok') setEntry(relayEntry(result.data, relay));
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [bridge, reads, relay]);
  const words = sessionWords(project, provider);
  const state = entry?.state === 'busy' ? 'busy' : entry?.state === 'idle' ? 'idle' : null;
  return (
    <FrameSection title={RUN_COPY.sections.session}>
      <UntrustedText text={[words, state].filter((each): each is string => each !== null).join(' · ')} />
      {off ? (
        <p data-slot="stream-off" className="m-0 text-fg-muted">
          {CLAUDE_STREAM_COPY.off}
        </p>
      ) : needsYou ? (
        <p className="m-0 font-medium text-warn">{NEEDS_YOU_IN_CLAUDE_STREAM}</p>
      ) : null}
      {entry?.native == null ? null : (
        <>
          <Button
            size="sm"
            variant="ghost"
            data-slot="open-session"
            aria-expanded={open}
            className="-ml-(--cue-space-2) self-start text-accent"
            onClick={() => setOpen(!open)}
          >
            {open ? RUN_COPY.closeSession : RUN_COPY.openSession}
          </Button>
          {open ? <RunSessionArea native={entry.native} live={live} who={words} /> : null}
        </>
      )}
    </FrameSection>
  );
}

/**
 * The issue a Linear step made (board `workflow-run.html`): its identifier, and Open in Linear ↗ only where the run
 * carries its address in the one shape the app's allowed links take (`isLinearIssueLink`, as `links.rs` checks it).
 */
function IssueSection({ output }: { output: Output | null }) {
  const bridge = useBridge();
  const [problem, setProblem] = useState<string | null>(null);
  const issue = isObject(output?.issue as Json) ? (output?.issue as JsonObject) : null;
  const identifier = typeof issue?.identifier === 'string' ? issue.identifier : null;
  const url = typeof issue?.url === 'string' && isLinearIssueLink(issue.url) ? issue.url : null;
  if (identifier === null) return null;
  return (
    <FrameSection title={RUN_COPY.issue}>
      <UntrustedText text={identifier} />
      {url === null ? null : (
        <Button
          size="sm"
          variant="ghost"
          data-slot="open-linear"
          className="-ml-(--cue-space-2) self-start text-accent"
          onClick={() => {
            setProblem(null);
            bridge.openLink(url).catch((error: unknown) => setProblem(errorMessage(error)));
          }}
        >
          {RUN_COPY.openLinear}
        </Button>
      )}
      {problem === null ? null : <Problem message={problem} />}
    </FrameSection>
  );
}

/** Whether a step runs in an agent session: it finds or starts one, delivers to one, or waits on one. */
function inSession(step: JsonObject | undefined): boolean {
  if (step === undefined) return false;
  if (step.kind === 'find-session' || step.kind === 'start-session') return true;
  if (step.kind === 'wait' && isObject(step.for)) return 'sessionIdle' in step.for || 'turnEnd' in step.for;
  return step.kind === 'deliver' && isObject(step.to) && Array.isArray(step.to.session);
}

/** What the right pane says of the step selected: plain sections, by where it stands in the run. */
function StepDetail({
  document,
  run,
  stepId,
  mark,
  onDelivery,
}: {
  document: JsonObject;
  run: RunShowResultV1;
  stepId: string;
  mark: RunMark;
  onDelivery: ((deliveryId: string) => void) | null;
}): ReactNode {
  const S = RUN_COPY.sections;
  const steps = flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, JsonObject>>;
  const step = steps[stepId];
  const record: RunStepV1 | undefined = run.steps.find((each) => each.stepId === stepId);
  const delivery =
    record?.deliveryId == null || onDelivery === null ? null : (
      <FrameSection title={S.delivery}>
        <Button
          size="sm"
          variant="ghost"
          className="-ml-(--cue-space-2)"
          onClick={() => onDelivery(record.deliveryId as string)}
        >
          {RUN_COPY.openDelivery}
        </Button>
      </FrameSection>
    );
  if (mark === 'now' && record !== undefined) {
    const waiting = run.waiting?.stepId === stepId ? run.waiting : null;
    const session = sessionOf(document, run, stepId);
    const since = record.wait?.since ?? record.startedAt;
    const until = record.wait?.wakeAt ?? null;
    return (
      <>
        <FrameSection title={S.waiting}>
          {since === null ? null : (
            <p className="m-0">{RUN_COPY.since(minuteTime(since), until === null ? null : minuteTime(until))}</p>
          )}
        </FrameSection>
        {waiting?.ahead == null || waiting.ahead === 0 ? null : (
          <FrameSection title={S.ahead}>{RUN_COPY.ahead(waiting.ahead)}</FrameSection>
        )}
        {session.project === null && session.provider === null ? null : (
          <SessionSection
            project={session.project}
            provider={session.provider}
            relay={session.session}
            live={isLive(run.state)}
            needsYou={waiting?.needsYouInClaudeStream === true}
          />
        )}
        {(() => {
          const then = leadsTo(document, step, 'timed-out');
          return then === null ? null : <FrameSection title={S.timesOut}>{then}</FrameSection>;
        })()}
      </>
    );
  }
  if (mark === 'failed' && record !== undefined) {
    const at = record.settledAt ?? record.startedAt;
    const after = run.path.slice(run.path.indexOf(stepId) + 1)[0];
    const next = after === undefined ? null : run.steps.find((each) => each.stepId === after);
    return (
      <>
        <FrameSection title={S.failed}>
          {at === null ? null : RUN_COPY.failedAfter(record.attempts, minuteTime(at))}
        </FrameSection>
        {record.lastErrorCode === null ? null : (
          <FrameSection title={S.lastAnswer}>
            <span title={record.lastErrorCode}>{answerWords(record.lastErrorCode)}</span>
          </FrameSection>
        )}
        {delivery}
        {next == null ? null : (
          <FrameSection title={S.next}>
            {`${stepTitle(document, steps[next.stepId])}${next.settledAt === null ? '' : `, at ${minuteTime(next.settledAt)}`}`}
          </FrameSection>
        )}
      </>
    );
  }
  if (mark === 'taken' && record !== undefined) {
    const at = record.settledAt ?? record.startedAt;
    const view = runSteps(document, run, { time: minuteTime, home: null }).find((each) => each.stepId === stepId);
    const session = inSession(step) ? sessionOf(document, run, stepId) : null;
    return (
      <>
        <FrameSection title={S.done}>{at === null ? null : RUN_COPY.tries(stepTime(at), record.attempts)}</FrameSection>
        {view?.line == null && record.outcome === null ? null : (
          <FrameSection title={S.cameOut}>
            <UntrustedText text={view?.line ?? outcomeWords(record.outcome ?? '')} />
          </FrameSection>
        )}
        <IssueSection output={record.output} />
        {session === null || session.session === null ? null : (
          <SessionSection
            project={session.project}
            provider={session.provider}
            relay={session.session}
            live={isLive(run.state)}
            needsYou={false}
          />
        )}
        {delivery}
      </>
    );
  }
  if (mark === 'not-taken') {
    const why = notTaken(document, run).find((each) => each.stepId === stepId)?.why ?? null;
    return <FrameSection title={S.notTaken}>{why === null ? null : <UntrustedText text={why} />}</FrameSection>;
  }
  return (
    <FrameSection title={S.notReached}>
      <span className="text-fg-muted">{RUN_COPY.notYet}</span>
    </FrameSection>
  );
}

export function RunView({ runId, onBack, backLabel }: { runId: string; onBack: () => void; backLabel: string }) {
  const bridge = useBridge();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const context: RunContext = useMemo(() => ({ time: stepTime, home }), [home]);
  const { run, reload } = useRun(runId);
  const names = useAccountNames();
  const shown = run.state === 'ready' ? run.run : null;
  usePollWhileLive(reload, shown !== null && isLive(shown.state));
  const version = useVersionDocument(shown);
  const [said, setSaid] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const navigate = useNavigate();
  const openStory = messageStoryOpener(shown?.eventId ?? null, navigate);
  const onCancelled = useCallback(
    async (line: string) => {
      setSaid(line);
      await reload();
    },
    [reload],
  );

  if (shown === null)
    return (
      <section aria-label={RUN_COPY.aRun} className="flex flex-col gap-(--cue-space-4) p-(--cue-space-4)">
        <div>
          <Button size="sm" variant="ghost" onClick={onBack}>
            <UntrustedText text={`← ${backLabel}`} />
          </Button>
        </div>
        {run.state === 'error' ? <Problem message={run.message} /> : <LoadingSections sections={2} />}
      </section>
    );

  const document = version.state === 'ready' ? version.document : null;
  // The gate it passed to start — what started it, which messages, its judge — then each step of the version.
  const gate =
    document === null
      ? []
      : gateParts(document)
          .filter((part) => part !== 'keep')
          .map((part) => ({
            stepId: `gate:${part}`,
            title: GATE_TITLES[part],
            label: null,
            mark: 'taken' as const,
            line: part === 'trigger' ? partsText(watches(document, (id) => aliasOf(names, id)).main) : GATE_LINES[part],
            at: shown.startedAt,
            attempts: 1,
          }));
  const steps = document === null ? [] : [...gate, ...runSteps(document, shown, context)];
  const drawn = (id: string | null) => id !== null && steps.some((each) => each.stepId === id);
  const standing = drawn(standingStep(shown)) ? standingStep(shown) : (shown.path.filter(drawn).at(-1) ?? null);
  const selected = picked ?? standing ?? steps[0]?.stepId ?? null;
  const selectedView = steps.find((each) => each.stepId === selected) ?? null;
  const failedStep = steps.find((each) => each.mark === 'failed') ?? null;
  const state =
    shown.state === 'failed' && failedStep !== null
      ? { tone: 'danger' as const, words: RUN_COPY.failedAt(failedStep.title) }
      : runStateWords(shown);
  const badge =
    standing === null
      ? null
      : shown.waiting?.stepId === standing
        ? { stepId: standing, words: RUN_COPY.badgeNow(shown.waiting.ahead) }
        : failedStep?.stepId === standing
          ? { stepId: standing, words: RUN_COPY.badgeFailed }
          : null;
  const record = (id: string) => shown.steps.find((each) => each.stepId === id);
  const lineOf = (stepId: string, mark: RunMark, line: string | null): string => {
    if (mark === 'not-yet' || mark === 'not-taken') return RUN_COPY.notReached;
    if (mark === 'now') return RUN_COPY.waitingLine(shown.waiting?.stepId === stepId ? shown.waiting.ahead : null);
    if (mark === 'failed') return RUN_COPY.failedLine(record(stepId)?.attempts ?? 1);
    return line ?? '';
  };
  const openDelivery =
    navigate === null ? null : (deliveryId: string) => navigate({ screen: 'deliveries', delivery: deliveryId });
  const facts = [
    RUN_COPY.version(shown.ruleVersion),
    shown.shadow ? RUN_COPY.shadow : null,
    shown.depth > 0 ? RUN_COPY.chained : null,
  ].filter((fact): fact is string => fact !== null);

  return (
    <EditorFrame
      slot="run"
      label={RUN_COPY.title(shown.ruleId)}
      back={{ label: backLabel, onBack }}
      title={RUN_COPY.heading(shown.ruleId, runWhen(shown.startedAt))}
      state={state}
      facts={facts}
      actions={
        <>
          {document === null ? null : <DirectionSwitch words />}
          {openStory === null ? null : (
            <Button size="sm" onClick={openStory}>
              {RUN_COPY.message}
            </Button>
          )}
          {isLive(shown.state) ? (
            <Cancel run={shown} onCancelled={onCancelled} />
          ) : (
            <RowMenu
              always
              label={RUN_COPY.more}
              items={[
                { label: RUN_COPY.copyId, onSelect: () => void bridge.copyText(shown.runId).catch(() => undefined) },
              ]}
            />
          )}
        </>
      }
      leftLabel={RUN_COPY.steps}
      left={
        <ol data-slot="run-steps" className="m-0 flex list-none flex-col gap-(--cue-space-1) p-0">
          {steps.map((step) => (
            <li key={step.stepId}>
              <button
                type="button"
                data-run-step={step.stepId}
                data-run={step.mark}
                aria-current={step.stepId === selected ? 'true' : undefined}
                onClick={() => setPicked(step.stepId)}
                className={`flex w-full cursor-pointer flex-col gap-(--cue-space-1) rounded-control border-0 px-(--cue-space-3) py-(--cue-space-2) text-left ${step.stepId === selected ? 'bg-(--cue-accent-soft)' : 'bg-transparent hover:bg-surface-2'} ${step.mark === 'not-yet' || step.mark === 'not-taken' ? 'text-fg-subtle' : 'text-fg'}`}
              >
                <span className="flex min-w-0 items-baseline gap-(--cue-space-2)">
                  <span aria-hidden="true" className="self-center">
                    <StatusMark tone={MARK_TONE[step.mark]}>{null}</StatusMark>
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{step.title}</span>
                  {step.at === null ? null : (
                    <time
                      dateTime={new Date(step.at).toISOString()}
                      className="shrink-0 text-(length:--cue-text-label) text-fg-subtle tabular-nums"
                    >
                      {step.mark === 'now' ? `since ${minuteTime(step.at)}` : stepTime(step.at)}
                    </time>
                  )}
                </span>
                <span className="truncate pl-(--cue-space-4) text-(length:--cue-text-ui) text-fg-muted">
                  <UntrustedText text={lineOf(step.stepId, step.mark, step.line)} />
                </span>
              </button>
            </li>
          ))}
        </ol>
      }
      center={
        version.state === 'error' ? (
          <Problem message={version.message} />
        ) : document === null ? (
          <LoadingSections sections={1} />
        ) : (
          <RunGraph
            document={document}
            run={shown}
            context={context}
            selected={selected}
            onPick={setPicked}
            badge={badge}
            names={names}
          />
        )
      }
      rightLabel={RUN_COPY.theStep}
      right={
        <>
          {said === null ? null : (
            <p role="status" className="m-0 text-fg">
              {said}
            </p>
          )}
          {document === null || selected === null || selectedView === null ? null : selected.startsWith('gate:') ? (
            <>
              <StepHead
                title={selectedView.title}
                sentence={
                  <Sentence
                    parts={
                      selected === 'gate:trigger'
                        ? watches(document, (id) => aliasOf(names, id)).main
                        : selected === 'gate:condition'
                          ? whichMessages(document).main
                          : judgeLine(document).main
                    }
                    names={names}
                  />
                }
              />
              <FrameSection title={RUN_COPY.sections.done}>{stepTime(shown.startedAt)}</FrameSection>
              {selectedView.line === null ? null : (
                <FrameSection title={RUN_COPY.sections.cameOut}>
                  <UntrustedText text={selectedView.line} />
                </FrameSection>
              )}
            </>
          ) : (
            <>
              <StepHead
                icon={<StepIcon document={document} stepId={selected} />}
                title={selectedView.title}
                sentence={<StepWords parts={stepSentence(document, selected)} names={names} />}
              />
              <StepDetail
                document={document}
                run={shown}
                stepId={selected}
                mark={selectedView.mark}
                onDelivery={openDelivery}
              />
            </>
          )}
        </>
      }
    />
  );
}
