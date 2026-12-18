/*
 * Where a session worked, as Activity groups it (board `activity-1117.html`, 2026-11-17): a project when its folder is the
 * project's or inside it — resolved, the nearest of several, a worktree where the project keeps them — else its folder,
 * from Home and never `~`. Every folder is made up.
 */
import { describe, expect, it } from 'vitest';
import type { SessionView } from '../activity.ts';
import { folderPathWords } from '../lanes.ts';
import { byTool, placeOf, resolvedFolder } from '../screens/activity-places.ts';
import type { ProjectV1 } from '../workflows/types.ts';

const HOME = '/example/home';

function session(path: string | null, shown?: string | null, more: Partial<SessionView> = {}): SessionView {
  return {
    key: '0123456789abcdef',
    grouped: true,
    surfaces: ['mcp'],
    folder: shown === undefined ? (path === null ? null : path.replace(HOME, '~')) : shown,
    path,
    client: { name: 'claude-code', version: null },
    firstSeen: '2026-11-17T10:00:00.000Z',
    lastSeen: '2026-11-17T10:00:00.000Z',
    processes: 1,
    channels: [],
    accounts: [],
    kinds: { read: 1, write: 0, told: 0, approval: 0 },
    outcomes: { ok: 1, refused: 0, failed: 0 },
    ...more,
  };
}

function project(projectId: string, folders: ProjectV1['folders']): ProjectV1 {
  return {
    projectId,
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

const checkout = (folder: string, worktreeRoot: string | null = null) => ({
  folder,
  kind: 'checkout' as const,
  defaultBranch: 'main',
  worktreeRoot,
});

const SITE = project('site', [checkout(`${HOME}/work/site`, `${HOME}/work/site-wt`)]);
const DOCS = project('docs', [checkout(`${HOME}/work/site/docs`)]);

describe('Where a session worked', () => {
  it('resolves a folder: one separator, no trailing one, . and .. gone', () => {
    expect(resolvedFolder('/a//b/./c/')).toBe('/a/b/c');
    expect(resolvedFolder('/a/b/../c')).toBe('/a/c');
    expect(resolvedFolder('~/')).toBe('~');
    expect(resolvedFolder('C:\\Users\\example\\code\\')).toBe('C:/Users/example/code');
    expect(resolvedFolder('/')).toBe('/');
  });

  it('says a folder from Home, never ~; one outside the home as it is', () => {
    expect(folderPathWords('~')).toBe('Home');
    expect(folderPathWords('~/code/inventory')).toBe('Home › code › inventory');
    expect(folderPathWords('~\\code\\inventory')).toBe('Home › code › inventory');
    expect(folderPathWords('/opt/build')).toBe('/opt/build');
  });

  it('a folder of a project, or inside one, is the project’s, the nearest where two hold it, relative to it', () => {
    expect(placeOf(session(`${HOME}/work/site`), [SITE, DOCS], HOME)).toMatchObject({
      kind: 'project',
      name: 'site',
      where: null,
    });
    expect(placeOf(session(`${HOME}/work/site/apps/desktop/./src-tauri/`), [SITE, DOCS], HOME)).toMatchObject({
      kind: 'project',
      name: 'site',
      where: 'apps/desktop/src-tauri',
    });
    expect(placeOf(session(`${HOME}/work/site/docs/guides`), [SITE, DOCS], HOME)).toMatchObject({
      kind: 'project',
      name: 'docs',
      where: 'guides',
    });
    // A folder beside it whose name only starts the same is not inside it.
    expect(placeOf(session(`${HOME}/work/site-old`), [SITE], HOME).kind).toBe('folder');
  });

  it('a worktree is the project’s, where the project names its worktrees’ folder or the worktree itself', () => {
    expect(placeOf(session(`${HOME}/work/site-wt/ac-1/apps`), [SITE], HOME)).toMatchObject({
      kind: 'project',
      where: 'Worktree ac-1 › apps',
    });
    const withWorktree = project('site', [
      checkout(`${HOME}/work/site`),
      { folder: `${HOME}/elsewhere/fix-2`, kind: 'worktree', defaultBranch: null, worktreeRoot: null },
    ]);
    expect(placeOf(session(`${HOME}/elsewhere/fix-2`), [withWorktree], HOME)).toMatchObject({
      kind: 'project',
      where: 'Worktree fix-2',
    });
    // The folder holding the worktrees is none of them.
    expect(placeOf(session(`${HOME}/work/site-wt`), [SITE], HOME).kind).toBe('folder');
  });

  it('compares as shown where only that is known, and whole where only that is', () => {
    expect(placeOf(session(null, '~/work/site/apps'), [SITE], HOME)).toMatchObject({ kind: 'project', where: 'apps' });
    expect(placeOf(session(`${HOME}/work/site/apps`, null), [SITE], null)).toMatchObject({
      kind: 'project',
      where: 'apps',
    });
  });

  it('else its folder, from Home; the home itself Home; the event service’s and an unknown folder apart', () => {
    expect(placeOf(session(`${HOME}/code/inventory`), [SITE], HOME)).toEqual({
      kind: 'folder',
      key: 'folder:~/code/inventory',
      name: 'inventory',
      folder: '~/code/inventory',
      where: 'Home › code › inventory',
    });
    expect(placeOf(session(HOME, '~'), [SITE], HOME)).toMatchObject({ kind: 'home', name: 'Home', where: 'Home' });
    expect(placeOf(session(null, null, { surfaces: ['daemon'], client: null }), [SITE], HOME).kind).toBe('service');
    expect(placeOf(session(null, null), [SITE], HOME).kind).toBe('unknown');
  });

  it('By tool leads with Claude Code, Codex and Claude Stream, any other app after, the event service last', () => {
    const at = (hour: number) => `2026-11-17T${String(hour).padStart(2, '0')}:00:00.000Z`;
    const groups = byTool([
      session('/x', null, { client: null, surfaces: ['daemon'], folder: null, path: null, lastSeen: at(12) }),
      session('/x', null, { client: { name: 'cursor', version: null }, lastSeen: at(11) }),
      session('/x', null, { client: { name: 'claude-stream', version: null }, lastSeen: at(10) }),
      session('/x', null, { client: { name: 'codex', version: null }, lastSeen: at(9) }),
      session('/x', null, { client: null, surfaces: ['cli'], lastSeen: at(8) }),
      session('/x', null, { lastSeen: at(7) }),
    ]);
    expect(groups.map((group) => group.head)).toEqual([
      'Claude Code',
      'Codex',
      'Claude Stream',
      'Cursor',
      'A command',
      'Event service',
    ]);
  });
});
