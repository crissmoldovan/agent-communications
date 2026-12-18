import { AlertDialog, Button, DescriptionList } from '@cueplusplus/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { setupsAtTerminal } from '../components/DoInTerminal.tsx';
import { LAYA_SETUP_VERSION, LayaEnableSheet } from '../components/LayaEnable.tsx';
import { DetailHeader, type MarkTone } from '../components/ListItems.tsx';
import { LoadingBlock } from '../components/Loading.tsx';
import { ScreenState } from '../components/ScreenState.tsx';
import { TerminalResult } from '../components/TerminalResult.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { When } from '../components/When.tsx';
import { COPY, needsLine } from '../copy.ts';
import { type Loadable, useAppData, useEventsVersion } from '../data.tsx';
import { atLeast, GATES, supports } from '../gates.ts';
import { useCall } from '../hooks/use-call.ts';
import { useChange } from '../hooks/use-change.ts';
import { useReloadOnReturn, useReloadOnServiceTurn } from '../hooks/use-reload-on-return.ts';
import { type Call, errorMessage, type TerminalOutcome } from '../ipc.ts';
import { JUDGE_KINDS_LIST } from '../screen-reads.ts';
import { TenantTile } from './tenant/TenantRow.tsx';

/*
 * Laya, the events service's local judge (E2 Task 11, desktop design DA16): one row of This Mac's AI accounts, beside
 * Ollama, as it runs on this Mac and belongs to no workspace (screens rework design 2026-11-16, S2). It was the Judges
 * screen's Laya row; the screen went (§4) and its row came here, with its file's name, which the phase E2 mutants of
 * Laya's desktop contract name (`packages/events-daemon/test/fixtures/laya/cases/task-20.json`, immutable, and a
 * superseded mutant is never superseded again).
 *
 * What it reads of the events service's bare JSON, field by field (DA13: its CLI keeps its own shape):
 *   judge model status  `operations/contracts/laya-model-status-v1.schema.json`: Laya's closed status (E2)
 *   judge kinds list    `operations/contracts/b3-control-v2.schema.json`, `judgeKindEntry`: Laya's own entry
 * The app shows its state, bytes and stable codes as plain text, and adds no state, estimate or reason of its own.
 * Turn on in Terminal opens the terminal with `judge kind enable laya`; on a Mac with the events service's 0.37.0, Turn on
 * opens `LayaEnableSheet` instead (screens rework §8, desktop design DA18 part 2: macOS asks for the device's owner,
 * then `judge setup laya`). Turn off applies at once, a tightening. Removing
 * the model files stays in the CLI and MCP. Its status is not read until the events service's own version is one that
 * has these calls (DA12).
 */

type Row = Record<string, unknown>;

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Laya's words (screen text design 2026-11-13: names, states and actions; what they mean is the page's help). */
export const LAYA_COPY = {
  name: 'Laya',
  sub: 'Runs on this Mac',
  tile: 'L',
  off: 'Off',
  on: 'On',
  unavailable: 'Unavailable',
  notOffered: 'Not offered in this release yet.',
  notOfferedShort: 'Not offered yet',
  turnOnInTerminal: 'Turn on in Terminal',
  turnOn: 'Turn on',
  turnOff: 'Turn off',
  turnOffTitle: (name: string) => `Turn off ${name}?`,
  turnOffBody:
    "Decisions waiting on its judges are cancelled, and its workflows can't call it until it is turned on again.",
  unreadableKind: 'Its state could not be read.',
  unreadable: "Laya's status could not be read.",
  beforeE2: 'This events service is from before Laya.',
  checking: 'Checking…',
  /** The page's help: where it runs, said once there rather than on the row. */
  help: 'Laya: a judge that runs on this Mac. Nothing leaves it.',
} as const;

const LAYA_STATUS: Call = { kind: 'eventsJudgeModelStatus' };

const LAYA_STATES = ['idle', 'installing', 'downloading', 'verifying', 'ready', 'failed', 'unavailable'] as const;
const LAYA_FAILURES = ['boundary-failed', 'download-failed', 'integrity', 'runtime-failed'] as const;
const LAYA_REASONS = [
  'E2_EXTERNAL_REFERENCE_BLOCKED',
  'LAYA_PLATFORM_UNAVAILABLE',
  'LAYA_SANDBOX_UNAVAILABLE',
] as const;
const LAYA_FIELDS = [
  'state',
  'manifestId',
  'runtimeLockDigest',
  'bytesVerified',
  'totalBytes',
  'failureCode',
  'reason',
  'updatedAt',
] as const;

