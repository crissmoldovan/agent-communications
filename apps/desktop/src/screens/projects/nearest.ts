/**
 * The nearest project wins (discover-projects design 2026-11-18 §7.4): a folder is the project's whose folder holds it
 * nearest — its own folder before any folder it is inside, else the deepest of those that hold it. A project at the home
 * folder holds every folder under the home that no other project holds. Every place the app matches a folder to a project
 * asks here, as the event service does for `project folder`, the wall, routing and Active work.
 *
 * Folders are compared by their words, both whole or both shown (home as `~`): the event service compares real paths.
 */
import type { ProjectV1 } from '../../workflows/types.ts';

/**
 * What is left of `folder` inside `root`: '' for the root itself, the rest for a folder inside it, null for one it does
 * not hold. A trailing separator on the root is no part of it; the disk's top (`/`) holds nothing, as no project is it.
 */
export function restInside(folder: string, root: string): string | null {
  const base = root.length > 1 ? root.replace(/\/+$/u, '') : root;
  if (base === '' || base === '/') return null;
  if (folder === base) return '';
  return folder.startsWith(`${base}/`) ? folder.slice(base.length + 1) : null;
}

/**
 * Of `holders`, the one that holds a folder nearest, with what is left of the folder inside it: `restOf` says what is
 * left inside each (null where it holds none). Its own folder first; else the least left, which is the deepest root. On a
 * tie, the first given.
 */
export function nearestOf<T>(
  holders: Iterable<T>,
  restOf: (holder: T) => string | null,
): { holder: T; rest: string } | null {
  let best: { holder: T; rest: string; score: number } | null = null;
  for (const holder of holders) {
    const rest = restOf(holder);
    if (rest === null) continue;
    const score = rest === '' ? Number.POSITIVE_INFINITY : -rest.length;
    if (best === null || score > best.score) best = { holder, rest, score };
  }
  return best === null ? null : { holder: best.holder, rest: best.rest };
}

/**
 * Where a project folder's worktrees go, as the event service says (`worktreeRootOf`, `events-daemon/src/runtime/
 * projects.ts`): the root it names, else `<checkout>-wt` beside a checkout; a worktree or a plain folder makes none.
 */
export function worktreeRootOf(folder: ProjectV1['folders'][number]): string | null {
  if (folder.worktreeRoot !== null && folder.worktreeRoot !== '') return folder.worktreeRoot;
  return folder.kind === 'checkout' ? `${folder.folder}-wt` : null;
}

/**
 * The project `folder` is one of: the one whose folder holds it nearest (`nearestOf`), across every project given — its
 * folders, and the folder each checkout's worktrees go in (which itself is none of them), so a worktree beside another
 * workspace's checkout is never a home project's. `form` writes each project folder as `folder` is written
 * (`shownFolder` for one shown with the home as `~`); as it is, else.
 */
export function nearestProject(
  folder: string,
  projects: readonly ProjectV1[],
  form: (folder: string) => string = (each) => each,
): ProjectV1 | undefined {
  const roots = projects.flatMap((project) =>
    project.folders.flatMap((own) => {
      const worktrees = worktreeRootOf(own);
      return [
        { project, root: form(own.folder), worktrees: false },
        ...(worktrees === null ? [] : [{ project, root: form(worktrees), worktrees: true }]),
      ];
    }),
  );
  return nearestOf(roots, ({ root, worktrees }) => {
    const rest = restInside(folder, root);
    return worktrees && rest === '' ? null : rest;
  })?.holder.project;
}
