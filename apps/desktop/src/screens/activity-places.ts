/**
 * Where an agent session worked, as Activity groups its sessions (board `activity-1117.html`, owner-approved 2026-11-17):
 * the project whose folder it worked in or inside — a worktree of one too, where the project names where its worktrees
 * go — else the folder itself, the home folder as Home, and the event service's own session as the event service. And the
 * list three ways: by project, by day, or by tool.
 *
 * Folders are compared resolved (`.` and `..` gone, one separator, no trailing one), each in the form both sides have: as
 * shown with the home as `~`, or whole. Nothing here reads a disk.
 */
import { ACTIVITY_KINDS, KIND_WORDS, type SessionView } from '../activity.ts';
import { APP_LABELS } from '../connections.ts';
import { MCP_CLIENTS, type McpClient } from '../ipc.ts';
import { folderPathWords, HOME_FOLDER, shownFolder } from '../lanes.ts';
import type { ProjectV1 } from '../workflows/types.ts';
import { nearestOf, restInside, worktreeRootOf } from './projects/nearest.ts';

/** How the list is grouped (board: Group by Project · Day · Tool). */
export type Grouping = 'project' | 'day' | 'tool';

export const GROUPINGS: readonly { value: Grouping; label: string }[] = [
  { value: 'project', label: 'Project' },
  { value: 'day', label: 'Day' },
  { value: 'tool', label: 'Tool' },
];

export const PLACE_WORDS = {
  eventService: 'Event service',
  folderUnknown: 'Folder unknown',
  worktree: (name: string) => `Worktree ${name}`,
  aCommand: 'A command',
  noClient: 'No app named',
  onItsOwn: 'On its own',
  /** Claude Stream's sessions, where their app names itself so. */
  claudeStream: 'Claude Stream',
} as const;

/** Where a session worked. `where` is its folder in words, as the session's page says it; null where it says none. */
export type Place =
  | {
      readonly kind: 'project';
      readonly key: string;
      readonly name: string;
      readonly project: ProjectV1;
      /** Inside the project: relative to its folder (`apps/desktop/src-tauri`), or its worktree; null at its folder. */
      readonly where: string | null;
    }
  | {
      readonly kind: 'folder';
      readonly key: string;
      readonly name: string;
      /** The folder, shown with the home as `~`. */
      readonly folder: string;
      /** From Home (`Home › code › inventory`), or the folder as it is outside the home. */
      readonly where: string;
    }
  | { readonly kind: 'home'; readonly key: string; readonly name: string; readonly where: string }
  | { readonly kind: 'unknown'; readonly key: string; readonly name: string; readonly where: null }
  | { readonly kind: 'service'; readonly key: string; readonly name: string; readonly where: null };

/** A folder resolved: one `/` between parts, `.` and `..` gone, no trailing separator. `~`, `/` and `C:` lead as given. */
export function resolvedFolder(folder: string): string {
  const parts = folder.split(/[/\\]+/u);
  const lead = parts[0] ?? '';
  const kept: string[] = [];
  for (const part of parts.slice(1)) {
    if (part === '' || part === '.') continue;
    if (part === '..') kept.pop();
    else kept.push(part);
  }
  const whole = [lead, ...kept].join('/');
  return whole === '' ? '/' : whole;
}

/** The event service's own session: it has no folder. */
export function isService(session: SessionView): boolean {
  return session.folder === null && session.surfaces.includes('daemon');
}

/** A command run at a terminal, with no app. */
export function isCommand(session: SessionView): boolean {
  return session.client === null && session.surfaces.length > 0 && session.surfaces.every((each) => each === 'cli');
}

/** A session's folder in both forms a project's folder can be compared in: as shown (home as `~`), and whole. */
function formsOf(session: SessionView, home: string | null): { shown: string | null; whole: string | null } {
  const whole = session.path != null && session.path !== '' ? resolvedFolder(session.path) : null;
  const shown =
    session.folder !== null
      ? resolvedFolder(session.folder)
      : whole === null
        ? null
        : resolvedFolder(shownFolder(whole, home));
  return { shown, whole };
}

/** One way a folder of a project can hold a session's: the folder itself, or its worktrees' folder. */
interface Root {
  readonly project: ProjectV1;
  readonly shown: string;
  readonly whole: string;
  /** The folder is a worktree (its name), or holds worktrees, each its first part (`worktrees`); else a checkout's. */
  readonly worktree: string | 'worktrees' | null;
}

