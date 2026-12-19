/**
 * First run (screens rework design 2026-11-16, §6 "First run", §9; board `first-run.html`): a journey of two steps, on a
 * page of its own — no sidebar, a strip across the top that keeps the window's buttons clear.
 *
 * 1. **Install Agent Comms' tools**, in two parts:
 *    - Install runs core's `install` in the app (`installer.rs`: one fixed command, built in Rust, core pinned to this
 *      app's version), which puts the tools on this Mac and registers nothing; its progress a short list of steps;
 *      Stop ends it. Where the app cannot run it (no `npx` where it looks, off macOS), the exact command it would run,
 *      version and folder pins included, is shown to copy. Either way the app notices by itself that it is installed —
 *      `<data>/launch/core` there — whoever installed it.
 *    - Then **Add Agent Comms to Claude Code**: core's `mcp install`, run by the installed launcher and approved on the
 *      approve card (J2), as Connections adds a server to an app. Cancelled, it can be added again, or later.
 * 2. **Add your first workspace:** from a file, or empty, through Add workspace's own journey.
 *
 * Keep its folders somewhere else? is Settings → Folders, as it was. Every word is the app's own, but core's: a
 * failure's message and the change's preview, each shown as text.
 */
import { Button } from '@cueplusplus/ui';
import { Check } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { ChangeApproveCard } from '../components/ChangePreview.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { setupsAtTerminal } from '../components/DoInTerminal.tsx';
import { type MarkTone, StatusMark } from '../components/ListItems.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { useAppData } from '../data.tsx';
import { type ChangeOutcome, useChange } from '../hooks/use-change.ts';
import { errorMessage, type InstallOutcome, type InstallProgress } from '../ipc.ts';
import { ADD_WORKSPACE_COPY, AddWorkspaceJourney } from './tenant/AddWorkspace.tsx';
import { TenantProvider, useTenantView } from './tenant/TenantProvider.tsx';

/** How often the screen looks whether it is installed, while it waits for an install. */
export const NOTICE_EVERY_MS = 3_000;

type Step = InstallProgress['step'] | 'connect';
const STEPS: readonly Step[] = ['fetch', 'check', 'install', 'connect'];

export const FIRST_RUN_COPY = {
  welcome: 'Welcome to Agent Comms',
  stepOf: (step: number, of: number) => `Step ${step} of ${of}`,
  install: 'Install Agent Comms’ tools',
  installButton: 'Install',
  installing: 'Installing · about a minute',
  installed: (version: string | null) => (version === null ? 'Installed' : `Installed · ${version}`),
  toolsInstalled: (version: string | null) => (version === null ? 'Tools installed' : `Tools installed · ${version}`),
  stop: 'Stop',
  next: 'Next',
  tryAgain: 'Try again',
  failed: 'It didn’t install',
  timedOut: 'It took too long, and was stopped',
  command: 'Install it with this',
  waiting: 'Waiting for it to finish',
  steps: {
    fetch: { done: 'Fetched Agent Comms', running: 'Fetching Agent Comms…' },
    check: { done: 'Checked the release', running: 'Checking the release…' },
    install: { done: 'Installed it on this Mac', running: 'Installing it on this Mac…' },
    connect: { done: 'Added it to Claude Code', running: 'Adding it to Claude Code…' },
  } satisfies Record<Step, { done: string; running: string }>,
  connect: 'Add Agent Comms to Claude Code',
  connectWhat: 'add Agent Comms to Claude Code',
  addIt: 'Add it',
  preparing: 'Preparing it',
  notConnected: 'Not added to Claude Code',
  connectFailed: (message: string) => `Not added to Claude Code: ${message}`,
  workspace: 'Add your first workspace',
  foldersLine: 'Keep its folders somewhere else?',
  folders: 'Folders ›',
  progress: 'What it has done',
} as const;

type Waiting = Extract<ChangeOutcome, { state: 'needsTerminal' }>;

/** Adding Agent Comms to Claude Code, once the tools are here. */
type Connect =
  | { kind: 'preparing' }
  | { kind: 'waiting'; change: Waiting }
  | { kind: 'refused'; message: string }
  | { kind: 'later' }
  | { kind: 'opened' };

