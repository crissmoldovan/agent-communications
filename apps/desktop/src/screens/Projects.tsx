/**
 * Projects (screens rework design 2026-11-16, §6; board `projects.html`): the code the person works on — GitHub
 * repositories or folders — each in one workspace, a list beside the project open (L1). A row is its name, where it is,
 * and a dot and a word only when it needs the person (L4). A project's page is a header with its ⋯ (Move to another
 * workspace…, Remove…) and one quiet line of where it is and how it stands (L3), then Overview · Routing:
 *
 * - Overview: the one problem that waits on the person first, as a card with its fix (L5) — a folder that moved (Use
 *   the folder it leads to, or Remove this folder), one no longer there or in two workspaces, one sessions may not work
 *   in (Allow this folder, where the person's own list decides; Choose another folder…) — then its folders, with Add a
 *   folder…, then the sessions working in it now, each opening in Activity.
 * - Routing: what it is, and what goes straight here (`projects/Routing.tsx`).
 *
 * Add a project is a journey (`projects/AddProject.tsx`, J1). Projects are the person's alone (workflows design §8.1):
 * only they add, change or remove one, and each change applies at once. Projects need the event service, from 0.36.0.
 * A name, a folder and what the person wrote are shown as text and nothing else.
 */
import { AlertDialog, Button, IconButton } from '@cueplusplus/ui';
import { FolderGit2, FolderOpen, Plus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useState } from 'react';
import { readSessions, type SessionView } from '../activity.ts';
import { useBridge } from '../bridge-context.tsx';
import { ListDetail } from '../components/ListDetail.tsx';
import { DISCOVER_ICON, ListIconButton } from '../components/ListHeader.tsx';
import {
  DetailHeader,
  type DetailState,
  DetailTabs,
  ListGroup,
  ListItem,
  ListItems,
  NothingOpen,
  RowLines,
  StatusMark,
} from '../components/ListItems.tsx';
import { LoadingLine } from '../components/Loading.tsx';
import { NeedsNewerCli } from '../components/NeedsNewerCli.tsx';
import { NewTag } from '../components/NewTag.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { DetailSkeleton, PageEmpty, PageError, RowsSkeleton } from '../components/PageStates.tsx';
import { RowMenu, SEPARATOR } from '../components/RowMenu.tsx';
import { BANNER_COPY } from '../components/ServiceBanner.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { useListSlot } from '../components/Workspace.tsx';
import { APP_LABELS } from '../connections.ts';
import { COPY } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import { useCall } from '../hooks/use-call.ts';
import { useReloadOnServiceTurn } from '../hooks/use-reload-on-return.ts';
import { readAgentSessions, sessionRoots } from '../integrations.ts';
import { errorMessage, MCP_CLIENTS, type McpClient } from '../ipc.ts';
import { folderWords, shownFolder } from '../lanes.ts';
import { takeDestination, useArrival, useShellNavigate } from '../navigation.tsx';
import { isMac } from '../platform.ts';
import { loadedEmptyWhenDown } from '../service-down.ts';
import type { TenantView, TenantViewV1 } from '../tenants.ts';
import { type ProjectFolderV1, type ProjectV1, readProjects, readScan } from '../workflows/types.ts';
import { NeedsCard, Row, RowState, SaidLine, Section, ShortAgo } from './agents-parts.tsx';
import { type AddEnded, AddProject } from './projects/AddProject.tsx';
import { DISCOVER_COPY, type DiscoverAdded, DiscoverProjects } from './projects/Discover.tsx';
import { gitOfFolder, shortRepo } from './projects/folder-git.ts';
import { isKeptFolder } from './projects/kept-folder.ts';
import { nearestProject } from './projects/nearest.ts';
import { ProjectRouting } from './projects/Routing.tsx';
import { PROJECTS_COPY, projectDocument } from './projects/shared.tsx';
import { type ProjectProblem, type Roots, type Standing, standingOf, workingName } from './projects/standing.ts';
import { ScreenFrame } from './Screen.tsx';
import { MOVE_PROJECT_COPY, MoveProjectSheet } from './tenant/MoveProjectSheet.tsx';
import { TenantMark } from './tenant/Switcher.tsx';
import { useTenantView } from './tenant/TenantProvider.tsx';

/** The page's help (I1): what Projects is for, a project's parts, and how to use them. */
export const PROJECTS_HELP: PageHelpContent = {
  what: PROJECTS_COPY.about,
  parts: [PROJECTS_COPY.helpParts.overview, PROJECTS_COPY.helpParts.routing],
  steps: [
    'Add a project, and choose its folder: a checkout of a GitHub repository, or any folder. Or start without one, and Agent Comms keeps one for it in ~/Agent Comms/Projects.',
    'Open a project: Overview shows what needs you first, with its fix, its folders, and the sessions working in it now.',
    'In Routing, say what the project is, so a judge can choose it, and pick the senders, Slack conversations and people whose messages go straight to it.',
    'Each change applies at once. A project’s ⋯ moves it to another workspace, or removes it; nothing in its folders is touched.',
  ],
};

