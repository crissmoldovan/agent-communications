import { existsSync } from 'node:fs';
import type { GitRunner } from './git.ts';
import { walkDigests, walkWorktree } from './native-session-walk.ts';
import type { NativeSessionStore } from './native-sessions.ts';
import { gated } from './workflow/steps/worktree.ts';

/*
 * When a started session's record ends (design 2026-11-21 §5.1): a session with no turn running or waiting and nothing
 * for `NATIVE_SESSION_IDLE_MS` ends, and its own detached worktree is removed — through the worktree step's gate, with
 * `git worktree remove` and never `--force` — only when it was never handed over and is unchanged: `git status` clean
 * and its walk the one recorded. Otherwise it is kept, and the record's reason says why. A branch worktree is the Make a
 * worktree step's, whose own cleanup decides.
 */

/** How long a started session may be idle before its record ends: a week, so a later message of its thread finds it. */
export const NATIVE_SESSION_IDLE_MS: number = 7 * 86_400_000;

export interface EndedSession {
  readonly id: string;
  readonly worktree: 'removed' | 'kept';
  readonly why: string | null;
}

export async function endIdleSessions(deps: {
  readonly sessions: NativeSessionStore;
  readonly git: GitRunner;
  readonly now: () => number;
  readonly idleMs?: number | undefined;
}): Promise<readonly EndedSession[]> {
  const out: EndedSession[] = [];
  for (const record of deps.sessions.endIdle(deps.now(), deps.idleMs ?? NATIVE_SESSION_IDLE_MS)) {
    const keep = (why: string) => {
      deps.sessions.worktreeSettled(record.id, `WORKTREE_KEPT_${why}`, deps.now());
      out.push({ id: record.id, worktree: 'kept', why });
    };
    try {
      if (record.worktreeKind !== 'detached') {
        keep('BRANCH');
        continue;
      }
      if (record.handedOverAt !== null) {
        keep('HANDED_OVER');
        continue;
      }
      if (!existsSync(record.worktree)) {
        keep('GONE');
        continue;
      }
      const before = await gated(deps.git, record.checkout, record.worktree);
      if (before !== null) {
        keep(before.code);
        continue;
      }
      const status = await deps.git.run(['status', '--porcelain', '--untracked-files=all'], record.worktree);
      if (status.code !== 0 || status.stdout.trim() !== '') {
        keep('DIRTY');
        continue;
      }
      const walked = await walkWorktree(record.worktree);
      if (walked.kind !== 'walked' || walkDigests(walked.snapshot).all !== record.walkAll) {
        keep('CHANGED');
        continue;
      }
      const removed = await deps.git.run(['worktree', 'remove', record.worktree], record.checkout);
      if (removed.code !== 0) {
        keep('REMOVE_FAILED');
        continue;
      }
      deps.sessions.worktreeSettled(record.id, 'WORKTREE_REMOVED', deps.now());
      out.push({ id: record.id, worktree: 'removed', why: null });
    } catch {
      keep('REMOVE_FAILED');
    }
  }
  return out;
}
