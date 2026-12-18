import { AlertDialog, Button, InfoTip, Panel, SectionHeader, Spinner, useToast } from '@cueplusplus/ui';
import { Check } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type BackupsView,
  type BackupView,
  BEFORE_RESTORE,
  backupWhat,
  DATA_PARTS,
  madeByNewer,
  newestBackup,
  type RestoreView,
  readBackupList,
  readBackupMade,
  readRestore,
  sizeWords,
} from '../../backups.ts';
import { useBridge } from '../../bridge-context.tsx';
import type { UpdateStatus } from '../../cli-types.ts';
import { type MarkTone, RowLines, StatusMark } from '../../components/ListItems.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { StatusTip } from '../../components/PartHeading.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { When } from '../../components/When.tsx';
import { type Loadable, useAppData } from '../../data.tsx';
import { loadedAs, useCall } from '../../hooks/use-call.ts';
import { errorMessage } from '../../ipc.ts';
import { useShellNavigate } from '../../navigation.tsx';
import { RESTORE_SHOWN } from './restore-shown.ts';

/**
 * Settings › Updates › Backups (0.37.0, design 2026-11-20-backups-before-updates §5; board
 * `docs/prototypes/2026-11-16-screens/updates-backups.html`, its words and states). The last 3 backups and the one kept
 * before a restore, each with when, which update, its size and Restore…; Back up now at the top. A restore from the app
 * puts back the data only (the owner's answer, 2026-11-20): `--settings` and `--strictest` stay at the terminal.
 *
 * Restore ships later (the owner, 2026-11-20): until `RESTORE_SHOWN` is on, the part is the 3, Back up now, the failure
 * note and No backups yet — no Restore…, no Before a restore row, and no word of restoring.
 */
export const BACKUPS_COPY = {
  title: 'Backups',
  about: 'About backups',
  backUpNow: 'Back up now',
  /** Back up now's reason, as core keeps a backup taken by hand. */
  byHand: 'by hand',
  restore: 'Restore…',
  none: 'No backups yet',
  notKnown: 'Not known',
  restored: 'Restored',
  restoredAt: (when: string) => `Restored ${when}`,
  newer: 'Newer version',
  newerSay: (made: string, running: string) => `Made by ${made}; this Mac runs ${running}`,
  unreadable: "Can't be read",
  unreadableSay: 'Its manifest could not be read.',
  lastRestoreFailed: 'Last restore failed',
  restoreUnfinished: 'Restore unfinished',
  lastRestoreSay: 'Restore… on it undoes what that restore did.',
  listUnreadable: "The backups' list could not be read",
  backedUp: 'Backed up.',
  restoredToast: 'Restored.',
  // Restore…: the confirm and its steps (the owner's answers, 2026-11-20).
  confirmTitle: 'Restore this backup?',
  aboutAside: 'About keeping your data aside',
  steps: ['Keep your current data aside', 'Stop the event service', 'Put back the data', 'Start it again'],
  startSay: 'With collection off, and every workflow, judge and subscriber off until you approve them again.',
  restoreButton: 'Restore',
  cancel: 'Cancel',
  // Refused: a newer version made it.
  refusedTitle: 'Can’t restore this backup',
  madeBy: 'Made by',
  thisMacRuns: 'This Mac runs',
  updateFirst: (version: string) => `Update to ${version}, then restore it.`,
  close: 'Close',
  update: 'Update…',
  // After a restore.
  switchedOff: 'Collection and workflows are off',
  eventService: 'Event service',
  // A backup that failed (`last-failure.json`, through `update --status`).
  couldNotBackUp: 'Couldn’t back up',
  notUpdated: 'Couldn’t back up · not updated',
  tryAgain: 'Try again',
  withoutBackup: 'Update without a backup',
  // The update's word while it works.
  backingUp: 'Backing up',
  installing: 'Installing',
} as const;

