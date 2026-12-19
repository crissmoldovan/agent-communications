import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CommsError, type Config } from '@agentcomms/core';
import type { CanonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { createGitRunner } from '../src/runtime/git.ts';
import { Projects } from '../src/runtime/projects.ts';
import { assertWall, bindWallHome, isWallStopped, wallContext, wallProblems } from '../src/runtime/wall.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { applyMigrations } from '../src/store/migrations.ts';
import { rule as harnessRule } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { standInHome, standInSecrets } from './support/stand-ins.ts';

/*
 * The home folder as a project (discover projects design 2026-11-18 §7.4, its security review's findings 1 and 2, and the
 * owner's answer of 2026-11-19: grouping only). Every home is a made-up one in a temporary folder, `acme` and `northwind`
 * are made-up organisations, and nothing here reads the person's folders.
 */

interface Box {
  readonly root: string;
  readonly home: string;
  readonly work: string;
  readonly env: NodeJS.ProcessEnv;
}

async function box(prefix: string): Promise<Box> {
  const root = await realpath(await shortTempDir(prefix));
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

const folderProject = (projectId: string, folder: string) => ({
  projectId,
  name: projectId,
  repo: null,
  folders: [{ folder, kind: 'folder' }],
});

function refusedWith(reason: string): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal((error.details as { reason?: string } | undefined)?.reason, reason, error.message);
    return true;
  };
}

/** `Projects` over a real event database, whose sessions may work only in `~/work`, with Agent Comms' own beside it. */
async function withProjects(
  prefix: string,
  work: (input: { projects: Projects; where: Box; store: EventDatabase; own: string }) => Promise<void>,
): Promise<void> {
  const where = await box(prefix);
  const store = await openEventDatabase({ stateDir: join(where.root, 'state') });
  const own = join(where.home, '.agentcomms');
  mkdirSync(own, { recursive: true });
  try {
    await standInSecrets(store.database);
    const projects = new Projects({
      store,
      git: createGitRunner({ env: where.env }),
      roots: async () => [where.work],
      deniedFolders: () => [join(where.root, 'state'), own],
      keptOutFolders: () => [join(where.root, 'state'), own, join(where.home, '.claude')],
      homeDirectory: () => where.home,
      now: () => 1_793_000_000_000,
    });
    await work({ projects, where, store, own });
  } finally {
    store.close();
    await rm(where.root, { recursive: true, force: true });
  }
}

test('the home folder may be a plain folder project, though no session may work there', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withProjects('aev-home-add-', async ({ projects, where }) => {
    // Outside the folders a session may work in, and still a project: it is for grouping, and no session runs there.
    assert.deepEqual(await projects.folder(where.home, 'acme'), { state: 'plain' });
    assert.equal((await projects.add(folderProject('home', where.home), 'acme')).projectId, 'home');
    assert.deepEqual(await projects.folder(where.home, 'acme'), { state: 'in-project', projectId: 'home' });
    // A folder above it is still refused, and so is `/`.
    assert.deepEqual(await projects.folder(dirname(where.home), 'acme'), { state: 'not-allowed', why: 'home' });
    // Every other folder keeps the roots check.
    const elsewhere = join(where.root, 'elsewhere');
    mkdirSync(elsewhere);
    assert.deepEqual(await projects.folder(elsewhere, 'acme'), { state: 'outside-roots', relayRoots: false });
  });
});

