import { Button, IconButton, InfoTip, Panel, Row, Switch } from '@cueplusplus/ui';
import { ChevronRight } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { COPY, needsLine } from '../copy.ts';
import type { Loadable } from '../data.tsx';
import { useAppData, useEventsVersion } from '../data.tsx';
import { GATES, supports } from '../gates.ts';
import { useCall } from '../hooks/use-call.ts';
import { useReloadOnReturn } from '../hooks/use-reload-on-return.ts';
import {
  folderIsInside,
  type NativeSessionsState,
  type ProgramState,
  readAgentSessions,
  type SessionLimits,
  type SessionsState,
  sessionRoots,
} from '../integrations.ts';
import { type Call, type CliResult, errorMessage, type TerminalCommand } from '../ipc.ts';
import { shownFolder } from '../lanes.ts';
import { type Destination, useNavigate, useShellNavigate } from '../navigation.tsx';
import { nearestProject } from '../screens/projects/nearest.ts';
import { useProjectsList } from '../screens/tenant/FolderOffer.tsx';
import { joinWords } from '../screens/tenant/TakeOutSheet.tsx';
import { useTenantView } from '../screens/tenant/TenantProvider.tsx';
import { type RowTone, TenantGroup, TenantRow, TenantTile } from '../screens/tenant/TenantRow.tsx';
import { useAiAccountList } from '../screens/tenant/use-ai-accounts.ts';
import { readStartedList, runningNow, type StartedSession } from '../started-sessions.ts';
import type { ProjectV1 } from '../workflows/types.ts';
import { DoInTerminal, setupsAtTerminal } from './DoInTerminal.tsx';
import { LoadingBlock } from './Loading.tsx';
import { OwnerConfirming } from './OwnerConfirming.tsx';
import type { PageHelpSection } from './PageHelp.tsx';
import { PartHeading } from './PartHeading.tsx';
import { RowMenu } from './RowMenu.tsx';
import type { ScreenPart } from './ScreenParts.tsx';
import { ScreenState } from './ScreenState.tsx';
import { UntrustedText } from './UntrustedText.tsx';

/*
 * Settings › Integrations › Agent sessions (native sessions design 2026-11-21 §9.4, board `native-sessions.html` states
 * `#settings` and `#settings-check`): the switch that lets workflows start Claude Code sessions, the programs they run
 * on, the started sessions with a turn running or waiting, the limits of §7.7 and the folders a session may work in. No
 * Claude Stream row (§11). What each part means is in Settings' help (`INTEGRATIONS_HELP`) and behind the heading's ⓘ
 * (screen text design 2026-11-13, T3).
 *
 * Start sessions on is the person's alone (§7.9): on a Mac the app's own command, after macOS confirms the device's
 * owner (`Bridge.sessionsOn`, as Laya's turn-on is); elsewhere at a terminal. Off, and Stop, are tightenings, applied at
 * once. An event service before 0.37.0 says none of native sessions' part, and the page shows its folders alone.
 */

/** Where Settings → Integrations is, for a link to land on it. */
export const INTEGRATIONS_SECTION = 'integrations';