/** How a project stands, as its row and its page's quiet line say it. */
function stateOf(standing: Standing): DetailState {
  return {
    tone: standing.tone,
    words:
      standing.state === 'ready'
        ? PROJECTS_COPY.ready
        : standing.state === 'not-allowed'
          ? PROJECTS_COPY.notAllowed
          : PROJECTS_COPY.needsYou,
  };
}

/** Where a project is, in a few words: its repository, Kept by Agent Comms, or its folder. */
function rowWhere(project: ProjectV1, home: string | null): string {
  if (project.repo !== null) return shortRepo(project.repo);
  const folder = project.folders.find((each) => each.kind !== 'worktree')?.folder;
  if (folder === undefined) return PROJECTS_COPY.aFolder;
  return isKeptFolder(folder, home) ? PROJECTS_COPY.kept : folderWords(shownFolder(folder, home));
}

/** The same, on its page's quiet line: GitHub and its repository, or a folder and whether Agent Comms keeps it. */
function pageWhere(project: ProjectV1, home: string | null): string {
  if (project.repo !== null) return PROJECTS_COPY.github(shortRepo(project.repo));
  const folder = project.folders.find((each) => each.kind !== 'worktree')?.folder;
  return folder !== undefined && isKeptFolder(folder, home) ? PROJECTS_COPY.keptWhere : PROJECTS_COPY.aFolder;
}

/** A client's name as the activity log has it, in words: its app's, where it is one, else as it said. */
function appWords(name: string): ReactNode {
  return MCP_CLIENTS.includes(name as McpClient) ? APP_LABELS[name as McpClient] : <UntrustedText text={name} />;
}

/** A relay session's provider, as its app: claude is Claude Code. */
function providerWords(provider: string): ReactNode {
  if (provider === 'claude') return APP_LABELS['claude-code'];
  if (provider === 'codex') return APP_LABELS.codex;
  return <UntrustedText text={provider} />;
}

/** One session working in a project now: what it is called, by what, how it stands, when, and its session in Activity. */
interface Working {
  readonly key: string;
  readonly name: string;
  readonly by: ReactNode;
  readonly state: 'busy' | 'idle' | 'watched' | null;
  readonly at: string | number;
  /** Its session in the activity log, to open in Activity; null where the log has none. */
  readonly session: string | null;
}

/** How far back Working now looks in the activity log: the last day. */
const WORKING_NOW_MS = 24 * 60 * 60 * 1000;

/**
 * The sessions working in a project now (board: Working now): Claude Stream's, busy or idle — each with the activity
 * log's session in its folder, to open in Activity — then the agent sessions the activity log saw in one of its folders
 * since `since` (the last day), each once, newest first. A session's folder is this project's only where no other of
 * `projects` holds it nearer (discover-projects §7.4): a project at the home folder holds what no other does. The list's
 * last-active time (`lastWorked`) counts every one read.
 */
function workingIn(
  project: ProjectV1,
  projects: readonly ProjectV1[],
  sessions: readonly SessionView[],
  home: string | null,
  since: number = Date.now() - WORKING_NOW_MS,
): Working[] {
  const own = project.folders.map((folder) => ({ folder: shownFolder(folder.folder, home), kind: folder.kind }));
  const all = projects.some((each) => each.projectId === project.projectId) ? projects : [...projects, project];
  const logged = sessions
    .filter(
      (session) =>
        session.folder !== null &&
        workingName(session.folder, own) !== null &&
        nearestProject(session.folder, all, (folder) => shownFolder(folder, home))?.projectId === project.projectId,
    )
    .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen));
  const relay: Working[] = (project.sessions ?? []).map((session) => {
    const folder = shownFolder(session.folder, home);
    const seen = logged.find((each) => each.folder === folder);
    return {
      key: session.session,
      name: workingName(folder, own) ?? folderWords(folder),
      by: (
        <>
          {providerWords(session.provider)}
          {seen?.connection == null ? null : (
            <>
              {' · '}
              <UntrustedText text={seen.connection.name} />
            </>
          )}
        </>
      ),
      state: session.state,
      at: session.lastActiveAt ?? (seen === undefined ? Date.now() : Date.parse(seen.lastSeen)),
      session: seen?.key ?? null,
    };
  });
  const relayFolders = new Set((project.sessions ?? []).map((session) => shownFolder(session.folder, home)));
  const fromLog: Working[] = logged
    .filter((session) => !relayFolders.has(session.folder as string) && Date.parse(session.lastSeen) >= since)
    .map((session) => ({
      key: session.key,
      name: workingName(session.folder as string, own) ?? folderWords(session.folder as string),
      by: (
        <>
          {session.client === null ? null : appWords(session.client.name)}
          {session.connection == null ? null : (
            <>
              {session.client === null ? null : ' · '}
              <UntrustedText text={session.connection.name} />
            </>
          )}
        </>
      ),
      state: null,
      at: session.lastSeen,
      session: session.key,
    }));
  return [...relay.sort((a, b) => (a.state === 'busy' ? -1 : 0) - (b.state === 'busy' ? -1 : 0)), ...fromLog];
}

/**
 * When a project was last worked in, as far as this Mac knows (board `projects.html`'s "2 d"): its newest session, Claude
 * Stream's or one the activity log saw in its folders over the days it keeps (30 by default) — nothing stored for it.
 */
