import { Button, Chip, InfoTip, Panel, SectionHeader, SegmentedControl } from '@cueplusplus/ui';
import { type ReactNode, type RefObject, useMemo, useRef, useState } from 'react';
import { useAppBuild } from '../app-build.ts';
import type { UpdateStatus } from '../cli-types.ts';
import { ChangePreview } from '../components/ChangePreview.tsx';
import { setupsAtTerminal } from '../components/DoInTerminal.tsx';
import { DraftBar, DraftKit, DraftMark, type DraftOp, useDraftPart } from '../components/DraftKit.tsx';
import { Fact, Facts } from '../components/Facts.tsx';
import { LoadingSections } from '../components/Loading.tsx';
import { Gated } from '../components/NeedsNewerCli.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { StatusTip } from '../components/PartHeading.tsx';
import type { ScreenPart } from '../components/ScreenParts.tsx';
import { ScreenState } from '../components/ScreenState.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { When } from '../components/When.tsx';
import { readUpdateCheck, type UpdateCheckView } from '../connections.ts';
import { type Loadable, useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import { useCall } from '../hooks/use-call.ts';
import { type ChangeOutcome, useChange } from '../hooks/use-change.ts';
import type { Call, TerminalOutcome, UpdateLevel } from '../ipc.ts';
import { UpToDate } from './Connections.tsx';
import { ScreenFrame } from './Screen.tsx';
import { Backups, type UpdateSteps, useBackups, useUpdateSteps } from './updates/Backups.tsx';
import { RESTORE_SHOWN } from './updates/restore-shown.ts';

/** The three levels, in the order the control shows them, each with what it means (core `update-settings.ts`). */
const LEVELS: readonly { value: UpdateLevel; label: string; means: string }[] = [
  { value: 'auto', label: 'Auto', means: 'Checks daily; installs in the background once that is set up.' },
  {
    value: 'every-14-days',
    label: 'Every 14 days',
    means: 'Checks every 14 days at most; installs only with your yes.',
  },
  { value: 'never', label: 'Never', means: 'Never checks: updates only by hand.' },
];

/** The page's help (0.37 design §1): what this page looks after, and how. */
export const UPDATES_HELP: PageHelpContent = {
  what: ['Which version of Agent Comms is on this Mac, and how it keeps itself up to date.'],
  steps: [
    'Versions: once a newer release is known, Bring everything up to date installs it, as Tools for agents does. On a Mac you approve it in the app.',
    RESTORE_SHOWN
      ? 'Backups: one is taken before every update, and the last 3 are kept. Back up now takes one; Restore… puts a backup’s data back, keeping your current data aside first.'
      : 'Backups: one is taken before every update, and the last 3 are kept. Back up now takes one.',
    'Level: choose how often it checks for an update. Auto installs in the background once that is set up.',
    'Pause holds update notices for 1, 7 or 14 days. A security fix is never held.',
    'Background updates: set up the job that installs updates on its own, or remove it.',
    'Rollback puts back the release this Mac ran before its last update.',
    'Level and Background updates wait under a banner until Review and approve: checking less often and setting the job up ask for your yes there. Rolling back shows what changes first, and you approve it in Terminal. The rest applies at once.',
  ],
};

/** What rolling back does: said on hover or focus beside its heading, since its button says the rest. */
export const ROLLBACK_HINT = 'Puts back the release this machine ran before its last update.';

/** What each level means, on hover or focus beside its heading (screen text design 2026-11-13, T1). */
export const LEVEL_HINT = LEVELS.map(({ label, means }) => `${label}: ${means}`).join(' ');

/** What the background job needs, on hover or focus beside its heading. */
export const AUTO_ONLY_HINT = 'Background updates install at the level Auto only.';

export const UPDATES_JOB_COPY = { needsAuto: 'Needs Auto' } as const;

const levelOf = (value: string) => LEVELS.find((level) => level.value === value);

/**
 * Each of the background job's states, as a chip says it (core `update-job.ts`, `UpdateJobState`), and what a state
 * that is not plain means, on the chip's hover.
 */
const JOB_STATES: Readonly<Record<string, { label: string; tone: 'ok' | 'neutral' | 'warn'; say?: string }>> = {
  installed: { label: 'set up', tone: 'ok' },
  'not-set-up': { label: 'not set up', tone: 'neutral' },
  missing: { label: 'missing', tone: 'warn' },
  stale: { label: 'out of date', tone: 'warn' },
  foreign: {
    label: "someone else's",
    tone: 'warn',
    say: "Something this installation did not write is in the job's place.",
  },
  unsupported: { label: 'not offered', tone: 'neutral', say: "Background updates aren't offered on this system." },
  unreadable: { label: 'could not be read', tone: 'warn' },
};

/** The pauses the CLI takes (`update --pause 1|7|14`). */
const PAUSES: readonly { days: 1 | 7 | 14; label: string }[] = [
  { days: 1, label: 'Pause for 1 day' },
  { days: 7, label: 'Pause for 7 days' },
  { days: 14, label: 'Pause for 14 days' },
];

/**
 * What a rollback that ran says, in the CLI's own words (core `renderRollback`): each launcher switched back or not,
 * that nothing was changed when none could go back — which the CLI answers `ok`, with exit 69 — what was left as it is,
 * and what to do next.
 */
export function rollbackLine(data: unknown): string {
  const result = (typeof data === 'object' && data !== null ? data : {}) as {
    status?: unknown;
    steps?: unknown;
    left?: unknown;
    next?: unknown;
    holdFailed?: unknown;
  };
  const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
  const lines: string[] = [];
  for (const step of Array.isArray(result.steps) ? result.steps : []) {
    const each = (typeof step === 'object' && step !== null ? step : {}) as Record<string, unknown>;
    const launcher = text(each.launcher) ?? 'a launcher';
    lines.push(
      each.outcome === 'switched'
        ? `Switched the stable launcher ${launcher} back from ${text(each.from) ?? 'its runtime'} to ${text(each.to) ?? text(each.runtime) ?? 'the release before'}: no client configuration was changed.`
        : `Could not switch the stable launcher ${launcher} back: ${text(each.detail) ?? 'no reason given'}`,
    );
  }
  if (result.status === 'nothing') lines.push('Nothing was changed: no stable launcher here has a release before.');
  for (const left of Array.isArray(result.left) ? result.left : []) {
    const each = (typeof left === 'object' && left !== null ? left : {}) as Record<string, unknown>;
    lines.push(`Left as it is: ${text(each.launcher) ?? 'a launcher'}: ${text(each.reason) ?? 'no reason given'}.`);
  }
  if (text(result.next) !== null) lines.push(text(result.next) as string);
  if (text(result.holdFailed) !== null) {
    lines.push(
      `The background update run was not told to hold this release back (${text(result.holdFailed)}): its next run may install it again.`,
    );
  }
  return lines.length === 0 ? 'Done.' : lines.join('\n');
}

/**
 * One part's change (DA10): run once through `useChange`. Applied at once, the status is read again, and `describe`,
 * when given, says what it did; one that needs the person's approval is kept, for `ChangePreview`; a refusal is kept,
 * to say why.
 */
function usePartChange(describe?: (data: unknown) => string) {
  const { run } = useChange();
  const { refresh } = useAppData();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ChangeOutcome | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const start = async (call: Call) => {
    setBusy(true);
    setOutcome(null);
    setSaid(null);
    const result = await run(call);
    setOutcome(result.state === 'applied' ? null : result);
    if (result.state === 'applied' && describe !== undefined) setSaid(describe(result.data));
    setBusy(false);
    if (result.state === 'applied') await refresh('updateStatus');
  };
  // The preview's own approval was revoked either way, so the approvals waiting are read again.
  const done = (result: TerminalOutcome | 'cancelled') => {
    if (result === 'cancelled') setOutcome(null);
    void refresh('approvals');
  };
  return { busy, outcome, said, start, done };
}

/** What a change came to, when it did not simply apply: its preview, to approve in Terminal, or why it was refused. */
function ChangeResult({
  outcome,
  onDone,
}: {
  outcome: ChangeOutcome | null;
  onDone: (result: TerminalOutcome | 'cancelled') => void;
}) {
  if (outcome === null || outcome.state === 'applied') return null;
  if (outcome.state === 'needsTerminal') {
    return <ChangePreview key={outcome.approvalId} change={outcome} onDone={onDone} />;
  }
  return (
    <div role="alert" className="flex flex-col gap-(--cue-space-1)">
      <p className="text-danger">
        <UntrustedText text={outcome.message} />
      </p>
      {outcome.hint === null ? null : (
        <p className="text-fg-muted">
          <UntrustedText text={outcome.hint} />
        </p>
      )}
    </div>
  );
}

/**
 * One part of the screen (D3): a quiet heading over a soft panel, as a region its heading names. `hint` is the
 * sentence that only explains it, on hover or focus beside the heading; `action` sits at the heading's far end. A part
 * with nothing more to show than its heading has no panel.
 */
function Part({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint?: string | undefined;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <SectionHeader
        label={
          hint === undefined ? (
            title
          ) : (
            <span className="flex items-center gap-(--cue-space-2)">
              {title}
              <InfoTip label={`About ${title.toLowerCase()}`} text={hint} />
            </span>
          )
        }
        action={action}
      >
        {children == null ? null : (
          <Panel className="flex flex-col gap-(--cue-space-4) p-(--cue-space-5)">{children}</Panel>
        )}
      </SectionHeader>
    </section>
  );
}

/** A version, a literal value: in the mono face. */
function Version({ children }: { children: string }) {
  return <span className="font-mono">{children}</span>;
}

/**
 * Bring everything up to date, where a newer release is known (screen audit 2026-11-16: Latest showed with no way to
 * install it): the update Tools for agents runs (`UpToDate`, 0.34.0), approved in the app on a Mac and in Terminal
 * elsewhere. It shows once `update --check` finds something behind. That check asks the registry, so it is made only
 * when the status knows of a newer release.
 */
function UpdateNow({ status, steps }: { status: UpdateStatus; steps?: UpdateSteps | undefined }) {
  const { installation, refresh } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const newer = status.latest !== null && status.latest !== status.running;
  const offered = newer && supports(version, 'bringUpToDate');
  const checked = useCall<unknown>(offered ? { kind: 'updateCheck' } : null);
  const readOnly = useAppBuild()?.isTest === true;
  const check = useMemo((): Loadable<UpdateCheckView> | null => {
    if (!offered) return null;
    if (checked.result.state !== 'ready') return checked.result;
    const read = readUpdateCheck(checked.result.value);
    return read === null
      ? { state: 'error', message: 'its answer could not be read' }
      : { state: 'ready', value: read };
  }, [offered, checked.result]);
  if (check === null) return null;
  return (
    <UpToDate
      check={check}
      readOnly={readOnly}
      here={!setupsAtTerminal()}
      onChanged={async () => {
        await Promise.all([checked.reload(), refresh('updateStatus')]);
      }}
      {...(steps === undefined ? {} : { steps, backupFailure: status.backups?.lastFailure ?? null })}
    />
  );
}

/**
 * What this machine runs, and what the last check found; and the way to the latest, when it is newer. With backups
 * (0.37.0), the update says Backing up, then Installing, and a backup that failed before it stops it there.
 */
function Versions({
  status,
  steps,
  place,
}: {
  status: UpdateStatus;
  steps?: UpdateSteps | undefined;
  /** Where the update's button is, for Update… from a backup a newer version made. */
  place?: RefObject<HTMLDivElement | null> | undefined;
}) {
  return (
    <Part title="Versions">
      <Facts>
        <Fact name="Running">
          <Version>{status.running}</Version>
        </Fact>
        <Fact name="Latest">
          {status.latest === null ? (
            <span className="text-fg-muted">not known yet</span>
          ) : (
            <Version>{status.latest}</Version>
          )}
        </Fact>
        <Fact name="Last checked">
          {status.lastChecked === null ? (
            <span className="text-fg-muted">never</span>
          ) : (
            <When at={status.lastChecked} />
          )}
        </Fact>
        {status.lastError === null ? null : (
          <Fact name="Last check failed">
            <span className="text-warn">
              <UntrustedText text={status.lastError} />
            </span>
          </Fact>
        )}
      </Facts>
      <div ref={place} data-slot="update-now" className="contents">
        <UpdateNow status={status} steps={steps} />
      </div>
    </Part>
  );
}

/**
 * The level: picking one changes the page's draft (the owner's decision of 2026-11-18). Applied with its Review and
 * approve: updating more applies at once; updating less waits for the person's yes. What each level means is the hint
 * beside its heading.
 */
function Level({
  status,
  level,
  pick,
}: {
  status: UpdateStatus;
  level: UpdateLevel;
  pick: (level: UpdateLevel) => void;
}) {
  const inForce = levelOf(status.level)?.label ?? status.level;
  return (
    <Part title="Level" hint={LEVEL_HINT} action={level === status.set ? undefined : <DraftMark />}>
      <div className="flex flex-col gap-(--cue-space-2)">
        <SegmentedControl
          indicator
          aria-label="Update level"
          className="self-start"
          items={LEVELS.map(({ value, label }) => ({ value, label }))}
          value={level}
          onValueChange={(value) => {
            const picked = levelOf(value);
            if (picked !== undefined) pick(picked.value);
          }}
        />
      </div>
      {status.by === 'setting' ? null : (
        <p className="text-fg">
          <UntrustedText text={`${status.by} decides the level here: ${inForce}.`} />
        </p>
      )}
      {status.cap === null ? null : (
        <p className="text-fg">
          <UntrustedText
            text={`${status.cap.organisation}'s profile caps the level here at ${levelOf(status.cap.level)?.label ?? status.cap.level}.`}
          />
        </p>
      )}
    </Part>
  );
}

/**
 * Update notices held for 1, 7 or 14 days, or let through again. Both apply at once: they ask nobody. Each pause says
 * its length on its button, after the "Pause for" they share; its name says the whole of it.
 */
function Pause({ status }: { status: UpdateStatus }) {
  const change = usePartChange();
  return (
    <Part title="Pause">
      <div className="flex flex-wrap items-center gap-x-(--cue-space-5) gap-y-(--cue-space-3)">
        {status.pausedUntil === null ? (
          <p className="text-fg">Update notices are on.</p>
        ) : (
          <p className="text-fg">
            Update notices are paused until <When at={status.pausedUntil} />.
          </p>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-(--cue-space-2)">
          <span aria-hidden="true" className="text-(length:--cue-text-ui) text-fg-muted">
            Pause for
          </span>
          {PAUSES.map(({ days, label }) => (
            <Button
              key={days}
              size="sm"
              aria-label={label}
              disabled={change.busy}
              onClick={() => void change.start({ kind: 'updatePause', days })}
            >
              {days === 1 ? '1 day' : `${days} days`}
            </Button>
          ))}
          {status.pausedUntil === null ? null : (
            <Button
              size="sm"
              variant="primary"
              disabled={change.busy}
              onClick={() => void change.start({ kind: 'updateResume' })}
            >
              Resume
            </Button>
          )}
        </div>
      </div>
      {status.security === null ? null : (
        <p className="rounded-control bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-3) text-warn">
          <UntrustedText text={`A security fix is waiting: ${status.security}. A pause never holds it.`} />
        </p>
      )}
      <ChangeResult outcome={change.outcome} onDone={change.done} />
    </Part>
  );
}

/**
 * The background job: where it stands, in its chip, and setting it up or removing it — each a change of the page's draft,
 * set up with the person's yes, removed at once — with what it needs as a hint beside the heading. Not offered, or
 * unreadable for no reason given, its chip is all there is to say.
 */
function BackgroundJob({
  status,
  drafted,
  pick,
}: {
  status: UpdateStatus;
  drafted: boolean | undefined;
  pick: (on: boolean | undefined) => void;
}) {
  const { job } = status;
  const shown = JOB_STATES[job.state] ?? { label: job.state, tone: 'warn' as const };
  const canSetUp = job.state === 'not-set-up' || job.state === 'missing' || job.state === 'stale';
  const canRemove = job.state === 'installed' || job.state === 'missing' || job.state === 'stale';
  const chip = (
    <Chip tone={shown.tone} variant="tag">
      {shown.label}
    </Chip>
  );
  const reason = job.reason ?? '';
  const quiet = job.state === 'unsupported' || (job.state === 'unreadable' && reason === '');
  return (
    <Part
      title="Background updates"
      hint={canSetUp || canRemove ? AUTO_ONLY_HINT : undefined}
      action={
        <span className="flex items-center gap-(--cue-space-2)">
          {drafted === undefined ? null : <DraftMark />}
          {shown.say === undefined ? chip : <StatusTip say={shown.say}>{chip}</StatusTip>}
        </span>
      }
    >
      {quiet ? null : job.state === 'unreadable' ? (
        <p className="text-warn">
          <UntrustedText text={reason} />
        </p>
      ) : (
        <>
          <Facts>
            <Fact name="Where">
              {job.where === null ? (
                <span className="text-fg-muted">nowhere yet</span>
              ) : (
                <span className="font-mono">
                  <UntrustedText text={job.where} />
                </span>
              )}
            </Fact>
            <Fact name="Set up">
              {job.installedAt === null ? (
                <span className="text-fg-muted">not yet</span>
              ) : (
                <When at={job.installedAt} />
              )}
            </Fact>
            <Fact name="Last run">
              {job.lastRun === null ? <span className="text-fg-muted">not yet</span> : <When at={job.lastRun} />}
            </Fact>
            {job.working === null ? null : <Fact name="Working">{job.working ? 'yes' : 'no'}</Fact>}
          </Facts>
          {canSetUp || canRemove ? (
            <div className="flex flex-wrap items-center gap-(--cue-space-2)">
              {/* A job set up at another level would install nothing: said where it matters (screen text T6). */}
              {canSetUp && status.level !== 'auto' ? (
                <StatusTip say={AUTO_ONLY_HINT}>
                  <Chip tone="warn" variant="tag" data-slot="auto-only">
                    {UPDATES_JOB_COPY.needsAuto}
                  </Chip>
                </StatusTip>
              ) : null}
              {canSetUp ? (
                <Button
                  size="sm"
                  variant={drafted === true ? 'primary' : 'secondary'}
                  aria-pressed={drafted === true}
                  onClick={() => pick(drafted === true ? undefined : true)}
                >
                  Set up background updates
                </Button>
              ) : null}
              {canRemove ? (
                <Button
                  size="sm"
                  variant={drafted === false ? 'danger' : 'danger-outline'}
                  aria-pressed={drafted === false}
                  onClick={() => pick(drafted === false ? undefined : false)}
                >
                  Remove
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </Part>
  );
}

/**
 * Going back to the release before: a change the person approves, in Terminal. With nothing to go back to, the CLI
 * answers at once — `ok`, exit 69 — and what it said is shown.
 */
function Rollback() {
  const change = usePartChange(rollbackLine);
  return (
    <Part title="Rollback" hint={ROLLBACK_HINT}>
      <div>
        <Button size="sm" disabled={change.busy} onClick={() => void change.start({ kind: 'updateRollback' })}>
          Roll back to the release before
        </Button>
      </div>
      {change.said === null ? null : (
        <p role="status" className="text-fg">
          <UntrustedText text={change.said} />
        </p>
      )}
      <ChangeResult outcome={change.outcome} onDone={change.done} />
    </Part>
  );
}

/**
 * How Updates stands, as Settings' rail says it: one to install, once the status knows of a newer release than this Mac
 * runs (the rule `UpdateNow` offers it by).
 */
export function updatesStanding(
  status: Loadable<UpdateStatus> | 'unsupported',
): Pick<ScreenPart, 'count' | 'countTone'> {
  // A status that answered with nothing (`null`) says nothing here, as on Overview.
  if (status === 'unsupported' || status.state !== 'ready' || status.value == null) return {};
  const { latest, running, backups } = status.value;
  // A backup that failed is one to look at too (board `updates-backups.html`): updates wait for one.
  const due = (latest !== null && latest !== running) || (backups?.lastFailure ?? null) !== null;
  return due ? { count: 1, countTone: 'warn' } : {};
}

/**
 * The update level, pauses, the background job and rollback (DA5.5), from `update --status` (0.24.0, DA13), which
 * the shared data polls. Pauses, resuming, a more frequent level and removing the job apply at once; a less frequent
 * level, setting the job up and rolling back show their preview, and are approved in Terminal (DA10).
 */
export function Updates() {
  const { updateStatus } = useAppData();
  return (
    <ScreenFrame title="Updates" help={UPDATES_HELP} width="reading">
      <Gated feature="updateStatus">
        {updateStatus === 'unsupported' ? null : (
          // Its sections, each a heading over its panel, while the status is read.
          <ScreenState value={updateStatus} loading={<LoadingSections sections={4} />}>
            {(status) =>
              // A status that answered with nothing (`null`) shows no parts, as Overview says nothing of it.
              status == null ? null : (
                // Level and the background job are the page's one draft (the owner's decision of 2026-11-18).
                <DraftKit what={UPDATES_DRAFT_COPY.what}>
                  <UpdatesParts status={status} />
                </DraftKit>
              )
            }
          </ScreenState>
        )}
      </Gated>
    </ScreenFrame>
  );
}

export const UPDATES_DRAFT_COPY = {
  what: (count: number) => `${count} ${count === 1 ? 'change' : 'changes'} to updates`,
  group: 'Updates',
  level: 'Level',
  job: 'Background updates',
  setUp: 'set up',
  removed: 'removed',
} as const;

/** The levels from the most often to the least: a later one checks less, and waits for the person's yes. */
const LEVEL_ORDER: readonly UpdateLevel[] = ['auto', 'every-14-days', 'never'];

/**
 * What the draft comes to: the level, then the background job — each core's `update` change, the level checking less
 * often and the job set up approved with the set, the rest at once.
 */
function updatesOps(status: UpdateStatus, level: UpdateLevel | undefined, job: boolean | undefined): DraftOp[] {
  const ops: DraftOp[] = [];
  const label = (value: string) => levelOf(value)?.label ?? value;
  if (level !== undefined && level !== status.set) {
    const less = LEVEL_ORDER.indexOf(level) > LEVEL_ORDER.indexOf(status.set);
    ops.push({
      id: 'level',
      rows: [
        {
          id: 'level',
          group: 'updates',
          groupTitle: UPDATES_DRAFT_COPY.group,
          title: UPDATES_DRAFT_COPY.level,
          now: label(status.set),
          after: label(level),
          waits: less,
        },
      ],
      prepare: { kind: 'updateLevel', level },
      answer: (approvalId) => ({ kind: 'updateLevelApproved', level, approvalId }),
    });
  }
  if (job !== undefined) {
    const now = JOB_STATES[status.job.state]?.label ?? status.job.state;
    ops.push({
      id: 'job',
      rows: [
        {
          id: 'job',
          group: 'updates',
          groupTitle: UPDATES_DRAFT_COPY.group,
          title: UPDATES_DRAFT_COPY.job,
          now,
          after: job ? UPDATES_DRAFT_COPY.setUp : UPDATES_DRAFT_COPY.removed,
          waits: job,
        },
      ],
      prepare: { kind: 'updateBackgroundJob', on: job },
      answer: job ? (approvalId) => ({ kind: 'updateBackgroundJobApproved', approvalId }) : undefined,
    });
  }
  return ops;
}

/**
 * The page's parts, its draft held here: the banner, Versions, Backups (core 0.37.0 or later), Level, Pause, Background
 * updates and Rollback.
 */
function UpdatesParts({ status }: { status: UpdateStatus }) {
  const { refresh, installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const backupsHere = supports(version, 'backups');
  const backups = useBackups(backupsHere);
  const steps = useUpdateSteps(backups);
  const place = useRef<HTMLDivElement | null>(null);
  // An update waits where Versions offers it (`UpdateNow`): a backup that failed is said there, with the ways on.
  const updatePending =
    status.latest !== null && status.latest !== status.running && supports(version, 'bringUpToDate');
  const [level, setLevel] = useState<UpdateLevel | undefined>(undefined);
  const [job, setJob] = useState<boolean | undefined>(undefined);
  useDraftPart('updates', {
    order: 0,
    ops: updatesOps(status, level, job),
    discard: () => {
      setLevel(undefined);
      setJob(undefined);
    },
    reload: () => refresh('updateStatus'),
  });
  return (
    <div className="flex flex-col gap-(--cue-space-6)">
      <DraftBar />
      <Versions status={status} steps={backupsHere ? steps : undefined} place={place} />
      {backupsHere ? (
        <Backups
          status={status}
          backups={backups}
          updatePending={updatePending}
          onUpdate={() => {
            const box = place.current?.parentElement ?? null;
            box?.scrollIntoView?.({ block: 'nearest' });
            box?.querySelector<HTMLButtonElement>('[data-slot="update-now"] button')?.focus();
          }}
        />
      ) : null}
      <Level
        status={status}
        level={level ?? status.set}
        pick={(picked) => setLevel(picked === status.set ? undefined : picked)}
      />
      <Pause status={status} />
      <BackgroundJob status={status} drafted={job} pick={setJob} />
      <Rollback />
    </div>
  );
}