export const INTEGRATIONS_COPY = {
  title: 'Integrations',
  sessions: 'Agent sessions',
  about: 'What agent sessions are, and what a started one may do',
  aboutText:
    'A workflow can start Claude Code on this Mac, headless, in a fresh worktree of a project, on your own sign-in. A started session reads its work through Agent Comms, runs no commands and reaches no web page. Open session hands it to you.',
  startSessions: 'Start sessions',
  startSessionsName: 'Workflows may start sessions',
  programs: 'Programs',
  aiAccounts: 'AI accounts ›',
  claude: 'Claude Code',
  codex: 'Codex',
  ready: 'Ready',
  notChecked: 'Not checked yet',
  notSignedIn: 'Not signed in',
  notOnThisMac: 'Not on this Mac',
  // On this Mac, but in a folder Agent Comms won't run it from (§9.4): its own chip, and why behind its ⓘ.
  notTrusted: 'Not in a safe folder',
  whyNotTrusted: 'Why Claude Code isn’t used',
  notTrustedWhy:
    'Claude Code is on this Mac, but in a folder that others can change, or one a session works in, so Agent Comms won’t run it from there. Install it where only you can change it, then Check again.',
  notOffered: 'Not offered yet',
  startsOn: (versions: string) => `Sessions start on ${versions} only`,
  whyCodex: 'Why Codex isn’t offered',
  codexWhy: 'While it works, Codex can read anywhere on this Mac. It comes once that is confined.',
  moreClaude: 'More: Claude Code',
  checkAgain: 'Check again',
  notCheckedBanner: (version: string) => `Claude Code ${version} isn’t checked yet, so no Claude Code session starts.`,
  updates: 'Updates ›',
  running: 'Running now',
  nothingRunning: 'Nothing running',
  working: 'Working',
  waiting: 'Waiting',
  since: (time: string) => `since ${time}`,
  waitingCount: (count: number) => `${count} waiting`,
  stop: 'Stop',
  openWork: 'Open in Active work',
  limits: 'Limits',
  atOnce: 'At once',
  eachTurn: 'Each turn',
  thisHour: 'This hour',
  fromOneSender: 'From one sender',
  turns: (count: number) => (count === 1 ? '1 turn' : `${count} turns`),
  upTo: (minutes: number) => (minutes === 1 ? 'Up to 1 minute' : `Up to ${minutes} minutes`),
  ofTurns: (used: number, most: number) => `${used} of ${most} turns`,
  anHour: (count: number) => (count === 1 ? '1 turn an hour' : `${count} turns an hour`),
  allowed: 'Folders a session may work in',
  allowFolder: 'Allow a folder…',
  noFolders: 'None yet',
  // The folders a session may work in (workspaces design WS38, §15; boards `AgentsReached`, `AgentsReachedStream`).
  streamDecides: 'Claude Stream decides these. Change them there.',
  whoDecides: 'Who decides these',
  inWorkspace: (where: string) => `In ${where}`,
  several: 'Several workspaces',
  holdsSeveral: (words: string) =>
    `Holds folders of ${words}, so it is in no workspace of its own. A workflow still needs a project in its own workspace to work in here.`,
  unreadable: 'This could not be read.',
} as const;

/** What the part's words mean, under its name in Settings' help: the page shows only what it is. */
export const INTEGRATIONS_HELP: PageHelpSection = {
  heading: INTEGRATIONS_COPY.title,
  lines: [
    `Agent sessions: ${INTEGRATIONS_COPY.aboutText} Start sessions is off until you turn it on; off again, every running turn stops.`,
    'Programs: sessions run only on a version of Claude Code Agent Comms has checked. After Claude Code updates itself, they wait until the new version is checked. Codex is not offered yet.',
    'Limits hold a turn until there is room again; they never drop one.',
    'Folders a session may work in are for sessions a workflow starts: a session may work in each, and in the folders inside it. A session you open yourself keeps access to everything.',
    'Later: GitHub issues, Notion pages, calendars. They come in a later release.',
  ],
};

/**
 * Where this part's links go: the screen's own way when it gives one, else the shell's — Settings gives none, so AI
 * accounts ›, Updates › and Active work open through the shell, as its banner's Details does.
 */
function useGo(): ((to: Destination) => void) | null {
  const navigate = useNavigate();
  const shell = useShellNavigate();
  return navigate ?? shell;
}

const SESSIONS: Call = { kind: 'integrationShow', integration: 'agent-sessions' };
const STARTED: Call = { kind: 'eventsSessionsStarted' };

/** What Integrations reads: the events service's version, and once it has integrations, the agent sessions' part. */
export interface AgentSessionsRead {
  version: Loadable<string>;
  shown: { result: Loadable<unknown>; reload(): Promise<void> };
  /** What it said, read; null until it is, or when it could not be. */
  read: SessionsState | null;
}