/** What the ⓘ beside Backups says (board `infoPop`), one line a paragraph: the last only while Restore… is shown. */
export function backupsInfo(restoreShown: boolean = RESTORE_SHOWN): readonly string[] {
  return [
    'Taken before every update, and when you press Back up now. The last 3 are kept.',
    'Each holds the event service, Search, the activity record, settings and the secrets folder. Keys in the macOS Keychain stay where they are.',
    'On this Mac only, private to you, left out of Time Machine. Delete everything in Search deletes them too.',
    ...(restoreShown
      ? [
          'Restore puts a backup’s data back; settings and keys stay as they are. Your current data is kept aside first, as Before a restore.',
        ]
      : []),
  ];
}

/** What the ⓘ beside the confirm's title says (board `dinfo`). */
export const ASIDE_INFO: readonly string[] = [
  'Your data as it is now, shown in Backups as Before a restore. Restore… on it undoes this.',
  'It isn’t one of the 3, and the next restore replaces it.',
];

/** How often the list is read again while an update backs up, to see its backup land. */
export const STEP_POLL_MS = 2_500;

/** Backups' list, read when the part opens, and again on `reload`. */
export interface BackupsData {
  view: Loadable<BackupsView>;
  reload: () => Promise<void>;
}

/** `backup list`, read while `enabled` (core 0.37.0 or later). */
export function useBackups(enabled: boolean): BackupsData {
  const listed = useCall<unknown>(enabled ? { kind: 'backupList' } : null);
  const view = useMemo(() => loadedAs(listed.result, readBackupList, BACKUPS_COPY.listUnreadable), [listed.result]);
  return { view, reload: listed.reload };
}

/**
 * An update, followed as it works (board state "Updating · backing up first"): Backing up until its backup lands in the
 * list — read again every `STEP_POLL_MS` — then Installing. Without a backup it is Installing from the start.
 */
export interface UpdateSteps {
  /** The word beside the update's button while it works, or null. */
  readonly word: string | null;
  begin(noBackup: boolean): void;
  end(): void;
}

export function useUpdateSteps(backups: BackupsData): UpdateSteps {
  const [step, setStep] = useState<'backingUp' | 'installing' | null>(null);
  const ready = backups.view.state === 'ready';
  const newest = backups.view.state === 'ready' ? newestBackup(backups.view.value) : null;
  // The newest backup when the update began; `undefined` until a list was read.
  const before = useRef<string | null | undefined>(undefined);
  const { reload } = backups;
  useEffect(() => {
    if (step !== 'backingUp') return;
    const every = setInterval(() => void reload(), STEP_POLL_MS);
    return () => clearInterval(every);
  }, [step, reload]);
  useEffect(() => {
    if (step !== 'backingUp' || !ready) return;
    if (before.current === undefined) {
      before.current = newest;
      return;
    }
    if (newest !== null && newest !== before.current) setStep('installing');
  }, [step, ready, newest]);
  const begin = useCallback(
    (noBackup: boolean) => {
      before.current = ready ? newest : undefined;
      setStep(noBackup ? 'installing' : 'backingUp');
    },
    [ready, newest],
  );
  const end = useCallback(() => {
    setStep(null);
    void reload();
  }, [reload]);
  const word = step === null ? null : step === 'backingUp' ? BACKUPS_COPY.backingUp : BACKUPS_COPY.installing;
  return useMemo(() => ({ word, begin, end }), [word, begin, end]);
}

/**
 * A backup that failed, as `update --status` notes it until one is made (`last-failure.json`), said as the doctor says
 * it: what failed and when. Before an update (`pending`), the update stopped there: Try again, or Update without a
 * backup. A box tinted and bordered all round, never down one edge.
 */
