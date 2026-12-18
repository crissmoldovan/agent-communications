import type { DatabaseSync } from 'node:sqlite';
import { isInside, realOfWhereItWouldBe } from './agent-sessions.ts';

/*
 * What holds a folder on this Mac (discover projects design §7.4, and its security review's findings 1 and 2): every
 * project's own folders, where each of its checkouts makes its worktrees — the root it names, or `<checkout>-wt` — and each
 * worktree a run made of it and has not removed. The nearest that holds a folder says whose it is. The wall, `project
 * folder`, `project uses` and adoption all read this one list, so none of them can say a folder is one project's while
 * another says it is another's.
 *
 * A project at the home folder holds what no nearer one does, except the folders it never holds: Agent Comms' own, the ones
 * `claude` and `codex` keep, and the relay's home (`unheld`). It is the one holder allowed to hold another workspace's, and
 * only when it holds the folder asked about, never when that folder holds it or is it (`isHomeHolding`).
 */

export interface ProjectHolder {
  /** A person's folder of the project, the root its checkout makes worktrees in, or a worktree a run made of it. */
  readonly kind: 'folder' | 'root' | 'worktree';
  readonly projectId: string;
  readonly name: string;
  readonly tenant: string;
  /** Whether a person, or adoption, placed its project: until then its workspace is only a column's default. */
  readonly placed: boolean;
  /** The path as stored: a folder's words, a root's, a worktree's. */
  readonly stored: string;
  /**
   * Where it really is. A folder's real path now, or null when it isn't there; a root's or a worktree's real path, or where
   * it would be if it isn't there yet.
   */
  readonly real: string | null;
}

/** Where a project at the home folder is, and what in it no project there ever holds, as real paths. */
export interface HomeFacts {
  readonly real: string;
  readonly unheld: readonly string[];
}

/** Where a checkout's worktrees go: the root it names, or the one the worktree step defaults to. Others make none. */
export function worktreeRootOf(folder: {
  readonly folder: string;
  readonly kind: string;
  readonly worktreeRoot: string | null;
}): string | null {
  return folder.worktreeRoot ?? (folder.kind === 'checkout' ? `${folder.folder}-wt` : null);
}

/** Every holder of every project, with where each really is: one read of the store, and one of the disk per path. */
export async function readProjectHolders(
  database: DatabaseSync,
  realFolder: (path: string) => Promise<string | null>,
): Promise<readonly ProjectHolder[]> {
  const folders = database
    .prepare(
      `SELECT folder.folder, folder.kind, folder.worktree_root, folder.made_by_run, project.id, project.name, project.tenant,
              project.placed_by
         FROM project_folders AS folder
         JOIN projects AS project ON project.id = folder.project_id
        ORDER BY folder.folder`,
    )
    .all() as unknown as readonly {
    readonly folder: string;
    readonly kind: string;
    readonly worktree_root: string | null;
    readonly made_by_run: string | null;
    readonly id: string;
    readonly name: string;
    readonly tenant: string;
    readonly placed_by: string | null;
  }[];
  const made = database
    .prepare(
      `SELECT worktree.path, project.id, project.name, project.tenant, project.placed_by
         FROM workflow_worktrees AS worktree
         JOIN projects AS project ON project.id = worktree.project_id
        WHERE worktree.state IN ('made', 'kept')
        ORDER BY worktree.path`,
    )
    .all() as unknown as readonly {
    readonly path: string;
    readonly id: string;
    readonly name: string;
    readonly tenant: string;
    readonly placed_by: string | null;
  }[];
  const holders: Promise<ProjectHolder>[] = [];
  const of = (row: {
    readonly id: string;
    readonly name: string;
    readonly tenant: string;
    readonly placed_by: string | null;
  }) => ({
    projectId: row.id,
    name: row.name,
    tenant: row.tenant,
    placed: row.placed_by !== null,
  });
  for (const row of folders) {
    if (row.made_by_run !== null) {
      holders.push(
        realOfWhereItWouldBe(row.folder, realFolder).then((real) => ({
          kind: 'worktree',
          ...of(row),
          stored: row.folder,
          real,
        })),
      );
      continue;
    }
    holders.push(realFolder(row.folder).then((real) => ({ kind: 'folder', ...of(row), stored: row.folder, real })));
    const root = worktreeRootOf({ folder: row.folder, kind: row.kind, worktreeRoot: row.worktree_root });
    if (root !== null)
      holders.push(
        realOfWhereItWouldBe(root, realFolder).then((real) => ({ kind: 'root', ...of(row), stored: root, real })),
      );
  }
  for (const row of made)
    holders.push(
      realOfWhereItWouldBe(row.path, realFolder).then((real) => ({
        kind: 'worktree',
        ...of(row),
        stored: row.path,
        real,
      })),
    );
  return Promise.all(holders);
}

/**
 * Where a holder holds, or null when it holds nothing: a folder that now leads elsewhere has been moved, or swapped for a
 * link, and holds nothing. A folder not there is taken at its words only when `goneHolds` says so (`project folder` does,
 * as an unplugged drive is not a folder given up; the wall does not, as nothing there can be reached).
 */
export function heldAt(holder: ProjectHolder, goneHolds: boolean): string | null {
  if (holder.kind !== 'folder') return holder.real ?? holder.stored;
  if (holder.real === holder.stored) return holder.stored;
  return holder.real === null && goneHolds ? holder.stored : null;
}

/** Whether `holder` holds the real path `real`: it is there, `real` is it or inside it, and it is not kept out of it. */
export function holds(holder: ProjectHolder, real: string, home: HomeFacts | null, goneHolds = false): boolean {
  const at = heldAt(holder, goneHolds);
  if (at === null || !isInside(real, at)) return false;
  // A project at the home folder never holds Agent Comms' own folders, `claude`'s and `codex`'s, or the relay's home.
  if (home !== null && holder.kind === 'folder' && at === home.real && home.unheld.some((kept) => isInside(real, kept)))
    return false;
  return true;
}

/** Whether `holder` meets the real path `real`: holds it, is it, or sits inside it. */
export function meetsHolder(holder: ProjectHolder, real: string, goneHolds = false): boolean {
  const at = heldAt(holder, goneHolds);
  return at !== null && (isInside(real, at) || isInside(at, real));
}

/**
 * The one exception the wall makes (security review of discover projects §7, finding 2): the project folder at the home
 * folder's real path, while it holds `real` and is not it. Never when `real` holds it or is it, and never anything else.
 */
export function isHomeHolding(holder: ProjectHolder, real: string, homeReal: string | null): boolean {
  return (
    homeReal !== null &&
    holder.kind === 'folder' &&
    holder.stored === homeReal &&
    holder.real === homeReal &&
    real !== homeReal &&
    isInside(real, homeReal)
  );
}

/** The holders of `real`, nearest first: the longest path that holds it is the nearest. */
export function holdersOf(
  all: readonly ProjectHolder[],
  real: string,
  home: HomeFacts | null,
  goneHolds = false,
): readonly ProjectHolder[] {
  return all
    .filter((holder) => holds(holder, real, home, goneHolds))
    .sort((a, b) => (heldAt(b, goneHolds) ?? '').length - (heldAt(a, goneHolds) ?? '').length);
}