/**
 * Integrations' reads, made once by Settings (`enabled` once the events service's launcher is here), so its rail can say
 * how the part stands and the part shows the same reading: the events service's version, then, only on one with the
 * rule editor (0.33.0), the agent sessions' part.
 */
export function useAgentSessions(enabled: boolean): AgentSessionsRead {
  const { result: version } = useEventsVersion(enabled);
  const gated = version.state === 'ready' && supports(version.value, 'ruleEditor');
  const shown = useCall<unknown>(gated ? SESSIONS : null);
  useReloadOnReturn(shown.reload);
  const read = shown.result.state === 'ready' ? readAgentSessions(shown.result.value) : null;
  return { version, shown, read };
}

/**
 * How Integrations stands, for its part in Settings' rail (board `#settings`, `#settings-check`): Ready when Claude Code
 * is; 1, as a warning, when its version is not checked yet — the page's one banner; nothing otherwise.
 */
export function integrationsStanding({ read }: AgentSessionsRead): Pick<ScreenPart, 'hint' | 'hintTone'> {
  const claude = read?.native?.claude ?? null;
  if (claude === null) return {};
  if (claude.status === 'not-checked') return { hint: '1', hintTone: 'warn' };
  return claude.status === 'ready' ? { hint: INTEGRATIONS_COPY.ready, hintTone: 'ok' } : {};
}

/**
 * Settings → Integrations, once the events service is one with integrations; otherwise what it needs first, or nothing.
 * A link from the rule editor opens this part of Settings (`useScreenPart`).
 */
export function Integrations({ sessions }: { sessions: AgentSessionsRead }) {
  const { installation } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  if (!present) return null;
  return <Gated sessions={sessions} />;
}

function Gated({ sessions }: { sessions: AgentSessionsRead }) {
  const { version } = sessions;
  // While the events service's version is read, the page shows with lines where its facts will go: the same page it is
  // once read, so it stays in place and is not drawn again. One before integrations says what it needs, in the same part.
  if (version.state === 'loading' || (version.state === 'ready' && supports(version.value, 'ruleEditor')))
    return <AgentSessions sessions={sessions} />;
  return (
    <AgentSessions sessions={sessions}>
      <Panel>
        <div className="px-(--cue-pad-row-x) py-(--cue-space-3)">
          <ScreenState value={version}>
            {(installed) => (
              <div className="flex flex-col gap-(--cue-space-1)">
                <p className="text-fg">{COPY.updateToUse}</p>
                <p className="text-fg-muted">{needsLine(GATES.ruleEditor, installed)}</p>
              </div>
            )}
          </ScreenState>
        </div>
      </Panel>
    </AgentSessions>
  );
}

/**
 * The part, named for the rail's Integrations, which holds Agent sessions alone: its heading — Agent sessions, its ⓘ
 * and, once read, the switch — and what is under it.
 */
function Part({ head, children }: { head?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <section id={INTEGRATIONS_SECTION} aria-label={INTEGRATIONS_COPY.title}>
      <section aria-labelledby={headingId} className="flex flex-col gap-(--cue-space-4)">
        <PartHeading
          id={headingId}
          title={INTEGRATIONS_COPY.sessions}
          help={<InfoTip label={INTEGRATIONS_COPY.about} text={INTEGRATIONS_COPY.aboutText} />}
          actions={head}
        />
        {children}
      </section>
    </section>
  );
}