type LayaState = (typeof LAYA_STATES)[number];
type LayaFailure = (typeof LAYA_FAILURES)[number];
type LayaReason = (typeof LAYA_REASONS)[number];

/** `judge model status`, as the daemon answers it. */
interface LayaStatus {
  state: LayaState;
  manifestId: string | null;
  runtimeLockDigest: string | null;
  bytesVerified: number;
  totalBytes: number;
  failureCode: LayaFailure | null;
  reason: LayaReason | null;
  updatedAt: number | null;
}

/** What the answer is: a status, B3's placeholder from an events service before E2, or nothing the app can read. */
type LayaRead = { kind: 'status'; status: LayaStatus } | { kind: 'beforeE2' } | { kind: 'unreadable' };

const UNREADABLE: LayaRead = { kind: 'unreadable' };

const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

const isPositive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;

/**
 * Reads the answer as laya-model-status-v1 has it, and refuses anything else rather than guess at it: exactly its
 * eight fields, each closed, and its coupling of state, failure code and reason. B3's typed `E2_REQUIRED` placeholder
 * is an events service from before E2, whatever version it says it is.
 */
function readLaya(value: unknown): LayaRead {
  if (!isRecord(value)) return UNREADABLE;
  const keys = Object.keys(value);
  if (keys.length === 3 && value.kind === 'unavailable' && value.code === 'E2_REQUIRED' && value.phase === 'E2') {
    return { kind: 'beforeE2' };
  }
  if (keys.length !== LAYA_FIELDS.length || !LAYA_FIELDS.every((key) => Object.hasOwn(value, key))) return UNREADABLE;
  const { state, manifestId, runtimeLockDigest, bytesVerified, totalBytes, failureCode, reason, updatedAt } = value;
  if (!oneOf(LAYA_STATES, state)) return UNREADABLE;
  if (manifestId !== null && !(typeof manifestId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(manifestId)))
    return UNREADABLE;
  if (
    runtimeLockDigest !== null &&
    !(typeof runtimeLockDigest === 'string' && /^[a-f0-9]{64}$/.test(runtimeLockDigest))
  )
    return UNREADABLE;
  if (!isCount(bytesVerified) || !isCount(totalBytes)) return UNREADABLE;
  if (updatedAt !== null && !isCount(updatedAt)) return UNREADABLE;
  if (failureCode !== null && !oneOf(LAYA_FAILURES, failureCode)) return UNREADABLE;
  if (reason !== null && !oneOf(LAYA_REASONS, reason)) return UNREADABLE;
  const coupled =
    state === 'unavailable'
      ? failureCode === null && reason !== null
      : state === 'failed'
        ? failureCode !== null &&
          (reason === null || (failureCode === 'boundary-failed' && reason !== 'E2_EXTERNAL_REFERENCE_BLOCKED'))
        : failureCode === null && reason === null;
  if (!coupled) return UNREADABLE;
  return {
    kind: 'status',
    status: {
      state,
      manifestId: manifestId as string | null,
      runtimeLockDigest: runtimeLockDigest as string | null,
      bytesVerified,
      totalBytes,
      failureCode: failureCode as LayaFailure | null,
      reason: reason as LayaReason | null,
      updatedAt: updatedAt as number | null,
    },
  };
}

/** The one button a state allows: Enable for a disabled kind, Disable for an enabled one, neither when unavailable. */
function actionFor(state: LayaState): 'enable' | 'disable' | null {
  switch (state) {
    case 'idle':
      return 'enable';
    case 'installing':
    case 'downloading':
    case 'verifying':
    case 'ready':
    case 'failed':
      return 'disable';
    case 'unavailable':
      return null;
  }
}

/** The states whose bytes are still moving: the screen's poll reads the status again while it is in one. */
const IN_PROGRESS: ReadonlySet<LayaState> = new Set(['installing', 'downloading', 'verifying']);

/** What each closed failure code means, beside the code itself. */
const FAILURE_LINES: Readonly<Record<LayaFailure, string>> = {
  'boundary-failed': 'Its network boundary could not be proven, so it does not run.',
  'download-failed': 'Its model could not be downloaded.',
  integrity: 'Its files no longer match the reviewed ones.',
  'runtime-failed': 'Its runtime could not be installed, or would not load, crashed or ran out of time while loading.',
};