function lastWorked(
  project: ProjectV1,
  projects: readonly ProjectV1[],
  sessions: readonly SessionView[],
  home: string | null,
): number | null {
  const times = workingIn(project, projects, sessions, home, Number.NEGATIVE_INFINITY).map((each) =>
    typeof each.at === 'number' ? each.at : Date.parse(each.at),
  );
  return times.length === 0 ? null : Math.max(...times);
}

// ── Changing a project's folders ────────────────────────────────────────────────────────────────────────────────

/**
 * The fixes a project's folders take, each applied at once as the whole document (`project update -`): add a folder,
 * put one in another's place (the folder a moved one leads to, or one chosen), take one away, or allow its folders.
 * A repository's project takes only a checkout or a worktree of its own repository, as git says (`project scan`).
 */
function useFolders(project: ProjectV1, home: string | null, onChanged: () => Promise<void>) {
  const bridge = useBridge();
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: ReactNode } | null>(null);
  const run = async (what: string, act: () => Promise<string | null>) => {
    setBusy(what);
    setSaid(null);
    try {
      const done = await act();
      if (done !== null) {
        setSaid({ ok: true, text: <UntrustedText text={done} /> });
        await onChanged();
      }
    } catch (error) {
      setSaid({ ok: false, text: <UntrustedText text={errorMessage(error)} /> });
    } finally {
      setBusy(null);
    }
  };
  const refuse = (text: string): null => {
    setSaid({ ok: false, text: <UntrustedText text={text} /> });
    return null;
  };
  const save = async (folders: ProjectFolderV1[]): Promise<boolean> => {
    const result = await bridge.cli({
      kind: 'eventsProjectUpdate',
      document: projectDocument({ ...project, folders }),
    });
    if (result.status === 'ok') return true;
    refuse(result.status === 'failed' ? result.message : PROJECTS_COPY.notRead);
    return false;
  };
  /** A folder chosen in this Mac's dialog, as an entry of this project, or null with why already said. */
  const chosenEntry = async (): Promise<ProjectFolderV1 | null> => {
    const chosen = await bridge.pickFolder();
    if (chosen === null) return null;
    if (project.folders.some((each) => each.folder === chosen)) return refuse(PROJECTS_COPY.alreadyFolder);
    if (project.repo === null) return { folder: chosen, kind: 'folder', defaultBranch: null, worktreeRoot: null };
    const result = await bridge.cli({ kind: 'eventsProjectScan', roots: [chosen] });
    if (result.status !== 'ok')
      return refuse(result.status === 'failed' ? result.message : PROJECTS_COPY.folderUnreadable);
    const git = gitOfFolder(readScan(result.data), chosen);
    if (git.unsafe !== null)
      return refuse(
        `Its repository’s own config names a program git would run (${git.unsafe.key}, ${git.unsafe.scope}). Move it to your global git config (~/.gitconfig), or remove it, then choose the folder again.`,
      );
    if (git.repo !== project.repo || git.kind === null)
      return refuse(PROJECTS_COPY.notCheckoutOf(shortRepo(project.repo)));
    return {
      folder: chosen,
      kind: git.kind,
      defaultBranch: git.kind === 'checkout' ? git.branch : null,
      worktreeRoot: null,
    };
  };
  const show = (folder: string) => folderWords(shownFolder(folder, home));
  return {
    busy,
    said,
    add: () =>
      run('add', async () => {
        const entry = await chosenEntry();
        if (entry === null) return null;
        return (await save([...project.folders, entry])) ? PROJECTS_COPY.folderAdded(show(entry.folder)) : null;
      }),
    replace: (old: string) =>
      run('replace', async () => {
        const entry = await chosenEntry();
        if (entry === null) return null;
        const folders = project.folders.map((each) => (each.folder === old ? entry : each));
        return (await save(folders)) ? PROJECTS_COPY.usesFolder(project.name, show(entry.folder)) : null;
      }),
    leadsTo: (old: string, leadsTo: string) =>
      run('use', async () => {
        const folders = project.folders.map((each) => (each.folder === old ? { ...each, folder: leadsTo } : each));
        return (await save(folders)) ? PROJECTS_COPY.usesFolder(project.name, show(leadsTo)) : null;
      }),
    remove: (old: string) =>
      run('remove', async () => {
        const folders = project.folders.filter((each) => each.folder !== old);
        return (await save(folders)) ? PROJECTS_COPY.folderRemoved(show(old)) : null;
      }),
    allow: (folders: readonly string[]) =>
      run('allow', async () => {
        for (const folder of folders) {
          const result = await bridge.cli({ kind: 'integrationAllowFolder', folder });
          if (result.status !== 'ok')
            return refuse(result.status === 'failed' ? result.message : PROJECTS_COPY.notRead);
        }
        return PROJECTS_COPY.allowed;
      }),
  };
}

type Folders = ReturnType<typeof useFolders>;

// ── One project ────────────────────────────────────────────────────────────────────────────────────────────────

