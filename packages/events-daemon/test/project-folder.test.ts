import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import { realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { CommsError, type Config } from '@agentcomms/core';
import { createGitRunner } from '../src/runtime/git.ts';
import { Projects, projectControl } from '../src/runtime/projects.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { rule as harnessRule } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { standInHome, standInSecrets } from './support/stand-ins.ts';

/*
 * The person's read of a folder (design 2026-11-06-workspaces WS33), row by row: temporary git repositories made with the real
 * `git` binary under a stand-in home, and `Projects` over a real event database. `acme` and `northwind` are made-up
 * organisations, and nothing here reads the person's folders.
 */

const PERSON = 'person-setup:terminal';

interface Box {
  readonly root: string;
  readonly home: string;
  readonly work: string;
  readonly env: NodeJS.ProcessEnv;
}

async function box(): Promise<Box> {
  const root = await realpath(await shortTempDir('aev-folder-'));
  const { homeDirectory } = await standInHome(root);
  const work = join(homeDirectory, 'work');
  mkdirSync(work, { recursive: true });
  return {
    root,
    home: homeDirectory,
    work,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: homeDirectory, GIT_CONFIG_NOSYSTEM: '1' },
  };
}

function git(where: Box, cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'init.defaultBranch=main',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd, env: where.env, stdio: ['ignore', 'pipe', 'pipe'] },
  ).toString();
}

function repo(where: Box, path: string, origin: string | null): string {
  mkdirSync(path, { recursive: true });
  git(where, path, 'init', '-q', '-b', 'main');
  git(where, path, 'commit', '-q', '--allow-empty', '-m', 'init');
  if (origin !== null) git(where, path, 'remote', 'add', 'origin', origin);
  return path;
}

const folderProject = (projectId: string, folder: string) => ({
  projectId,
  name: projectId,
  repo: null,
  profile: 'A made-up folder project.',
  hints: { senderDomains: [], slackConversations: [], people: [] },
  folders: [{ folder, kind: 'folder', defaultBranch: null, worktreeRoot: null }],
});

async function withProjects(
  work: (input: { projects: Projects; where: Box; store: EventDatabase; denied: string }) => Promise<void>,
  relayRoots?: () => Promise<boolean>,
): Promise<void> {
  const where = await box();
  const store = await openEventDatabase({ stateDir: join(where.root, 'state') });
  const denied = join(where.work, 'agentcomms-state');
  try {
    await standInSecrets(store.database);
    const projects = new Projects({
      store,
      git: createGitRunner({ env: where.env }),
      roots: async () => [where.work],
      deniedFolders: () => [join(where.root, 'state'), denied],
      homeDirectory: () => where.home,
      now: () => 1_793_000_000_000,
      ...(relayRoots === undefined ? {} : { relayRoots }),
    });
    await work({ projects, where, store, denied });
  } finally {
    store.close();
    await rm(where.root, { recursive: true, force: true });
  }
}

test('in a project of this workspace', { skip: WINDOWS_SKIP }, async () => {
  await withProjects(async ({ projects, where }) => {
    const folder = join(where.work, 'acme-files');
    mkdirSync(join(folder, 'inner'), { recursive: true });
    await projects.add(folderProject('acme-files', folder), 'acme');
    assert.deepEqual(await projects.folder(folder, 'acme'), { state: 'in-project', projectId: 'acme-files' });
    assert.deepEqual(await projects.folder(join(folder, 'inner'), 'acme'), {
      state: 'in-project',
      projectId: 'acme-files',
    });
  });
});

test('in or inside a project of another: no create, and the project and workspace named to the person', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withProjects(async ({ projects, where }) => {
    const folder = join(where.work, 'acme-files');
    mkdirSync(join(folder, 'inner'), { recursive: true });
    await projects.add(folderProject('acme-files', folder), 'acme');
    const other = { state: 'other-workspace', project: 'acme-files', tenant: 'acme' };
    assert.deepEqual(await projects.folder(folder, 'northwind'), other);
    assert.deepEqual(await projects.folder(join(folder, 'inner'), 'northwind'), other);
  });
});

