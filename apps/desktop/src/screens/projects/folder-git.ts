/**
 * What a folder the person chose is, as git has it (the owner, 2026-11-14: "we should pick a folder… If it's a folder, we
 * should read it as a repository as well and just read information from there"): a checkout of which GitHub repository,
 * on which branch, or one of its worktrees; or a plain folder. Read with `project scan` rooted at the folder itself,
 * which stops at once at a checkout (it never walks inside one) and says, through git alone, its repository, whether it
 * is the checkout or a worktree, its branch, and whether its own config names a program git would run.
 *
 * Nothing here decides whether the folder may be a project: that is `project folder`'s, and the event service's at add.
 */
import { useEffect, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { errorMessage } from '../../ipc.ts';
import { type ProjectScanResultV1, readScan } from '../../workflows/types.ts';

/** The git facts of one folder: none asked, being read, or what the scan said of it. */
export type FolderGit =
  | { readonly state: 'none' }
  | { readonly state: 'loading' }
  | { readonly state: 'error'; readonly message: string }
  | {
      readonly state: 'ready';
      /** `github.com/<owner>/<name>`, or null where the folder is no checkout of a GitHub repository. */
      readonly repo: string | null;
      readonly kind: 'checkout' | 'worktree' | null;
      /** The branch a checkout is on, which its worktrees start from; null for a worktree, or unknown. */
      readonly branch: string | null;
      /** Its repository's own config names a program git would run: the key and its scope, never its value. */
      readonly unsafe: { readonly key: string; readonly scope: string } | null;
    };

export const FOLDER_GIT_COPY = {
  unreadable: 'What this folder is couldn’t be read.',
} as const;

/** What the scan, rooted at `folder`, says of that folder itself. */
export function gitOfFolder(scan: ProjectScanResultV1, folder: string): Extract<FolderGit, { state: 'ready' }> {
  for (const entry of scan.repos) {
    const found = entry.folders.find((each) => each.folder === folder);
    if (found !== undefined)
      return {
        state: 'ready',
        repo: entry.repo,
        kind: found.kind,
        branch: found.kind === 'checkout' ? found.defaultBranch : null,
        unsafe: null,
      };
  }
  const skipped = scan.skipped.find((each) => each.folder === folder && each.reason === 'unsafe-config');
  const unsafe = skipped !== undefined && skipped.reason === 'unsafe-config' ? skipped : null;
  // A checkout found by another spelling of its path (a link on the way to it): its one repository. Never one inside
  // the folder, which the folder only holds.
  const only = scan.repos.length === 1 ? scan.repos[0] : undefined;
  const sole = only !== undefined && only.folders.length === 1 ? only.folders[0] : undefined;
  if (unsafe === null && only !== undefined && sole !== undefined && !sole.folder.startsWith(`${folder}/`))
    return {
      state: 'ready',
      repo: only.repo,
      kind: sole.kind,
      branch: sole.kind === 'checkout' ? sole.defaultBranch : null,
      unsafe: null,
    };
  return {
    state: 'ready',
    repo: null,
    kind: null,
    branch: null,
    unsafe: unsafe === null ? null : { key: unsafe.key, scope: unsafe.scope },
  };
}

/** The git facts of `folder` (a whole path), read once for each folder; none for null. */
export function useFolderGit(folder: string | null): FolderGit {
  const bridge = useBridge();
  // What was read, and for which folder: a read of the folder chosen before is never said of this one.
  const [held, setHeld] = useState<{ folder: string | null; read: FolderGit }>({
    folder: null,
    read: { state: 'none' },
  });
  useEffect(() => {
    const setRead = (read: FolderGit) => setHeld({ folder, read });
    if (folder === null) {
      setRead({ state: 'none' });
      return;
    }
    let live = true;
    setRead({ state: 'loading' });
    bridge
      .cli({ kind: 'eventsProjectScan', roots: [folder] })
      .then((result) => {
        if (!live) return;
        if (result.status !== 'ok') {
          setRead({
            state: 'error',
            message: result.status === 'failed' ? result.message : FOLDER_GIT_COPY.unreadable,
          });
          return;
        }
        try {
          setRead(gitOfFolder(readScan(result.data), folder));
        } catch {
          setRead({ state: 'error', message: FOLDER_GIT_COPY.unreadable });
        }
      })
      .catch((error: unknown) => {
        if (live) setRead({ state: 'error', message: errorMessage(error) });
      });
    return () => {
      live = false;
    };
  }, [bridge, folder]);
  if (folder === null) return { state: 'none' };
  return held.folder === folder ? held.read : { state: 'loading' };
}

/** A repository as the person reads it: `owner/name`, without the host. */
export function shortRepo(repo: string): string {
  return repo.replace(/^github\.com\//u, '');
}