export function BackupFailed({
  failure,
  pending,
  busy,
  onRetry,
  onWithout,
}: {
  failure: { at: string; reason: string };
  /** Whether an update waits on it: then the title says it was not updated, and both ways on are offered. */
  pending: boolean;
  busy?: 'retry' | 'without' | null | undefined;
  onRetry?: (() => void) | undefined;
  onWithout?: (() => void) | undefined;
}) {
  // While Update without a backup works, the update is under way: the title drops "not updated".
  const title = pending && busy !== 'without' ? BACKUPS_COPY.notUpdated : BACKUPS_COPY.couldNotBackUp;
  return (
    <div
      role="alert"
      data-slot="backup-failed"
      className="flex flex-col gap-(--cue-space-2) rounded-control border border-danger/35 bg-danger-subtle px-(--cue-space-4) py-(--cue-space-3)"
    >
      <span className="flex flex-wrap items-center gap-(--cue-space-2)">
        <span aria-hidden="true" className="size-[0.4375rem] shrink-0 rounded-full bg-danger" />
        <span data-slot="backup-failed-title" className="font-semibold text-fg">
          {title}
        </span>
        <span className="ml-auto text-(length:--cue-text-ui) text-fg-subtle">
          <When at={failure.at} />
        </span>
      </span>
      <span className="text-fg-muted">
        <UntrustedText text={failure.reason} />
      </span>
      {onRetry === undefined && onWithout === undefined ? null : (
        <span className="flex flex-wrap items-center gap-(--cue-space-2)">
          {onRetry === undefined ? null : (
            <Button
              size="sm"
              variant="primary"
              loading={busy === 'retry'}
              disabled={busy === 'without'}
              onClick={onRetry}
            >
              {BACKUPS_COPY.tryAgain}
            </Button>
          )}
          {onWithout === undefined ? null : (
            <Button size="sm" loading={busy === 'without'} disabled={busy === 'retry'} onClick={onWithout}>
              {BACKUPS_COPY.withoutBackup}
            </Button>
          )}
        </span>
      )}
    </div>
  );
}

/** A row's status: a dot and a word, its meaning on hover. */
function Mark({ tone, words, say }: { tone: MarkTone; words: string; say: string }) {
  return (
    <StatusTip say={say}>
      <StatusMark tone={tone}>{words}</StatusMark>
    </StatusTip>
  );
}

/** When a backup was made, as a row's first line. */
function Made({ backup }: { backup: BackupView }) {
  return backup.createdAt === null ? (
    <span className="text-fg-muted">{BACKUPS_COPY.notKnown}</span>
  ) : (
    <When at={backup.createdAt} />
  );
}

/** One backup: when, which update, its status, its size and Restore…. */
function BackupRow({
  backup,
  running,
  restoredAt,
  lastRestore,
  busy,
  onRestore,
}: {
  backup: BackupView;
  running: string;
  /** When this one was restored in this session, if it was. */
  restoredAt: string | null;
  lastRestore: BackupsView['lastRestore'];
  busy: boolean;
  onRestore: (backup: BackupView) => void;
}) {
  const newer = madeByNewer(backup.made, running);
  const slot = backup.id === BEFORE_RESTORE;
  let mark: ReactNode = null;
  if (!backup.readable) {
    mark = <Mark tone="warn" words={BACKUPS_COPY.unreadable} say={BACKUPS_COPY.unreadableSay} />;
  } else if (restoredAt !== null) {
    mark = (
      <Mark
        tone="ok"
        words={BACKUPS_COPY.restored}
        say={BACKUPS_COPY.restoredAt(new Date(restoredAt).toLocaleString(undefined, { timeStyle: 'short' }))}
      />
    );
  } else if (slot && lastRestore !== null && lastRestore.state !== 'done') {
    mark = (
      <Mark
        tone="warn"
        words={lastRestore.state === 'failed' ? BACKUPS_COPY.lastRestoreFailed : BACKUPS_COPY.restoreUnfinished}
        say={BACKUPS_COPY.lastRestoreSay}
      />
    );
  } else if (newer && RESTORE_SHOWN) {
    // Said only for what it means to Restore…: a newer version's backup cannot be put back here.
    mark = <Mark tone="warn" words={BACKUPS_COPY.newer} say={BACKUPS_COPY.newerSay(backup.made ?? '?', running)} />;
  }
  return (
    <li
      data-slot="backup-row"
      data-backup={backup.id}
      className="flex min-w-0 items-center gap-(--cue-space-4) border-border border-t py-(--cue-space-3) first:border-t-0"
    >
      <span className="min-w-0 flex-1">
        <RowLines title={<Made backup={backup} />} meta={backup.readable ? backupWhat(backup) : backup.id} />
      </span>
      <span className="flex shrink-0 items-center gap-(--cue-space-4)">
        {mark}
        <span
          data-slot="backup-size"
          className="min-w-[4.5rem] text-right text-(length:--cue-text-ui) text-fg-subtle tabular-nums"
        >
          {backup.bytes === null ? '' : sizeWords(backup.bytes)}
        </span>
        {backup.readable && RESTORE_SHOWN ? (
          <Button size="sm" disabled={busy} onClick={() => onRestore(backup)}>
            {BACKUPS_COPY.restore}
          </Button>
        ) : null}
      </span>
    </li>
  );
}

