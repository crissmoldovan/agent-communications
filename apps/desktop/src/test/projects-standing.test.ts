// @vitest-environment node
/**
 * How a project stands, and the one problem its page shows first (screens rework design 2026-11-16, board
 * `projects.html`): what is wrong with its folders first, in the event service's order, then a project not placed in a
 * workspace, then its folders outside the ones a session may work in; nothing said until those are read; and what a
 * session working in it is called on Working now.
 */
import { describe, expect, it } from 'vitest';
import { standingOf, workingName } from '../screens/projects/standing.ts';
import type { ProjectV1 } from '../workflows/types.ts';

const project = (more: Partial<ProjectV1> = {}): ProjectV1 => ({
  projectId: 'site',
  tenant: 'acme',
  name: 'site',
  repo: 'github.com/example/site',
  profile: '',
  profileBy: null,
  profileAt: null,
  hints: { senderDomains: [], slackConversations: [], people: [] },
  folders: [{ folder: '/example/home/work/site', kind: 'checkout', defaultBranch: 'main', worktreeRoot: null }],
  createdAt: 0,
  updatedAt: 0,
  ...more,
});

const ROOTS = { roots: ['/example/home/work'], relay: false };

describe('a project’s standing', () => {
  it('is Ready inside the folders a session may work in, and unknown while they are read', () => {
    expect(standingOf(project(), ROOTS, false)).toEqual({ tone: 'ok', state: 'ready', problem: null, problems: 0 });
    expect(standingOf(project(), null, true)).toBeNull();
    // From before workspaces, nothing is said.
    const { tenant: _placed, ...before } = project();
    expect(standingOf(before, ROOTS, false)).toBeNull();
  });

  it('is Not allowed outside them, saying whose list decides; a worktree never counts', () => {
    const outside = project({
      folders: [
        { folder: '/example/home/old/site', kind: 'checkout', defaultBranch: 'main', worktreeRoot: null },
        { folder: '/elsewhere/site-wt/fix', kind: 'worktree', defaultBranch: null, worktreeRoot: null },
      ],
    });
    expect(standingOf(outside, { roots: ['/example/home/work'], relay: true }, false)).toEqual({
      tone: 'warn',
      state: 'not-allowed',
      problem: { kind: 'outside', folders: ['/example/home/old/site'], relay: true },
      problems: 1,
    });
  });

  it('needs you for its folders first, in order, then for not being placed; one shows first, all are counted', () => {
    const odd = project({
      unplaced: true,
      folderProblems: [
        { folder: '/example/home/work/site', state: 'moved', leadsTo: '/example/home/archive/site' },
        { folder: '/example/home/work/gone', state: 'gone', leadsTo: null },
      ],
    });
    // Even before the folders a session may work in are read: a folder that moved is known from the list.
    expect(standingOf(odd, null, true)).toEqual({
      tone: 'warn',
      state: 'needs-you',
      problem: { kind: 'moved', folder: '/example/home/work/site', leadsTo: '/example/home/archive/site' },
      problems: 3,
    });
    expect(standingOf(project({ unplaced: true }), ROOTS, false)?.problem).toEqual({ kind: 'not-placed' });
  });
});

describe('what a session working in a project is called', () => {
  const own = [
    { folder: '~/work/site', kind: 'checkout' },
    { folder: '~/work/site-wt/ac-123', kind: 'worktree' },
  ];
  it('is main checkout in the checkout, a worktree’s last part in it or a folder inside, and none elsewhere', () => {
    expect(workingName('~/work/site', own)).toBe('main checkout');
    expect(workingName('~/work/site-wt/ac-123', own)).toBe('ac-123');
    expect(workingName('~/work/site/.claude/worktrees/fix-1', own)).toBe('fix-1');
    expect(workingName('~/work/other', own)).toBeNull();
    expect(workingName('~/work/notes', [{ folder: '~/work/notes', kind: 'folder' }])).toBe('notes');
  });
});