test('the home folder is a project only as a plain folder, and never where worktrees are made', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withProjects('aev-home-kind-', async ({ projects, where }) => {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: where.home, env: where.env });
    // Whatever git finds there, `project folder` offers a plain folder.
    assert.deepEqual(await projects.folder(where.home, 'acme'), { state: 'plain' });
    await assert.rejects(
      projects.add(
        { projectId: 'dots', name: 'dots', repo: 'example/dots', folders: [{ folder: where.home, kind: 'checkout' }] },
        'acme',
      ),
      refusedWith('FOLDER_KIND'),
    );
    const site = join(where.work, 'site');
    mkdirSync(site);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: site, env: where.env });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/example/site.git'], {
      cwd: site,
      env: where.env,
    });
    await assert.rejects(
      projects.add(
        {
          projectId: 'site',
          name: 'site',
          repo: 'example/site',
          folders: [{ folder: site, kind: 'checkout', worktreeRoot: where.home }],
        },
        'acme',
      ),
      refusedWith('FOLDER_TOO_BROAD'),
    );
    // Nor in a folder kept from sessions (review of 03543e7ba, 4).
    await assert.rejects(
      projects.add(
        {
          projectId: 'site',
          name: 'site',
          repo: 'example/site',
          folders: [{ folder: site, kind: 'checkout', worktreeRoot: join(where.home, '.claude', 'wt') }],
        },
        'acme',
      ),
      refusedWith('AGENT_COMMS_FOLDER'),
    );
  });
});

test('only the home folder may hold another workspace’s projects, whichever is added first', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withProjects('aev-home-holds-', async ({ projects, where }) => {
    const first = join(where.work, 'north-first');
    const later = join(where.work, 'north-later');
    mkdirSync(first);
    mkdirSync(later);
    await projects.add(folderProject('north-first', first), 'northwind');
    // The home project may hold it, though it came first…
    await projects.add(folderProject('home', where.home), 'acme');
    // …and another workspace's project under it may still be added.
    await projects.add(folderProject('north-later', later), 'northwind');
    // Any other folder that holds another workspace's project is still refused.
    await assert.rejects(
      projects.add(folderProject('work', where.work), 'acme'),
      refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'),
    );
    // `~/work` holds another workspace's: the home project only groups it, so it is refused as it was before §7.
    assert.deepEqual(await projects.folder(where.work, 'acme'), { state: 'not-allowed', why: 'holds-other-workspace' });
    // And a project inside another workspace's is refused too, the home project's holding it notwithstanding.
    const inner = join(first, 'inner');
    mkdirSync(inner);
    await assert.rejects(
      projects.add(folderProject('inner', inner), 'acme'),
      refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'),
    );
  });
});

