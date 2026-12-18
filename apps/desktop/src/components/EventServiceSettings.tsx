/**
 * Settings → Event service (0.37 test round 3, spec §5.2): what was Events → Service, the second section of Settings,
 * after This app. Three parts, in the order the 0.34.0 board drew them: whether the service watches the person's
 * accounts, the app's switch for running it, and what the words mean.
 *
 * Watching your accounts (0.34.0 design B4, the approved board `EventsService.dc.html`): a chip saying whether the event
 * service watches the person's accounts, and the action beside it. What a state means is the chip's hover (screen text
 * design 2026-11-13, T2); only On says which accounts it watches, beneath the row's name.
 *
 * - **Switched off** — running, but not watching: **Switch on…** prepares the standing approval that starts collection
 *   (`enable-all`), reads its preview (`approval view`, without its challenge), and shows which rules would start. On
 *   macOS the person approves it here, and only that press runs `collection approve <approval> --digest <digest>`, for
 *   the approval Rust recorded for this `enable-all` and nothing else. Where the app cannot attest the person (Windows
 *   and Linux), or when the event service refuses it for that reason, the person approves it at a terminal instead:
 *   the events service's `approve <approval-id>`, which shows the preview there and asks for its challenge. Cancel, or
 *   leaving before the terminal opened, revokes the approval.
 * - **On** — Pause, which applies at once, and **Switch off** (`disable-all`), a tightening applied at once once the
 *   person confirms, whose own sentence (`said`) is the line that follows.
 * - **Paused** — Resume, which applies at once, and Switch off.
 *
 * Switching on in the app and Switch off need an event service that has them (`collectionSwitch`); one with the rule
 * editor but older still prepares Switch on…, which is then approved in Terminal, and offers no Switch off.
 */
import { AlertDialog, Button, Chip, DescriptionList, Panel, Spinner, Switch } from '@cueplusplus/ui';
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { aliasOf } from '../account-aliases.ts';
import { useBridge } from '../bridge-context.tsx';
import { COPY, needsLine } from '../copy.ts';
import { type Loadable, useAppData } from '../data.tsx';
import { accountIdsOf, type TargetView, targetsOf } from '../events-rules.ts';
import { GATES, supports } from '../gates.ts';
import { useChange } from '../hooks/use-change.ts';
import {
  type Call,
  type CliResult,
  type EventServiceState,
  type EventServiceStatus,
  errorMessage,
  type TerminalOutcome,
} from '../ipc.ts';
import { isMac } from '../platform.ts';
import { readActivation } from '../rule-editor/submit.ts';
import { type EventsLists, readVersions, useEventsLists } from '../screens/events/lists.ts';
import { AT_TERMINAL_COPY, refusedAsUnattested } from './DoInTerminal.tsx';
import { LoadingLine, LoadingPanelRows } from './Loading.tsx';
import { OWNER_NOT_CONFIRMED, OwnerConfirming } from './OwnerConfirming.tsx';
import { PartHeading, PartHelp, StatusTip } from './PartHeading.tsx';
import type { ScreenPart } from './ScreenParts.tsx';
import { ScreenState } from './ScreenState.tsx';
import { TerminalResult } from './TerminalResult.tsx';
import { UntrustedText } from './UntrustedText.tsx';
import { Ago, When } from './When.tsx';

/** The section's words, as the board has them. */
export const WATCH_COPY = {
  title: 'Watching your accounts',
  stopped: 'Not running',
  stoppedSay: "The event service isn't running on this Mac, so nothing is watched and no workflow does anything.",
  off: 'Switched off',
  offSay: "The event service is running, but it isn't watching your accounts, so no workflow does anything.",
  on: 'On',
  paused: 'Paused',
  pausedSay: 'Not watching; nothing new is collected. Your workflows, the Queue and anything waiting are kept.',
  switchOn: 'Switch on…',
  switchOff: 'Switch off',
  pause: 'Pause',
  resume: 'Resume',
  pausedSaid: 'Paused at once.',
  resumedSaid: 'Resumed at once.',
  askTitle: 'Switch on watching? Approve it',
  rulesStart: 'The workflows that would start:',
  noRules: 'No workflow is on yet, so switching on watches nothing until you switch one on.',
  approve: 'Approve',
  cancel: 'Cancel',
  cancelled: 'Cancelled: nothing was changed. Watching stays off.',
  notSwitchedOn: 'Not switched on',
  seeAgain: 'Press Switch on… to see its preview again.',
  unreadable: 'What switching on covers could not be read.',
  notApplied: 'That was not applied.',
  notRevoked: 'The approval was not revoked',
  offTitle: 'Switch off watching?',
  offConfirm:
    "Your workflows are kept, but none of them does anything until you switch watching on again and approve it. Deliveries not yet sent, the Queue's items, the dry-run log and approvals not yet given are cleared, and each lane's session is unbound.",
  offSaid: 'Switched off.',
  updateToSwitch: 'Update agent-communications to switch watching on here.',
  unreadableStatus: 'The status could not be read.',
  whileStarting: 'Watching begins once the event service is running.',
  whileStopping: 'The event service is stopping, so nothing is watched.',
  slow: 'The event service is slow to answer, so where watching stands isn’t known yet. Checking again…',
} as const;

