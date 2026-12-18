/*
 * The nearest project wins (discover-projects design 2026-11-18 §7.4): a folder is the project's whose folder holds it
 * nearest, and a project at the home folder holds only what no other project does — its worktrees, where a checkout
 * names them or beside it as `<checkout>-wt`, included. Every folder and project is made up.
 */
import { describe, expect, it } from 'vitest';
import type { SessionView } from '../activity.ts';
import { placeOf } from '../screens/activity-places.ts';
import { projectAt } from '../screens/connections/rows.ts';
import { nearestOf, nearestProject, restInside, worktreeRootOf } from '../screens/projects/nearest.ts';
import type { ProjectV1 } from '../workflows/types.ts';

const HOME = '/example/home';

function project(projectId: string, tenant: string, folders: ProjectV1['folders']): ProjectV1 {
  return {
    projectId,
    tenant,
    name: projectId,
    repo: null,
    profile: '',
    profileBy: null,
    profileAt: null,
    hints: { senderDomains: [], slackConversations: [], people: [] },
    folders,
    createdAt: 0,
    updatedAt: 0,
  };
}

const plain = (folder: string) => ({ folder, kind: 'folder' as const, defaultBranch: null, worktreeRoot: null });
const checkout = (folder: string, worktreeRoot: string | null = null) => ({
  folder,
  kind: 'checkout' as const,
  defaultBranch: 'main',
  worktreeRoot,
});

const HOME_PROJECT = project('requests', 'acme', [plain(HOME)]);
const SITE = project('site', 'northwind', [checkout(`${HOME}/work/site`)]);
const DOCS = project('docs', 'northwind', [checkout(`${HOME}/work/site/docs`, `${HOME}/trees/docs`)]);
const ALL = [HOME_PROJECT, SITE, DOCS];

function session(path: string): SessionView {
  return {
    key: '0123456789abcdef',
    grouped: true,
    surfaces: ['mcp'],
    folder: path.replace(HOME, '~'),
    path,
    client: { name: 'claude-code', version: null },
    firstSeen: '2026-11-17T10:00:00.000Z',
    lastSeen: '2026-11-17T10:00:00.000Z',
    processes: 1,
    channels: [],
    accounts: [],
    kinds: { read: 1, write: 0, told: 0, approval: 0 },
    outcomes: { ok: 1, refused: 0, failed: 0 },
  };
}

describe('The nearest project wins', () => {
  it('what is left of a folder inside a root: none for a folder beside it, and the disk’s top holds nothing', () => {
    expect(restInside(`${HOME}/work/site`, `${HOME}/work/site`)).toBe('');
    expect(restInside(`${HOME}/work/site/apps`, `${HOME}/work/site/`)).toBe('apps');
    expect(restInside(`${HOME}/work/site-old`, `${HOME}/work/site`)).toBeNull();
    expect(restInside('~/work', '~')).toBe('work');
    expect(restInside('/etc', '/')).toBeNull();
    expect(restInside('/', '/')).toBeNull();
    expect(nearestOf(['/a', '/a/b', '/a/b/c'], (root) => restInside('/a/b/c/d', root))).toEqual({
      holder: '/a/b/c',
      rest: 'd',
    });
    expect(nearestOf(['/a/b', '/a'], (root) => restInside('/a/b', root))?.holder).toBe('/a/b');
  });

  it('a worktree root is where a checkout names it, else <checkout>-wt; a plain folder and a worktree make none', () => {
    expect(worktreeRootOf(checkout(`${HOME}/work/site`))).toBe(`${HOME}/work/site-wt`);
    expect(worktreeRootOf(checkout(`${HOME}/work/site`, `${HOME}/trees`))).toBe(`${HOME}/trees`);
    expect(worktreeRootOf(plain(HOME))).toBeNull();
    expect(
      worktreeRootOf({ folder: `${HOME}/elsewhere/fix`, kind: 'worktree', defaultBranch: null, worktreeRoot: null }),
    ).toBeNull();
  });

  it('the home project holds what no other project does: never another’s folder, inside one, or its worktrees', () => {
    const at = (folder: string) => nearestProject(folder, ALL)?.projectId;
    expect(at(HOME)).toBe('requests');
    expect(at(`${HOME}/Desktop/notes`)).toBe('requests');
    expect(at(`${HOME}/work/site`)).toBe('site');
    expect(at(`${HOME}/work/site/apps`)).toBe('site');
    expect(at(`${HOME}/work/site/docs/guides`)).toBe('docs');
    // Its worktrees: beside the checkout by default, or where it names them.
    expect(at(`${HOME}/work/site-wt/fix-1`)).toBe('site');
    expect(at(`${HOME}/trees/docs/fix-2/src`)).toBe('docs');
    // The folder holding the worktrees is none of them: the home project's.
    expect(at(`${HOME}/work/site-wt`)).toBe('requests');
    expect(at('/opt/build')).toBeUndefined();
    // Compared as shown, the home as `~`.
    expect(nearestProject('~/work/site-wt/fix-1', ALL, (folder) => folder.replace(HOME, '~'))?.projectId).toBe('site');
  });

  it('Tools for agents names a connection’s folder by a project only where it is that project’s own folder', () => {
    // A connection's label keeps the exact match: nearest-wins would call one for ~/scratch "requests" (the home's).
    expect(projectAt(`${HOME}/work/site`, ALL)?.name).toBe('site');
    expect(projectAt(HOME, ALL)?.name).toBe('requests');
    expect(projectAt(`${HOME}/work/site/apps`, ALL)).toBeUndefined();
    expect(projectAt(`${HOME}/scratch`, ALL)).toBeUndefined();
  });

  it('Activity puts a session under the home project only where no other project holds it, worktrees included', () => {
    expect(placeOf(session(`${HOME}/Desktop/notes`), ALL, HOME)).toMatchObject({ kind: 'project', name: 'requests' });
    expect(placeOf(session(`${HOME}/work/site-wt/fix-1/src`), ALL, HOME)).toMatchObject({
      kind: 'project',
      name: 'site',
      where: 'Worktree fix-1 › src',
    });
    expect(placeOf(session(`${HOME}/work/site/docs`), ALL, HOME)).toMatchObject({ kind: 'project', name: 'docs' });
    // Shown alone, the home as `~`, the home project still holds it.
    expect(placeOf({ ...session(`${HOME}/Desktop/notes`), path: null }, ALL, HOME)).toMatchObject({
      kind: 'project',
      name: 'requests',
    });
  });
});