/** Where the install stands. */
type Stage =
  | { kind: 'start' }
  | { kind: 'running'; id: string }
  | { kind: 'command'; command: string }
  | { kind: 'failed'; words: string; line: string | null }
  | { kind: 'connect'; connect: Connect }
  | { kind: 'installed' };

type Steps = Readonly<Record<Step, 'pending' | 'running' | 'done'>>;

/** The steps a run reached, each running or done; a later step done marks every one before it done. */
function advance(steps: Steps, progress: InstallProgress): Steps {
  const next = { ...steps };
  const at = STEPS.indexOf(progress.step);
  if (progress.state === 'done') for (const step of STEPS.slice(0, at + 1)) next[step] = 'done';
  else if (next[progress.step] === 'pending') next[progress.step] = 'running';
  return next;
}

const NONE_YET: Steps = { fetch: 'pending', check: 'pending', install: 'pending', connect: 'pending' };
const TOOLS_DONE: Steps = { fetch: 'done', check: 'done', install: 'done', connect: 'running' };
const ALL_DONE: Steps = { fetch: 'done', check: 'done', install: 'done', connect: 'done' };

/** The step bar: one bar per step, the ones reached filled. */
function StepBar({ at }: { at: number }) {
  return (
    <div aria-hidden="true" className="flex gap-(--cue-space-1)">
      {[1, 2].map((step) => (
        <span key={step} className={`h-1 flex-1 rounded-full ${step <= at ? 'bg-accent' : 'bg-surface-3'}`} />
      ))}
    </div>
  );
}