/** What the words in this section mean, as the board's card says them. */
export const WORDS_COPY = {
  title: 'What the words here mean',
  words: [
    ['Running', 'The program is open on this Mac. On its own, it does nothing with your mail or Slack.'],
    ['Watching', 'It reads new messages in the accounts your workflows name, so the workflows can act on them.'],
    ['Paused', 'Watching stops for a while. Your workflows, the Queue and anything waiting are kept.'],
    ['Switched off', 'No workflow acts until you switch watching on again, and approve it.'],
  ],
} as const;

/** Names in a sentence: "a", "a and b", "a, b and c". */
export function inWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** `Watching <accounts>. <n> rules active.` — "your accounts" where none is known. */
export function watchingLine(accounts: readonly string[], rules: number | null): string {
  const watching = accounts.length === 0 ? 'Watching your accounts.' : `Watching ${inWords(accounts)}.`;
  if (rules === null) return watching;
  return `${watching} ${rules} ${rules === 1 ? 'workflow' : 'workflows'} active.`;
}

/** `Switching on lets your workflows watch <accounts> for new messages.` */
export function switchOnLine(accounts: readonly string[]): string {
  return `Switching on lets your workflows watch ${accounts.length === 0 ? 'your accounts' : inWords(accounts)} for new messages.`;
}

/** `Approved. Your workflows are watching <accounts>.` */
export function approvedLine(accounts: readonly string[]): string {
  return `Approved. Your workflows are watching ${accounts.length === 0 ? 'your accounts' : inWords(accounts)}.`;
}

/** Where a target sends each match, in words to follow a rule's name. */
const GOES: Readonly<Record<TargetView['kind'], string>> = {
  'dry-run': 'writes each match to the dry-run log, for you to read',
  queue: 'adds each match to the Queue, for an agent to work through',
  session: 'hands each match to an agent session',
  webhook: 'sends each match to a webhook',
  sse: 'streams each match to a listener on this Mac',
  linear: 'adds a Linear issue for each match',
  other: 'passes each match on',
};

function goes(target: TargetView): string {
  return target.kind === 'webhook' && target.host !== null ? `${GOES.webhook} at ${target.host}` : GOES[target.kind];
}

type Watch = 'stopped' | 'off' | 'on' | 'paused';
type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `EventsDaemonStatus`, as one word: whether the service runs, and whether it watches. Null when it is not a status. */
export function watchOf(value: unknown): Watch | null {
  if (!isRecord(value) || typeof value.owner !== 'string') return null;
  if (value.owner !== 'running') return 'stopped';
  if (value.enabled !== true) return 'off';
  return value.paused === true ? 'paused' : 'on';
}

/** One rule version's document, once its rule's versions are read. */
function documentAt(lists: EventsLists, ruleId: string, version: number | null) {
  const versions = readVersions(lists, ruleId);
  if (versions === null) return null;
  const found =
    version === null
      ? versions.find((each) => each.state === 'active')
      : versions.find((each) => each.version === version);
  return found?.document ?? null;
}

/** The accounts some rule versions watch, by alias, each once, in order. */
function accountsOf(lists: EventsLists, rules: readonly { ruleId: string; version: number | null }[]): string[] {
  const ids = rules.flatMap((rule) => accountIdsOf(documentAt(lists, rule.ruleId, rule.version)));
  return [...new Set(ids.map((id) => aliasOf(lists.names, id)))];
}

/** The rules that are on, as the Rules tab reads them; null while the list is not read. */
function rulesOn(lists: EventsLists): { ruleId: string; version: number | null }[] | null {
  if (lists.rules.state !== 'ready') return null;
  return lists.rules.value.filter((rule) => rule.status === 'on').map((rule) => ({ ruleId: rule.id, version: null }));
}

/** The rule versions switching on would start, from its own preview. Null when it is not a ready view of switching on. */
export function readSwitchOnPreview(data: unknown): { ruleId: string; version: number }[] | null {
  if (!isRecord(data) || data.kind !== 'READY' || !isRecord(data.preview)) return null;
  const { preview } = data;
  if (preview.kind !== 'enable-all' || !Array.isArray(preview.ruleVersions)) return null;
  return preview.ruleVersions.flatMap((entry) =>
    isRecord(entry) &&
    typeof entry.ruleId === 'string' &&
    entry.ruleId !== '' &&
    typeof entry.ruleVersion === 'number' &&
    Number.isSafeInteger(entry.ruleVersion)
      ? [{ ruleId: entry.ruleId, version: entry.ruleVersion }]
      : [],
  );
}

/** Whether the event service refused the app's approval because it cannot attest the person here (its words say so). */
function refusedForTerminal(result: Extract<CliResult, { status: 'failed' }>): boolean {
  return refusedAsUnattested(result.code) || /\battests\b/u.test(result.message);
}

/** A failure's words, and its hint after them. */
function sayFailed(prefix: string, result: CliResult): string {
  if (result.status !== 'failed') return prefix;
  return [`${prefix}: ${result.message}`, result.hint].filter(Boolean).join(' ');
}