/** A backup as the dialogs name it, under their title: when · which update · its size. */
function Named({ backup }: { backup: BackupView }) {
  return (
    <span data-slot="backup-named" className="text-(length:--cue-text-ui) text-fg-subtle tabular-nums">
      <Made backup={backup} />
      {` · ${backupWhat(backup)}${backup.bytes === null ? '' : ` · ${sizeWords(backup.bytes)}`}`}
    </span>
  );
}

/** The step a restore is at, as far as the app can see: the first, or, once the service runs again, the last. */
type Step = 0 | 3;

/**
 * A restore's steps as they go, from what the app sees of the event service while core works (core says nothing until
 * it is done): its stop marks Stop the event service done, with what is there still being kept aside; the service
 * running again marks the data put back, and Start it again is under way until core answers. A service that was not
 * running shows the first step under way until then.
 */
function useRestoreSteps(working: boolean): { current: Step; stopped: boolean } {
  const { eventService } = useAppData();
  const status = eventService !== 'absent' && eventService.state === 'ready' ? eventService.value.status : null;
  const [stopped, setStopped] = useState(false);
  const [started, setStarted] = useState(false);
  // Whether the service ran as the restore began: only then does core stop it, and only a stop seen after counts. Read
  // as `working` turns, from the status at that moment.
  const ranAtStart = useRef(false);
  const statusNow = useRef(status);
  statusNow.current = status;
  useEffect(() => {
    ranAtStart.current = working && (statusNow.current === 'running' || statusNow.current === 'starting');
    setStopped(false);
    setStarted(false);
  }, [working]);
  useEffect(() => {
    if (!working || !ranAtStart.current || status === null) return;
    if (status === 'stopping' || status === 'stopped') setStopped(true);
    else if (stopped && (status === 'starting' || status === 'running')) setStarted(true);
  }, [working, status, stopped]);
  return { current: started ? 3 : 0, stopped };
}

/** One step of the restore: its number, or a tick once done, or a spinner while under way. */
function StepRow({
  index,
  state,
  children,
  under,
}: {
  index: number;
  state: 'idle' | 'done' | 'now' | 'wait';
  children: string;
  under?: ReactNode;
}) {
  return (
    <li
      data-slot="restore-step"
      data-state={state}
      className="flex flex-col gap-(--cue-space-1) border-border border-t py-(--cue-space-2) first:border-t-0"
    >
      <span className="flex items-center gap-(--cue-space-3)">
        <span
          aria-hidden="true"
          className={`inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-full font-semibold text-(length:--cue-text-label) ${state === 'done' ? 'bg-ok/15 text-ok' : state === 'now' ? '' : 'bg-surface-2 text-fg-muted'}`}
        >
          {state === 'done' ? (
            <Check className="size-icon-sm" strokeWidth={2.4} />
          ) : state === 'now' ? (
            <Spinner size="sm" data-slot="restore-step-spinner" />
          ) : (
            index + 1
          )}
        </span>
        <span className={`min-w-0 flex-1 font-medium ${state === 'wait' ? 'text-fg-subtle' : 'text-fg'}`}>
          {children}
          {state === 'done' ? <span className="sr-only">: done</span> : null}
        </span>
      </span>
      {under === undefined ? null : <span className="pl-[2.125rem]">{under}</span>}
    </li>
  );
}

