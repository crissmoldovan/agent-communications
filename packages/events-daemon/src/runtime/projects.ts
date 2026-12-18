import { lstat, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CommsError, type ConfigStore, TENANT_PERSONAL } from '@agentcomms/core';
import { personSetupApprover } from '../domain/judge-setup.ts';
import {
  canonicalProject,
  foldGitHubRepo,
  isProjectFolder,
  PROJECT_LIMITS,
  type ProjectDocument,
  type ProjectFolderProblemV1,
  type ProjectFolderV1,
  type ProjectHintsV1,
  type ProjectRemoveResultV1,
  type ProjectScanResultV1,
  type ProjectsListResultV1,
  type ProjectUsesResultV1,
  type ProjectV1,
  projectIdArgument,
} from '../domain/projects.ts';
import { wallRefs } from '../domain/wall-refs.ts';
import type { EventDatabase } from '../store/database.ts';
import { chooseTenant } from '../store/tenant-items.ts';
import { isHomeFolder, isInside, isTooWideRoot, meetsStoredFolder, realOfWhereItWouldBe } from './agent-sessions.ts';
import { activeRuleDocuments } from './ai-accounts.ts';
import { assertSafeRepoConfig, createGitRunner, type GitRunner } from './git.ts';
import {
  type HomeFacts,
  heldAt,
  holdersOf,
  isHomeHolding,
  meetsHolder,
  type ProjectHolder,
  readProjectHolders,
  worktreeRootOf,
} from './project-holders.ts';
import { scanProjects } from './project-scan.ts';
import { madeWorktreesOf, withProjectSessions } from './project-sessions.ts';
import type { RelayClient } from './relay-client.ts';

/**
 * The person's projects (workflows design §8.1, W11, W12), kept in the event service beside the relay client, the
 * allowed roots and the denied folders it already holds. Adding or changing one checks each folder against the disk: it
 * is its own realpath, a checkout (`.git` a folder) or a worktree (`.git` a file) as the document says, of the
 * document's repository by its `remote.origin.url`, inside the folders a session may work in (the person's; the relay's
 * allowed roots only while Claude Stream is on) and outside Agent Comms' own, and its repository's own config names no
 * program git would run (the gate, 0.37.0 design §3). A checkout's worktree root is held to the same roots. A plain
 * folder (workspaces design WS38) keeps the placing rules and skips the git ones, as a run does no git in it.
 *
 * Since a broad folder could swallow another workspace, no folder of either kind of project may be `/`, a folder above
 * the home folder, or a system folder, or hold or sit inside a folder of a project in another workspace, all on real
 * paths, at add and at update. Nesting inside one workspace is allowed. A checkout's worktree root, the one it names or
 * the default beside it, is held the same, since a session runs there, and another workspace's project may not be put
 * where it would be.
 *
 * The home folder itself may be a plain folder project (discover projects design §7.4), for grouping only: it holds what
 * no nearer project does, never Agent Comms' own folders, `claude`'s, `codex`'s or the relay's home, and it is the one
 * folder that may hold another workspace's projects and worktree roots, whichever was added first. No session is started
 * in it or sent to it (`AgentSessionService.sessionFolderProblem`), so the folders a session may work in are not asked of
 * it. The wall still stops a workflow that names it while another workspace's project sits under it (`wall.ts`).
 *
 * Every act here is the person's: the owner takes it only without a window's `caller` and from a person's origin (the
 * terminal, or the app), and the CLI refuses the event service's MCP server and an agent's shell first. No MCP tool
 * reaches any of it: an agent never reads the list (taking design T7), since project folders name clients.
 */

/**
 * What a folder is to a workspace (workspaces design WS33), from one read, for the person alone: what the step and Approve
 * offer. Each answer names what the person needs to see, and only the person ever sees it: an agent is refused this read.
 */
export type ProjectFolderState =
  | { readonly state: 'in-project'; readonly projectId: string }
  /** In a project from before workspaces that nothing has placed yet: adoption, or the person, says whose it is. */
  | { readonly state: 'not-placed'; readonly projectId: string }
  /** Where this workspace's project's stored `folder` now leads: that project is the one to put right, not a new one to make. */
  | { readonly state: 'moved'; readonly projectId: string; readonly folder: string }
  | { readonly state: 'other-workspace'; readonly project: string; readonly tenant: string }
  | ({ readonly state: 'checkout'; readonly repo: string | null } & HeldByHome)
  | ({ readonly state: 'inside-checkout'; readonly checkout: string; readonly repo: string } & HeldByHome)
  | ({ readonly state: 'plain' } & HeldByHome)
  | ({ readonly state: 'outside-roots'; readonly relayRoots: boolean } & HeldByHome)
  | {
      readonly state: 'not-allowed';
      readonly why: 'not-whole' | 'home' | 'root' | 'system' | 'agent-comms' | 'holds-other-workspace';
    };

/**
 * Said beside what a folder is when a project at the home folder holds it (review of 03543e7ba, 2): that project only
 * groups it, so the folder is still offered as what it is. Absent otherwise.
 */
interface HeldByHome {
  readonly heldBy?: 'home';
}