/** The page, or with `children`, what an older event service needs instead, in the same part. */
function AgentSessions({ sessions, children }: { sessions: AgentSessionsRead; children?: ReactNode }) {
  const { shown, read } = sessions;
  if (children !== undefined) return <Part>{children}</Part>;
  if (shown.result.state !== 'ready' || read === null)
    return (
      <Part>
        {shown.result.state === 'ready' ? (
          <p role="alert" className="text-danger">
            {INTEGRATIONS_COPY.unreadable}
          </p>
        ) : (
          <ScreenState value={shown.result} loading={<LoadingBlock lines={3} />}>
            {() => null}
          </ScreenState>
        )}
      </Part>
    );
  const native = read.native;
  // An event service before native sessions: its folders alone.
  if (native === null)
    return (
      <Part>
        <SessionFolders read={read} onChanged={shown.reload} />
      </Part>
    );
  return (
    <Part head={<StartSessions on={native.on} onChanged={shown.reload} />}>
      {native.claude.status === 'not-checked' && native.claude.version !== null ? (
        <NotCheckedBanner version={native.claude.version} />
      ) : null}
      <Programs native={native} onCheckAgain={shown.reload} />
      <RunningNow />
      <Limits limits={native.limits} turnsThisHour={native.turnsThisHour} />
      <SessionFolders read={read} onChanged={shown.reload} />
    </Part>
  );
}

/**
 * The Start sessions switch (§7.9). On is the person's act: on a Mac Rust asks macOS for the device's owner first and runs
 * nothing until it says yes, and that prompt is the only way through there — a refusal is said as it is, never sent to
 * a terminal that would skip the prompt; off a Mac, where nothing attests the app, Do it in Terminal opens the same words
 * there. Off applies at once.
 */