test('a folder is read by its real path, so a symlink into another workspace is in it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withProjects(async ({ projects, where }) => {
    const folder = join(where.work, 'acme-files');
    mkdirSync(folder, { recursive: true });
    await projects.add(folderProject('acme-files', folder), 'acme');
    const link = join(where.work, 'looks-like-northwind');
    symlinkSync(folder, link);
    assert.deepEqual(await projects.folder(link, 'northwind'), {
      state: 'other-workspace',
      project: 'acme-files',
      tenant: 'acme',
    });
  });
});

test('a GitHub checkout or worktree, in no project', { skip: WINDOWS_SKIP }, async () => {
  await withProjects(async ({ projects, where }) => {
    const site = repo(where, join(where.work, 'acme-site'), 'https://github.com/example/acme-site.git');
    assert.deepEqual(await projects.folder(site, 'acme'), {
      state: 'checkout',
      repo: 'github.com/example/acme-site',
    });
    const tree = join(where.work, 'acme-site-tree');
    git(where, site, 'worktree', 'add', '-q', '-b', 'acme-1', tree);
    assert.deepEqual(await projects.folder(tree, 'acme'), {
      state: 'checkout',
      repo: 'github.com/example/acme-site',
    });
  });
});

test('inside such a checkout', { skip: WINDOWS_SKIP }, async () => {
  await withProjects(async ({ projects, where }) => {
    const site = repo(where, join(where.work, 'acme-site'), 'https://github.com/example/acme-site.git');
    const inner = join(site, 'docs', 'pages');
    mkdirSync(inner, { recursive: true });
    assert.deepEqual(await projects.folder(inner, 'acme'), {
      state: 'inside-checkout',
      checkout: site,
      repo: 'github.com/example/acme-site',
    });
  });
});

test('no git, an origin not on GitHub, or a config naming a program: plain', { skip: WINDOWS_SKIP }, async () => {
  await withProjects(async ({ projects, where }) => {
    const bare = join(where.work, 'just-files');
    mkdirSync(bare);
    assert.deepEqual(await projects.folder(bare, 'acme'), { state: 'plain' });
    const elsewhere = repo(where, join(where.work, 'elsewhere'), 'https://gitlab.example/example/elsewhere.git');
    assert.deepEqual(await projects.folder(elsewhere, 'acme'), { state: 'plain' });
    const noOrigin = repo(where, join(where.work, 'no-origin'), null);
    assert.deepEqual(await projects.folder(noOrigin, 'acme'), { state: 'plain' });
    const hostile = repo(where, join(where.work, 'hostile'), 'https://github.com/example/hostile.git');
    git(where, hostile, 'config', 'filter.acme.clean', '/example/bin/program');
    assert.deepEqual(await projects.folder(hostile, 'acme'), { state: 'plain' });
    const inner = join(hostile, 'inner');
    mkdirSync(inner);
    assert.deepEqual(await projects.folder(inner, 'acme'), { state: 'plain' }, 'and the same from inside it');
  });
});

test('outside the folders a session may work in', { skip: WINDOWS_SKIP }, async () => {
  await withProjects(async ({ projects, where }) => {
    const outside = join(where.home, 'elsewhere');
    mkdirSync(outside);
    assert.deepEqual(await projects.folder(outside, 'acme'), { state: 'outside-roots', relayRoots: false });
  });
  await withProjects(
    async ({ projects, where }) => {
      const outside = join(where.home, 'elsewhere');
      mkdirSync(outside);
      assert.deepEqual(await projects.folder(outside, 'acme'), { state: 'outside-roots', relayRoots: true });
    },
    async () => true,
  );
});