/** What each closed reason means, beside the reason itself. */
const REASON_LINES: Readonly<Record<LayaReason, string>> = {
  E2_EXTERNAL_REFERENCE_BLOCKED: "Laya isn't offered in this release.",
  LAYA_PLATFORM_UNAVAILABLE: "Laya isn't offered on this computer.",
  LAYA_SANDBOX_UNAVAILABLE: "macOS's sandbox can't be used here.",
};

/** A closed code, then what it means. */
function Code({ code, line }: { code: string; line: string }) {
  return (
    <span className="flex flex-col gap-(--cue-space-1)">
      <span className="font-mono">{code}</span>
      <span className="text-fg-muted">{line}</span>
    </span>
  );
}

/** The status, as words: the daemon's state, bytes and codes, and nothing the app made up. */
function LayaView({ read }: { read: LayaRead }) {
  if (read.kind === 'unreadable') {
    return (
      <p role="alert" className="m-0 text-danger">
        {LAYA_COPY.unreadable}
      </p>
    );
  }
  if (read.kind === 'beforeE2') {
    return (
      <div className="flex flex-col gap-(--cue-space-1)">
        <p className="m-0 text-fg">{COPY.updateToUse}</p>
        <p className="m-0 text-fg-muted">{LAYA_COPY.beforeE2}</p>
      </div>
    );
  }
  const { status } = read;
  return (
    <DescriptionList.Root>
      <DescriptionList.Term>State</DescriptionList.Term>
      <DescriptionList.Detail>{status.state}</DescriptionList.Detail>
      {status.manifestId === null ? null : (
        <>
          <DescriptionList.Term>Model</DescriptionList.Term>
          <DescriptionList.Detail>
            <span className="font-mono">
              <UntrustedText text={status.manifestId} />
            </span>
          </DescriptionList.Detail>
        </>
      )}
      {status.totalBytes === 0 ? null : (
        <>
          <DescriptionList.Term>Verified</DescriptionList.Term>
          <DescriptionList.Detail>{`${status.bytesVerified} of ${status.totalBytes} bytes`}</DescriptionList.Detail>
        </>
      )}
      {status.failureCode === null ? null : (
        <>
          <DescriptionList.Term>Failure</DescriptionList.Term>
          <DescriptionList.Detail>
            <Code code={status.failureCode} line={FAILURE_LINES[status.failureCode]} />
          </DescriptionList.Detail>
        </>
      )}
      {status.reason === null ? null : (
        <>
          <DescriptionList.Term>Reason</DescriptionList.Term>
          <DescriptionList.Detail>
            <Code code={status.reason} line={REASON_LINES[status.reason]} />
          </DescriptionList.Detail>
        </>
      )}
      {status.updatedAt === null ? null : (
        <>
          <DescriptionList.Term>Updated</DescriptionList.Term>
          <DescriptionList.Detail>
            <When at={status.updatedAt} />
          </DescriptionList.Detail>
        </>
      )}
    </DescriptionList.Root>
  );
}

/** What went wrong with the row's last action, as the CLI or the app said it. */
interface Problem {
  message: string;
  hint: string | null;
}

/** The codes an unavailable Laya carries in `judge kinds list`: B3's `E2_REQUIRED` before E2, then E2's own. */
const KIND_CODES = ['E2_REQUIRED', ...LAYA_REASONS] as const;
type KindCode = (typeof KIND_CODES)[number];

/** The codes that mean no release offers Laya yet, rather than that this machine cannot run it. */
const NOT_OFFERED_CODES: ReadonlySet<KindCode> = new Set(['E2_REQUIRED', 'E2_EXTERNAL_REFERENCE_BLOCKED']);

/** Laya's entry of `judge kinds list`, as the app reads it, or what it could not read. */
type KindRead =
  | { state: 'off' }
  | { state: 'on'; version: number }
  | { state: 'unavailable'; code: KindCode }
  | { state: 'unreadable' };

const UNREADABLE_KIND: KindRead = { state: 'unreadable' };

/**
 * Laya's one entry of `judge kinds list`, read as b3-control-v2's `judgeKindEntry` has it, and refused rather than
 * guessed at: exactly `kind`, `state` and `version`, disabled with none or enabled with one; or exactly `kind`, `state`
 * and `code`, unavailable with one of its closed codes.
 */