/** What goes back, by the backup's own parts: the data only. */
function DataParts({ backup }: { backup: BackupView }) {
  const shown = DATA_PARTS.map(({ part, label }) => ({ label, bytes: backup.parts.find((each) => each.part === part) }))
    .filter((each) => each.bytes !== undefined)
    .map((each) => ({ label: each.label, bytes: each.bytes?.bytes ?? 0 }));
  if (shown.length === 0) return null;
  return (
    <span
      data-slot="restore-parts"
      className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-(--cue-space-4) gap-y-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted"
    >
      {shown.map(({ label, bytes }) => (
        <span key={label} className="contents">
          <span>{label}</span>
          <span className="text-right text-fg-subtle tabular-nums">{sizeWords(bytes)}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * Restore…: the confirm, its four steps (the owner's answers, 2026-11-20), and Restore — a plain button, so the dialog
 * stays while it works: it spins, never disabled as well, and Cancel and Escape are off until core answers. A refusal
 * keeps the dialog, with what core said.
 */
function RestoreDialog({
  backup,
  onClose,
  onRestored,
  onWorking,
}: {
  backup: BackupView;
  onClose: () => void;
  onRestored: (result: RestoreView) => void;
  onWorking: (working: boolean) => void;
}) {
  const bridge = useBridge();
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<{ message: string; hint: string | null } | null>(null);
  const steps = useRestoreSteps(working);
  const going = useRef(false);

  const restore = async () => {
    if (going.current) return;
    going.current = true;
    setWorking(true);
    onWorking(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'backupRestore', id: backup.id });
      if (result.status === 'ok') {
        const read = readRestore(result.data);
        if (read !== null) {
          onRestored(read);
          return;
        }
        setProblem({ message: "Core's answer could not be read.", hint: null });
      } else {
        setProblem(
          result.status === 'failed'
            ? { message: result.message, hint: result.hint }
            : { message: 'It was not restored.', hint: null },
        );
      }
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    } finally {
      going.current = false;
      setWorking(false);
      onWorking(false);
    }
  };

  const stateOf = (index: number): 'idle' | 'done' | 'now' | 'wait' => {
    if (!working) return 'idle';
    if (index === 1 && steps.stopped) return 'done';
    if (index < steps.current) return 'done';
    if (index === steps.current) return 'now';
    return 'wait';
  };

  return (
    <AlertDialog.Root
      open
      onOpenChange={(open: boolean) => {
        // Escape, and anything else that would close it, does nothing while it works.
        if (!open && !going.current) onClose();
      }}
    >
      <AlertDialog.Content aria-busy={working || undefined}>
        <AlertDialog.Title>
          <span className="flex items-center gap-(--cue-space-2)">
            {BACKUPS_COPY.confirmTitle}
            <InfoTip
              label={BACKUPS_COPY.aboutAside}
              width={320}
              text={
                <span className="flex flex-col gap-(--cue-space-2)">
                  {ASIDE_INFO.map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                </span>
              }
            />
          </span>
        </AlertDialog.Title>
        <AlertDialog.Description>
          <Named backup={backup} />
        </AlertDialog.Description>
        <ol
          aria-label="Steps"
          className="m-0 flex list-none flex-col p-0"
          {...(working ? { role: 'status', 'aria-live': 'polite' as const } : {})}
        >
          {BACKUPS_COPY.steps.map((step, index) => (
            <StepRow
              key={step}
              index={index}
              state={stateOf(index)}
              under={
                index === 2 ? (
                  <DataParts backup={backup} />
                ) : index === 3 ? (
                  <span className="text-(length:--cue-text-ui) text-fg-muted">{BACKUPS_COPY.startSay}</span>
                ) : undefined
              }
            >
              {step}
            </StepRow>
          ))}
        </ol>
        {problem === null ? null : (
          <div role="alert" className="flex flex-col gap-(--cue-space-1)">
            <p className="m-0 text-danger">
              <UntrustedText text={problem.message} />
            </p>
            {problem.hint === null ? null : (
              <p className="m-0 text-fg-muted">
                <UntrustedText text={problem.hint} />
              </p>
            )}
          </div>
        )}
        <AlertDialog.Footer>
          <Button variant="ghost" disabled={working} onClick={onClose}>
            {BACKUPS_COPY.cancel}
          </Button>
          <Button variant="primary" loading={working} onClick={() => void restore()}>
            {BACKUPS_COPY.restoreButton}
          </Button>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}

/** Restore… on a backup a newer version made (board state "Refused · from a newer version"): nothing runs. */
function NewerDialog({
  backup,
  running,
  onClose,
  onUpdate,
}: {
  backup: BackupView;
  running: string;
  onClose: () => void;
  onUpdate: () => void;
}) {
  const made = backup.made ?? '?';
  return (
    <AlertDialog.Root open onOpenChange={(open: boolean) => (open ? undefined : onClose())}>
      <AlertDialog.Content>
        <AlertDialog.Title>{BACKUPS_COPY.refusedTitle}</AlertDialog.Title>
        <AlertDialog.Description>
          <Named backup={backup} />
        </AlertDialog.Description>
        <dl className="m-0 grid grid-cols-[7rem_minmax(0,1fr)] gap-x-(--cue-space-4) gap-y-(--cue-space-1)">
          <dt className="text-fg-subtle">{BACKUPS_COPY.madeBy}</dt>
          <dd className="m-0 font-mono">
            <UntrustedText text={made} />
          </dd>
          <dt className="text-fg-subtle">{BACKUPS_COPY.thisMacRuns}</dt>
          <dd className="m-0 font-mono">{running}</dd>
        </dl>
        <p className="m-0 flex items-center gap-(--cue-space-2) rounded-control bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-2) text-fg">
          <span aria-hidden="true" className="size-[0.4375rem] shrink-0 rounded-full bg-warn" />
          <UntrustedText text={BACKUPS_COPY.updateFirst(made)} />
        </p>
        <AlertDialog.Footer>
          <Button variant="ghost" onClick={onClose}>
            {BACKUPS_COPY.close}
          </Button>
          <Button variant="primary" onClick={onUpdate}>
            {BACKUPS_COPY.update}
          </Button>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}

/**
 * The Backups part: Back up now at the heading's end; the slot kept before a restore and the last 3, each a row; Restore…
 * on one opens its confirm, or, for one a newer version made, says so. After a restore that put the event database
 * back, it says collection and workflows are off, with the way to the event service. A backup that failed with no update
 * waiting on it is said here, as the doctor says it.
 */
export function Backups({
  status,
  backups,
  updatePending,
  onUpdate,
}: {
  status: UpdateStatus;
  backups: BackupsData;
  /** Whether an update waits: then a backup that failed is said with it, in Versions. */
  updatePending: boolean;
  /** Update…, from a backup a newer version made: the way to the update. */
  onUpdate: () => void;
}) {
  const bridge = useBridge();
  const toast = useToast();
  const navigate = useShellNavigate();
  const { refresh } = useAppData();
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [problem, setProblem] = useState<{ message: string; hint: string | null } | null>(null);
  const [open, setOpen] = useState<BackupView | null>(null);
  const [restored, setRestored] = useState<{ id: string; at: string; result: RestoreView } | null>(null);
  const busy = creating || restoring;
  const failure = status.backups?.lastFailure ?? null;

  const backUp = async () => {
    setCreating(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'backupCreate', reason: BACKUPS_COPY.byHand });
      if (result.status === 'ok' && readBackupMade(result.data) !== null) {
        toast.add({ title: BACKUPS_COPY.backedUp, tone: 'ok', timeout: 2500 });
      } else {
        setProblem(
          result.status === 'failed'
            ? { message: result.message, hint: result.hint }
            : { message: "Core's answer could not be read.", hint: null },
        );
      }
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    } finally {
      setCreating(false);
      await Promise.all([backups.reload(), refresh('updateStatus')]);
    }
  };

  const view = backups.view;
  // The copy kept before a restore is a row only once Restore… is: on it, Restore… undoes the last restore.
  const slot = view.state === 'ready' && RESTORE_SHOWN ? view.value.beforeRestore : null;
  const rows: BackupView[] = view.state === 'ready' ? [...(slot === null ? [] : [slot]), ...view.value.backups] : [];
  const lastRestore = view.state === 'ready' ? view.value.lastRestore : null;

  return (
    <section aria-label={BACKUPS_COPY.title}>
      <SectionHeader
        label={
          <span className="flex items-center gap-(--cue-space-2)">
            {BACKUPS_COPY.title}
            <InfoTip
              label={BACKUPS_COPY.about}
              width={360}
              text={
                <span className="flex flex-col gap-(--cue-space-2)">
                  {backupsInfo().map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                </span>
              }
            />
          </span>
        }
        action={
          <Button size="sm" loading={creating} disabled={restoring} onClick={() => void backUp()}>
            {BACKUPS_COPY.backUpNow}
          </Button>
        }
      >
        <div className="flex flex-col gap-(--cue-space-3)">
          {problem === null ? null : (
            <div role="alert" className="flex flex-col gap-(--cue-space-1)">
              <p className="m-0 text-danger">
                <UntrustedText text={problem.message} />
              </p>
              {problem.hint === null ? null : (
                <p className="m-0 text-fg-muted">
                  <UntrustedText text={problem.hint} />
                </p>
              )}
            </div>
          )}
          {failure === null || updatePending || problem !== null ? null : (
            <BackupFailed failure={failure} pending={false} />
          )}
          {restored?.result.collection === 'off' ? (
            <div
              data-slot="restored-off"
              className="flex flex-wrap items-center gap-(--cue-space-3) rounded-control bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-2)"
            >
              <StatusMark tone="warn">
                <span className="text-fg">{BACKUPS_COPY.switchedOff}</span>
              </StatusMark>
              {navigate === null ? null : (
                <Button
                  size="sm"
                  className="ml-auto"
                  onClick={() => navigate({ screen: 'settings', section: 'event-service' })}
                >
                  {BACKUPS_COPY.eventService}
                </Button>
              )}
            </div>
          ) : null}
          <Panel className="px-(--cue-space-5) py-(--cue-space-1)">
            {view.state === 'loading' ? (
              <div className="py-(--cue-space-3)">
                <LoadingRows rows={3} />
              </div>
            ) : view.state === 'error' ? (
              <p role="alert" className="m-0 py-(--cue-space-3) text-danger">
                <UntrustedText text={view.message} />
              </p>
            ) : rows.length === 0 ? (
              <p data-slot="backups-none" className="m-0 py-(--cue-space-3) text-fg-subtle">
                {BACKUPS_COPY.none}
              </p>
            ) : (
              <ul aria-label={BACKUPS_COPY.title} className="m-0 flex list-none flex-col p-0">
                {rows.map((backup) => (
                  <BackupRow
                    key={backup.id}
                    backup={backup}
                    running={status.running}
                    // The slot holds what was there before the restore, so it is never the one marked Restored.
                    restoredAt={
                      restored !== null && restored.id === backup.id && backup.id !== BEFORE_RESTORE
                        ? restored.at
                        : null
                    }
                    lastRestore={lastRestore}
                    busy={busy}
                    onRestore={(chosen) => {
                      setProblem(null);
                      setOpen(chosen);
                    }}
                  />
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </SectionHeader>
      {open === null ? null : madeByNewer(open.made, status.running) ? (
        <NewerDialog
          backup={open}
          running={status.running}
          onClose={() => setOpen(null)}
          onUpdate={() => {
            setOpen(null);
            onUpdate();
          }}
        />
      ) : (
        <RestoreDialog
          key={open.id}
          backup={open}
          onClose={() => setOpen(null)}
          onWorking={setRestoring}
          onRestored={(result) => {
            setOpen(null);
            setRestored({ id: open.id, at: new Date().toISOString(), result });
            toast.add({ title: BACKUPS_COPY.restoredToast, tone: 'ok', timeout: 2500 });
            void backups.reload();
          }}
        />
      )}
    </section>
  );
}