export interface ProjectsOptions {
  readonly store: EventDatabase;
  /**
   * Whether the relay says the roots itself: then only Claude Stream can widen them, and the sheet says so. Always
   * false while Claude Stream is off: the person's list is the one that counts.
   */
  readonly relayRoots?: (() => Promise<boolean>) | undefined;
  readonly git: GitRunner;
  /** The folders a project's folders must be inside: the person's; the relay's roots only while Claude Stream is on. */
  readonly roots: () => Promise<readonly string[]>;
  /** Agent Comms' own folders: never a project's. */
  readonly deniedFolders: () => readonly string[];
  /** The person's home folder, for a scan's default roots, `~/work` and `~/code`. */
  readonly homeDirectory: () => string;
  /** Its real path, found once by whoever knows the home; else read here. Every folder here is compared with it. */
  readonly homeReal?: (() => Promise<string>) | undefined;
  /**
   * Every folder kept from sessions (`AgentSessionService.keptOutFolders`): no project's folder or worktree root is one or
   * holds one, the home folder aside, and a project there never holds one. Agent Comms' own by default.
   */
  readonly keptOutFolders?: (() => readonly string[] | Promise<readonly string[]>) | undefined;
  readonly now?: (() => number) | undefined;
}

interface ProjectRow {
  readonly id: string;
  readonly name: string;
  readonly repo: string | null;
  readonly profile: string;
  readonly profile_by: string | null;
  readonly profile_at: number | null;
  readonly hints: string;
  readonly created_at: number;
  readonly updated_at: number;
  readonly tenant: string;
  readonly placed_by: string | null;
}

interface FolderRow {
  readonly folder: string;
  readonly project_id: string;
  readonly kind: 'checkout' | 'worktree' | 'folder';
  readonly default_branch: string | null;
  readonly worktree_root: string | null;
}

function hintsOf(text: string): ProjectHintsV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = {};
  }
  const list = (value: unknown): readonly string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  const record = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>;
  return {
    senderDomains: list(record.senderDomains),
    slackConversations: list(record.slackConversations),
    people: list(record.people),
  };
}

function projectOf(row: ProjectRow, folders: readonly FolderRow[]): ProjectV1 {
  return {
    projectId: row.id,
    tenant: row.tenant,
    name: row.name,
    repo: row.repo,
    profile: row.profile,
    profileBy: row.profile_by === 'person' ? 'person' : null,
    profileAt: row.profile_at,
    hints: hintsOf(row.hints),
    folders: folders.map(
      (folder): ProjectFolderV1 => ({
        folder: folder.folder,
        kind: folder.kind,
        defaultBranch: folder.default_branch,
        worktreeRoot: folder.worktree_root,
      }),
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.placed_by === null ? { unplaced: true } : {}),
  };
}

const PROJECT_COLUMNS =
  'id, name, repo, profile, profile_by, profile_at, hints, created_at, updated_at, tenant, placed_by';
// A worktree a run made is recorded in workflow_worktrees, never as one of the person's folders.
const FOLDER_SELECT = `SELECT folder, project_id, kind, default_branch, worktree_root FROM project_folders
  WHERE made_by_run IS NULL`;

/** One project as it is now, or null: read straight from the store, for activation and the route step. */
export function readProject(database: DatabaseSync, projectId: string): ProjectV1 | null {
  const row = database.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`).get(projectId) as
    | ProjectRow
    | undefined;
  if (row === undefined) return null;
  const folders = database
    .prepare(`${FOLDER_SELECT} AND project_id = ? ORDER BY folder`)
    .all(projectId) as unknown as FolderRow[];
  return projectOf(row, sortedFolders(folders));
}

/** Every project, by id. */
export function readProjects(database: DatabaseSync): readonly ProjectV1[] {
  const rows = database.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects ORDER BY id`).all() as unknown as ProjectRow[];
  const folders = database.prepare(`${FOLDER_SELECT} ORDER BY folder`).all() as unknown as FolderRow[];
  return rows.map((row) => projectOf(row, sortedFolders(folders.filter((folder) => folder.project_id === row.id))));
}

/** SQLite orders TEXT by its bytes, as `compareUtf8` does; sorted here again so the order never rests on a collation. */
function sortedFolders(folders: readonly FolderRow[]): readonly FolderRow[] {
  return [...folders].sort((left, right) => {
    const a = Buffer.from(left.folder);
    const b = Buffer.from(right.folder);
    return Buffer.compare(a, b);
  });
}

function refused(message: string, reason: string): never {
  throw new CommsError('BAD_DATA', message, { details: { reason } });
}

/**
 * The system folders a project cannot be: the folder itself, not what is inside it. On macOS `/tmp`, `/etc` and `/var` are
 * symlinks, and these checks read real paths, so what they lead to is here too.
 */
export const SYSTEM_FOLDERS: readonly string[] = Object.freeze([
  '/System',
  '/Library',
  '/Applications',
  '/bin',
  '/sbin',
  '/usr',
  '/etc',
  '/var',
  '/private',
  '/opt',
  '/tmp',
  '/Volumes',
  '/private/etc',
  '/private/tmp',
  '/private/var',
]);

/**
 * Why a real path is too broad to be a project's folder, or null: the top of the disk, a folder that holds the home
 * folder, a system folder itself, or one of Agent Comms' own folders or one that holds it. The home folder itself may be
 * a project's (discover projects design §7.4), though it holds Agent Comms' own: they are never its, as every matcher
 * leaves them out. Pure, and on real paths only.
 */
export function broadFolderProblem(
  real: string,
  input: { readonly home: string; readonly systemFolders: readonly string[]; readonly denied: readonly string[] },
): 'home' | 'root' | 'system' | 'agent-comms' | null {
  if (isTooWideRoot(real, '/')) return 'root';
  const home = isHomeFolder(real, input.home);
  if (!home && isInside(input.home, real)) return 'home';
  // The data volume's own name for a folder: realpath keeps it, so nothing would compare equal to the folder's usual name.
  if (input.systemFolders.includes(real) || isInside(real, '/System/Volumes')) return 'system';
  if (input.denied.some((own) => isInside(real, own) || (!home && isInside(own, real)))) return 'agent-comms';
  return null;
}

export { worktreeRootOf };