test('above the home, /, a system folder, Agent Comms, and a folder holding another’s: not allowed', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withProjects(async ({ projects, where, denied }) => {
    const notAllowed = (why: string) => ({ state: 'not-allowed', why });
    assert.deepEqual(await projects.folder('/', 'acme'), notAllowed('root'));
    assert.deepEqual(await projects.folder(dirname(where.home), 'acme'), notAllowed('home'));
    // The home folder itself is a project for grouping (discover projects design §7.4): a plain folder, roots unasked.
    assert.deepEqual(await projects.folder(where.home, 'acme'), { state: 'plain' });
    assert.deepEqual(await projects.folder('/etc', 'acme'), notAllowed('system'));
    mkdirSync(denied);
    assert.deepEqual(await projects.folder(denied, 'acme'), notAllowed('agent-comms'));
    assert.deepEqual(await projects.folder('relative/folder', 'acme'), notAllowed('not-whole'));
    assert.deepEqual(await projects.folder(join(where.work, 'not-there'), 'acme'), notAllowed('not-whole'));
    const held = join(where.work, 'clients', 'acme-files');
    mkdirSync(held, { recursive: true });
    await projects.add(folderProject('acme-files', held), 'acme');
    assert.deepEqual(
      await projects.folder(join(where.work, 'clients'), 'northwind'),
      notAllowed('holds-other-workspace'),
    );
  });
});

test('what uses a project: the active workflows that name it or a folder of it', { skip: WINDOWS_SKIP }, async () => {
  await withProjects(async ({ projects, where, store }) => {
    const folder = join(where.work, 'acme-files');
    mkdirSync(folder, { recursive: true });
    await projects.add(folderProject('acme-files', folder), 'acme');
    assert.deepEqual(await projects.uses('acme-files'), { projectId: 'acme-files', tenant: 'acme', workflows: [] });
    const document = {
      ...harnessRule(1, []),
      ruleId: 'acme-uses',
      flow: {
        flowVersion: 1,
        start: 's',
        steps: { s: { kind: 'start-session', in: { folder }, provider: 'claude', mode: 'plan', next: {} } },
        limits: {
          runsPerHour: 10,
          concurrentRuns: 2,
          sessionsPerHour: 2,
          worktreesPerDay: 5,
          linearWritesPerHour: 30,
          eventsPerHour: 120,
          runMs: 259_200_000,
        },
      },
    };
    store.database
      .prepare(
        `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
         VALUES ('acme-uses@1', 'acme-uses', 1, ?, 'd', 'active', 'a', 'c', 1)`,
      )
      .run(JSON.stringify(document));
    store.database
      .prepare(
        "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'acme-uses', 1, 'c', 1)",
      )
      .run();
    assert.deepEqual((await projects.uses('acme-files')).workflows, [{ ruleId: 'acme-uses', version: 1 }]);
  });
});

test('both reads refuse a caller and an origin that is not the person’s', { skip: WINDOWS_SKIP }, async () => {
  await withProjects(async ({ where, store }) => {
    const deps = {
      store,
      git: createGitRunner({ env: where.env }),
      config: { load: async () => ({ version: 2, inboxes: {}, accounts: {} }) as unknown as Config },
      sessions: {
        sessionRoots: async () => [where.work],
        deniedFolders: () => [],
        homeFolder: () => where.home,
        relay: () => null,
      },
      now: () => 1,
    } as unknown as Parameters<typeof projectControl>[0];
    const refused = (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_REQUIRED';
    for (const [operation, args] of [
      ['project-folder', { path: where.work }],
      ['project-uses', { projectId: 'acme-files' }],
    ] as const) {
      await assert.rejects(projectControl(deps, { operation, args, origin: 'events-cli' }), refused, operation);
      await assert.rejects(
        projectControl(deps, { operation, args: { ...args, caller: { windowId: 'w' } }, origin: PERSON }),
        refused,
        `${operation}, from a window`,
      );
    }
    const folder = join(where.work, 'acme-files');
    mkdirSync(folder);
    assert.deepEqual(
      await projectControl(deps, { operation: 'project-folder', args: { path: folder }, origin: PERSON }),
      { state: 'plain' },
      'with only the personal workspace, it is the one asked about',
    );
  });
});