function rootsOf(projects: readonly ProjectV1[], home: string | null): Root[] {
  return projects.flatMap((project) =>
    project.folders.flatMap((own) => {
      const whole = resolvedFolder(own.folder);
      const roots: Root[] = [
        {
          project,
          shown: resolvedFolder(shownFolder(own.folder, home)),
          whole,
          worktree: own.kind === 'worktree' ? (whole.split('/').at(-1) ?? whole) : null,
        },
      ];
      // Where its worktrees go: the root it names, else `<checkout>-wt` beside a checkout (security review of §7), so a
      // worktree of another workspace's checkout is never a home project's.
      const worktrees = worktreeRootOf(own);
      if (worktrees !== null)
        roots.push({
          project,
          shown: resolvedFolder(shownFolder(worktrees, home)),
          whole: resolvedFolder(worktrees),
          worktree: 'worktrees',
        });
      return roots;
    }),
  );
}

/** Where `rest` is inside a root, in words: relative to a checkout; under a worktree, its name first. */
function whereIn(root: Root, rest: string): string | null {
  if (root.worktree === 'worktrees') {
    const [name, ...inside] = rest.split('/');
    const worktree = PLACE_WORDS.worktree(name ?? rest);
    return inside.length === 0 ? worktree : `${worktree} › ${inside.join('/')}`;
  }
  if (root.worktree !== null) {
    const worktree = PLACE_WORDS.worktree(root.worktree);
    return rest === '' ? worktree : `${worktree} › ${rest}`;
  }
  return rest === '' ? null : rest;
}

/**
 * Where a session worked: the project one of whose folders holds its folder — the nearest, where several do (§7.4 of the
 * discover-projects design: a project at the home folder holds only what no other project does) — else its folder, the
 * home as Home; the event service's own session, and a session whose folder is not known, apart.
 */
export function placeOf(session: SessionView, projects: readonly ProjectV1[], home: string | null): Place {
  if (isService(session)) return { kind: 'service', key: 'service', name: PLACE_WORDS.eventService, where: null };
  const { shown, whole } = formsOf(session, home);
  if (shown === null && whole === null)
    return { kind: 'unknown', key: 'unknown', name: PLACE_WORDS.folderUnknown, where: null };
  const best = nearestOf(rootsOf(projects, home), (root) => {
    const rest =
      (whole === null ? null : restInside(whole, root.whole)) ??
      (shown === null ? null : restInside(shown, root.shown));
    // The folder holding a project's worktrees is none of them.
    return root.worktree === 'worktrees' && rest === '' ? null : rest;
  });
  if (best !== null)
    return {
      kind: 'project',
      key: `project:${best.holder.project.projectId}`,
      name: best.holder.project.name,
      project: best.holder.project,
      where: whereIn(best.holder, best.rest),
    };
  const folder = shown ?? (whole as string);
  if (folder === '~') return { kind: 'home', key: 'home', name: HOME_FOLDER, where: HOME_FOLDER };
  return {
    kind: 'folder',
    key: `folder:${folder}`,
    name: folder.split('/').filter(Boolean).at(-1) ?? folder,
    folder,
    where: folderPathWords(folder),
  };
}

/** An app as the activity log names it: its own label where it is one this app knows, else as it said. */
export function appWords(name: string): string {
  if (name === 'claude-stream') return PLACE_WORDS.claudeStream;
  return MCP_CLIENTS.includes(name as McpClient) ? APP_LABELS[name as McpClient] : name;
}

/** What ran a session, as By tool groups it: its app, a command, or the event service. */
export function toolOf(session: SessionView): string {
  if (isService(session)) return PLACE_WORDS.eventService;
  if (isCommand(session)) return PLACE_WORDS.aCommand;
  return session.client === null ? PLACE_WORDS.noClient : appWords(session.client.name);
}

/** Who ran it, and through which connection (board: "Claude Code · Work"); the event service's "On its own". */
export function runnerWords(session: SessionView, connection: { name: string } | null | undefined): string {
  if (isService(session)) return PLACE_WORDS.onItsOwn;
  return [toolOf(session), connection?.name ?? null].filter((each): each is string => each !== null).join(' · ');
}