/** Switching on, prepared and waiting for the person. */
interface PreparedSwitch {
  approvalId: string;
  digest: string;
  rules: { ruleId: string; version: number }[];
}

/** A line the section says after an action: what it came to, as a success or as news. */
type Said = { text: string; tone: 'ok' | 'neutral' };

/**
 * Switching on's preview and its approval: in the app, where the app attests the person, else at a terminal. Left
 * behind — another tab, another screen — it revokes its approval a moment after it goes, as `ChangePreview` does, unless
 * Approve, Cancel or the terminal already has it.
 */
function SwitchOnReview({
  review,
  lists,
  inApp,
  onApproved,
  onClosed,
}: {
  review: PreparedSwitch;
  lists: EventsLists;
  inApp: boolean;
  onApproved: () => void;
  /** Closed: cancelled, refused, or approved at the terminal; what to say then. */
  onClosed: (said: Said | null, problem: string | null) => void;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [atTerminal, setAtTerminal] = useState(!inApp);
  const [opened, setOpened] = useState<TerminalOutcome | null>(null);
  const handled = useRef(false);
  const mounted = useRef(false);
  const { approvalId, digest } = review;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTimeout(() => {
        if (mounted.current || handled.current) return;
        handled.current = true;
        bridge.revokePreview(approvalId).catch(() => undefined);
      }, 0);
    };
  }, [bridge, approvalId]);

  const approve = async () => {
    setBusy(true);
    // On a Mac, macOS asks for the device's owner first (`approval_set.rs`).
    setAsking(isMac());
    setProblem(null);
    handled.current = true;
    try {
      const result = await bridge.cli({ kind: 'eventsCollectionApprove', approvalId, digest });
      if (result.status === 'ok') {
        onApproved();
        return;
      }
      if (result.status === 'failed' && OWNER_NOT_CONFIRMED.includes(result.code)) {
        // macOS didn't confirm it was you: nothing ran, and it still waits for Approve again or Cancel.
        handled.current = false;
        setProblem(result.message);
        return;
      }
      if (result.status === 'failed' && refusedForTerminal(result)) {
        // Nothing attests the app here: the approval is the terminal's, and still this preview's to cancel.
        handled.current = false;
        setAtTerminal(true);
        setProblem(sayFailed(WATCH_COPY.notSwitchedOn, result));
        return;
      }
      // Refused for another reason — what switching on covers changed, or the approval went: prepare it again.
      bridge.revokePreview(approvalId).catch(() => undefined);
      onClosed(null, `${sayFailed(WATCH_COPY.notSwitchedOn, result)} ${WATCH_COPY.seeAgain}`);
    } catch (error) {
      handled.current = false;
      setProblem(`${WATCH_COPY.notSwitchedOn}: ${errorMessage(error)}`);
    } finally {
      if (mounted.current) {
        setBusy(false);
        setAsking(false);
      }
    }
  };

  const approveInTerminal = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const outcome = await bridge.openInTerminal({ kind: 'ruleApprove', approvalId });
      // The approval is the terminal's now: leaving no longer revokes it.
      handled.current = true;
      setOpened(outcome);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    setProblem(null);
    handled.current = true;
    try {
      const result = await bridge.revokePreview(approvalId);
      if (result.status === 'ok') {
        onClosed({ text: WATCH_COPY.cancelled, tone: 'neutral' }, null);
        return;
      }
      handled.current = false;
      setProblem(sayFailed(WATCH_COPY.notRevoked, result));
    } catch (error) {
      handled.current = false;
      setProblem(`${WATCH_COPY.notRevoked}: ${errorMessage(error)}`);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const accounts = accountsOf(lists, review.rules);
  return (
    <section
      aria-label={WATCH_COPY.askTitle}
      data-slot="switch-on"
      className="flex flex-col gap-(--cue-space-3) rounded-control bg-surface-2 p-(--cue-space-4)"
    >
      <div className="flex flex-col gap-(--cue-space-1)">
        <h3 className="font-semibold text-fg">{WATCH_COPY.askTitle}</h3>
        <p className="text-fg-muted">
          <UntrustedText
            text={review.rules.length === 0 ? WATCH_COPY.noRules : `${switchOnLine(accounts)} ${WATCH_COPY.rulesStart}`}
          />
        </p>
      </div>
      {review.rules.length === 0 ? null : (
        <ul className="flex flex-col gap-(--cue-space-1) rounded-control bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)">
          {review.rules.map((rule) => {
            const document = documentAt(lists, rule.ruleId, rule.version);
            const where = targetsOf(document).map(goes);
            const parts = [
              accountIdsOf(document)
                .map((id) => aliasOf(lists.names, id))
                .join(', '),
              where.join(' and '),
            ].filter((part) => part !== '');
            return (
              <li key={`${rule.ruleId}@${rule.version}`} data-rule-start={rule.ruleId}>
                <span className="font-medium text-fg">
                  <UntrustedText text={rule.ruleId} />
                </span>
                {parts.length === 0 ? null : (
                  <span className="text-fg-muted">
                    {' '}
                    <UntrustedText text={`· ${parts.join(' · ')}`} />
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {atTerminal ? (
        <div data-slot="at-terminal" className="flex flex-col gap-(--cue-space-2)">
          <p className="text-fg-muted">{AT_TERMINAL_COPY.why}</p>
          {opened === null ? (
            <div className="flex flex-wrap items-center gap-(--cue-space-2)">
              <Button size="sm" variant="primary" loading={busy} onClick={() => void approveInTerminal()}>
                {AT_TERMINAL_COPY.doIt}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void cancel()}>
                {WATCH_COPY.cancel}
              </Button>
            </div>
          ) : (
            <>
              <TerminalResult outcome={opened} />
              <p className="text-fg-muted">{AT_TERMINAL_COPY.after}</p>
              <div>
                <Button size="sm" onClick={() => onClosed(null, null)}>
                  {AT_TERMINAL_COPY.done}
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-(--cue-space-2)">
          <Button size="sm" variant="primary" loading={busy} onClick={() => void approve()}>
            {WATCH_COPY.approve}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void cancel()}>
            {WATCH_COPY.cancel}
          </Button>
        </div>
      )}
      {asking ? <OwnerConfirming /> : null}
      {problem === null ? null : (
        <p role="alert" className="text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
    </section>
  );
}

/** Switch off, which asks first: only its own Switch off runs `confirm`; Cancel, Escape or closing it runs nothing. */
function SwitchOff({ disabled, confirm }: { disabled: boolean; confirm: () => void }) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger
        render={
          <Button size="sm" variant="ghost" disabled={disabled}>
            {WATCH_COPY.switchOff}
          </Button>
        }
      />
      <AlertDialog.Content>
        <AlertDialog.Title>{WATCH_COPY.offTitle}</AlertDialog.Title>
        <AlertDialog.Description>{WATCH_COPY.offConfirm}</AlertDialog.Description>
        <AlertDialog.Footer>
          <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
          <AlertDialog.Action tone="danger" onClick={confirm}>
            {WATCH_COPY.switchOff}
          </AlertDialog.Action>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}

/**
 * How watching stands, as its row shows it: a word in a chip and what it means on its hover; or, with no word to say —
 * slow, still reading, unreadable — a line beneath the name; its buttons, and what opens below.
 */
interface WatchView {
  word?: string;
  tone?: 'ok' | 'warn' | 'neutral';
  say?: string;
  body?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
}

/**
 * Watching's row, as the board draws it (sub-navigation design, board `Settings`): its name on the left, the state's
 * word in a chip and the buttons that change it on the right, on the row's first line; then what opens below it, such as
 * switching on's preview.
 */
function WatchRow({ view }: { view: WatchView }) {
  const chip =
    view.word === undefined ? null : (
      <span data-slot="watch-state">
        <Chip tone={view.tone ?? 'neutral'} variant="tinted">
          {view.word}
        </Chip>
      </span>
    );
  return (
    <>
      <div className="flex flex-wrap items-start gap-x-(--cue-space-3) gap-y-(--cue-space-2)">
        <div className="flex min-w-0 flex-[1_1_14rem] flex-col gap-(--cue-space-1)">
          <span className="font-medium text-fg">{WATCH_COPY.title}</span>
          {view.body === undefined ? null : <div className="text-fg-muted">{view.body}</div>}
        </div>
        {chip === null && view.actions === undefined ? null : (
          <div className="ml-auto flex flex-wrap items-center gap-(--cue-space-2)">
            {chip === null || view.say === undefined ? chip : <StatusTip say={view.say}>{chip}</StatusTip>}
            {view.actions}
          </div>
        )}
      </div>
      {view.below}
    </>
  );
}

/**
 * The section: the status, polled with the shared data; what it means; and the one action that changes it. `version` is
 * the events service's own, as the Judges section reads it.
 */
export function Watching({ lists, version }: { lists: EventsLists; version: Loadable<string> }) {
  const { events, refresh, eventService } = useAppData();
  const bridge = useBridge();
  const { run } = useChange();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [review, setReview] = useState<PreparedSwitch | null>(null);

  const installed = version.state === 'ready' ? version.value : null;
  const canPrepare = installed !== null && supports(installed, 'ruleEditor');
  const switchHere = installed !== null && supports(installed, 'collectionSwitch');

  const done = async (next: Said | null, failed: string | null) => {
    setSaid(next);
    setProblem(failed);
    await refresh('events');
  };

  // Pause, Resume and Switch off apply at once: each says what it came to, and the status is read again.
  const act = async (call: Call, success: (data: unknown) => string) => {
    setBusy(true);
    setSaid(null);
    setProblem(null);
    const result = await run(call);
    if (result.state === 'applied') await done({ text: success(result.data), tone: 'ok' }, null);
    else if (result.state === 'failed') await done(null, [result.message, result.hint].filter(Boolean).join(' '));
    else await done(null, WATCH_COPY.notApplied);
    setBusy(false);
  };

  // Not prepared: why, and the status read again, since another session may have switched it on meanwhile.
  const fail = async (message: string) => {
    setProblem(message);
    setBusy(false);
    await refresh('events');
  };

  // Switch on…: prepare, then read what it covers from its own preview. Nothing is approved until the person presses.
  const prepare = async () => {
    setBusy(true);
    setSaid(null);
    setProblem(null);
    try {
      const prepared = await bridge.cli({ kind: 'eventsEnableAll' });
      if (prepared.status !== 'ok') return fail(sayFailed(WATCH_COPY.notSwitchedOn, prepared));
      const activation = readActivation(prepared.data);
      if (activation === null) return fail(WATCH_COPY.unreadable);
      const viewed = await bridge.cli({ kind: 'eventsApprovalView', ...activation });
      const rules = viewed.status === 'ok' ? readSwitchOnPreview(viewed.data) : null;
      if (rules === null) {
        await bridge.revokePreview(activation.approvalId).catch(() => undefined);
        return fail(viewed.status === 'failed' ? sayFailed(WATCH_COPY.unreadable, viewed) : WATCH_COPY.unreadable);
      }
      setReview({ ...activation, rules });
      setBusy(false);
    } catch (error) {
      await fail(`${WATCH_COPY.notSwitchedOn}: ${errorMessage(error)}`);
    }
  };

  const watch = events !== 'absent' && events.state === 'ready' ? watchOf(events.value) : null;
  // Switched on or stopped meanwhile — here, at a terminal, or by an agent: a preview left open no longer applies.
  useEffect(() => {
    if (watch !== null && watch !== 'off') setReview(null);
  }, [watch]);

  // Watching follows the service the switch runs (owner feedback 2026-10-30: the switch said "Starting…" while this
  // said the status could not be read): while it is not running, nothing is asked of it, and the row says why.
  const service = eventService !== 'absent' && eventService.state === 'ready' ? eventService.value : null;
  const serviceStatus = service === null || !service.available ? null : service.status;
  const running = serviceStatus === null || serviceStatus === 'running';
  // Once it runs, it is asked again at once; and a read that ran out of time while it runs is asked again soon.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the service reaching running is what reads it again.
  useEffect(() => {
    if (serviceStatus === 'running') void refresh('events');
  }, [serviceStatus]);
  // Only a read that ran out of time is slow; any other failure is said as it is, below.
  const slow = running && events !== 'absent' && events.state === 'error' && events.code === 'APP_TIMEOUT';
  useEffect(() => {
    if (!slow) return;
    const again = setTimeout(() => void refresh('events'), SLOW_AGAIN_MS);
    return () => clearTimeout(again);
  }, [slow, refresh]);

  if (events === 'absent') return null;
  const on = rulesOn(lists);

  const watchView = (): WatchView => {
    if (!running) return { word: WATCH_COPY.stopped, say: notRunningLine(serviceStatus) };
    if (slow) return { body: <span role="status">{WATCH_COPY.slow}</span> };
    if (events.state !== 'ready') {
      return {
        body: (
          <ScreenState value={events} loading={<LoadingLine wide />}>
            {() => null}
          </ScreenState>
        ),
      };
    }
    const state = watchOf(events.value);
    if (state === null) {
      return {
        body: (
          <span role="alert" className="text-danger">
            {WATCH_COPY.unreadableStatus}
          </span>
        ),
      };
    }
    if (state === 'stopped') return { word: WATCH_COPY.stopped, say: WATCH_COPY.stoppedSay };
    if (state === 'off') {
      return {
        word: WATCH_COPY.off,
        say: WATCH_COPY.offSay,
        actions:
          review === null && canPrepare ? (
            <Button size="sm" variant="primary" loading={busy} onClick={() => void prepare()}>
              {WATCH_COPY.switchOn}
            </Button>
          ) : undefined,
        below:
          review !== null ? (
            <SwitchOnReview
              review={review}
              lists={lists}
              inApp={switchHere && isMac()}
              onApproved={() => {
                setReview(null);
                void done({ text: approvedLine(accountsOf(lists, review.rules)), tone: 'ok' }, null);
              }}
              onClosed={(next, failed) => {
                setReview(null);
                void done(next, failed);
              }}
            />
          ) : !canPrepare && installed !== null ? (
            <div className="flex flex-col gap-(--cue-space-1)">
              <p className="text-fg">{WATCH_COPY.updateToSwitch}</p>
              <p className="text-fg-muted">{needsLine(GATES.ruleEditor, installed)}</p>
            </div>
          ) : undefined,
      };
    }
    const offButton = switchHere ? (
      <SwitchOff
        disabled={busy}
        confirm={() =>
          void act({ kind: 'eventsDisableAll' }, (data) =>
            isRecord(data) && typeof data.said === 'string' && data.said !== '' ? data.said : WATCH_COPY.offSaid,
          )
        }
      />
    ) : null;
    if (state === 'on') {
      return {
        word: WATCH_COPY.on,
        tone: 'ok',
        body: <UntrustedText text={watchingLine(on === null ? [] : accountsOf(lists, on), on?.length ?? null)} />,
        actions: (
          <>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void act({ kind: 'eventsPause' }, () => WATCH_COPY.pausedSaid)}
            >
              {WATCH_COPY.pause}
            </Button>
            {offButton}
          </>
        ),
      };
    }
    return {
      word: WATCH_COPY.paused,
      tone: 'warn',
      say: WATCH_COPY.pausedSay,
      actions: (
        <>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void act({ kind: 'eventsResume' }, () => WATCH_COPY.resumedSaid)}
          >
            {WATCH_COPY.resume}
          </Button>
          {offButton}
        </>
      ),
    };
  };

  return (
    <section aria-label={WATCH_COPY.title}>
      <div className="flex flex-col gap-(--cue-space-3)">
        <WatchRow view={watchView()} />
        {said === null ? null : (
          <p
            role="status"
            className={`rounded-control px-(--cue-space-3) py-(--cue-space-2) text-fg ${said.tone === 'ok' ? 'bg-(color:--cue-ok-soft)' : 'bg-surface-2'}`}
          >
            <UntrustedText text={said.text} />
          </p>
        )}
        {problem === null ? null : (
          <p role="alert" className="text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
      </div>
    </section>
  );
}

/** How long a status read that ran out of time waits before it is asked again. */
const SLOW_AGAIN_MS = 5_000;

/** Why nothing is watched while the service is not running, by where the switch says it stands. */
function notRunningLine(status: EventServiceStatus | null): string {
  if (status === 'starting') return WATCH_COPY.whileStarting;
  if (status === 'stopping') return WATCH_COPY.whileStopping;
  return WATCH_COPY.stoppedSay;
}

/**
 * What Running, Watching, Paused and Switched off each mean: behind a quiet button beside the part's name, in a popover
 * (owner feedback 2026-10-30: a card of its own under the switch was in the way), not a card on the page.
 */
export function WatchWords() {
  return (
    <PartHelp label={WORDS_COPY.title} title={WORDS_COPY.title}>
      <DescriptionList.Root>
        {WORDS_COPY.words.map(([word, meaning]) => (
          <Fragment key={word}>
            <DescriptionList.Term className="font-medium text-fg">{word}</DescriptionList.Term>
            <DescriptionList.Detail className="text-fg-muted">{meaning}</DescriptionList.Detail>
          </Fragment>
        ))}
      </DescriptionList.Root>
    </PartHelp>
  );
}

/*
 * The event service the app runs (design D2, D4, D5, D6). Its supervisor, in Rust, starts, adopts, restarts and stops
 * it; this part shows what the supervisor says, and asks it. The switch, Try again and Restart to use it are the
 * supervisor's commands: nothing here approves anything, and nothing reads the event database.
 */

/** The section's words, as the plan's Global Constraints give them. */
export const SERVICE_COPY = {
  switch: 'Run the event service',
  starting: 'Starting the event service…',
  stopping: 'Stopping the event service…',
  windows: "The event service doesn't run on Windows yet.",
  restarted: 'Restarted',
  stoppedFromOutside: 'Stopped from outside at',
  gaveUp: 'The event service stopped 5 times in 10 minutes, so Agent Comms stopped restarting it.',
  didNotStop: "The event service didn't stop when asked.",
  tryAgain: 'Try again',
  restartToUse: 'Restart to use it',
  fullDiskAccess: 'Events from WhatsApp need Full Disk Access for Agent Comms.',
  openSystemSettings: 'Open System Settings',
} as const;

/** `A newer event service is installed (<version>).` */
export function newerServiceLine(version: string): string {
  return `A newer event service is installed (${version}).`;
}

/** Where the service stands, in a word. Giving up is said in full beneath it; starting and stopping, by a spinner. */
const SERVICE_WORDS: Readonly<Record<EventServiceStatus, string>> = {
  unavailable: 'Not available',
  stopped: 'Stopped',
  starting: SERVICE_COPY.starting,
  running: 'Running',
  stopping: SERVICE_COPY.stopping,
  gaveUp: 'Stopped',
};

/** The states that are on their way to another, shown with a spinner beside their words. */
const UNDER_WAY: ReadonlySet<EventServiceStatus> = new Set(['starting', 'stopping']);

/** Asks the supervisor something; what it answers with is the state shown next. */
type Ask = (command: () => Promise<EventServiceState | null>) => Promise<void>;

/** A dot in a well's tone, beside its line: the tint and the dot say the tone, the line stays in the page's ink. */
function ToneDot({ tone }: { tone: 'warn' | 'danger' }) {
  return (
    <span
      aria-hidden="true"
      className={`size-(--cue-space-2) shrink-0 rounded-full ${tone === 'warn' ? 'bg-warn' : 'bg-danger'}`}
    />
  );
}

/** A line, and the one button that acts on it, on a well tinted by what the line is: news, or a caution. */
function Offer({ line, tone, action }: { line: string; tone: 'fg' | 'warn'; action: ReactNode }) {
  return (
    <div
      className={`flex flex-wrap items-center gap-(--cue-space-3) rounded-control px-(--cue-space-3) py-(--cue-space-2) ${tone === 'warn' ? 'bg-(color:--cue-warn-soft)' : 'bg-surface-2'}`}
    >
      {tone === 'warn' ? <ToneDot tone="warn" /> : null}
      <p className="min-w-0 flex-1 text-fg">{line}</p>
      {action}
    </div>
  );
}

/**
 * What the supervisor says of where the service stands, as one quiet line of facts beneath the switch: its state, since
 * when, its version, who started it, its last restart and a stop from outside. Each is said only when it is true.
 */
function ServiceFacts({ state }: { state: EventServiceState }) {
  const running = state.status === 'running';
  const facts: { key: string; fact: ReactNode }[] = [
    {
      key: 'status',
      fact: UNDER_WAY.has(state.status) ? (
        <span className="flex items-center gap-(--cue-space-2)">
          {/* The spinner says it to a screen reader; the words beside it are for the eye, so it is said once. */}
          <Spinner size="sm" label={SERVICE_WORDS[state.status]} />
          <span className="text-fg" aria-hidden="true">
            {SERVICE_WORDS[state.status]}
          </span>
        </span>
      ) : (
        <span className="text-fg">{SERVICE_WORDS[state.status]}</span>
      ),
    },
  ];
  if (running && state.since !== null) {
    facts.push({
      key: 'since',
      fact: (
        <span>
          since <When at={state.since} />
        </span>
      ),
    });
  }
  if (running && state.version !== null) {
    facts.push({
      key: 'version',
      fact: (
        <span>
          Version <span className="text-fg tabular-nums">{state.version}</span>
        </span>
      ),
    });
  }
  if (running && state.startedBy === 'terminal')
    facts.push({ key: 'terminal', fact: <span>Started from a terminal</span> });
  if (state.lastRestartAt !== null) {
    facts.push({
      key: 'restarted',
      fact: (
        <span>
          {SERVICE_COPY.restarted} <Ago at={state.lastRestartAt} />
        </span>
      ),
    });
  }
  if (state.stoppedFromOutsideAt !== null) {
    facts.push({
      key: 'outside',
      fact: (
        <span>
          {SERVICE_COPY.stoppedFromOutside} <When at={state.stoppedFromOutsideAt} />
        </span>
      ),
    });
  }
  return (
    <div className="flex flex-wrap items-center gap-x-(--cue-space-2) gap-y-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted">
      {facts.map(({ key, fact }, index) => (
        <Fragment key={key}>
          {index === 0 ? null : <span aria-hidden="true">·</span>}
          {fact}
        </Fragment>
      ))}
    </div>
  );
}

/** The state, as its supervisor sent it: the switch, where it stands, and what it offers. */
function ServiceView({ state, busy, ask }: { state: EventServiceState; busy: boolean; ask: Ask }) {
  const bridge = useBridge();
  const labelId = useId();
  if (!state.available) return <p className="text-fg-muted">{SERVICE_COPY.windows}</p>;
  const running = state.status === 'running';
  return (
    <>
      <div className="flex items-center gap-(--cue-space-4)">
        <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
          <span id={labelId} className="font-medium text-fg">
            {SERVICE_COPY.switch}
          </span>
          <ServiceFacts state={state} />
        </div>
        <Switch
          aria-labelledby={labelId}
          size="lg"
          checked={state.wanted}
          disabled={busy}
          onCheckedChange={(on) => void ask(() => bridge.setEventService(on))}
        />
      </div>
      {state.status === 'gaveUp' ? (
        <div
          role="alert"
          className="flex flex-col gap-(--cue-space-3) rounded-control bg-(color:--cue-danger-soft) px-(--cue-space-3) py-(--cue-space-3)"
        >
          <div className="flex flex-wrap items-center gap-(--cue-space-3)">
            <ToneDot tone="danger" />
            <p className="min-w-0 flex-1 text-fg">{SERVICE_COPY.gaveUp}</p>
            <Button size="sm" disabled={busy} onClick={() => void ask(() => bridge.eventServiceRetry())}>
              {SERVICE_COPY.tryAgain}
            </Button>
          </div>
          {state.logTail.length === 0 ? null : (
            <div className="flex flex-col rounded-control bg-sunken p-(--cue-space-3) font-mono text-(length:--cue-text-ui) text-fg-muted">
              {state.logTail.map((line, index) => (
                // The lines come in the log's order and are replaced whole; their place is what tells two apart.
                // biome-ignore lint/suspicious/noArrayIndexKey: a state's lines are never reordered in place
                <div key={index}>
                  <UntrustedText text={line} />
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
      {/*
       * Asked to stop, twice, and still running: no signal is sent (the owner, 2026-11-28). Try again asks once more —
       * the switch's off when it is off, Restart to use it when a restart was what asked.
       */}
      {state.didNotStop ? (
        <Offer
          line={SERVICE_COPY.didNotStop}
          tone="warn"
          action={
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void ask(() => (state.wanted ? bridge.restartEventService() : bridge.setEventService(false)))
              }
            >
              {SERVICE_COPY.tryAgain}
            </Button>
          }
        />
      ) : null}
      {running && state.newerVersion !== null && !state.didNotStop ? (
        <Offer
          line={newerServiceLine(state.newerVersion)}
          tone="fg"
          action={
            <Button size="sm" disabled={busy} onClick={() => void ask(() => bridge.restartEventService())}>
              {SERVICE_COPY.restartToUse}
            </Button>
          }
        />
      ) : null}
      {/* Wanted, and stopped, with no start on its way (no launcher yet, say): Start starts it. */}
      {state.wanted && state.status === 'stopped' && !state.firstStartQuestion ? (
        <div>
          <Button size="sm" disabled={busy} onClick={() => void ask(() => bridge.setEventService(true))}>
            Start
          </Button>
        </div>
      ) : null}
      {state.fullDiskAccess === 'missing' ? (
        <Offer
          line={SERVICE_COPY.fullDiskAccess}
          tone="warn"
          action={
            <Button
              size="sm"
              onClick={() =>
                void ask(async () => {
                  await bridge.openFullDiskAccess();
                  return null;
                })
              }
            >
              {SERVICE_COPY.openSystemSettings}
            </Button>
          }
        />
      ) : null}
    </>
  );
}

/**
 * The event service's section: what its supervisor last said, read once and then sent on each change (`data.tsx`),
 * and what each command answered with. A command that fails says why, and the state stays as the supervisor last said:
 * the first-start question's answer too, since that question has closed by then (`EventServiceQuestions.tsx`).
 */
function Service() {
  const {
    eventService,
    showEventService,
    eventServiceProblem: problem,
    showEventServiceProblem: setProblem,
  } = useAppData();
  const [busy, setBusy] = useState(false);

  const ask: Ask = async (command) => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await command();
      if (next !== null) showEventService(next);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  if (eventService === 'absent') return null;
  // Its region is named as its switch is, not by a heading: Event service, above it, already says what it is part of.
  return (
    <section aria-label={SERVICE_COPY.switch}>
      <div className="flex flex-col gap-(--cue-space-3)">
        <ScreenState
          value={eventService}
          // The switch's row while the supervisor's state is read: its name, the line of facts under it and the switch.
          loading={<LoadingPanelRows rows={1} detail end="switch" padded={false} />}
        >
          {(state) => <ServiceView state={state} busy={busy} ask={ask} />}
        </ScreenState>
        {problem === null ? null : (
          <p role="alert" className="text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
      </div>
    </section>
  );
}

/** The part's name, and the id a link to it asks for (`Destination` `settings` at `event-service`). */
export const EVENT_SERVICE_TITLE = 'Event service';
export const EVENT_SERVICE_SECTION = 'event-service';

/** The words the rail says of the event service, by where it stands (board `Settings`). */
export const EVENT_SERVICE_HINTS = { on: 'On', paused: 'Paused', off: 'Off', stopped: 'Stopped' } as const;

/**
 * How the event service stands, for its part in Settings' rail (sub-navigation design N3): On, with a green dot, while it
 * runs and watches; Paused, or Off when it runs without watching, with an amber one; Stopped, with a red one, when it
 * does not run. Starting, stopping, or a status not read yet says nothing.
 */
export function eventServiceStanding(
  eventService: 'absent' | Loadable<EventServiceState>,
  events: 'absent' | Loadable<unknown>,
): Pick<ScreenPart, 'dot' | 'hint'> {
  if (eventService === 'absent' || eventService.state !== 'ready' || !eventService.value.available) return {};
  const { status } = eventService.value;
  if (status === 'stopped' || status === 'gaveUp') return { dot: 'bad', hint: EVENT_SERVICE_HINTS.stopped };
  if (status !== 'running') return {};
  const watch = events !== 'absent' && events.state === 'ready' ? watchOf(events.value) : null;
  if (watch === 'on') return { dot: 'ok', hint: EVENT_SERVICE_HINTS.on };
  if (watch === 'paused') return { dot: 'warn', hint: EVENT_SERVICE_HINTS.paused };
  if (watch === 'off') return { dot: 'warn', hint: EVENT_SERVICE_HINTS.off };
  if (watch === 'stopped') return { dot: 'bad', hint: EVENT_SERVICE_HINTS.stopped };
  return {};
}

/**
 * Settings → Event service, once the events service's launcher is here: whether it watches, the switch that runs it,
 * and what the words mean. A link to it — "Details" under a screen's banner (spec §5.3), a hint that says to switch it
 * on here — opens this part of Settings (`useScreenPart`), whether Settings was open or not.
 */
export function EventServiceSettings() {
  const { installation } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  const headingId = useId();
  if (!present) return null;
  return (
    <section id={EVENT_SERVICE_SECTION} aria-labelledby={headingId} className="flex flex-col gap-(--cue-space-4)">
      <PartHeading id={headingId} title={EVENT_SERVICE_TITLE} help={<WatchWords />} />
      <InSettings />
    </section>
  );
}

/** Settings reads the workflows for Watching itself: only them, their versions and the account names. */
function InSettings() {
  const lists = useEventsLists('rules');
  return <EventServiceParts lists={lists} />;
}

/**
 * The section's three parts. Watching reads the workflows, to say which accounts it watches and which workflows
 * switching on would start; the events service's own version, as the app's shared reads have it, says what it offers.
 */
function EventServiceParts({ lists }: { lists: EventsLists }) {
  const { eventsVersion } = useAppData();
  const version: Loadable<string> = eventsVersion === 'absent' ? { state: 'loading' } : eventsVersion;
  // One card (owner feedback 2026-10-30: two boxes said two different things): the switch that runs the service, then
  // whether it watches, which follows it.
  return (
    <Panel>
      <div className="flex flex-col gap-(--cue-space-4) p-(--cue-space-4)">
        <Service />
        <div className="border-border border-t pt-(--cue-space-4)">
          <Watching lists={lists} version={version} />
        </div>
      </div>
    </Panel>
  );
}