function readLayaKind(value: unknown): KindRead {
  if (!Array.isArray(value)) return UNREADABLE_KIND;
  const entries = value.filter((entry) => isRecord(entry) && entry.kind === 'laya');
  const entry = entries.length === 1 ? entries[0] : undefined;
  if (!isRecord(entry)) return UNREADABLE_KIND;
  const keys = Object.keys(entry).sort().join(',');
  if (keys === 'kind,state,version') {
    if (entry.state === 'disabled' && entry.version === null) return { state: 'off' };
    if (entry.state === 'enabled' && isPositive(entry.version)) return { state: 'on', version: entry.version };
    return UNREADABLE_KIND;
  }
  if (keys === 'code,kind,state' && entry.state === 'unavailable' && oneOf(KIND_CODES, entry.code)) {
    return { state: 'unavailable', code: entry.code };
  }
  return UNREADABLE_KIND;
}

/** Laya's kind as a dot and a word, the way This Mac's other accounts say how they stand. */
const KIND_WORDS = { off: LAYA_COPY.off, on: LAYA_COPY.on, unavailable: LAYA_COPY.unavailable } as const;
const KIND_TONES: Readonly<Record<'off' | 'on' | 'unavailable', MarkTone>> = {
  off: 'neutral',
  on: 'ok',
  unavailable: 'neutral',
};

/**
 * What Laya's row reads: the events service's version, then, once it has judges, Laya's entry of its kinds. Read once
 * for the list's row and its page, through the readings the screens keep.
 */
export function useLayaKind(): {
  version: Loadable<string>;
  kinds: Loadable<unknown>;
  read: KindRead | null;
  reloadKinds: () => Promise<void>;
  /** Whether it is dormant: a release from judge setup on that offers no Laya, which reads plainly with nothing to do. */
  dormant: boolean;
} {
  const { result: version } = useEventsVersion();
  const hasJudges = version.state === 'ready' && supports(version.value, 'judges');
  const { result: kinds, reload: reloadKinds } = useCall<unknown>(hasJudges ? JUDGE_KINDS_LIST : null);
  useReloadOnReturn(reloadKinds);
  useReloadOnServiceTurn(reloadKinds);
  const read = kinds.state === 'ready' ? readLayaKind(kinds.value) : kinds.state === 'error' ? UNREADABLE_KIND : null;
  const dormant =
    version.state === 'ready' &&
    supports(version.value, 'judgeSetup') &&
    read?.state === 'unavailable' &&
    NOT_OFFERED_CODES.has(read.code);
  return { version, kinds, read, reloadKinds, dormant };
}

/** How Laya stands in the list: its kind's word, or that no release offers it yet. */
export function layaStanding(laya: ReturnType<typeof useLayaKind>): { words: string; tone: MarkTone } {
  if (laya.dormant) return { words: LAYA_COPY.notOfferedShort, tone: 'neutral' };
  if (laya.read === null) return { words: LAYA_COPY.checking, tone: 'neutral' };
  if (laya.read.state === 'unreadable') return { words: LAYA_COPY.unavailable, tone: 'warn' };
  return { words: KIND_WORDS[laya.read.state], tone: KIND_TONES[laya.read.state] };
}

/**
 * Turn off, which asks first (cue-ui's AlertDialog): only its own Turn off runs `confirm`, and Cancel, Escape or
 * closing it runs nothing.
 */
function TurnOff({ name, disabled, confirm }: { name: string; disabled: boolean; confirm: () => void }) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger
        render={
          <Button size="sm" disabled={disabled}>
            {LAYA_COPY.turnOff}
          </Button>
        }
      />
      <AlertDialog.Content>
        <AlertDialog.Title>{LAYA_COPY.turnOffTitle(name)}</AlertDialog.Title>
        <AlertDialog.Description>{LAYA_COPY.turnOffBody}</AlertDialog.Description>
        <AlertDialog.Footer>
          <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
          <AlertDialog.Action tone="danger" onClick={confirm}>
            {LAYA_COPY.turnOff}
          </AlertDialog.Action>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}

/**
 * Laya's page, beside AI accounts' list (L3): its name and how its kind stands at its head, its one action there; then
 * its own status, read once the events service's own version says it has Laya's calls (DA12), again when the window
 * comes back (the person may have approved in the terminal), and with the app's poll while its bytes are moving (DA14).
 * Only the latest-started read is kept (`useCall`, DA16). Turn on in Terminal opens the terminal; Turn off applies at
 * once and reads the status again.
 */