/** What it did, counted by kind (board: "Read 31 · Wrote 3"). */
export function countWords(session: SessionView): string[] {
  return ACTIVITY_KINDS.filter((kind) => session.kinds[kind] > 0).map(
    (kind) => `${KIND_WORDS[kind]} ${session.kinds[kind]}`,
  );
}

/** Which day a session falls in, as By day groups them. */
export function dayOf(at: string, now: Date = new Date()): 'today' | 'yesterday' | 'earlier' {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return 'earlier';
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (date.getTime() >= start) return 'today';
  return date.getTime() >= start - 86_400_000 ? 'yesterday' : 'earlier';
}

/** A run of the list's sessions under one head. */
export interface SessionGroup<Head> {
  readonly key: string;
  readonly head: Head;
  readonly sessions: readonly SessionView[];
}

const newest = (sessions: readonly SessionView[]): number =>
  Math.max(...sessions.map((session) => Date.parse(session.lastSeen)).filter((at) => !Number.isNaN(at)), 0);

/** Groups in the order `rank` gives, each newest first within its rank. */
function grouped<Head>(
  sessions: readonly SessionView[],
  keyOf: (session: SessionView) => { key: string; head: Head },
  rank: (head: Head) => number,
): SessionGroup<Head>[] {
  const groups = new Map<string, { head: Head; sessions: SessionView[] }>();
  for (const session of sessions) {
    const { key, head } = keyOf(session);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { head, sessions: [session] });
    else group.sessions.push(session);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, head: group.head, sessions: group.sessions }))
    .sort((a, b) => rank(a.head) - rank(b.head) || newest(b.sessions) - newest(a.sessions));
}

const PLACE_RANK: Readonly<Record<Place['kind'], number>> = { project: 0, folder: 1, home: 2, unknown: 3, service: 4 };

/** By project (board): projects, newest first; then folders in no project; then Home; then the event service. */
export function byProject(
  sessions: readonly SessionView[],
  placeOfSession: (session: SessionView) => Place,
): SessionGroup<Place>[] {
  return grouped(
    sessions,
    (session) => {
      const place = placeOfSession(session);
      return { key: place.key, head: place };
    },
    (place) => PLACE_RANK[place.kind],
  );
}

/** By day: Today, Yesterday, Earlier. */
export function byDay(
  sessions: readonly SessionView[],
  now: Date = new Date(),
): SessionGroup<ReturnType<typeof dayOf>>[] {
  const order = ['today', 'yesterday', 'earlier'] as const;
  return grouped(
    sessions,
    (session) => {
      const day = dayOf(session.lastSeen, now);
      return { key: day, head: day };
    },
    (day) => order.indexOf(day),
  );
}

/** The tools By tool leads with, in the board's order; any other app after them, then commands, then the event service. */
const TOOLS_FIRST: readonly string[] = [APP_LABELS['claude-code'], APP_LABELS.codex, PLACE_WORDS.claudeStream];

/** By tool (board): Claude Code, Codex, Claude Stream, any other, the event service last. */
export function byTool(sessions: readonly SessionView[]): SessionGroup<string>[] {
  return grouped(
    sessions,
    (session) => {
      const tool = toolOf(session);
      return { key: tool, head: tool };
    },
    (tool) => {
      const first = TOOLS_FIRST.indexOf(tool);
      if (first >= 0) return first;
      if (tool === PLACE_WORDS.eventService) return 30;
      if (tool === PLACE_WORDS.noClient) return 20;
      if (tool === PLACE_WORDS.aCommand) return 10;
      return TOOLS_FIRST.length;
    },
  );
}

// ── Remembering the grouping ───────────────────────────────────────────────────────────────────────────────────

const GROUPING_KEY = 'agentcomms.activity-grouping.v1';

const isGrouping = (value: unknown): value is Grouping => GROUPINGS.some((each) => each.value === value);

/** The grouping chosen last in this window's storage, else By project. A convenience: storage refused gives the start. */
export function readGrouping(): Grouping {
  try {
    const kept = globalThis.localStorage?.getItem(GROUPING_KEY);
    return isGrouping(kept) ? kept : 'project';
  } catch {
    return 'project';
  }
}

/** Keeps the grouping chosen. Not kept, it holds until the app quits. */
export function keepGrouping(grouping: Grouping): void {
  try {
    globalThis.localStorage?.setItem(GROUPING_KEY, grouping);
  } catch {
    // Not kept: the choice holds until the app quits.
  }
}
