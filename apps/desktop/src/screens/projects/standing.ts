/**
 * How a project stands, and the one problem its page shows first with its fix (screens rework design 2026-11-16, board
 * `projects.html`: Ready, Moved, Not allowed). From what the event service says of its folders (`folderProblems`,
 * `unplaced`) and the folders a session may work in, as Settings reads them. Nothing here draws.
 */
import { folderIsInside } from '../../integrations.ts';
import { folderWords, HOME_FOLDER } from '../../lanes.ts';
import type { ProjectV1 } from '../../workflows/types.ts';

/** The folders a session may work in: whose list it is (Claude Stream's, or the person's own), or null while unread. */
export type Roots = { readonly roots: readonly string[]; readonly relay: boolean } | null;

/** The problem a project's page shows first, with what it is about. */
export type ProjectProblem =
  | { readonly kind: 'moved'; readonly folder: string; readonly leadsTo: string }
  | { readonly kind: 'gone'; readonly folder: string }
  | { readonly kind: 'two-workspaces'; readonly folder: string }
  | { readonly kind: 'not-placed' }
  /** Its own folders that are not among the folders a session may work in, and whether Claude Stream decides that. */
  | { readonly kind: 'outside'; readonly folders: readonly string[]; readonly relay: boolean };

export interface Standing {
  readonly tone: 'ok' | 'warn';
  readonly state: 'ready' | 'needs-you' | 'not-allowed';
  /** The first problem, shown with its fix; null for a ready project. */
  readonly problem: ProjectProblem | null;
  /** How many problems it has in all. */
  readonly problems: number;
}

/**
 * How a project stands: what is wrong with its folders first, in the event service's order, then a project not placed
 * in a workspace, then its own folders outside the folders a session may work in. Null while that last can't be said
 * yet (`rootsOut`, and nothing else is wrong), and for a project from before workspaces, which says nothing.
 */
export function standingOf(project: ProjectV1, roots: Roots, rootsOut: boolean): Standing | null {
  if (project.tenant === undefined) return null;
  const problems: ProjectProblem[] = (project.folderProblems ?? []).map((problem) =>
    problem.state === 'moved'
      ? { kind: 'moved', folder: problem.folder, leadsTo: problem.leadsTo ?? problem.folder }
      : problem.state === 'gone'
        ? { kind: 'gone', folder: problem.folder }
        : { kind: 'two-workspaces', folder: problem.folder },
  );
  if (project.unplaced === true) problems.push({ kind: 'not-placed' });
  const [first] = problems;
  if (first !== undefined) return { tone: 'warn', state: 'needs-you', problem: first, problems: problems.length };
  if (rootsOut) return null;
  const own = project.folders.filter((folder) => folder.kind !== 'worktree').map((folder) => folder.folder);
  const outside =
    roots === null ? [] : own.filter((folder) => !roots.roots.some((root) => folderIsInside(folder, root)));
  if (roots !== null && outside.length > 0)
    return {
      tone: 'warn',
      state: 'not-allowed',
      problem: { kind: 'outside', folders: outside, relay: roots.relay },
      problems: 1,
    };
  return { tone: 'ok', state: 'ready', problem: null, problems: 0 };
}

/** A folder's last part: what a row is called where there is no better name. The home itself (`~`) is `Home`. */
export function lastPart(folder: string): string {
  if (folderWords(folder) === HOME_FOLDER) return HOME_FOLDER;
  return folder.split('/').filter(Boolean).at(-1) ?? folder;
}

/**
 * What a session working in one of a project's folders is called on its Working now row (board: "ac-acme-123", "main
 * checkout"): the checkout itself is its main checkout; any other of its folders, or a folder inside one (a worktree a
 * run made), its last part. Null for a folder that is none of its. `folder` and the project's folders are compared as
 * shown (home as `~`).
 */
export function workingName(folder: string, ownFolders: readonly { folder: string; kind: string }[]): string | null {
  for (const own of ownFolders) {
    if (folder === own.folder) return own.kind === 'checkout' ? 'main checkout' : lastPart(folder);
  }
  return ownFolders.some((own) => folderIsInside(folder, own.folder)) ? lastPart(folder) : null;
}