/**
 * The one overlap across workspaces a project may have (discover projects design §7.4): the home folder holding another
 * workspace's folder or worktree root, whichever was added first. The wall still stops a workflow at the home folder
 * itself while the other's sits under it.
 */
function homeHolds(one: string, other: string, homeReal: string): boolean {
  return one !== other && ((one === homeReal && isInside(other, one)) || (other === homeReal && isInside(one, other)));
}

/** The folders of every project in another workspace than `tenant`, with whose each is and where its worktrees go. */
function foldersOfOtherWorkspaces(
  database: DatabaseSync,
  projectId: string,
  tenant: string,
): readonly { readonly folder: string; readonly project_id: string; readonly root: string | null }[] {
  const rows = database
    .prepare(
      `SELECT folder.folder, folder.project_id, folder.kind, folder.worktree_root FROM project_folders AS folder
         JOIN projects AS project ON project.id = folder.project_id
        WHERE project.tenant <> ? AND project.id <> ?
        ORDER BY folder.folder`,
    )
    .all(tenant, projectId) as unknown as Pick<FolderRow, 'folder' | 'project_id' | 'kind' | 'worktree_root'>[];
  return rows.map(({ folder, project_id, kind, worktree_root }) => ({
    folder,
    project_id,
    root: worktreeRootOf({ folder, kind, worktreeRoot: worktree_root }),
  }));
}

/** A folder holds another, or sits inside it. The same folder twice is `FOLDER_IN_ANOTHER_PROJECT`'s to say. */
const overlaps = (one: string, other: string): boolean =>
  one !== other && (isInside(one, other) || isInside(other, one));

/** One holds the other, or they are the same: a worktree root and a folder have no key to say that for them. */
const meets = (one: string, other: string): boolean => isInside(one, other) || isInside(other, one);

const realOrNull = (path: string): Promise<string | null> => realpath(path).catch(() => null);

export class Projects {
  readonly #store: EventDatabase;
  readonly #git: GitRunner;
  readonly #roots: () => Promise<readonly string[]>;
  readonly #denied: () => readonly string[];
  readonly #home: () => string;
  readonly #now: () => number;
  readonly #relayRoots: () => Promise<boolean>;
  readonly #homeRealOf: (() => Promise<string>) | undefined;
  readonly #keptOut: () => readonly string[] | Promise<readonly string[]>;

  constructor(options: ProjectsOptions) {
    this.#homeRealOf = options.homeReal;
    this.#keptOut = options.keptOutFolders ?? options.deniedFolders;
    this.#relayRoots = options.relayRoots ?? (async () => false);
    this.#store = options.store;
    this.#git = options.git;
    this.#roots = options.roots;
    this.#denied = options.deniedFolders;
    this.#home = options.homeDirectory;
    this.#now = options.now ?? Date.now;
  }