function StartSessions({ on, onChanged }: { on: boolean; onChanged: () => Promise<void> }) {
  const bridge = useBridge();
  const [busy, setBusy] = useState<'on' | 'off' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [atTerminal, setAtTerminal] = useState(false);
  const terminal: TerminalCommand = { kind: 'atTerminal', call: { kind: 'integrationSessionsOn' } };
  // A prompt macOS did not confirm ran nothing, and Rust's one line says so; any other refusal is the service's words.
  const said = (result: CliResult): string | null => {
    if (result.status === 'ok') return null;
    return result.status === 'failed' ? result.message : INTEGRATIONS_COPY.unreadable;
  };
  const turn = async (next: boolean) => {
    setProblem(null);
    if (next && setupsAtTerminal()) {
      setAtTerminal(true);
      return;
    }
    setBusy(next ? 'on' : 'off');
    try {
      const result = next ? await bridge.sessionsOn() : await bridge.cli({ kind: 'integrationSessionsOff' });
      setProblem(said(result));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(null);
      await onChanged();
    }
  };
  return (
    <div className="flex flex-col items-end gap-(--cue-space-1)" data-slot="start-sessions">
      <div className="flex items-center gap-(--cue-space-2)">
        <span className="text-(length:--cue-text-label) text-fg-muted" aria-hidden="true">
          {INTEGRATIONS_COPY.startSessions}
        </span>
        <Switch
          aria-label={INTEGRATIONS_COPY.startSessionsName}
          checked={busy === null ? on : busy === 'on'}
          disabled={busy !== null}
          onCheckedChange={(next: boolean) => void turn(next)}
        />
      </div>
      {busy === 'on' ? <OwnerConfirming /> : null}
      {problem === null ? null : (
        <p role="alert" className="m-0 text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
      {atTerminal ? (
        <DoInTerminal
          command={terminal}
          onCancel={() => setAtTerminal(false)}
          onDone={() => {
            setAtTerminal(false);
            void onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

/** A version not checked stops every session (§7.6): the page's one banner, with Updates ›. No stripe; its own tint. */
function NotCheckedBanner({ version }: { version: string }) {
  const navigate = useGo();
  return (
    <div
      data-slot="not-checked"
      className="flex flex-wrap items-center gap-(--cue-space-3) rounded-surface bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-3)"
    >
      <p className="m-0 min-w-0 flex-1 text-fg">
        <UntrustedText text={INTEGRATIONS_COPY.notCheckedBanner(version)} />
      </p>
      {navigate === null ? null : (
        <Button size="sm" variant="ghost" onClick={() => navigate({ screen: 'settings', section: 'updates' })}>
          {INTEGRATIONS_COPY.updates}
        </Button>
      )}
    </div>
  );
}

const PROGRAM_CHIPS: Readonly<Record<ProgramState['status'], { words: string; tone: RowTone }>> = {
  ready: { words: INTEGRATIONS_COPY.ready, tone: 'ok' },
  'not-checked': { words: INTEGRATIONS_COPY.notChecked, tone: 'warn' },
  'not-signed-in': { words: INTEGRATIONS_COPY.notSignedIn, tone: 'warn' },
  'not-on-this-mac': { words: INTEGRATIONS_COPY.notOnThisMac, tone: 'neutral' },
  'not-trusted': { words: INTEGRATIONS_COPY.notTrusted, tone: 'warn' },
  'not-offered': { words: INTEGRATIONS_COPY.notOffered, tone: 'neutral' },
};

/**
 * Programs: Claude Code with its version and who it is signed in as (AI accounts' own read, the person's), and its chip;
 * Codex, not offered yet, with why behind its ⓘ. AI accounts › is where to sign in.
 */
function Programs({ native, onCheckAgain }: { native: NativeSessionsState; onCheckAgain: () => Promise<void> }) {
  const navigate = useGo();
  const { accounts } = useAiAccountList({ check: 'once' });
  const signedInAs = (id: ProgramState['id']): string | null => {
    const account = accounts?.find((each) => each.id === id);
    const identity = account?.hasCredential === true ? (account.identity ?? null) : null;
    return identity !== null && 'email' in identity ? identity.email : null;
  };
  const { claude, codex } = native;
  const facts = (program: ProgramState) =>
    [program.version, signedInAs(program.id)].filter((each): each is string => each !== null).join(' · ') || undefined;
  return (
    <TenantGroup
      title={INTEGRATIONS_COPY.programs}
      action={
        navigate === null ? undefined : (
          <Button size="sm" variant="ghost" onClick={() => navigate({ screen: 'ai-accounts' })}>
            {INTEGRATIONS_COPY.aiAccounts}
          </Button>
        )
      }
    >
      <Panel>
        <ul className="m-0 flex list-none flex-col p-0">
          <li data-program="claude">
            <TenantRow
              tile={<TenantTile>C</TenantTile>}
              name={INTEGRATIONS_COPY.claude}
              sub={facts(claude)}
              chip={PROGRAM_CHIPS[claude.status]}
              extra={
                claude.status === 'not-trusted' ? (
                  <InfoTip label={INTEGRATIONS_COPY.whyNotTrusted} text={INTEGRATIONS_COPY.notTrustedWhy} />
                ) : undefined
              }
              say={
                claude.status === 'not-checked' && claude.checked.length > 0
                  ? INTEGRATIONS_COPY.startsOn(joinWords(claude.checked))
                  : undefined
              }
              actions={
                <RowMenu
                  always
                  label={INTEGRATIONS_COPY.moreClaude}
                  items={[{ label: INTEGRATIONS_COPY.checkAgain, onSelect: () => void onCheckAgain() }]}
                />
              }
            />
          </li>
          <li data-program="codex">
            <TenantRow
              tile={<TenantTile>X</TenantTile>}
              name={INTEGRATIONS_COPY.codex}
              sub={facts(codex)}
              chip={PROGRAM_CHIPS[codex.status]}
              extra={<InfoTip label={INTEGRATIONS_COPY.whyCodex} text={INTEGRATIONS_COPY.codexWhy} />}
            />
          </li>
        </ul>
      </Panel>
    </TenantGroup>
  );
}

/** A started session's worktree, by its last folder's name: `ns-4f2a91c0`, or a Make a worktree step's branch folder. */
function worktreeName(worktree: string): string {
  return worktree.replace(/\/+$/u, '').split('/').pop() ?? worktree;
}

/**
 * Running now: the started sessions with a turn running or waiting (`sessions started`), each opening its work in Active
 * work, and Stop for the one running. Stop is a tightening, at once (§6.2).
 */
function RunningNow() {
  const bridge = useBridge();
  const navigate = useGo();
  const started = useCall<unknown>(STARTED);
  useReloadOnReturn(started.reload);
  const [stopping, setStopping] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const stop = async (session: StartedSession) => {
    setStopping(session.id);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsSessionStop', session: session.id });
      if (result.status === 'failed') setProblem(result.message);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      await started.reload();
      setStopping(null);
    }
  };
  const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { timeStyle: 'short' });
  return (
    <TenantGroup title={INTEGRATIONS_COPY.running}>
      <ScreenState value={started.result} loading={<LoadingBlock lines={2} />}>
        {(value) => {
          const listed = readStartedList(value);
          if (listed === null)
            return (
              <p role="alert" className="text-danger">
                {INTEGRATIONS_COPY.unreadable}
              </p>
            );
          const now = runningNow(listed);
          if (now.length === 0)
            return (
              <Panel>
                <p data-slot="nothing-running" className="m-0 px-(--cue-pad-row-x) py-(--cue-space-3) text-fg-muted">
                  {INTEGRATIONS_COPY.nothingRunning}
                </p>
              </Panel>
            );
          return (
            <Panel>
              <ul className="m-0 flex list-none flex-col p-0">
                {now.map((session) => (
                  <li key={session.id} data-started-session={session.id}>
                    <TenantRow
                      name={<UntrustedText text={`${session.project} · ${worktreeName(session.worktree)}`} />}
                      sub={[
                        INTEGRATIONS_COPY.claude,
                        session.workflow,
                        session.running && session.turnStartedAt !== null
                          ? INTEGRATIONS_COPY.since(time(session.turnStartedAt))
                          : session.running
                            ? null
                            : INTEGRATIONS_COPY.waitingCount(session.waiting),
                      ]
                        .filter((each): each is string => each !== null)
                        .join(' · ')}
                      chip={
                        session.running
                          ? { words: INTEGRATIONS_COPY.working, tone: 'accent' }
                          : { words: INTEGRATIONS_COPY.waiting, tone: 'warn' }
                      }
                      actions={
                        <>
                          {session.running ? (
                            <Button size="sm" loading={stopping === session.id} onClick={() => void stop(session)}>
                              {INTEGRATIONS_COPY.stop}
                            </Button>
                          ) : null}
                          {navigate === null ? null : (
                            <IconButton
                              size="sm"
                              icon={ChevronRight}
                              aria-label={INTEGRATIONS_COPY.openWork}
                              title={INTEGRATIONS_COPY.openWork}
                              onClick={() => navigate({ screen: 'active-work', show: 'progress' })}
                            />
                          )}
                        </>
                      }
                    />
                  </li>
                ))}
              </ul>
            </Panel>
          );
        }}
      </ScreenState>
      {problem === null ? null : (
        <p role="alert" className="m-0 text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
    </TenantGroup>
  );
}

/** Limits (§7.7): at once, each turn, this hour's turns of the Mac's, and from one sender. */
function Limits({ limits, turnsThisHour }: { limits: SessionLimits; turnsThisHour: number }) {
  const rows: [string, string, string][] = [
    ['at-once', INTEGRATIONS_COPY.atOnce, INTEGRATIONS_COPY.turns(limits.turnsAtOnce)],
    ['each-turn', INTEGRATIONS_COPY.eachTurn, INTEGRATIONS_COPY.upTo(limits.turnMinutes)],
    ['this-hour', INTEGRATIONS_COPY.thisHour, INTEGRATIONS_COPY.ofTurns(turnsThisHour, limits.turnsPerHour)],
    ['one-sender', INTEGRATIONS_COPY.fromOneSender, INTEGRATIONS_COPY.anHour(limits.turnsPerSenderHour)],
  ];
  return (
    <TenantGroup title={INTEGRATIONS_COPY.limits}>
      <Panel>
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map(([key, name, value]) => (
            <li key={key} data-limit={key}>
              <Row className="items-center gap-(--cue-space-4)">
                <span className="min-w-0 flex-1 text-fg">{name}</span>
                <span className="shrink-0 text-fg-muted">{value}</span>
              </Row>
            </li>
          ))}
        </ul>
      </Panel>
    </TenantGroup>
  );
}

/**
 * The workspaces a folder a session may work in holds, through the projects in it or around it (§15): it is "In acme"
 * through a project, and one that holds several workspaces' folders is in none of its own. Around it, only the nearest
 * project counts (discover-projects §7.4): a project at the home folder holds no folder another project holds.
 */
function workspacesOf(root: string, projects: readonly ProjectV1[]): string[] {
  const words = new Set<string>();
  for (const project of projects) {
    if (project.tenant === undefined) continue;
    if (project.folders.some((each) => folderIsInside(each.folder, root))) words.add(project.tenant);
  }
  const around = nearestProject(root, projects);
  if (around?.tenant !== undefined) words.add(around.tenant);
  return [...words];
}

/**
 * The folders a session a workflow starts may work in, each with the workspace it is in, if one; one that holds several
 * workspaces' folders says so in its chip, and why on its hover. Allow a folder… adds one chosen in this Mac's dialog.
 * Where Claude Stream decides them (a test's relay only), a hint beside the list's name says to change them there.
 */
function SessionFolders({ read, onChanged }: { read: SessionsState; onChanged: () => Promise<void> }) {
  const bridge = useBridge();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const { tenants, supported } = useTenantView();
  const { projects } = useProjectsList(supported);
  const { roots, relay } = sessionRoots(read);
  const labelOf = (word: string) => tenants.find((each) => each.word === word)?.label ?? word;
  const [allowing, setAllowing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const allow = async () => {
    setProblem(null);
    setAllowing(true);
    try {
      const folder = await bridge.pickFolder();
      if (folder === null) return;
      const result = await bridge.cli({ kind: 'integrationAllowFolder', folder });
      if (result.status === 'failed') setProblem(result.message);
      await onChanged();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setAllowing(false);
    }
  };
  return (
    <TenantGroup
      title={INTEGRATIONS_COPY.allowed}
      mark={relay ? <InfoTip text={INTEGRATIONS_COPY.streamDecides} label={INTEGRATIONS_COPY.whoDecides} /> : undefined}
      action={
        relay ? undefined : (
          <Button size="sm" loading={allowing} onClick={() => void allow()}>
            {INTEGRATIONS_COPY.allowFolder}
          </Button>
        )
      }
    >
      {roots.length === 0 ? (
        <Panel>
          <p className="m-0 px-(--cue-pad-row-x) py-(--cue-space-3) text-fg-muted">{INTEGRATIONS_COPY.noFolders}</p>
        </Panel>
      ) : (
        <Panel>
          <ul className="m-0 flex list-none flex-col p-0">
            {roots.map((root) => {
              const words = projects === null ? [] : workspacesOf(root, projects);
              const only = words.length === 1 ? (words[0] ?? null) : null;
              return (
                <li key={root} data-session-folder={root}>
                  <TenantRow
                    tile={<TenantTile>F</TenantTile>}
                    name={<UntrustedText text={shownFolder(root, home)} />}
                    chip={
                      only !== null
                        ? { words: INTEGRATIONS_COPY.inWorkspace(labelOf(only)), tone: 'neutral' }
                        : words.length > 1
                          ? { words: INTEGRATIONS_COPY.several, tone: 'neutral' }
                          : undefined
                    }
                    say={words.length > 1 ? INTEGRATIONS_COPY.holdsSeveral(joinWords(words.map(labelOf))) : undefined}
                  />
                </li>
              );
            })}
          </ul>
        </Panel>
      )}
      {problem === null ? null : (
        <p role="alert" className="m-0 text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
    </TenantGroup>
  );
}