/** The project's ⋯ (L3): Move to another workspace…, and Remove…, asked first. */
function ProjectMenu({
  project,
  canMove,
  onMove,
  onRemoved,
}: {
  project: ProjectV1;
  canMove: boolean;
  onMove: () => void;
  onRemoved: () => Promise<void>;
}) {
  const bridge = useBridge();
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = async () => {
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsProjectRemove', projectId: project.projectId });
      if (result.status === 'ok') await onRemoved();
      else setProblem(result.status === 'failed' ? result.message : PROJECTS_COPY.notRead);
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };
  return (
    <>
      <RowMenu
        always
        label={PROJECTS_COPY.more(project.name)}
        items={[
          ...(canMove ? [{ label: MOVE_PROJECT_COPY.menu, onSelect: onMove }] : []),
          SEPARATOR,
          { label: PROJECTS_COPY.remove, danger: true, onSelect: () => setRemoving(true) },
        ]}
      />
      <AlertDialog.Root open={removing} onOpenChange={setRemoving}>
        <AlertDialog.Content>
          <AlertDialog.Title>
            <UntrustedText text={PROJECTS_COPY.removeTitle(project.name)} />
          </AlertDialog.Title>
          <AlertDialog.Description>{PROJECTS_COPY.removeBody}</AlertDialog.Description>
          <AlertDialog.Footer>
            <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
            <AlertDialog.Action tone="danger" onClick={() => void remove()}>
              {PROJECTS_COPY.removeAction}
            </AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
      {problem === null ? null : (
        <span role="alert" className="text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={problem} />
        </span>
      )}
    </>
  );
}

/** One project in the list (L4): its name and when it was last worked in; where it is, and a mark only when it needs you. */
function ProjectRow({
  project,
  home,
  standing,
  last,
  fresh,
  current,
  onOpen,
}: {
  project: ProjectV1;
  home: string | null;
  standing: Standing | null;
  last: number | null;
  /** Just added by Discover projects (board `#done`): New in place of when. */
  fresh: boolean;
  current: boolean;
  onOpen: () => void;
}) {
  const state = standing === null ? null : stateOf(standing);
  return (
    <ListItem
      current={current}
      onOpen={onOpen}
      label={PROJECTS_COPY.openLabel(project.name)}
      item={{ 'data-project': project.projectId }}
    >
      <RowLines
        title={
          <span title={project.name}>
            <UntrustedText text={project.name} />
          </span>
        }
        when={fresh ? <NewTag /> : last === null ? null : <ShortAgo at={last} />}
        meta={<UntrustedText text={rowWhere(project, home)} />}
        status={
          state === null || state.tone === 'ok' ? null : (
            <span data-slot="row-state">
              <StatusMark tone={state.tone}>{state.words}</StatusMark>
            </span>
          )
        }
      />
    </ListItem>
  );
}

/** The one problem that waits on the person (L5), with its fix: the primary first. */
function ProblemCard({
  problem,
  project,
  home,
  folders,
  canMove,
  onMove,
}: {
  problem: ProjectProblem;
  project: ProjectV1;
  home: string | null;
  folders: Folders;
  canMove: boolean;
  onMove: () => void;
}) {
  const show = (folder: string) => folderWords(shownFolder(folder, home));
  const several = project.folders.length > 1;
  const removeIt = (folder: string) =>
    several ? (
      <Button
        size="sm"
        variant="secondary"
        loading={folders.busy === 'remove'}
        onClick={() => void folders.remove(folder)}
      >
        {PROJECTS_COPY.removeFolder}
      </Button>
    ) : null;
  const chooseAnother = (folder: string, primary = false) => (
    <Button
      size="sm"
      variant={primary ? 'primary' : 'secondary'}
      loading={folders.busy === 'replace'}
      onClick={() => void folders.replace(folder)}
    >
      {PROJECTS_COPY.chooseAnother}
    </Button>
  );
  switch (problem.kind) {
    case 'moved':
      return (
        <NeedsCard
          title={PROJECTS_COPY.problem.moved}
          line={<UntrustedText text={PROJECTS_COPY.problem.movedLine(show(problem.folder), show(problem.leadsTo))} />}
          actions={
            <>
              <Button
                size="sm"
                variant="primary"
                loading={folders.busy === 'use'}
                onClick={() => void folders.leadsTo(problem.folder, problem.leadsTo)}
              >
                <UntrustedText text={PROJECTS_COPY.problem.use(show(problem.leadsTo))} />
              </Button>
              {removeIt(problem.folder)}
            </>
          }
        />
      );
    case 'gone':
    case 'two-workspaces':
      return (
        <NeedsCard
          title={problem.kind === 'gone' ? PROJECTS_COPY.problem.gone : PROJECTS_COPY.problem.two}
          line={
            <UntrustedText
              text={
                problem.kind === 'gone'
                  ? PROJECTS_COPY.problem.goneLine(show(problem.folder))
                  : PROJECTS_COPY.problem.twoLine(show(problem.folder))
              }
            />
          }
          actions={
            <>
              {chooseAnother(problem.folder, true)}
              {removeIt(problem.folder)}
            </>
          }
        />
      );
    case 'not-placed':
      return (
        <NeedsCard
          title={PROJECTS_COPY.problem.notPlaced}
          actions={
            canMove ? (
              <Button size="sm" variant="primary" onClick={onMove}>
                {MOVE_PROJECT_COPY.menu}
              </Button>
            ) : null
          }
        />
      );
    case 'outside': {
      const first = problem.folders[0] ?? '';
      return (
        <NeedsCard
          title={PROJECTS_COPY.problem.outside}
          line={
            <UntrustedText
              text={
                problem.relay
                  ? PROJECTS_COPY.problem.outsideStream(show(first))
                  : PROJECTS_COPY.problem.outsideLine(show(first))
              }
            />
          }
          actions={
            <>
              {problem.relay ? null : (
                <Button
                  size="sm"
                  variant="primary"
                  loading={folders.busy === 'allow'}
                  onClick={() => void folders.allow(problem.folders)}
                >
                  {PROJECTS_COPY.allow}
                </Button>
              )}
              {chooseAnother(first, problem.relay)}
            </>
          }
        />
      );
    }
    default: {
      const unknown: never = problem;
      return unknown;
    }
  }
}