test('the nearest project that holds a folder says whose it is, worktree roots and run worktrees too', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withProjects('aev-home-nearest-', async ({ projects, where, store, own }) => {
    const client = join(where.work, 'client');
    const stray = join(where.home, 'stray');
    mkdirSync(join(client, 'sub'), { recursive: true });
    mkdirSync(stray);
    await projects.add(folderProject('home', where.home), 'acme');
    await projects.add(folderProject('client', client), 'northwind');
    // Under the other workspace's project: that one's, though the home project holds it too.
    assert.deepEqual(await projects.folder(join(client, 'sub'), 'acme'), {
      state: 'other-workspace',
      project: 'client',
      tenant: 'northwind',
    });
    assert.deepEqual(await projects.folder(join(client, 'sub'), 'northwind'), {
      state: 'in-project',
      projectId: 'client',
    });
    // Anywhere else under the home: what the folder is, as it would be without the home project, which only groups it
    // (review of 03543e7ba, 2). So Discover and Add a project still offer it.
    assert.deepEqual(await projects.folder(stray, 'acme'), {
      state: 'outside-roots',
      relayRoots: false,
      heldBy: 'home',
    });
    const loose = join(where.work, 'loose');
    mkdirSync(loose);
    assert.deepEqual(await projects.folder(loose, 'acme'), { state: 'plain', heldBy: 'home' });
    await projects.add(folderProject('loose', loose), 'acme');
    assert.deepEqual(await projects.folder(loose, 'acme'), { state: 'in-project', projectId: 'loose' });
    // The home folder itself is the home project's; `~/work`, which holds the other's, is refused as before §7.
    assert.deepEqual(await projects.folder(where.home, 'acme'), { state: 'in-project', projectId: 'home' });
    assert.deepEqual(await projects.folder(where.work, 'acme'), { state: 'not-allowed', why: 'holds-other-workspace' });
    // Agent Comms' own folders, and every folder kept from sessions, are no project's (review of 03543e7ba, 4).
    assert.deepEqual(await projects.folder(own, 'acme'), { state: 'not-allowed', why: 'agent-comms' });
    const claude = join(where.home, '.claude', 'projects');
    mkdirSync(claude, { recursive: true });
    assert.deepEqual(await projects.folder(claude, 'acme'), { state: 'not-allowed', why: 'agent-comms' });
    await assert.rejects(projects.add(folderProject('claude', claude), 'acme'), refusedWith('AGENT_COMMS_FOLDER'));
    // Where the other's checkout makes its worktrees is that project's, the root folder itself too: never the home's.
    const checkout = join(where.work, 'north-site');
    mkdirSync(checkout);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: checkout, env: where.env });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/example/north-site.git'], {
      cwd: checkout,
      env: where.env,
    });
    await projects.add(
      {
        projectId: 'north-site',
        name: 'north-site',
        repo: 'example/north-site',
        folders: [{ folder: checkout, kind: 'checkout' }],
      },
      'northwind',
    );
    mkdirSync(join(`${checkout}-wt`, 'ns-1'), { recursive: true });
    for (const folder of [`${checkout}-wt`, join(`${checkout}-wt`, 'ns-1')])
      assert.deepEqual(await projects.folder(folder, 'acme'), {
        state: 'other-workspace',
        project: 'north-site',
        tenant: 'northwind',
      });
    // A worktree a run made of the other's project is that project's.
    const made = join(where.home, 'runs', 'client-1');
    mkdirSync(made, { recursive: true });
    store.database
      .prepare(
        `INSERT INTO workflow_worktrees (run_id, step_id, project_id, checkout, path, branch, state, created_at)
         VALUES ('run-1', 'wt', 'client', ?, ?, 'ac/client-1', 'made', 1)`,
      )
      .run(client, made);
    assert.deepEqual(await projects.folder(made, 'acme'), {
      state: 'other-workspace',
      project: 'client',
      tenant: 'northwind',
    });
  });
});