export function LayaPage({ laya }: { laya: ReturnType<typeof useLayaKind> }) {
  const bridge = useBridge();
  const { events } = useAppData();
  const { run } = useChange();
  const { version, read: kindRead, reloadKinds, dormant } = laya;
  const supported = version.state === 'ready' && supports(version.value, 'layaJudge');
  const { result, reload } = useCall<unknown>(supported ? LAYA_STATUS : null);
  useReloadOnReturn(reload);
  useReloadOnServiceTurn(reload);
  const read = supported && result.state === 'ready' ? readLaya(result.value) : null;
  const status = read?.kind === 'status' ? read.status : null;
  const action = status === null ? null : actionFor(status.state);

  // Each read of the events service the app's poll makes is Laya's cue too, while a download is in progress.
  const inProgress = useRef(false);
  useEffect(() => {
    inProgress.current = status !== null && IN_PROGRESS.has(status.state);
  });
  useEffect(() => {
    if (events !== 'absent' && inProgress.current) void reload();
  }, [events, reload]);

  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<TerminalOutcome | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // On a Mac, from the events service's 0.37.0, Laya is turned on in the app (DA18 part 2); elsewhere at the terminal.
  const setupInApp = !setupsAtTerminal() && version.state === 'ready' && atLeast(version.value, LAYA_SETUP_VERSION);
  const [setting, setSetting] = useState(false);

  const enable = async () => {
    setBusy(true);
    setProblem(null);
    setOpened(null);
    try {
      setOpened(await bridge.openInTerminal({ kind: 'eventsJudgeKindEnable' }));
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setProblem(null);
    setOpened(null);
    const outcome = await run({ kind: 'eventsJudgeKindDisable' });
    if (outcome.state === 'failed') setProblem({ message: outcome.message, hint: outcome.hint });
    if (outcome.state === 'needsTerminal') setProblem({ message: 'Laya was not disabled.', hint: null });
    await reload();
    await reloadKinds();
    setBusy(false);
  };

  // Its code is said once: in its details' reason when they carry the same one, otherwise beside Unavailable.
  const codeShown = kindRead?.state !== 'unavailable' || status?.reason !== kindRead.code;
  const standing =
    kindRead === null || kindRead.state === 'unreadable'
      ? undefined
      : { tone: KIND_TONES[kindRead.state], words: KIND_WORDS[kindRead.state] };
  let body: ReactNode;
  if (dormant) body = null;
  else if (supported)
    body = (
      <ScreenState value={result} loading={<LoadingBlock lines={2} />}>
        {(value) => <LayaView read={readLaya(value)} />}
      </ScreenState>
    );
  else
    body = (
      <ScreenState value={version}>
        {(installed) => (
          <div className="flex flex-col gap-(--cue-space-1)">
            <p className="m-0 text-fg">{COPY.updateToUse}</p>
            <p className="m-0 text-fg-muted">{needsLine(GATES.layaJudge, installed)}</p>
          </div>
        )}
      </ScreenState>
    );
  return (
    <section aria-label={LAYA_COPY.name} data-laya="" className="flex min-w-0 flex-col gap-(--cue-space-5)">
      <DetailHeader
        mark={<TenantTile>{LAYA_COPY.tile}</TenantTile>}
        title={LAYA_COPY.name}
        meta={LAYA_COPY.sub}
        state={dormant ? { tone: 'neutral', words: LAYA_COPY.notOfferedShort } : standing}
        facts={[
          !dormant && kindRead?.state === 'unavailable' && codeShown ? (
            <span key="code" className="font-mono">
              {kindRead.code}
            </span>
          ) : null,
        ]}
        actions={
          dormant ? null : action === 'enable' ? (
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => (setupInApp ? setSetting(true) : void enable())}
            >
              {setupInApp ? LAYA_COPY.turnOn : LAYA_COPY.turnOnInTerminal}
            </Button>
          ) : action === 'disable' ? (
            <TurnOff name={LAYA_COPY.name} disabled={busy} confirm={() => void disable()} />
          ) : null
        }
      />
      {kindRead?.state === 'unreadable' ? <p className="m-0 text-danger">{LAYA_COPY.unreadableKind}</p> : null}
      {/* Said once: when Laya's own details are shown, they already say it is not offered. */}
      {!dormant &&
      kindRead?.state === 'unavailable' &&
      NOT_OFFERED_CODES.has(kindRead.code) &&
      !(supported && result.state === 'ready') ? (
        <p className="m-0 text-fg-muted">{LAYA_COPY.notOffered}</p>
      ) : null}
      {dormant ? <p className="m-0 text-fg-muted">{LAYA_COPY.notOffered}</p> : body}
      {opened === null ? null : <TerminalResult outcome={opened} />}
      {setting ? (
        <LayaEnableSheet
          open
          onClose={() => setSetting(false)}
          onEnabled={() => {
            void reload();
            void reloadKinds();
          }}
        />
      ) : null}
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
    </section>
  );
}