  list(): ProjectsListResultV1 {
    return { projects: readProjects(this.#store.database) };
  }

  /** The home folder's real path. */
  homeReal(): Promise<string> {
    return this.#homeRealOf?.() ?? realOrNull(this.#home()).then((real) => real ?? this.#home());
  }

  /**
   * The home folder's real path, and the folders kept from sessions — Agent Comms' own among them — by their words and
   * where each really is: what a project at the home folder never holds, and what no project's folder or root may be.
   */
  async #homeFacts(): Promise<HomeFacts> {
    const kept = [...this.#denied(), ...(await this.#keptOut())];
    const reals = await Promise.all(kept.map((folder) => realOfWhereItWouldBe(folder, realOrNull)));
    return { real: await this.homeReal(), unheld: [...new Set([...kept, ...reals])] };
  }

  show(projectId: string): ProjectV1 {
    const project = readProject(this.#store.database, projectIdArgument(projectId));
    if (project === null) throw new CommsError('NOT_FOUND', `there is no project ${projectId}`);
    return project;
  }

  async add(document: unknown, tenant: string = TENANT_PERSONAL): Promise<ProjectV1> {
    const project = canonicalProject(document);
    if (readProject(this.#store.database, project.projectId) !== null)
      refused(`there is already a project ${project.projectId}: change it with project update`, 'PROJECT_EXISTS');
    const homeReal = await this.homeReal();
    await this.#checkFolders(project, tenant, homeReal);
    const now = this.#now();
    this.#store.immediate(() => {
      this.#assertFree(project, tenant, homeReal);
      this.#store.database
        .prepare(
          `INSERT INTO projects (id, name, repo, profile, profile_by, profile_at, hints, created_at, updated_at, tenant, placed_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'person')`,
        )
        .run(
          project.projectId,
          project.name,
          project.repo,
          project.profile,
          project.profile.length === 0 ? null : 'person',
          project.profile.length === 0 ? null : now,
          JSON.stringify(project.hints),
          now,
          now,
          tenant,
        );
      this.#insertFolders(project);
    });
    return this.show(project.projectId);
  }

  async update(document: unknown): Promise<ProjectV1> {
    const project = canonicalProject(document);
    const before = readProject(this.#store.database, project.projectId);
    if (before === null) throw new CommsError('NOT_FOUND', `there is no project ${project.projectId}`);
    const tenant = tenantOfProject(this.#store.database, project.projectId);
    const homeReal = await this.homeReal();
    await this.#checkFolders(project, tenant, homeReal);
    const now = this.#now();
    const profileChanged = before.profile !== project.profile;
    this.#store.immediate(() => {
      this.#assertFree(project, tenant, homeReal);
      this.#store.database
        .prepare(
          `UPDATE projects SET name = ?, repo = ?, profile = ?, profile_by = ?, profile_at = ?, hints = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(
          project.name,
          project.repo,
          project.profile,
          profileChanged ? (project.profile.length === 0 ? null : 'person') : before.profileBy,
          profileChanged ? (project.profile.length === 0 ? null : now) : before.profileAt,
          JSON.stringify(project.hints),
          now,
          project.projectId,
        );
      this.#store.database
        .prepare('DELETE FROM project_folders WHERE project_id = ? AND made_by_run IS NULL')
        .run(project.projectId);
      this.#insertFolders(project);
    });
    return this.show(project.projectId);
  }

  /**
   * Moves a project to another workspace (WS24), at once, and records that the person placed it. Its folders, worktrees and
   * hints go with it, as they hang off its id, and the folder rule holds as it does at add. Nothing is carried for a workflow:
   * one that names this project now crosses the wall, so the fence stops it, and the person is shown which first (`project uses`).
   */
  async move(projectId: string, tenant: string): Promise<ProjectV1> {
    const id = projectIdArgument(projectId);
    const before = readProject(this.#store.database, id);
    if (before === null) throw new CommsError('NOT_FOUND', `there is no project ${id}`);
    // The same workspace again changes nothing, unless this is the first anyone has said so: then it is a placing, which
    // adoption must leave alone, whatever `personal` the migration already gave it.
    if (before.tenant === tenant && before.unplaced !== true) return before;
    const homeReal = await this.homeReal();
    for (const entry of before.folders) {
      // By its stored path: one since moved or swapped for a link holds nothing, wherever that leads.
      await this.#assertNotBroad(entry.folder, id, tenant, homeReal);
      await this.#assertRootNotBroad(entry, id, tenant, homeReal);
    }
    const now = this.#now();
    this.#store.immediate(() => {
      this.#assertFree(before, tenant, homeReal);
      this.#store.database
        .prepare("UPDATE projects SET tenant = ?, placed_by = 'person', updated_at = ? WHERE id = ?")
        .run(tenant, now, id);
    });
    return this.show(id);
  }

  remove(projectId: string): ProjectRemoveResultV1 {
    const id = projectIdArgument(projectId);
    const removed = this.#store.immediate(
      () => this.#store.database.prepare('DELETE FROM projects WHERE id = ?').run(id).changes,
    );
    if (removed === 0) throw new CommsError('NOT_FOUND', `there is no project ${id}`);
    return { projectId: id, removed: true };
  }

  /** A folder's repository, when it is a checkout or worktree with a GitHub origin and a config that names no program. */
  async #gitHubCheckout(folder: string): Promise<string | null> {
    const marker = await lstat(join(folder, '.git')).catch(() => undefined);
    if (marker?.isDirectory() !== true && marker?.isFile() !== true) return null;
    const origin = await this.#git.run(['config', '--get', 'remote.origin.url'], folder).catch(() => null);
    const repo = origin?.code === 0 ? foldGitHubRepo(origin.stdout.trim()) : null;
    if (repo === null) return null;
    return assertSafeRepoConfig(this.#git, folder).then(
      () => repo,
      () => null,
    );
  }

  /** What `path` is to the workspace `tenant` (WS33): reads the disk and this store, and writes nothing. */
  async folder(path: string, tenant: string): Promise<ProjectFolderState> {
    if (path === '/') return { state: 'not-allowed', why: 'root' };
    if (!isProjectFolder(path)) return { state: 'not-allowed', why: 'not-whole' };
    const real = await realpath(path).catch(() => null);
    if (real === null) return { state: 'not-allowed', why: 'not-whole' };
    const home = await this.#homeFacts();
    const broad = broadFolderProblem(real, {
      home: home.real,
      systemFolders: SYSTEM_FOLDERS,
      denied: home.unheld,
    });
    if (broad !== null) return { state: 'not-allowed', why: broad };
    // Every holder: each project's folders, where its checkouts make worktrees, and the worktrees runs made of it. The
    // nearest that holds the folder says whose it is (security review of discover projects §7, finding 1). A folder not
    // there is taken at its words; one that leads elsewhere holds nothing.
    const all = await readProjectHolders(this.#store.database, realOrNull);
    const holding = holdersOf(all, real, home, true);
    // A project at the home folder groups what no nearer project holds, and is never a folder's own answer (review of
    // 03543e7ba, 2): the folder says what it is, as it would without that project, and `heldBy: 'home'` says it is held.
    // The home folder itself is that project's.
    const byHome = holding.some((holder) => isHomeHolding(holder, real, home.real));
    const held = byHome ? ({ heldBy: 'home' } as const) : {};
    const [nearest] = holding.filter((holder) => !isHomeHolding(holder, real, home.real));
    if (nearest !== undefined) {
      if (!nearest.placed) return { state: 'not-placed', projectId: nearest.projectId };
      if (nearest.tenant !== tenant) return { state: 'other-workspace', project: nearest.name, tenant: nearest.tenant };
      if (real === home.real) return { state: 'in-project', projectId: nearest.projectId };
      // Its own workspace's, but another's meets it: the wall lets neither side through, so this says so, and offers
      // nothing — unless what meets it is a project at the home folder that holds it, the one exception (finding 2).
      const meeting = all.filter(
        (holder) =>
          (holder.tenant !== tenant || !holder.placed) &&
          meetsHolder(holder, real) &&
          !isHomeHolding(holder, real, home.real),
      );
      const across = meeting.find((holder) => holder.placed && holder.tenant !== tenant);
      if (across !== undefined) return { state: 'other-workspace', project: across.name, tenant: across.tenant };
      const unplaced = meeting.find((holder) => !holder.placed);
      if (unplaced !== undefined) return { state: 'not-placed', projectId: unplaced.projectId };
      return { state: 'in-project', projectId: nearest.projectId };
    }
    const folders = all.filter((holder) => holder.kind === 'folder');
    const moved = folders.find(
      (holder) =>
        holder.real !== null &&
        holder.real !== holder.stored &&
        holder.tenant === tenant &&
        isInside(real, holder.real),
    );
    if (moved !== undefined) return { state: 'moved', projectId: moved.projectId, folder: moved.stored };
    // The one folder another workspace's moved project still leads to: `project add` refuses it.
    const spoken = folders.find(
      (holder) =>
        holder.real !== null && holder.real !== holder.stored && holder.tenant !== tenant && holder.real === real,
    );
    if (spoken !== undefined) return { state: 'other-workspace', project: spoken.name, tenant: spoken.tenant };
    // Only the home folder may hold another workspace's projects, or where they make their worktrees (§7.4).
    if (real !== home.real) {
      if (
        folders.some(
          (holder) => heldAt(holder, true) !== null && holder.tenant !== tenant && isInside(holder.stored, real),
        )
      )
        return { state: 'not-allowed', why: 'holds-other-workspace' };
      // Where another workspace's checkout makes its worktrees: `project add` refuses it, so the sheet offers no create.
      const rooted = all.find(
        (holder) => holder.kind !== 'folder' && holder.tenant !== tenant && isInside(heldAt(holder, true) ?? '', real),
      );
      if (rooted !== undefined) return { state: 'other-workspace', project: rooted.name, tenant: rooted.tenant };
    }
    // The home folder is a project for grouping only, as a plain folder whatever git finds there: no session ever works
    // in it, so the folders a session may work in are not asked (the owner's answer to §7.5, 2026-11-19).
    if (real === home.real) return { state: 'plain' };
    const roots = await this.#roots();
    if (!roots.some((root) => isInside(real, root)))
      return { state: 'outside-roots', relayRoots: await this.#relayRoots(), ...held };
    if ((await lstat(join(real, '.git')).catch(() => undefined)) !== undefined) {
      const repo = await this.#gitHubCheckout(real);
      return repo === null ? { state: 'plain', ...held } : { state: 'checkout', repo, ...held };
    }
    for (let parent = dirname(real); parent !== dirname(parent); parent = dirname(parent)) {
      if (!roots.some((root) => isInside(parent, root))) break;
      if ((await lstat(join(parent, '.git')).catch(() => undefined)) === undefined) continue;
      const repo = await this.#gitHubCheckout(parent);
      return repo === null
        ? { state: 'plain', ...held }
        : { state: 'inside-checkout', checkout: parent, repo, ...held };
    }
    return { state: 'plain', ...held };
  }

  /** The active workflows that name this project, or a folder inside it: what stops if it moves (WS24). */
  async uses(projectId: string): Promise<ProjectUsesResultV1> {
    const project = this.show(projectId);
    const home = await this.#homeFacts();
    let all: readonly ProjectHolder[] | undefined;
    const workflows: { readonly ruleId: string; readonly version: number }[] = [];
    for (const rule of activeRuleDocuments(this.#store.database)) {
      let refs: ReturnType<typeof wallRefs>;
      try {
        refs = wallRefs(rule);
      } catch {
        continue;
      }
      let names = refs.some((ref) => ref.kind === 'project' && ref.projectId === project.projectId);
      for (const ref of refs) {
        if (names || ref.kind !== 'folder') continue;
        const real = await realpath(ref.path).catch(() => ref.path);
        all ??= await readProjectHolders(this.#store.database, realOrNull);
        // By the nearest that holds where it is (finding 1), or by the path it names when this project's folder has since
        // moved.
        // A project at the home folder only groups: it is named by the home folder itself, never by what it holds.
        const [nearest] = holdersOf(all, real, home, true).filter((holder) => !isHomeHolding(holder, real, home.real));
        names =
          nearest?.projectId === project.projectId ||
          all.some(
            (holder) =>
              holder.projectId === project.projectId &&
              holder.kind === 'folder' &&
              holder.real !== null &&
              holder.real !== holder.stored &&
              isInside(ref.path, holder.stored),
          );
      }
      if (names) workflows.push({ ruleId: rule.ruleId, version: rule.version });
    }
    return { projectId: project.projectId, tenant: project.tenant, workflows };
  }

  /** The repositories under `roots`, or under the folders sessions may work in, else `~/work` and `~/code`. */
  async scan(roots: readonly string[] | undefined): Promise<ProjectScanResultV1> {
    const given = roots === undefined || roots.length === 0 ? undefined : roots;
    if (given !== undefined) {
      if (given.length > PROJECT_LIMITS.scanRoots)
        throw new CommsError('USAGE', `a scan takes at most ${PROJECT_LIMITS.scanRoots} roots`);
      for (const root of given)
        if (!isProjectFolder(root) || isTooWideRoot(root, '/'))
          throw new CommsError('USAGE', 'a root is an absolute folder, written without . or .. steps or a trailing /');
    }
    let scanned = given;
    if (scanned === undefined) {
      const allowed = await this.#roots();
      scanned = allowed.length > 0 ? allowed : [join(this.#home(), 'work'), join(this.#home(), 'code')];
    }
    const database = this.#store.database;
    const known = database.prepare('SELECT id FROM projects WHERE repo = ? ORDER BY id LIMIT 1');
    return scanProjects({
      roots: [...new Set(scanned)],
      maxDepth: 4,
      git: this.#git,
      deniedFolders: (await this.#homeFacts()).unheld,
      known: (repo) => (known.get(repo) as { id: string } | undefined)?.id ?? null,
    });
  }

  /**
   * No folder of `project` is another project's, or holds or sits inside one of another workspace. Inside the write's
   * transaction, so two adds cannot both pass, on the words alone: `#checkFolders` has already compared what the disk says,
   * including a stored folder that has moved since it was stored.
   */
  #assertFree(project: ProjectDocument, tenant: string, homeReal: string): void {
    const owner = this.#store.database.prepare('SELECT project_id FROM project_folders WHERE folder = ?');
    for (const folder of project.folders) {
      const row = owner.get(folder.folder) as { project_id: string } | undefined;
      if (row !== undefined && row.project_id !== project.projectId)
        refused(`the folder ${folder.folder} is already the project ${row.project_id}'s`, 'FOLDER_IN_ANOTHER_PROJECT');
    }
    const others = foldersOfOtherWorkspaces(this.#store.database, project.projectId, tenant);
    for (const entry of project.folders) {
      const root = worktreeRootOf(entry);
      for (const other of others) {
        if (overlaps(entry.folder, other.folder) && !homeHolds(entry.folder, other.folder, homeReal))
          refuseOverlap(entry.folder, other.project_id);
        if (other.root !== null && meets(entry.folder, other.root) && !homeHolds(entry.folder, other.root, homeReal))
          refuseOverlap(entry.folder, other.project_id);
        if (root !== null && meets(root, other.folder) && !homeHolds(root, other.folder, homeReal))
          refuseOverlap(root, other.project_id, 'the worktree root');
      }
    }
    const named = this.#store.database
      .prepare('SELECT id FROM projects WHERE name = ? AND id <> ?')
      .get(project.name, project.projectId) as { id: string } | undefined;
    if (named !== undefined)
      refused(`the project ${named.id} is already called ${project.name}`, 'PROJECT_NAME_IN_USE');
  }

  #insertFolders(project: ProjectDocument): void {
    const insert = this.#store.database.prepare(
      `INSERT INTO project_folders (folder, project_id, kind, default_branch, worktree_root, made_by_run, made_by_step)
       VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
    );
    for (const folder of project.folders)
      insert.run(folder.folder, project.projectId, folder.kind, folder.defaultBranch, folder.worktreeRoot);
  }

  /** A real path is no broader than a project's folder may be, and reaches into no other workspace. */
  async #assertNotBroad(real: string, projectId: string, tenant: string, homeReal: string): Promise<void> {
    const problem = broadFolderProblem(real, {
      home: homeReal,
      systemFolders: SYSTEM_FOLDERS,
      denied: (await this.#homeFacts()).unheld,
    });
    if (problem === 'agent-comms')
      refused(`the folder ${real} is one of Agent Comms' own folders, or holds one`, 'AGENT_COMMS_FOLDER');
    if (problem !== null)
      refused(
        `the folder ${real} is too broad to be a project: it would reach into every workspace`,
        'FOLDER_TOO_BROAD',
      );
    for (const other of foldersOfOtherWorkspaces(this.#store.database, projectId, tenant)) {
      const otherReal = await realOrNull(other.folder);
      // The same words are `#assertFree`'s to say. The same real folder by other words is the same thing, moved.
      if (otherReal !== null && otherReal !== other.folder && real === otherReal)
        refused(
          `the folder ${real} is where the project ${other.project_id}, in another workspace, now has ${other.folder}: put that project right first`,
          'FOLDER_IN_ANOTHER_PROJECT',
        );
      if (
        real !== other.folder &&
        meetsStoredFolder(real, other.folder, otherReal) &&
        !homeHolds(real, other.folder, homeReal)
      )
        refuseOverlap(real, other.project_id);
      if (other.root === null) continue;
      const rootReal = await realOfWhereItWouldBe(other.root, realOrNull);
      if (meets(real, rootReal) && !homeHolds(real, rootReal, homeReal)) refuseOverlap(real, other.project_id);
    }
  }

  /** A checkout's worktree root, the one it names or the default, reaches into no other workspace, on where it would be. */
  async #assertRootNotBroad(
    entry: ProjectFolderV1,
    projectId: string,
    tenant: string,
    homeReal: string,
  ): Promise<void> {
    const root = worktreeRootOf(entry);
    if (root === null) return;
    const real = await realOfWhereItWouldBe(root, realOrNull);
    // A project may be the home folder; where worktrees are made may not: a run's worktrees would sit beside everything.
    if (real === homeReal)
      refused(`the worktree root ${real} is too broad: it would reach into every workspace`, 'FOLDER_TOO_BROAD');
    const problem = broadFolderProblem(real, {
      home: homeReal,
      systemFolders: SYSTEM_FOLDERS,
      denied: (await this.#homeFacts()).unheld,
    });
    if (problem === 'agent-comms')
      refused(`the worktree root ${real} is one of Agent Comms' own folders, or holds one`, 'AGENT_COMMS_FOLDER');
    if (problem !== null)
      refused(`the worktree root ${real} is too broad: it would reach into every workspace`, 'FOLDER_TOO_BROAD');
    for (const other of foldersOfOtherWorkspaces(this.#store.database, projectId, tenant))
      if (
        meetsStoredFolder(real, other.folder, await realOrNull(other.folder)) &&
        !homeHolds(real, other.folder, homeReal)
      )
        refuseOverlap(real, other.project_id, 'the worktree root');
  }

  /** Each folder is what the document says it is, where a project's folder may be. */
  async #checkFolders(project: ProjectDocument, tenant: string, homeReal: string): Promise<void> {
    const roots = await this.#roots();
    const denied = (await this.#homeFacts()).unheld;
    const placed = (folder: string, what: string) => {
      // The home folder holds Agent Comms' own folders, and they are never its project's (§7.4).
      if (denied.some((own) => isInside(folder, own) || (folder !== homeReal && isInside(own, folder))))
        refused(
          `${what} ${folder} is, or holds, a folder kept from sessions: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home`,
          'AGENT_COMMS_FOLDER',
        );
      // The home folder is a project for grouping only: no session works there, so the roots are not asked of it.
      if (folder === homeReal) return;
      if (roots.length === 0)
        refused(
          `${what} ${folder} cannot be checked: no folder is allowed for sessions yet: add it in Settings → Integrations → Agent sessions (integration set agent-sessions --allow-folder)`,
          'NO_ALLOWED_ROOTS',
        );
      if (!roots.some((root) => isInside(folder, root)))
        refused(`${what} ${folder} is not inside the folders sessions may work in`, 'OUTSIDE_ALLOWED_ROOTS');
    };
    for (const entry of project.folders) {
      // First, and on the real path, so that a symlink to the home folder is named for what it leads to, not its route.
      const found = await realpath(entry.folder).catch(() => null);
      await this.#assertNotBroad(found ?? entry.folder, project.projectId, tenant, homeReal);
      placed(entry.folder, 'the folder');
      if (found === null) refused(`the folder ${entry.folder} is not there`, 'FOLDER_MISSING');
      const real = found as string;
      if (real !== entry.folder)
        refused(`the folder ${entry.folder} is not its own real path: give ${real}`, 'FOLDER_NOT_REAL');
      // The home folder is a project only as a plain folder: a run does no git there, and makes no worktree beside it.
      if (real === homeReal && entry.kind !== 'folder')
        refused(`the folder ${entry.folder} is your home folder, a project only as a plain folder`, 'FOLDER_KIND');
      // A run does no git in a plain folder, so nothing it could trip over is looked for there (WS38).
      if (entry.kind === 'folder') continue;
      const marker = await lstat(join(entry.folder, '.git')).catch(() => undefined);
      const kind = marker?.isDirectory() === true ? 'checkout' : marker?.isFile() === true ? 'worktree' : undefined;
      if (kind === undefined) refused(`the folder ${entry.folder} is not a git checkout or worktree`, 'NOT_A_CHECKOUT');
      if (kind !== entry.kind) refused(`the folder ${entry.folder} is a ${kind}, not a ${entry.kind}`, 'FOLDER_KIND');
      const origin = await this.#git.run(['config', '--get', 'remote.origin.url'], entry.folder);
      const repo = origin.code === 0 ? foldGitHubRepo(origin.stdout.trim()) : null;
      if (repo !== project.repo)
        refused(`the folder ${entry.folder} is not a checkout of ${project.repo}`, 'NOT_THE_REPOSITORY');
      // A run makes worktrees of it and runs git there: until its own config names no program, it is no project's.
      await assertSafeRepoConfig(this.#git, entry.folder);
      await this.#assertRootNotBroad(entry, project.projectId, tenant, homeReal);
      if (entry.worktreeRoot !== null) {
        placed(entry.worktreeRoot, 'the worktree root');
        const root = await lstat(entry.worktreeRoot).catch(() => undefined);
        if (root?.isSymbolicLink() === true)
          refused(`the worktree root ${entry.worktreeRoot} is a symlink`, 'WORKTREE_ROOT_SYMLINK');
        if (root !== undefined && (await realpath(entry.worktreeRoot)) !== entry.worktreeRoot)
          refused(`the worktree root ${entry.worktreeRoot} is not its own real path`, 'FOLDER_NOT_REAL');
      }
    }
  }
}

function refuseOverlap(folder: string, project: string, what = 'the folder'): never {
  return refused(
    `${what} ${folder} holds, or sits inside, the project ${project}, in another workspace, or where it makes its worktrees`,
    'FOLDER_HOLDS_OTHER_WORKSPACE',
  );
}

/**
 * Each project with what is wrong with its folders, for the person who reads the list: one no longer its own real path has
 * been moved or swapped, and one not there has gone, and the wall gives neither anything. One that meets a folder of a project
 * placed in another workspace stops both sides at the wall (WS38), and this says so without saying whose: `project folder`
 * says that, when asked of the folder. Nothing to say says nothing.
 */
async function withFolderProblems<T extends ProjectV1>(
  database: DatabaseSync,
  projects: readonly T[],
  homeReal: string,
): Promise<T[]> {
  const rows = database
    .prepare(
      `SELECT folder.folder, folder.project_id, project.tenant FROM project_folders AS folder
         JOIN projects AS project ON project.id = folder.project_id
        WHERE folder.made_by_run IS NULL AND project.placed_by IS NOT NULL`,
    )
    .all() as unknown as readonly { readonly folder: string; readonly project_id: string; readonly tenant: string }[];
  const present = await Promise.all(
    rows.map(async (row) => ((await realOrNull(row.folder)) === row.folder ? row : null)),
  );
  const placed = present.filter((row) => row !== null);
  return Promise.all(
    projects.map(async (project) => {
      const problems = await Promise.all(
        project.folders.map(async ({ folder }): Promise<ProjectFolderProblemV1 | null> => {
          const leadsTo = await realOrNull(folder);
          if (leadsTo !== folder) return { folder, state: leadsTo === null ? 'gone' : 'moved', leadsTo };
          // Another workspace's project at the home folder, holding this one, is the one that does not count (§7.4).
          const across =
            project.unplaced !== true &&
            placed.some(
              (row) =>
                row.tenant !== project.tenant &&
                meets(folder, row.folder) &&
                !(row.folder === homeReal && folder !== homeReal && isInside(folder, homeReal)),
            );
          return across ? { folder, state: 'two-workspaces', leadsTo: null } : null;
        }),
      );
      const folderProblems = problems.filter((problem) => problem !== null);
      return folderProblems.length === 0 ? project : { ...project, folderProblems };
    }),
  );
}

/** The workspace a stored project is in. */
function tenantOfProject(database: DatabaseSync, projectId: string): string {
  const row = database.prepare('SELECT tenant FROM projects WHERE id = ?').get(projectId) as
    | { tenant: string }
    | undefined;
  return row?.tenant ?? TENANT_PERSONAL;
}

/** What the owner gives `projectControl`: the store, and the agent-session service's roots, denied folders and home. */
export interface ProjectControlDeps {
  readonly store: EventDatabase;
  /** The configuration, read for the workspaces there are. Nothing here writes it. */
  readonly config: Pick<ConfigStore, 'load'>;
  readonly sessions: {
    sessionRoots(): Promise<readonly string[]>;
    /** The relay's allowed roots, when Claude Stream is on and it says them; null when the person's list counts. */
    relayAllowedRoots?(): Promise<readonly string[] | null>;
    deniedFolders(): readonly string[];
    homeFolder(): string;
    /** The home folder's real path, found once; read from `homeFolder` when not given. */
    homeReal?(): Promise<string>;
    /** Every folder kept from sessions: no project's folder or root is one; Agent Comms' own folders when not given. */
    keptOutFolders?(): readonly string[] | Promise<readonly string[]>;
    /** The person's relay, for which sessions work in each project (`project show`, `projects list`). */
    relay(): Promise<{ readonly client: Pick<RelayClient, 'sessions' | 'snapshot'> }>;
  };
  readonly git?: GitRunner | undefined;
  readonly now?: (() => number) | undefined;
}

/** The project wires (plan I6). */
export const PROJECT_CONTROL_OPERATIONS: readonly [
  'projects-list',
  'project-show',
  'project-add',
  'project-update',
  'project-move',
  'project-remove',
  'project-scan',
  'project-folder',
  'project-uses',
] = Object.freeze([
  'projects-list',
  'project-show',
  'project-add',
  'project-update',
  'project-move',
  'project-remove',
  'project-scan',
  'project-folder',
  'project-uses',
] as const);

/**
 * The owner's one call for every project wire: the person's alone. A window's call (`caller`) is refused, and so is
 * any client that is not the person's — the terminal, or the app — as `integration set` is.
 */
export async function projectControl(
  deps: ProjectControlDeps,
  request: {
    readonly operation: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly origin?: string | undefined;
  },
): Promise<unknown> {
  if (Object.hasOwn(request.args, 'caller'))
    throw new CommsError(
      'APPROVAL_REQUIRED',
      'projects are for a person, at a terminal or in the app, not an agent window',
    );
  if (personSetupApprover(request.origin) === null)
    throw new CommsError('APPROVAL_REQUIRED', 'projects are your own, from the app or your terminal', {
      details: { reason: 'PERSON_SETUP_ONLY' },
    });
  const projects = new Projects({
    store: deps.store,
    git: deps.git ?? createGitRunner(),
    roots: () => deps.sessions.sessionRoots(),
    deniedFolders: () => deps.sessions.deniedFolders(),
    homeDirectory: () => deps.sessions.homeFolder(),
    homeReal: deps.sessions.homeReal === undefined ? undefined : () => deps.sessions.homeReal?.() as Promise<string>,
    keptOutFolders:
      deps.sessions.keptOutFolders === undefined ? undefined : () => deps.sessions.keptOutFolders?.() ?? [],
    now: deps.now,
    relayRoots: async () => ((await deps.sessions.relayAllowedRoots?.()) ?? null) !== null,
  });
  const sessionsInput = {
    relay: () => deps.sessions.relay(),
    madeWorktrees: (projectId: string) => madeWorktreesOf(deps.store.database, projectId),
  };
  const args = request.args;
  const only = (...keys: string[]) => {
    for (const key of Object.keys(args))
      if (!keys.includes(key)) throw new CommsError('USAGE', `${request.operation} takes no ${key}`);
  };
  switch (request.operation) {
    case 'projects-list':
      only();
      return {
        projects: await withFolderProblems(
          deps.store.database,
          await withProjectSessions(projects.list().projects, sessionsInput),
          await projects.homeReal(),
        ),
      };
    case 'project-show': {
      only('projectId');
      const [shown] = await withFolderProblems(
        deps.store.database,
        await withProjectSessions([projects.show(args.projectId as string)], sessionsInput),
        await projects.homeReal(),
      );
      return shown;
    }
    case 'project-add': {
      only('document', 'tenant');
      return projects.add(args.document, chooseTenant(await deps.config.load(), args.tenant));
    }
    case 'project-update':
      only('document');
      return projects.update(args.document);
    case 'project-move': {
      only('projectId', 'tenant');
      if (args.tenant === undefined)
        throw new CommsError('USAGE', 'a project is moved to a workspace, named by its word');
      return projects.move(args.projectId as string, chooseTenant(await deps.config.load(), args.tenant));
    }
    case 'project-folder': {
      only('path', 'tenant');
      if (typeof args.path !== 'string') throw new CommsError('USAGE', 'project folder takes a folder');
      return projects.folder(args.path, chooseTenant(await deps.config.load(), args.tenant));
    }
    case 'project-uses':
      only('projectId');
      return projects.uses(args.projectId as string);
    case 'project-remove':
      only('projectId');
      return projects.remove(args.projectId as string);
    case 'project-scan': {
      only('roots');
      const roots = args.roots;
      if (roots !== undefined && (!Array.isArray(roots) || roots.some((root) => typeof root !== 'string')))
        throw new CommsError('USAGE', 'a scan takes its roots as a list of absolute folders');
      return projects.scan(roots as readonly string[] | undefined);
    }
    default:
      throw new CommsError('USAGE', 'the local event control operation is not recognised');
  }
}