/** The install's steps, as a short list: ticked, running, or not reached. */
function StepList({ steps, version }: { steps: Steps; version: string | null }) {
  return (
    <ul aria-label={FIRST_RUN_COPY.progress} data-slot="install-steps" className="m-0 flex list-none flex-col p-0">
      {STEPS.map((step) => {
        const state = steps[step];
        return (
          <li
            key={step}
            data-install-step={step}
            data-state={state}
            className="flex items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) text-(length:--cue-text-ui) first:border-t-0"
          >
            {state === 'done' ? (
              <span className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-(--cue-ok-soft) text-ok">
                <Check aria-hidden="true" className="size-3" />
              </span>
            ) : state === 'running' ? (
              <span
                aria-hidden="true"
                className="size-4 shrink-0 animate-spin rounded-full border-2 border-surface-3 border-t-accent"
              />
            ) : (
              <span aria-hidden="true" className="size-4.5 shrink-0 rounded-full border border-surface-3" />
            )}
            <span className={state === 'pending' ? 'text-fg-muted' : 'text-fg'}>
              {state === 'running'
                ? FIRST_RUN_COPY.steps[step].running
                : step === 'fetch' && version !== null
                  ? `${FIRST_RUN_COPY.steps.fetch.done} ${version}`
                  : FIRST_RUN_COPY.steps[step].done}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function FirstRun({
  onSettings,
  onDone,
}: {
  /** Folders ›: Settings, where the folders the tools use are named. */
  onSettings?: (() => void) | undefined;
  /** The journey is over: the app opens as it always does. */
  onDone: () => void;
}) {
  const bridge = useBridge();
  const change = useChange();
  const { installation, refresh } = useAppData();
  const installed = installation.state === 'ready' && installation.value.installed;
  const version = installation.state === 'ready' ? installation.value.version : null;
  const [stage, setStage] = useState<Stage>({ kind: 'start' });
  const [steps, setSteps] = useState<Steps>(NONE_YET);
  const [onStep, setOnStep] = useState<1 | 2>(1);
  const [adding, setAdding] = useState<'file' | 'empty' | null>(null);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  // Noticed by itself (§9): until it is installed, here or at a terminal, it looks again every few seconds.
  useEffect(() => {
    if (installed) return;
    const timer = setInterval(() => void refresh('installation'), NOTICE_EVERY_MS);
    return () => clearInterval(timer);
  }, [installed, refresh]);

  // Adding Agent Comms to Claude Code: core's `mcp install`, prepared, for the person to approve on the card.
  const connect = useCallback(async () => {
    setStage({ kind: 'connect', connect: { kind: 'preparing' } });
    const outcome = await change.run({ kind: 'mcpInstall', client: 'claude-code', server: 'core' });
    if (!live.current) return;
    if (outcome.state === 'needsTerminal') setStage({ kind: 'connect', connect: { kind: 'waiting', change: outcome } });
    else if (outcome.state === 'applied') {
      setSteps(ALL_DONE);
      setStage({ kind: 'installed' });
    } else setStage({ kind: 'connect', connect: { kind: 'refused', message: outcome.message } });
  }, [change]);

  // The tools are here, whoever put them here: Claude Code next, asked once.
  const asked = useRef(false);
  useEffect(() => {
    if (!installed || asked.current) return;
    asked.current = true;
    setSteps(TOOLS_DONE);
    void connect();
  }, [installed, connect]);

  const install = useCallback(() => {
    setSteps(NONE_YET);
    const { id, outcome } = bridge.installTools((progress) => {
      if (live.current) setSteps((before) => advance(before, progress));
    });
    setStage({ kind: 'running', id });
    const ended = (result: InstallOutcome) => {
      if (!live.current) return;
      if (result.outcome === 'installed') {
        setSteps(TOOLS_DONE);
        // Read again: `<data>/launch/core` there moves it on to Claude Code.
        void refresh('installation');
      } else if (result.outcome === 'needsYes' || result.outcome === 'notFound')
        setStage({ kind: 'command', command: result.command });
      else if (result.outcome === 'stopped') setStage({ kind: 'start' });
      else
        setStage({
          kind: 'failed',
          words: result.outcome === 'timedOut' ? FIRST_RUN_COPY.timedOut : FIRST_RUN_COPY.failed,
          line: result.outcome === 'failed' ? result.line : null,
        });
    };
    outcome.then(ended, (error: unknown) => ended({ outcome: 'failed', exit: null, line: errorMessage(error) }));
  }, [bridge, refresh]);

  const stop = () => {
    if (stage.kind === 'running') void bridge.installToolsStop(stage.id).catch(() => undefined);
  };

  const state: { tone: MarkTone; words: string } | null =
    stage.kind === 'running'
      ? { tone: 'warn', words: FIRST_RUN_COPY.installing }
      : stage.kind === 'connect'
        ? { tone: 'ok', words: FIRST_RUN_COPY.toolsInstalled(version) }
        : stage.kind === 'installed'
          ? { tone: 'ok', words: FIRST_RUN_COPY.installed(version) }
          : stage.kind === 'command'
            ? { tone: 'warn', words: FIRST_RUN_COPY.waiting }
            : stage.kind === 'failed'
              ? { tone: 'danger', words: stage.words }
              : null;
  const here = !setupsAtTerminal();

  return (
    <div data-slot="first-run" className="flex h-dvh min-h-0 flex-col bg-bg">
      {/* The strip across the top keeps the window's buttons clear; the window is dragged by it. */}
      <div
        aria-hidden="true"
        data-slot="first-run-strip"
        data-tauri-drag-region=""
        className="h-7 shrink-0 select-none [-webkit-app-region:drag] [app-region:drag]"
      />
      <main className="flex min-h-0 flex-1 justify-center overflow-y-auto px-(--cue-space-4) pt-18 pb-(--cue-space-8)">
        <div className="flex w-full max-w-140 flex-col gap-(--cue-space-4)">
          <h1 className="m-0 font-semibold text-(length:--cue-text-title) text-fg">{FIRST_RUN_COPY.welcome}</h1>
          <section
            aria-label={onStep === 1 ? FIRST_RUN_COPY.install : FIRST_RUN_COPY.workspace}
            data-slot="first-run-step"
            data-step={onStep}
            className="flex flex-col gap-(--cue-space-3) rounded-surface bg-surface-1 p-(--cue-space-5) shadow-md"
          >
            <StepBar at={onStep} />
            <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{FIRST_RUN_COPY.stepOf(onStep, 2)}</p>
            {onStep === 1 ? (
              <>
                <h2 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">
                  {FIRST_RUN_COPY.install}
                </h2>
                {state === null ? null : (
                  <span data-slot="install-state" data-stage={stage.kind}>
                    <StatusMark tone={state.tone}>{state.words}</StatusMark>
                  </span>
                )}
                {stage.kind === 'running' || stage.kind === 'connect' || stage.kind === 'installed' ? (
                  <StepList steps={steps} version={version} />
                ) : null}
                {stage.kind === 'command' ? (
                  // The board's command shown: exactly what the app would run, to run where it can; noticed here once done.
                  <div data-slot="install-command" className="flex flex-col gap-(--cue-space-2)">
                    <span className="text-(length:--cue-text-ui) text-fg-muted">{FIRST_RUN_COPY.command}</span>
                    <div className="flex items-center gap-(--cue-space-2)">
                      <code className="min-w-0 flex-1 break-all rounded-control bg-surface-2 px-(--cue-space-2) py-(--cue-space-1) font-mono text-(length:--cue-text-ui)">
                        <UntrustedText text={stage.command} />
                      </code>
                      <CopyButton text={stage.command} />
                    </div>
                  </div>
                ) : null}
                {stage.kind === 'failed' && stage.line !== null ? (
                  <p role="alert" className="m-0 text-(length:--cue-text-ui) text-danger">
                    <UntrustedText text={stage.line} />
                  </p>
                ) : null}
                {stage.kind === 'connect' ? (
                  <ConnectPart
                    connect={stage.connect}
                    here={here}
                    onAgain={() => void connect()}
                    onLater={() => setStage({ kind: 'connect', connect: { kind: 'later' } })}
                    onOpened={() => setStage({ kind: 'connect', connect: { kind: 'opened' } })}
                    onAdded={() => {
                      setSteps(ALL_DONE);
                      setStage({ kind: 'installed' });
                    }}
                  />
                ) : null}
                <div className="flex justify-end gap-(--cue-space-2)">
                  {stage.kind === 'start' ? (
                    <Button variant="primary" onClick={install} className="mr-auto">
                      {FIRST_RUN_COPY.installButton}
                    </Button>
                  ) : stage.kind === 'running' ? (
                    <Button variant="secondary" onClick={stop}>
                      {FIRST_RUN_COPY.stop}
                    </Button>
                  ) : stage.kind === 'installed' ||
                    (stage.kind === 'connect' &&
                      (stage.connect.kind === 'later' ||
                        stage.connect.kind === 'refused' ||
                        stage.connect.kind === 'opened')) ? (
                    <Button variant="primary" onClick={() => setOnStep(2)}>
                      {FIRST_RUN_COPY.next}
                    </Button>
                  ) : stage.kind === 'failed' ? (
                    <Button variant="primary" onClick={install}>
                      {FIRST_RUN_COPY.tryAgain}
                    </Button>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <p
                  data-slot="first-run-done"
                  className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
                >
                  <span className="flex size-4.5 items-center justify-center rounded-full bg-(--cue-ok-soft) text-ok">
                    <Check aria-hidden="true" className="size-3" />
                  </span>
                  {FIRST_RUN_COPY.toolsInstalled(version)}
                </p>
                <h2 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">
                  {FIRST_RUN_COPY.workspace}
                </h2>
                <ul
                  aria-label={FIRST_RUN_COPY.workspace}
                  className="m-0 flex list-none flex-col gap-(--cue-space-2) p-0"
                >
                  {(
                    [
                      ['file', ADD_WORKSPACE_COPY.fromFile, ADD_WORKSPACE_COPY.fromFileSub],
                      ['empty', ADD_WORKSPACE_COPY.emptyChoice, ADD_WORKSPACE_COPY.emptySub],
                    ] as const
                  ).map(([how, title, sub]) => (
                    <li key={how}>
                      <button
                        type="button"
                        data-start={how}
                        onClick={() => setAdding(how)}
                        className="flex w-full cursor-pointer items-center gap-(--cue-space-3) rounded-control border border-border bg-bg p-(--cue-space-3) text-left hover:border-accent"
                      >
                        <span aria-hidden="true" className="size-4 shrink-0 rounded-full border border-fg-subtle" />
                        <span className="flex flex-col">
                          <span className="text-(length:--cue-text-ui) text-fg">{title}</span>
                          <span className="text-(length:--cue-text-label) text-fg-muted">{sub}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          <div className="flex items-center justify-between text-(length:--cue-text-ui) text-fg-muted">
            <span>{FIRST_RUN_COPY.foldersLine}</span>
            {onSettings === undefined ? null : (
              <button
                type="button"
                onClick={onSettings}
                className="cursor-pointer border-0 bg-transparent p-0 text-accent"
              >
                {FIRST_RUN_COPY.folders}
              </button>
            )}
          </div>
        </div>
      </main>
      {adding === null ? null : (
        // Add workspace's own journey (phase 5b's), at the way the person chose; closed, the app opens as always.
        <TenantProvider>
          <FirstWorkspace start={adding} onBack={() => setAdding(null)} onDone={onDone} />
        </TenantProvider>
      )}
    </div>
  );
}

/**
 * Add Agent Comms to Claude Code: core's preview of registering its server with Claude Code, on the approve card (J2),
 * approved here on macOS (`mcpInstallApproved`, as Connections approves one), in Terminal elsewhere. A
 * refusal is said on the card, which stays for its Cancel; cancelled, it can be asked for again, and First run goes on
 * without it.
 */
function ConnectPart({
  connect,
  here,
  onAgain,
  onLater,
  onOpened,
  onAdded,
}: {
  connect: Connect;
  here: boolean;
  onAgain: () => void;
  onLater: () => void;
  onOpened: () => void;
  onAdded: () => void;
}) {
  return (
    <section
      aria-label={FIRST_RUN_COPY.connect}
      data-slot="first-run-connect"
      className="flex flex-col gap-(--cue-space-2)"
    >
      {connect.kind === 'preparing' ? (
        <StatusMark tone="busy">{FIRST_RUN_COPY.preparing}</StatusMark>
      ) : connect.kind === 'waiting' ? (
        <ChangeApproveCard
          key={connect.change.approvalId}
          change={connect.change}
          what={FIRST_RUN_COPY.connectWhat}
          approveLabel={FIRST_RUN_COPY.addIt}
          onDone={(result) => (result === 'cancelled' ? onLater() : onOpened())}
          inApp={
            here
              ? {
                  title: FIRST_RUN_COPY.addIt,
                  approve: FIRST_RUN_COPY.addIt,
                  call: {
                    kind: 'mcpInstallApproved',
                    client: 'claude-code',
                    server: 'core',
                    approvalId: connect.change.approvalId,
                  },
                  failed: FIRST_RUN_COPY.connectFailed,
                  onApproved: onAdded,
                  onVoid: onAgain,
                }
              : undefined
          }
        />
      ) : connect.kind === 'opened' ? null : (
        <div className="flex items-center gap-(--cue-space-2)">
          <p role={connect.kind === 'refused' ? 'alert' : undefined} className="m-0 flex-1 text-fg-muted">
            <UntrustedText
              text={
                connect.kind === 'refused' ? FIRST_RUN_COPY.connectFailed(connect.message) : FIRST_RUN_COPY.notConnected
              }
            />
          </p>
          <Button variant="secondary" size="sm" onClick={onAgain}>
            {FIRST_RUN_COPY.addIt}
          </Button>
        </div>
      )}
    </section>
  );
}

/**
 * Add workspace's journey, started the way the person chose. Closed with a workspace there — this one, or one an earlier
 * install kept — First run is over; closed with none, it is step 2 again. Where workspaces cannot be read, closing it
 * ends First run too, so nobody is kept from the app.
 */
function FirstWorkspace({
  start,
  onBack,
  onDone,
}: {
  start: 'file' | 'empty';
  onBack: () => void;
  onDone: () => void;
}) {
  const { tenants, status } = useTenantView();
  return (
    <AddWorkspaceJourney
      start={start}
      onClose={() => (tenants.length > 0 || status === 'unreadable' ? onDone() : onBack())}
    />
  );
}