test('a workflow’s folder names only the nearest project that holds it', { skip: WINDOWS_SKIP }, async () => {
  await withProjects('aev-home-uses-', async ({ projects, where, store }) => {
    const client = join(where.work, 'client');
    mkdirSync(join(client, 'sub'), { recursive: true });
    await projects.add(folderProject('home', where.home), 'acme');
    await projects.add(folderProject('client', client), 'northwind');
    const document = {
      ...harnessRule(1, []),
      ruleId: 'north-uses',
      flow: {
        flowVersion: 1,
        start: 's',
        steps: {
          s: { kind: 'start-session', in: { folder: join(client, 'sub') }, provider: 'claude', mode: 'plan', next: {} },
        },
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
         VALUES ('north-uses@1', 'north-uses', 1, ?, 'd', 'active', 'a', 'c', 1)`,
      )
      .run(JSON.stringify(document));
    store.database
      .prepare(
        "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'north-uses', 1, 'c', 1)",
      )
      .run();
    assert.deepEqual((await projects.uses('client')).workflows, [{ ruleId: 'north-uses', version: 1 }]);
    assert.deepEqual((await projects.uses('home')).workflows, [], 'the home project is not the nearest');
  });
});

/* The wall, over a database of its own, with a made-up home bound as an owner binds it. */

const ACME = 'ibx_ACMEACMEACMEACME';
const NORTHWIND = 'ibx_NORTHNORTHNORTHN';
const CONFIG = {
  version: 2,
  inboxes: { 'acme/gmail': { id: ACME }, 'northwind/gmail': { id: NORTHWIND } },
  accounts: {},
  aiAccounts: { claude: { in: 'all' } },
} as unknown as Config;

function rule(steps: Record<string, unknown>, accountIds: readonly string[]): CanonicalFullRuleDocument {
  return {
    ruleId: 'rule-a',
    version: 1,
    source: { channel: 'gmail', accountIds, options: {} },
    targets: [],
    subscribers: [],
    judges: [],
    flow: { flowVersion: 1, start: Object.keys(steps)[0], steps, limits: {} },
  } as unknown as CanonicalFullRuleDocument;
}

const startIn = (folder: string) => ({
  s: { kind: 'start-session', in: { folder }, provider: 'claude', mode: 'plan', next: {} },
});

interface Wall {
  readonly database: DatabaseSync;
  readonly home: string;
  readonly work: string;
  readonly project: (id: string, tenant: string, folder: string, repo?: string | null) => void;
}

async function withWall(work: (wall: Wall) => Promise<void>, bind = true): Promise<void> {
  const root = await realpath(await shortTempDir('aev-home-wall-'));
  const home = join(root, 'home');
  const workFolder = join(home, 'work');
  mkdirSync(workFolder, { recursive: true });
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(database);
  if (bind)
    bindWallHome(database, async () => ({
      real: home,
      unheld: [join(home, '.agentcomms'), join(home, '.claude')],
    }));
  try {
    await work({
      database,
      home,
      work: workFolder,
      project: (id, tenant, folder, repo = null) => {
        mkdirSync(folder, { recursive: true });
        database
          .prepare('INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
          .run(id, id, repo, tenant);
        database
          .prepare('INSERT INTO project_folders (folder, project_id, kind) VALUES (?, ?, ?)')
          .run(folder, id, repo === null ? 'folder' : 'checkout');
      },
    });
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
}

const stopped = (error: unknown): boolean => {
  assert.ok(isWallStopped(error), String(error));
  // A refusal names the kind and the step, and nothing from the other side.
  assert.deepEqual((error as CommsError).details, { reason: 'WALL_CROSSED', kind: 'folder', step: 's' });
  return true;
};

test('the wall: the home project lets another workspace’s projects under it pass, and nothing else', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ database, home, work, project }) => {
    const context = wallContext(database, CONFIG);
    const clientY = join(work, 'clientY');
    project('home', 'acme', home);
    project('client-y', 'northwind', clientY, 'github.com/example/client-y');
    const stray = join(home, 'stray');
    const inRoot = join(work, 'clientY-wt', 'x');
    for (const folder of [stray, join(clientY, 'sub'), inRoot, join(home, '.claude', 'x')])
      mkdirSync(folder, { recursive: true });
    // X at the home folder itself, with Y's project under it: stopped.
    await assert.rejects(assertWall(rule(startIn(home), [ACME]), context), stopped);
    // X at `~/work`, which holds Y's project: stopped.
    await assert.rejects(assertWall(rule(startIn(work), [ACME]), context), stopped);
    // X inside where Y's checkout makes its worktrees, or at that root itself: stopped. The root is Y's project's.
    await assert.rejects(assertWall(rule(startIn(inRoot), [ACME]), context), stopped);
    await assert.rejects(assertWall(rule(startIn(join(work, 'clientY-wt')), [ACME]), context), stopped);
    // Y inside its own project, which the home project also holds: passes.
    await assertWall(rule(startIn(join(clientY, 'sub')), [NORTHWIND]), context);
    // X in a folder of the home no other project holds: the home project only groups it, so it is loose, as before §7
    // (review of 03543e7ba, 1), and stops; once that folder is a project of X's own, it passes.
    assert.deepEqual(
      (await wallProblems(rule(startIn(stray), [ACME]), context)).map(({ why }) => why),
      ['loose'],
    );
    project('stray', 'acme', stray);
    await assertWall(rule(startIn(stray), [ACME]), context);
    // What the home project never holds is no project's either: loose.
    assert.deepEqual(
      (await wallProblems(rule(startIn(join(home, '.claude', 'x')), [ACME]), context)).map(({ why }) => why),
      ['loose'],
    );
  });
});

test('the wall: Y’s worktree step under its own root passes, though the home project holds it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ database, home, work, project }) => {
    const context = wallContext(database, CONFIG);
    const clientY = join(work, 'clientY');
    project('home', 'acme', home);
    project('client-y', 'northwind', clientY, 'github.com/example/client-y');
    const steps = {
      pick: {
        kind: 'route',
        by: ['hints'],
        inputs: [],
        candidates: [
          { projectId: 'client-y', name: 'client-y', folders: [clientY], worktreeRoot: join(work, 'clientY-wt') },
        ],
        next: {},
      },
      wt: { kind: 'worktree', project: 'pick', branch: { text: 'ac/x' }, next: {} },
    };
    await assertWall(rule(steps, [NORTHWIND]), context);
    // The same route chosen by X's workflow is another workspace's project: stopped.
    await assert.rejects(assertWall(rule(steps, [ACME]), context), (error: unknown) => isWallStopped(error));
  });
});

test('the wall: a run’s worktree of Y’s project under the home stops X', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ database, home, work, project }) => {
    const context = wallContext(database, CONFIG);
    const clientY = join(work, 'clientY');
    project('home', 'acme', home);
    project('client-y', 'northwind', clientY, 'github.com/example/client-y');
    const made = join(home, 'runs', 'y-1');
    mkdirSync(join(made, 'sub'), { recursive: true });
    database
      .prepare(
        `INSERT INTO workflow_worktrees (run_id, step_id, project_id, checkout, path, branch, state, created_at)
         VALUES ('run-1', 'wt', 'client-y', ?, ?, 'ac/y-1', 'made', 1)`,
      )
      .run(clientY, made);
    await assert.rejects(assertWall(rule(startIn(join(made, 'sub')), [ACME]), context), stopped);
    assert.deepEqual(
      (await wallProblems(rule(startIn(join(made, 'sub')), [NORTHWIND]), context)).map(({ why }) => why),
      [],
      'it is the project’s whose run made it',
    );
    // Once removed, it holds nothing, and the folder is loose again: the home project gives X nothing there.
    database.prepare("UPDATE workflow_worktrees SET state = 'removed'").run();
    assert.deepEqual(
      (await wallProblems(rule(startIn(join(made, 'sub')), [ACME]), context)).map(({ why }) => why),
      ['loose'],
    );
  });
});

test('the wall: the exception is the home folder alone, and only while it is the home', {
  skip: WINDOWS_SKIP,
}, async () => {
  // A nest across workspaces that stands anyway, at a folder that is not the home: neither side passes (WS38).
  await withWall(async ({ database, work, project }) => {
    const context = wallContext(database, CONFIG);
    const outer = join(work, 'outer');
    const inner = join(outer, 'inner');
    project('outer', 'acme', outer);
    project('inner', 'northwind', inner);
    mkdirSync(join(inner, 'sub'), { recursive: true });
    await assert.rejects(assertWall(rule(startIn(join(inner, 'sub')), [NORTHWIND]), context), stopped);
    await assert.rejects(assertWall(rule(startIn(outer), [ACME]), context), stopped);
  });
  // With no home said for this database, a read that needs it is refused, never answered as no home (review, 6).
  await withWall(async ({ database, home, work, project }) => {
    const context = wallContext(database, CONFIG);
    const clientY = join(work, 'clientY');
    project('home', 'acme', home);
    project('client-y', 'northwind', clientY);
    mkdirSync(join(clientY, 'sub'), { recursive: true });
    await assert.rejects(
      assertWall(rule(startIn(join(clientY, 'sub')), [NORTHWIND]), context),
      (error: unknown) =>
        error instanceof CommsError && (error.details as { reason?: string }).reason === 'WALL_HOME_UNKNOWN',
    );
  }, false);
});