/** A folder's quieter line: what it is, and what is wrong with it. */
function folderLine(project: ProjectV1, folder: ProjectFolderV1, home: string | null): string {
  if (isKeptFolder(folder.folder, home)) return PROJECTS_COPY.kept;
  const wrong = (project.folderProblems ?? []).find((each) => each.folder === folder.folder);
  return [
    PROJECTS_COPY.kinds[folder.kind],
    folder.kind === 'checkout' && folder.defaultBranch !== null
      ? PROJECTS_COPY.worktreesFrom(folder.defaultBranch)
      : null,
    wrong === undefined
      ? null
      : wrong.state === 'moved'
        ? PROJECTS_COPY.folderMoved
        : wrong.state === 'gone'
          ? PROJECTS_COPY.folderGone
          : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Overview: the problem first, its folders, and the sessions working in it now. */
function ProjectOverview({
  project,
  home,
  standing,
  working,
  canMove,
  onMove,
  onChanged,
}: {
  project: ProjectV1;
  home: string | null;
  standing: Standing | null;
  working: readonly Working[] | null;
  canMove: boolean;
  onMove: () => void;
  onChanged: () => Promise<void>;
}) {
  const folders = useFolders(project, home, onChanged);
  const navigate = useShellNavigate();
  const bridge = useBridge();
  return (
    <div className="flex min-w-0 flex-col gap-(--cue-space-5)">
      {standing?.problem == null ? null : (
        <ProblemCard
          problem={standing.problem}
          project={project}
          home={home}
          folders={folders}
          canMove={canMove}
          onMove={onMove}
        />
      )}
      <SaidLine said={folders.said} />
      <Section
        title={PROJECTS_COPY.folders}
        slot="project-folders"
        actions={
          <Button
            size="sm"
            variant="ghost"
            icon={Plus}
            loading={folders.busy === 'add'}
            className="text-accent"
            onClick={() => void folders.add()}
          >
            {PROJECTS_COPY.addFolder}
          </Button>
        }
      >
        {project.folders.map((folder) => (
          <Row
            key={folder.folder}
            slot="project-folder"
            sub={folderLine(project, folder, home)}
            end={
              // On a Mac, Finder shows it, as the projects' read gave it: Rust reveals no other folder.
              isMac() && folder.folder.startsWith('/') ? (
                <IconButton
                  size="sm"
                  icon={FolderOpen}
                  aria-label={PROJECTS_COPY.openFolder}
                  title={PROJECTS_COPY.openFolder}
                  onClick={() => void bridge.revealFolder(folder.folder).catch(() => undefined)}
                />
              ) : undefined
            }
          >
            <span data-folder={folder.folder}>
              <UntrustedText text={folderWords(shownFolder(folder.folder, home))} />
            </span>
          </Row>
        ))}
      </Section>
      <Section title={PROJECTS_COPY.working} slot="project-working">
        {working === null ? (
          <Row>
            <LoadingLine wide />
          </Row>
        ) : working.length === 0 ? (
          <Row muted>{PROJECTS_COPY.noSession}</Row>
        ) : (
          working.map((each) => (
            <Row
              key={each.key}
              slot="working-session"
              sub={each.by}
              onOpen={
                each.session === null || navigate === null
                  ? undefined
                  : () => navigate({ screen: 'activity', session: each.session ?? undefined })
              }
              label={each.session === null ? undefined : PROJECTS_COPY.openSession(each.name)}
              end={
                <>
                  {each.state === null ? null : (
                    <RowState
                      tone={each.state === 'busy' ? 'ok' : 'neutral'}
                      words={PROJECTS_COPY.sessionStates[each.state]}
                    />
                  )}
                  <span>
                    {each.state === null ? null : '· '}
                    <ShortAgo at={each.at} />
                  </span>
                </>
              }
            >
              <UntrustedText text={each.name} />
            </Row>
          ))
        )}
      </Section>
    </div>
  );
}

/** The parts of a project's page (L3). */
type Tab = 'overview' | 'routing';

/** The part a link asked for, as this page names its parts: Routing took Hints and What Agent Comms knows. */
function tabOf(part: string | undefined): Tab {
  return part === 'routing' || part === 'hints' || part === 'knows' ? 'routing' : 'overview';
}

/** One project's page: its header and its quiet line (L3), then Overview · Routing. */
function ProjectPage({
  project,
  home,
  standing,
  working,
  canMove,
  onMove,
  onChanged,
  onRemoved,
  partAsked,
}: {
  project: ProjectV1;
  home: string | null;
  standing: Standing | null;
  working: readonly Working[] | null;
  canMove: boolean;
  onMove: () => void;
  onChanged: () => Promise<void>;
  onRemoved: () => Promise<void>;
  partAsked: string | undefined;
}) {
  const titleId = useId();
  // A project that needs the person opens on Overview, where the problem is; a link may ask for Routing.
  const [tab, setTab] = useState<Tab>(() => (standing?.problem != null ? 'overview' : tabOf(partAsked)));
  useArrival(
    'projects',
    (destination) => {
      if (destination.part !== undefined) setTab(tabOf(destination.part));
    },
    (destination) => destination.project === project.projectId && destination.part !== undefined,
  );
  return (
    <section
      aria-labelledby={titleId}
      data-slot="project-page"
      data-project={project.projectId}
      className="flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-4)"
    >
      <DetailHeader
        titleId={titleId}
        title={<UntrustedText text={project.name} />}
        meta={
          <span data-slot="project-where">
            <UntrustedText text={pageWhere(project, home)} />
          </span>
        }
        state={standing === null ? undefined : stateOf(standing)}
        status={project.tenant !== undefined && standing === null ? <LoadingLine /> : null}
        actions={<ProjectMenu project={project} canMove={canMove} onMove={onMove} onRemoved={onRemoved} />}
      />
      <DetailTabs
        label={PROJECTS_COPY.tabsLabel}
        tabs={[
          { id: 'overview', name: PROJECTS_COPY.overview },
          { id: 'routing', name: PROJECTS_COPY.routing },
        ]}
        current={tab}
        onPick={(id) => setTab(id === 'routing' ? 'routing' : 'overview')}
      />
      {tab === 'overview' ? (
        <ProjectOverview
          project={project}
          home={home}
          standing={standing}
          working={working}
          canMove={canMove}
          onMove={onMove}
          onChanged={onChanged}
        />
      ) : (
        <ProjectRouting project={project} onChanged={onChanged} />
      )}
    </section>
  );
}

// ── The list ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The agent sessions of the last 30 days, where core has the activity log (0.29.0); none to show before it. One read
 * gives both a row's last-active time and its page's Working now, which keeps the last day of it.
 */
function useSessions(on: boolean): readonly SessionView[] | null {
  const call = useCall<unknown>(on ? { kind: 'activitySessions', since: '30d' } : null);
  return useMemo(() => {
    if (!on) return [];
    if (call.result.state === 'loading') return null;
    if (call.result.state === 'error') return [];
    return readSessions(call.result.value)?.sessions ?? [];
  }, [on, call.result]);
}

/**
 * The projects the view shows, by workspace: in one, only its; in All, each workspace's under its name, and one plain
 * list before workspaces, or for a project whose workspace isn't listed.
 */
function groupsOf(
  projects: readonly ProjectV1[],
  tenants: readonly TenantViewV1[],
  view: TenantView,
): { tenant: TenantViewV1 | null; projects: ProjectV1[] }[] {
  if (tenants.length === 0) return [{ tenant: null, projects: [...projects] }];
  const shown = tenants.filter((tenant) => view.kind === 'all' || tenant.word === view.word);
  const groups = shown
    .map((tenant) => ({ tenant, projects: projects.filter((project) => project.tenant === tenant.word) }))
    .filter((group) => group.projects.length > 0);
  const listed = new Set(tenants.map((tenant) => tenant.word));
  const elsewhere = projects.filter((project) => project.tenant === undefined || !listed.has(project.tenant));
  return view.kind === 'all' && elsewhere.length > 0 ? [...groups, { tenant: null, projects: elsewhere }] : groups;
}

/** Which project's page is open, and the part a link asked for with it. */
interface Opened {
  readonly project: string;
  readonly part?: string | undefined;
}

function ProjectsList({
  home,
  core,
  opened,
  setOpened,
  adding,
  setAdding,
  discovering,
  setDiscovering,
  onEmpty,
}: {
  home: string | null;
  core: string | null;
  opened: Opened | null;
  setOpened: (opened: Opened | null) => void;
  adding: boolean;
  setAdding: (adding: boolean) => void;
  /** Discover projects is open beside the list, in place of a project's page. */
  discovering: boolean;
  setDiscovering: (discovering: boolean) => void;
  /** Says whether the list is known to have nothing: its empty state then holds the way to add the first. */
  onEmpty: (empty: boolean) => void;
}) {
  const call = useCall<unknown>({ kind: 'eventsProjectsList' });
  useReloadOnServiceTurn(call.reload);
  const sessions = useSessions(supports(core, 'activity'));
  const { view, choose, tenants, supported } = useTenantView();
  const canDiscover = useCanDiscover(core);
  // Discover opens from the title row's icon (the owner, 2026-11-20): what the list said before is gone, as an Add is.
  useEffect(() => {
    if (discovering) setSaid(null);
  }, [discovering]);
  // The projects Discover projects added while the screen is open: New in the list.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  // The folders a session may work in, for Not allowed: Settings' own read of them.
  const rootsRead = useCall<unknown>(supported ? { kind: 'integrationShow', integration: 'agent-sessions' } : null);
  const rootsOut = supported && rootsRead.result.state === 'loading';
  const sessionsRead = useMemo(
    () => (rootsRead.result.state === 'ready' ? readAgentSessions(rootsRead.result.value) : null),
    [rootsRead.result],
  );
  const roots = useMemo((): Roots => (sessionsRead === null ? null : sessionRoots(sessionsRead)), [sessionsRead]);
  const [moving, setMoving] = useState<ProjectV1 | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const projects = useMemo(():
    | { state: 'loading' }
    | { state: 'error'; message: string }
    | { state: 'ready'; value: ProjectV1[] } => {
    // None, under the screen's banner, when the event service isn't running (0.37 test round 3, spec §5.3).
    const result = loadedEmptyWhenDown(call.result, { projects: [] });
    if (result.state === 'loading') return { state: 'loading' };
    if (result.state === 'error') return { state: 'error', message: result.message };
    try {
      return { state: 'ready', value: readProjects(result.value).projects };
    } catch {
      return { state: 'error', message: PROJECTS_COPY.notRead };
    }
  }, [call.result]);
  const reload = useCallback(async () => {
    await Promise.all([call.reload(), rootsRead.reload()]);
  }, [call.reload, rootsRead.reload]);
  const known = projects.state === 'ready' ? projects.value : [];
  const groups = projects.state === 'ready' ? groupsOf(projects.value, supported ? tenants : [], view) : [];
  const shownProjects = groups.flatMap((group) => group.projects);
  // Beside the list, the first project is open until another is picked (board: Ready); one at a time, none opens itself.
  const beside = useListSlot() !== undefined;
  const openId = discovering ? null : (opened?.project ?? (beside ? (shownProjects[0]?.projectId ?? null) : null));
  const headed = view.kind === 'all' && tenants.length > 1;
  const none = projects.state === 'ready' && shownProjects.length === 0;
  useLayoutEffect(() => onEmpty(none), [none, onEmpty]);
  const canMove = (project: ProjectV1) => supported && project.tenant !== undefined && tenants.length > 1;
  const standingFor = (project: ProjectV1) => standingOf(project, roots, rootsOut);
  const pick = (projectId: string) => {
    setSaid(null);
    setDiscovering(false);
    setOpened({ project: projectId });
  };

  const rowsOf = (list: readonly ProjectV1[]) =>
    list.map((project) => (
      <ProjectRow
        key={project.projectId}
        project={project}
        home={home}
        standing={standingFor(project)}
        last={sessions === null ? null : lastWorked(project, known, sessions, home)}
        fresh={fresh.has(project.projectId)}
        current={project.projectId === openId}
        onOpen={() => pick(project.projectId)}
      />
    ));

  const ended = async ({ projectId, said: words }: AddEnded) => {
    setAdding(false);
    setOpened({ project: projectId });
    setSaid(words);
    await call.reload();
  };

  let body: ReactNode = null;
  let empty: ReactNode | undefined;
  let detail: ReactNode | null = null;
  if (projects.state === 'loading') {
    body = <RowsSkeleton rows={5} />;
    if (opened !== null) detail = <DetailSkeleton />;
  } else if (projects.state === 'error') {
    empty = (
      <PageError
        title={PROJECTS_COPY.unreadable}
        reason={<UntrustedText text={projects.message} />}
        onRetry={() => void reload()}
      />
    );
  } else if (shownProjects.length === 0) {
    empty = (
      <PageEmpty
        icon={FolderGit2}
        title={PROJECTS_COPY.empty}
        actions={
          <>
            <Button variant="primary" onClick={() => setAdding(true)}>
              {PROJECTS_COPY.addFirst}
            </Button>
            {canDiscover ? (
              <Button variant="secondary" icon={DISCOVER_ICON} onClick={() => setDiscovering(true)}>
                {DISCOVER_COPY.open}
              </Button>
            ) : null}
          </>
        }
      />
    );
  } else {
    body = headed ? (
      groups.map((group) =>
        group.tenant === null ? (
          <ListItems key="elsewhere">{rowsOf(group.projects)}</ListItems>
        ) : (
          <ListGroup
            key={group.tenant.word}
            title={<UntrustedText text={group.tenant.label} />}
            mark={<TenantMark tenant={group.tenant} />}
          >
            {rowsOf(group.projects)}
          </ListGroup>
        ),
      )
    ) : (
      <ListItems label={PROJECTS_COPY.title}>{rowsOf(shownProjects)}</ListItems>
    );
    const open = known.find((project) => project.projectId === openId);
    if (discovering) detail = null;
    else if (open !== undefined) {
      const standing = standingFor(open);
      detail = (
        <div className="flex min-w-0 flex-col gap-(--cue-space-3)">
          <ProjectPage
            key={open.projectId}
            project={open}
            home={home}
            standing={standing}
            working={sessions === null ? null : workingIn(open, known, sessions, home)}
            canMove={canMove(open)}
            onMove={() => setMoving(open)}
            onChanged={reload}
            onRemoved={async () => {
              setOpened(null);
              await reload();
            }}
            partAsked={opened?.project === open.projectId ? opened.part : undefined}
          />
          {said === null ? null : <SaidLine said={{ ok: true, text: <UntrustedText text={said} /> }} />}
        </div>
      );
    }
  }

  if (discovering && canDiscover && projects.state === 'ready')
    detail = (
      <DiscoverProjects
        known={known}
        home={home}
        onClose={() => setDiscovering(false)}
        onAddProject={() => {
          setDiscovering(false);
          setAdding(true);
        }}
        onAdded={(added: readonly DiscoverAdded[]) => {
          setFresh((now) => new Set([...now, ...added.map((each) => each.projectId)]));
          void call.reload();
        }}
        onOpen={({ projectId, tenant }: DiscoverAdded) => {
          // In another workspace than the one in view: the switcher moves there first, as a link to it does.
          if (tenant !== null && view.kind === 'one' && view.word !== tenant) choose({ kind: 'one', word: tenant });
          setDiscovering(false);
          setSaid(null);
          setOpened({ project: projectId });
        }}
        onAllowed={() => void rootsRead.reload()}
        addFoldersLink={sessionsRead?.addFoldersLink ?? null}
      />
    );

  return (
    <>
      <ListDetail
        label={PROJECTS_COPY.title}
        detail={detail}
        placeholder={<NothingOpen title={PROJECTS_COPY.nothingOpen} />}
        onBack={() => {
          setDiscovering(false);
          setOpened(null);
        }}
        busy={projects.state === 'loading'}
        empty={empty}
      >
        {body}
      </ListDetail>
      {adding ? (
        <AddProject
          open
          known={known}
          home={home}
          onAllowed={() => void rootsRead.reload()}
          onClose={() => setAdding(false)}
          onEnded={ended}
        />
      ) : null}
      {moving === null ? null : (
        <MoveProjectSheet
          project={moving}
          tenants={tenants}
          onClose={() => setMoving(null)}
          onMoved={(words) => {
            setMoving(null);
            setSaid(words);
            void call.reload();
          }}
        />
      )}
    </>
  );
}

/** Whether Discover projects can run (design 2026-11-18): core's `activity folders`, joined through the event service's `project folder`. */
function useCanDiscover(core: string | null): boolean {
  const { supported } = useTenantView();
  const { eventsVersion } = useAppData();
  return (
    supported &&
    supports(core, 'discoverProjects') &&
    eventsVersion !== 'absent' &&
    eventsVersion.state === 'ready' &&
    supports(eventsVersion.value, 'tenants')
  );
}

/** Projects in the sidebar: the event service's, from 0.36.0. */
export function Projects() {
  const { installation, eventsVersion } = useAppData();
  const ready = installation.state === 'ready' ? installation.value : null;
  const present = ready?.present.includes('events-daemon') === true;
  const home = ready?.home ?? null;
  const [adding, setAdding] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const canDiscover = useCanDiscover(ready?.version ?? null);
  // A project's page a link asked for, read once as the screen opens; another, asked while it is open.
  const [opened, setOpened] = useState<Opened | null>(() => {
    const asked = takeDestination('projects', (destination) => destination.project !== undefined);
    return asked?.project === undefined ? null : { project: asked.project, part: asked.part };
  });
  useArrival(
    'projects',
    (destination) => {
      if (destination.project === undefined) return;
      setAdding(false);
      setDiscovering(false);
      setOpened({ project: destination.project, part: destination.part });
    },
    (destination) => destination.project !== undefined && destination.project !== opened?.project,
  );
  // Whether the list is known to have nothing: its empty state then holds Add a project…, and the title row none.
  const [empty, setEmpty] = useState(false);
  let body: ReactNode;
  let listed = false;
  if (!present || eventsVersion === 'absent') body = <PageEmpty icon={FolderGit2} title={PROJECTS_COPY.needsService} />;
  else if (eventsVersion.state === 'loading') body = <RowsSkeleton rows={5} />;
  else if (eventsVersion.state === 'error')
    body = <PageError title={PROJECTS_COPY.unreadable} reason={<UntrustedText text={eventsVersion.message} />} />;
  else if (!supports(eventsVersion.value, 'workflows'))
    body = <NeedsNewerCli feature="workflows" installed={eventsVersion.value} />;
  else {
    listed = true;
    body = (
      <ProjectsList
        home={home}
        core={ready?.version ?? null}
        opened={opened}
        setOpened={setOpened}
        adding={adding}
        setAdding={setAdding}
        discovering={discovering}
        setDiscovering={setDiscovering}
        onEmpty={setEmpty}
      />
    );
  }
  return (
    <ScreenFrame
      title={PROJECTS_COPY.title}
      help={PROJECTS_HELP}
      // Discover projects, an icon in the list's title row, pressed while it is open (the owner, 2026-11-20); then Add, a + icon
      // as Discover's (the owner, 2026-11-23: no filled button on a head).
      actions={
        listed && !empty ? (
          <>
            {canDiscover ? (
              <ListIconButton
                label={DISCOVER_COPY.open}
                icon={DISCOVER_ICON}
                pressed={discovering}
                onClick={() => setDiscovering(true)}
              />
            ) : null}
            <ListIconButton label={PROJECTS_COPY.addLabel} icon={Plus} onClick={() => setAdding(true)} />
          </>
        ) : null
      }
      width="full"
      service={BANNER_COPY.consequences.projects}
    >
      {body}
    </ScreenFrame>
  );
}
