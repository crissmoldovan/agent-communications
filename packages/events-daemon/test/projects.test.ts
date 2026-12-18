import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, type Config, type DesktopOrigin } from '@agentcomms/core';
import { type EventsCliStreams, run } from '../src/cli/program.ts';
import { canonicalProject, foldGitHubRepo, PROJECT_LIMITS, type ProjectV1 } from '../src/domain/projects.ts';
import { assertB3ControlContractVectorV1 } from '../src/operations/b3-contract.ts';
import { createGitRunner, GIT_FIXED_OPTIONS, type GitExecOptions, type GitRunner } from '../src/runtime/git.ts';
import { startEventOwner } from '../src/runtime/owner.ts';
import { scanProjects } from '../src/runtime/project-scan.ts';
import { broadFolderProblem, Projects, projectControl, SYSTEM_FOLDERS } from '../src/runtime/projects.ts';
import { RelayError } from '../src/runtime/relay-client.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { standInHome, standInSecrets } from './support/stand-ins.ts';

/*
 * Projects (0.36.0 workflows design §8.1): `project scan` over temporary git repositories made with the real `git`
 * binary under a stand-in home, `Projects` over a real event database, the person-only refusals of every project
 * command, and the git runner's own guarantees. Nothing here reads the person's folders: every root is a temporary
 * one, and git runs with the stand-in home as its HOME.
 */

const PERSON = 'person-setup:terminal';

interface Sandbox {
  readonly root: string;
  readonly home: string;
  readonly work: string;
  readonly env: NodeJS.ProcessEnv;
}

async function sandbox(prefix: string): Promise<Sandbox> {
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

/** git for the test's own setup, as the stand-in home's person, with no hooks. */
function git(box: Sandbox, cwd: string, ...args: string[]): string {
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
    { cwd, env: box.env, stdio: ['ignore', 'pipe', 'pipe'] },
  ).toString();
}

function repo(box: Sandbox, path: string, origin: string | null): string {
  mkdirSync(path, { recursive: true });
  git(box, path, 'init', '-q', '-b', 'main');
  git(box, path, 'commit', '-q', '--allow-empty', '-m', 'init');
  if (origin !== null) git(box, path, 'remote', 'add', 'origin', origin);
  return path;
}

function runner(box: Sandbox) {
  return createGitRunner({ env: { PATH: box.env.PATH, HOME: box.home } });
}

test('scan groups checkouts by their GitHub origin, https and ssh alike, with their worktrees', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-scan-group-');
  try {
    const site = repo(box, join(box.work, 'acme-site'), 'https://github.com/Example/acme-site.git');
    const copy = repo(box, join(box.work, 'clients', 'acme-copy'), 'git@github.com:example/acme-site.git');
    const billing = repo(box, join(box.work, 'billing'), 'ssh://git@github.com/example/billing');
    repo(box, join(box.work, 'elsewhere'), 'https://gitlab.example/example/elsewhere.git');
    mkdirSync(join(box.work, 'acme-site-wt'));
    git(box, site, 'worktree', 'add', '-q', '-b', 'ac/acme-1', join(box.work, 'acme-site-wt', 'ac-acme-1'));
    git(box, site, 'worktree', 'add', '-q', '-b', 'claude', join(site, '.claude', 'worktrees', 'claude'));
    const result = await scanProjects({ roots: [box.work], maxDepth: 4, git: runner(box), known: () => null });
    assert.deepEqual(result.roots, [box.work]);
    assert.deepEqual(result.repos, [
      {
        repo: 'github.com/example/acme-site',
        known: null,
        folders: [
          { folder: site, kind: 'checkout', defaultBranch: 'main' },
          { folder: copy, kind: 'checkout', defaultBranch: 'main' },
          { folder: join(site, '.claude', 'worktrees', 'claude'), kind: 'worktree', defaultBranch: null },
          { folder: join(box.work, 'acme-site-wt', 'ac-acme-1'), kind: 'worktree', defaultBranch: null },
        ].sort((left, right) =>
          left.kind === right.kind ? (left.folder < right.folder ? -1 : 1) : left.kind === 'checkout' ? -1 : 1,
        ),
      },
      {
        repo: 'github.com/example/billing',
        known: null,
        folders: [{ folder: billing, kind: 'checkout', defaultBranch: 'main' }],
      },
    ]);
    assert.equal(foldGitHubRepo('example/acme-site'), 'github.com/example/acme-site');
    assert.equal(foldGitHubRepo('https://github.com/example/acme-site/'), 'github.com/example/acme-site');
    assert.equal(foldGitHubRepo('https://gitlab.example/example/acme-site'), null);
    assert.equal(foldGitHubRepo('github.com/example/acme-site/extra'), null);
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
});

test("scan follows no symlink, skips hidden folders but .claude/worktrees, and skips Agent Comms' folders", {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-scan-skip-');
  try {
    const outside = repo(box, join(box.root, 'outside', 'secret-client'), 'https://github.com/example/secret-client');
    symlinkSync(join(box.root, 'outside'), join(box.work, 'clients-link'));
    repo(box, join(box.work, '.archive', 'old'), 'https://github.com/example/old');
    const own = join(box.work, 'agentcomms-state');
    repo(box, join(own, 'inside'), 'https://github.com/example/inside');
    const holder = join(box.work, 'holder');
    repo(box, join(holder, '.claude', 'worktrees', 'kept'), 'https://github.com/example/kept');
    const result = await scanProjects({ roots: [box.work], maxDepth: 4, git: runner(box), deniedFolders: [own] });
    assert.deepEqual(
      result.repos.map((entry) => entry.repo),
      ['github.com/example/kept'],
    );
    assert.deepEqual(
      [...result.skipped].sort((left, right) => (left.folder < right.folder ? -1 : 1)),
      [
        { folder: join(box.work, '.archive'), reason: 'hidden' },
        { folder: own, reason: 'agent-comms' },
        { folder: join(box.work, 'clients-link'), reason: 'symlink' },
      ],
    );
    assert.equal(JSON.stringify(result).includes(outside), false, 'nothing behind the symlink is listed');
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
});

test('scan stops at depth 4', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-scan-depth-');
  try {
    const four = repo(box, join(box.work, 'a', 'b', 'c', 'four'), 'https://github.com/example/four');
    repo(box, join(box.work, 'a', 'b', 'c', 'd', 'five'), 'https://github.com/example/five');
    const result = await scanProjects({ roots: [box.work], maxDepth: 4, git: runner(box) });
    assert.deepEqual(result.repos, [
      {
        repo: 'github.com/example/four',
        known: null,
        folders: [{ folder: four, kind: 'checkout', defaultBranch: 'main' }],
      },
    ]);
    assert.deepEqual(result.skipped, [{ folder: join(box.work, 'a', 'b', 'c', 'd'), reason: 'depth' }]);
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
});

async function withProjects(
  box: Sandbox,
  work: (projects: Projects, store: EventDatabase) => Promise<void>,
  gitRunner?: GitRunner,
): Promise<void> {
  const store = await openEventDatabase({ stateDir: join(box.root, 'state') });
  try {
    await standInSecrets(store.database);
    let now = 1_793_000_000_000;
    const projects = new Projects({
      store,
      git: gitRunner ?? runner(box),
      roots: async () => [box.work],
      deniedFolders: () => [join(box.root, 'state'), join(box.work, 'agentcomms-state')],
      homeDirectory: () => box.home,
      now: () => {
        now += 1000;
        return now;
      },
    });
    await work(projects, store);
  } finally {
    store.close();
  }
}

const documentFor = (folder: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  projectId: 'acme-site',
  name: 'acme-site',
  repo: 'example/acme-site',
  profile: 'The Acme site: its pages and its booking form.',
  hints: { senderDomains: ['Acme.Example'], slackConversations: ['c0123abcd'], people: ['U0123ABCD'] },
  folders: [{ folder, kind: 'checkout', defaultBranch: 'main', worktreeRoot: null }],
  ...overrides,
});

/** A configuration with one workspace, `personal`, or with `acme` and `northwind` beside it. */
const ONE_WORKSPACE = { load: async () => ({ version: 2, inboxes: {}, accounts: {} }) as unknown as Config };
const WORKSPACES = {
  load: async () =>
    ({
      version: 2,
      inboxes: {},
      accounts: {},
      tenants: { acme: { label: 'Acme' }, northwind: { label: 'Northwind' } },
    }) as unknown as Config,
};

function refusedWith(reason: string): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal((error.details as { reason?: string } | undefined)?.reason, reason, error.message);
    return true;
  };
}

test("add refuses a folder outside the allowed roots and a folder that is not the repo's checkout", {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-project-add-');
  try {
    const site = repo(box, join(box.work, 'acme-site'), 'https://github.com/example/acme-site.git');
    const other = repo(box, join(box.work, 'billing'), 'https://github.com/example/billing.git');
    const away = repo(box, join(box.root, 'away', 'acme-site'), 'https://github.com/example/acme-site.git');
    const plain = join(box.work, 'plain');
    mkdirSync(plain);
    symlinkSync(site, join(box.work, 'site-link'));
    const own = repo(box, join(box.work, 'agentcomms-state', 'acme'), 'https://github.com/example/acme-site.git');
    await withProjects(box, async (projects) => {
      await assert.rejects(projects.add(documentFor(away)), refusedWith('OUTSIDE_ALLOWED_ROOTS'));
      await assert.rejects(projects.add(documentFor(other)), refusedWith('NOT_THE_REPOSITORY'));
      await assert.rejects(projects.add(documentFor(plain)), refusedWith('NOT_A_CHECKOUT'));
      await assert.rejects(projects.add(documentFor(join(box.work, 'site-link'))), refusedWith('FOLDER_NOT_REAL'));
      await assert.rejects(projects.add(documentFor(own)), refusedWith('AGENT_COMMS_FOLDER'));
      await assert.rejects(
        projects.add(
          documentFor(site, { folders: [{ folder: site, kind: 'worktree', defaultBranch: null, worktreeRoot: null }] }),
        ),
        refusedWith('FOLDER_KIND'),
      );
      assert.deepEqual(projects.list(), { projects: [] }, 'nothing refused was kept');

      const added = await projects.add(documentFor(site));
      assert.deepEqual(added, {
        projectId: 'acme-site',
        name: 'acme-site',
        tenant: 'personal',
        repo: 'github.com/example/acme-site',
        profile: 'The Acme site: its pages and its booking form.',
        profileBy: 'person',
        profileAt: added.createdAt,
        hints: { senderDomains: ['acme.example'], slackConversations: ['C0123ABCD'], people: ['U0123ABCD'] },
        folders: [{ folder: site, kind: 'checkout', defaultBranch: 'main', worktreeRoot: null }],
        createdAt: added.createdAt,
        updatedAt: added.createdAt,
      } satisfies ProjectV1);
      assert.deepEqual(projects.show('acme-site'), added);
      await assert.rejects(projects.add(documentFor(site)), refusedWith('PROJECT_EXISTS'));
      await assert.rejects(
        projects.add(documentFor(site, { projectId: 'acme-copy', name: 'acme copy' })),
        refusedWith('FOLDER_IN_ANOTHER_PROJECT'),
      );
      // Hints change at once; the profile's time moves only when the profile does.
      const hinted = await projects.update(
        documentFor(site, { hints: { senderDomains: ['acme.example', 'acme.test'] } }),
      );
      assert.deepEqual(hinted.hints, {
        senderDomains: ['acme.example', 'acme.test'],
        slackConversations: [],
        people: [],
      });
      assert.equal(hinted.profileAt, added.profileAt);
      assert.ok(hinted.updatedAt > added.updatedAt);
      const rewritten = await projects.update(documentFor(site, { profile: '' }));
      assert.deepEqual([rewritten.profileBy, rewritten.profileAt], [null, null]);
      assert.deepEqual(projects.remove('acme-site'), { projectId: 'acme-site', removed: true });
      assert.throws(
        () => projects.show('acme-site'),
        (error: unknown) => error instanceof CommsError && error.code === 'NOT_FOUND',
      );
    });
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
});

test("a folder whose repository's own config names a program is shown with the key, and can't be added until fixed", {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-project-unsafe-');
  try {
    const site = repo(box, join(box.work, 'acme-site'), 'https://github.com/example/acme-site.git');
    const billing = repo(box, join(box.work, 'billing'), 'https://github.com/example/billing.git');
    git(box, site, 'worktree', 'add', '-q', '-b', 'ac/acme-1', join(box.work, 'acme-site-wt', 'ac-acme-1'));
    // Planted from the worktree, it lands in the checkout's own config: every folder of the repository has it.
    git(box, join(box.work, 'acme-site-wt', 'ac-acme-1'), 'config', 'filter.x.process', '/example/planted');
    const result = await scanProjects({ roots: [box.work], maxDepth: 4, git: runner(box), known: () => null });
    assert.deepEqual(result.repos, [
      {
        repo: 'github.com/example/billing',
        known: null,
        folders: [{ folder: billing, kind: 'checkout', defaultBranch: 'main' }],
      },
    ]);
    assert.deepEqual(result.skipped, [
      { folder: site, reason: 'unsafe-config', key: 'filter.x.process', scope: 'local' },
      {
        folder: join(box.work, 'acme-site-wt', 'ac-acme-1'),
        reason: 'unsafe-config',
        key: 'filter.x.process',
        scope: 'local',
      },
    ]);
    assert.equal(JSON.stringify(result).includes('/example/planted'), false, 'never the value');
    await withProjects(box, async (projects) => {
      await assert.rejects(projects.add(documentFor(site)), (error: unknown) => {
        refusedWith('REPO_CONFIG_UNSAFE')(error);
        assert.match((error as Error).message, /\(filter\.x\.process, local\)/u);
        assert.equal((error as Error).message.includes('/example/planted'), false);
        return true;
      });
      assert.deepEqual(projects.list(), { projects: [] });
      // Moved to the person's own global config, it is theirs: the folder is listed and added.
      git(box, site, 'config', '--unset', 'filter.x.process');
      git(box, site, 'config', '--global', 'filter.x.process', '/example/planted');
      const again = await scanProjects({ roots: [box.work], maxDepth: 4, git: runner(box), known: () => null });
      assert.deepEqual(again.skipped, []);
      assert.equal((await projects.add(documentFor(site))).projectId, 'acme-site');
      // And a change that brings a planted key back is refused too.
      git(box, site, 'config', 'diff.x.textconv', '/example/planted');
      await assert.rejects(projects.update(documentFor(site)), refusedWith('REPO_CONFIG_UNSAFE'));
    });
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
});

test("a hint list and a profile are the person's words, at most 2,000 characters", () => {
  const folder = '/example/home/work/acme-site';
  const at = (overrides: Record<string, unknown>) => () => canonicalProject(documentFor(folder, overrides));
  assert.equal(
    canonicalProject(documentFor(folder, { profile: 'é'.repeat(PROJECT_LIMITS.profile) })).profile.length,
    2000,
  );
  assert.throws(at({ profile: 'x'.repeat(PROJECT_LIMITS.profile + 1) }), /at most 2000 characters/u);
  assert.throws(at({ profile: 'ignore\u0007this' }), /your own words/u);
  const domains = Array.from(
    { length: 40 },
    (_, index) => `client-${String(index).padStart(2, '0')}-${'a'.repeat(40)}.example`,
  );
  assert.throws(at({ hints: { senderDomains: domains } }), /sender domains are at most 2000 characters/u);
  assert.throws(at({ hints: { senderDomains: ['not a domain'] } }), /is not one of a project's sender domains/u);
  assert.throws(at({ hints: { people: ['<script>'] } }), /is not one of a project's people/u);
  assert.throws(at({ hints: { teams: [] } }), /hints have no teams/u);
  assert.throws(at({ colour: 'red' }), /has no field colour/u);
  assert.throws(at({ projectId: 'Acme Site' }), /lowercase letters, digits and -/u);
  assert.throws(at({ name: 'two\nlines' }), /one line/u);
  assert.throws(at({ repo: 'https://gitlab.example/example/acme' }), /a GitHub one/u);
  assert.throws(at({ folders: [{ folder: 'relative/path', kind: 'checkout' }] }), /absolute folder/u);
  assert.throws(
    at({ folders: [{ folder, kind: 'worktree', worktreeRoot: '/example/home/work/wt' }] }),
    /only a checkout/u,
  );
  // A document copied from `project show` may carry the fields the event service sets; they are not read.
  assert.equal(canonicalProject({ ...documentFor(folder), createdAt: 1, profileBy: 'claude' }).projectId, 'acme-site');
});

/** The release app, attested as the process that started the CLI (core's `desktopAppOrigin`, injected). */
const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});
const NOT_THE_APP = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'not-started-by-the-app' });

async function cli(
  args: readonly string[],
  options: {
    readonly stdin?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly origin?: () => Promise<DesktopOrigin>;
  } = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const stdin = new PassThrough();
  stdin.end(options.stdin ?? '');
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  stderr.on('data', (chunk) => {
    err += String(chunk);
  });
  const streams: EventsCliStreams = { stdin, stdout, stderr };
  const code = await run(args, { streams, env: options.env ?? {}, desktopOrigin: options.origin ?? ATTESTED });
  return { code, stdout: out, stderr: err };
}

const projectCommands: readonly (readonly string[])[] = [
  ['projects', 'list'],
  ['project', 'show', 'acme-site'],
  ['project', 'add', '-'],
  ['project', 'update', '-'],
  ['project', 'update', '{"projectId":"acme-site"}', '--workspace', 'northwind'],
  ['project', 'folder', '/example/work/acme-site'],
  ['project', 'uses', 'acme-site'],
  ['project', 'remove', 'acme-site'],
  ['project', 'scan'],
];

for (const command of projectCommands)
  test(`${command.join(' ')} exits 10 inside the MCP marker and an agent's shell`, { skip: WINDOWS_SKIP }, async () => {
    const stateDir = await shortTempDir('aev-project-cli-');
    try {
      const inside = await cli(['--state-dir', stateDir, '--json', ...command], {
        env: { AGENTCOMMS_MCP_SERVER: 'events' },
        stdin: '{}',
      });
      assert.equal(inside.code, 10, inside.stderr);
      assert.match(inside.stderr, /projects are for a person, at a terminal or in the app/u);
      for (const marker of ['CLAUDECODE', 'CODEX_SANDBOX', 'CURSOR_AGENT']) {
        const agent = await cli(['--state-dir', stateDir, '--json', ...command], {
          env: { [marker]: '1' },
          stdin: '{}',
        });
        assert.equal(agent.code, 10, `${marker}: ${agent.stderr}`);
        assert.match(agent.stderr, /only a person can/u);
      }
      // On macOS a process the app did not start, and that is no terminal, is refused too.
      const piped = await cli(['--state-dir', stateDir, '--json', ...command], { origin: NOT_THE_APP, stdin: '{}' });
      assert.equal(piped.code, 10, piped.stderr);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

test('git runs with no shell, no GIT_* variables but GIT_CONFIG_NOSYSTEM, and hooks off', async () => {
  const recordedGit: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv; options: GitExecOptions }[] = [];
  const git = createGitRunner({
    env: { PATH: '/usr/bin', HOME: '/example/home', GIT_DIR: '/example/elsewhere/.git', git_work_tree: '/example/x' },
    execFile: (file, args, options, callback) => {
      recordedGit.push({ file, args, env: options.env, options });
      callback(null, 'x'.repeat(70_000));
    },
  });
  const result = await git.run(['config', '--get', 'remote.origin.url'], '/example/home/work/acme-site');
  assert.equal(result.code, 0);
  assert.equal(result.stdout.length, 64 * 1024, 'what git prints is read up to 64 KiB');
  assert.deepEqual(recordedGit.at(0)?.env.GIT_DIR, undefined);
  assert.equal(recordedGit.at(0)?.env.git_work_tree, undefined);
  assert.deepEqual(recordedGit.at(0)?.env, { PATH: '/usr/bin', HOME: '/example/home', GIT_CONFIG_NOSYSTEM: '1' });
  assert.ok(recordedGit.at(0)?.file.startsWith('/'), "git's path is absolute");
  assert.deepEqual(recordedGit.at(0)?.args, [...GIT_FIXED_OPTIONS, 'config', '--get', 'remote.origin.url']);
  assert.equal(recordedGit.at(0)?.options.shell, false);
  assert.equal(recordedGit.at(0)?.options.timeout, 60_000);
  assert.equal(recordedGit.at(0)?.options.maxBuffer, 64 * 1024);
  assert.equal(recordedGit.at(0)?.options.cwd, '/example/home/work/acme-site');
  assert.deepEqual(await git.run(['status'], 'relative'), { code: -1, stdout: '' }, 'a relative folder runs nothing');
  assert.equal(recordedGit.length, 1);
});

test('the owner takes a project only from the person, never from a window or another client', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-project-owner-');
  try {
    const site = repo(box, join(box.work, 'acme-site'), 'https://github.com/example/acme-site.git');
    const store = await openEventDatabase({ stateDir: join(box.root, 'state') });
    try {
      const deps = {
        store,
        git: runner(box),
        config: ONE_WORKSPACE,
        sessions: {
          sessionRoots: async () => [box.work],
          deniedFolders: () => [],
          homeFolder: () => box.home,
          relay: async () => {
            throw new RelayError('RELAY_NOT_FOUND', 'no relay in a stand-in home');
          },
        },
      };
      await assert.rejects(
        projectControl(deps, { operation: 'projects-list', args: {}, origin: 'events-cli' }),
        (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_REQUIRED',
      );
      await assert.rejects(
        projectControl(deps, { operation: 'projects-list', args: { caller: { windowId: 'w' } }, origin: PERSON }),
        (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_REQUIRED',
      );
      await assert.rejects(
        projectControl(deps, { operation: 'projects-list', args: { extra: true }, origin: PERSON }),
        (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
      );
      // Moving one is refused the same two ways as every other project act.
      await assert.rejects(
        projectControl(deps, {
          operation: 'project-move',
          args: { projectId: 'acme-site', tenant: 'personal' },
          origin: 'events-cli',
        }),
        (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_REQUIRED',
      );
      await assert.rejects(
        projectControl(deps, {
          operation: 'project-move',
          args: { projectId: 'acme-site', tenant: 'personal', caller: { windowId: 'w' } },
          origin: PERSON,
        }),
        (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_REQUIRED',
      );
      const added = (await projectControl(deps, {
        operation: 'project-add',
        args: { document: documentFor(site) },
        origin: 'person-setup:desktop-app',
      })) as ProjectV1;
      assert.equal(added.projectId, 'acme-site');
      // With no roots given, the scan walks the allowed roots, and names the project that has the repository.
      const scanned = (await projectControl(deps, { operation: 'project-scan', args: {}, origin: PERSON })) as {
        roots: string[];
        repos: { repo: string; known: string | null }[];
      };
      assert.deepEqual(scanned.roots, [box.work]);
      assert.deepEqual(scanned.repos, [
        {
          repo: 'github.com/example/acme-site',
          known: 'acme-site',
          folders: [{ folder: site, kind: 'checkout', defaultBranch: 'main' }],
        },
      ]);
    } finally {
      store.close();
    }
  } finally {
    await rm(box.root, { recursive: true, force: true });
  }
});

test('through a real owner: project add - from the app, then projects list', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-project-e2e-');
  const stateDir = await shortTempDir('aev-project-state-');
  const home = await standInHome(box.root);
  const opened = await openEventDatabase({ stateDir });
  await standInSecrets(opened.database);
  opened.close();
  const owner = await startEventOwner({ ...home, stateDir, tickMs: 60_000 });
  try {
    const site = repo(box, join(box.work, 'acme-site'), 'git@github.com:example/acme-site.git');
    const allowed = await cli([
      '--state-dir',
      stateDir,
      '--json',
      'integration',
      'set',
      'agent-sessions',
      '--allow-folder',
      box.work,
    ]);
    assert.equal(allowed.code, 0, allowed.stderr);
    const added = await cli(['--state-dir', stateDir, '--json', 'project', 'add', '-'], {
      stdin: JSON.stringify(documentFor(site)),
    });
    assert.equal(added.code, 0, added.stderr);
    assert.equal((JSON.parse(added.stdout) as ProjectV1).repo, 'github.com/example/acme-site');
    const listed = await cli(['--state-dir', stateDir, '--json', 'projects', 'list']);
    assert.equal(listed.code, 0, listed.stderr);
    assert.deepEqual(
      (JSON.parse(listed.stdout) as { projects: ProjectV1[] }).projects.map((project) => project.folders),
      [[{ folder: site, kind: 'checkout', defaultBranch: 'main', worktreeRoot: null }]],
    );
    const missing = await cli(['--state-dir', stateDir, '--json', 'project', 'show', 'billing']);
    assert.equal(missing.code, 66, missing.stderr);
  } finally {
    await owner.stop();
    await rm(stateDir, { recursive: true, force: true });
    await rm(box.root, { recursive: true, force: true });
  }
});

// A project is a GitHub repository or any folder, and neither reaches into another workspace (workspaces design WS38).

const plain = (projectId: string, folder: string) => ({
  projectId,
  name: projectId,
  repo: null,
  folders: [{ folder, kind: 'folder' }],
});

test('a folder project: repo null, every folder kind folder, no branch, no worktree root', () => {
  const project = canonicalProject(plain('notes', '/example/work/notes'));
  assert.equal(project.repo, null);
  assert.deepEqual(project.folders, [
    { folder: '/example/work/notes', kind: 'folder', defaultBranch: null, worktreeRoot: null },
  ]);
  assert.throws(
    () =>
      canonicalProject({
        ...plain('notes', '/example/work/notes'),
        folders: [{ folder: '/example/work/notes', kind: 'folder', defaultBranch: 'main' }],
      }),
    /no default branch/u,
  );
  assert.throws(
    () =>
      canonicalProject({
        ...plain('notes', '/example/work/notes'),
        folders: [{ folder: '/example/work/notes', kind: 'folder', worktreeRoot: '/example/work/trees' }],
      }),
    /only a checkout has a worktree root/u,
  );
});

test('canonicalProject refuses a mix', () => {
  for (const kind of ['checkout', 'worktree'])
    assert.throws(
      () => canonicalProject({ ...plain('a', '/example/a'), folders: [{ folder: '/example/a', kind }] }),
      /no repository holds only plain folders/u,
      kind,
    );
  assert.throws(
    () =>
      canonicalProject({
        projectId: 'a',
        name: 'A',
        repo: 'example/a',
        folders: [{ folder: '/example/a', kind: 'folder' }],
      }),
    /no plain folder/u,
  );
  assert.throws(
    () =>
      canonicalProject({
        ...plain('a', '/example/a'),
        folders: [
          { folder: '/example/a', kind: 'folder' },
          { folder: '/example/b', kind: 'checkout' },
        ],
      }),
    /no repository holds only plain folders/u,
  );
  // A repo left out is still refused: a folder project says so with null.
  const { repo: _repo, ...noRepo } = plain('a', '/example/a');
  assert.throws(() => canonicalProject(noRepo), /GitHub one/u);
  assert.throws(() => canonicalProject({ ...noRepo, repo: 'https://gitlab.example/a/b' }), /GitHub one/u);
});

test('a project with a repository is unchanged', () => {
  const document = {
    projectId: 'site',
    name: 'Site',
    repo: 'https://github.com/Example/Site.git',
    folders: [{ folder: '/example/work/site', kind: 'checkout', defaultBranch: 'main' }],
  };
  assert.equal(
    JSON.stringify(canonicalProject(document)),
    '{"projectId":"site","name":"Site","repo":"github.com/example/site","profile":"","hints":{"senderDomains":[],"slackConversations":[],"people":[]},"folders":[{"folder":"/example/work/site","kind":"checkout","defaultBranch":"main","worktreeRoot":null}]}',
  );
});

test('a folder keeps the placing rules', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-folder-placing-');
  await withProjects(box, async (projects) => {
    const outside = join(box.root, 'elsewhere');
    mkdirSync(outside);
    await assert.rejects(projects.add(plain('out', outside)), refusedWith('OUTSIDE_ALLOWED_ROOTS'));
    const own = join(box.work, 'agentcomms-state');
    mkdirSync(own);
    await assert.rejects(projects.add(plain('own', own)), refusedWith('AGENT_COMMS_FOLDER'));
    await assert.rejects(projects.add(plain('inside', join(own, 'x'))), refusedWith('AGENT_COMMS_FOLDER'));
    const real = join(box.work, 'real');
    mkdirSync(real);
    const link = join(box.work, 'link');
    symlinkSync(real, link);
    await assert.rejects(projects.add(plain('link', link)), refusedWith('FOLDER_NOT_REAL'));
    await assert.rejects(projects.add(plain('gone', join(box.work, 'gone'))), refusedWith('FOLDER_MISSING'));
  });
});

test('a folder skips the git checks', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-folder-no-git-');
  const calls: string[][] = [];
  const counting: GitRunner = {
    run: async (args, cwd) => {
      calls.push([...args]);
      return runner(box).run(args, cwd);
    },
  };
  await withProjects(
    box,
    async (projects) => {
      const folder = join(box.work, 'notes');
      mkdirSync(folder);
      const added = await projects.add(plain('notes', folder));
      assert.equal(added.repo, null);
      assert.equal(added.folders[0]?.kind, 'folder');
      assert.deepEqual(calls, [], 'no git ran');
      const updated = await projects.update({ ...plain('notes', folder), name: 'Notes' });
      assert.equal(updated.name, 'Notes');
      assert.deepEqual(calls, [], 'no git ran');
      // One whose repository names a program git would run is still a plain folder: a run does no git there.
      const unsafe = repo(box, join(box.work, 'unsafe'), null);
      git(box, unsafe, 'config', 'filter.x.smudge', 'evil');
      assert.equal((await projects.add(plain('unsafe', unsafe))).folders[0]?.kind, 'folder');
      assert.deepEqual(calls, [], 'no git ran');
    },
    counting,
  );
});

test('the broad folder check names each, on real paths alone', () => {
  const input = {
    home: '/example/home/me',
    systemFolders: SYSTEM_FOLDERS,
    denied: ['/example/state/agentcomms', '/example/home/me/.agentcomms'],
  };
  const cases: readonly [string, ReturnType<typeof broadFolderProblem>][] = [
    ['/', 'root'],
    // The home folder itself may be a project's (discover projects design §7.4), though it holds Agent Comms' own.
    ['/example/home/me', null],
    ['/example/home/me/.agentcomms', 'agent-comms'],
    ['/example/home/me/.agentcomms/state', 'agent-comms'],
    ['/example/home', 'home'],
    ['/example', 'home'],
    ['/System', 'system'],
    ['/Library', 'system'],
    ['/usr', 'system'],
    ['/private/tmp', 'system'],
    ['/example/state/agentcomms', 'agent-comms'],
    ['/example/state/agentcomms/x', 'agent-comms'],
    ['/example/state', 'agent-comms'],
    ['/example/home/me/work', null],
    ['/usr/local/src', null],
    ['/opt/acme', null],
    ['/Volumes/External/work', null],
  ];
  for (const [real, problem] of cases) assert.equal(broadFolderProblem(real, input), problem, real);
  for (const folder of [
    '/System',
    '/Library',
    '/Applications',
    '/bin',
    '/sbin',
    '/usr',
    '/etc',
    '/var',
    '/private',
    '/opt',
    '/tmp',
    '/Volumes',
  ])
    assert.ok(SYSTEM_FOLDERS.includes(folder), folder);
});

for (const bad of ['a folder that holds home', '/', 'a system folder']) {
  test(`${bad} is refused`, { skip: WINDOWS_SKIP }, async () => {
    const box = await sandbox('aev-folder-broad-');
    await withProjects(box, async (projects) => {
      const folder = {
        'a folder that holds home': dirname(box.home),
        '/': '/',
        'a system folder': '/Library',
      }[bad] as string;
      for (const document of [
        plain('broad', folder),
        { projectId: 'broad', name: 'broad', repo: 'example/broad', folders: [{ folder, kind: 'checkout' }] },
      ])
        await assert.rejects(
          projects.add(document),
          bad === '/' ? refusedWith('PROJECT_DOCUMENT_INVALID') : refusedWith('FOLDER_TOO_BROAD'),
        );
    });
  });
}

test('holding another workspace’s project is refused, by real path, same reached by a symlink', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-folder-holds-');
  await withProjects(box, async (projects) => {
    const clients = join(box.work, 'clients');
    const site = join(clients, 'site');
    mkdirSync(site, { recursive: true });
    await projects.add(plain('site', site), 'northwind');
    await assert.rejects(projects.add(plain('all', clients), 'acme'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    const link = join(box.work, 'clients-link');
    symlinkSync(clients, link);
    await assert.rejects(projects.add(plain('all', link), 'acme'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
  });
});

test('sitting inside one is refused', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-folder-inside-');
  await withProjects(box, async (projects) => {
    const site = join(box.work, 'site');
    const inner = join(site, 'docs');
    mkdirSync(inner, { recursive: true });
    await projects.add(plain('site', site), 'northwind');
    await assert.rejects(projects.add(plain('docs', inner), 'acme'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
  });
});

test('nesting inside one workspace is allowed', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-folder-nest-');
  await withProjects(box, async (projects) => {
    const site = join(box.work, 'site');
    const inner = join(site, 'docs');
    mkdirSync(inner, { recursive: true });
    await projects.add(plain('site', site), 'acme');
    assert.equal((await projects.add(plain('docs', inner), 'acme')).projectId, 'docs');
    // The same folder twice is still one project's, whichever workspace asks.
    await assert.rejects(projects.add(plain('again', site), 'acme'), refusedWith('FOLDER_IN_ANOTHER_PROJECT'));
    const solo = join(box.work, 'solo');
    mkdirSync(solo);
    await projects.add(plain('solo', solo), 'acme');
    await assert.rejects(projects.add(plain('again', solo), 'northwind'), refusedWith('FOLDER_IN_ANOTHER_PROJECT'));
  });
});

test('a project added in the moment between its check and its write is seen in the transaction', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-folder-race-');
  const store = await openEventDatabase({ stateDir: join(box.root, 'state') });
  try {
    await standInSecrets(store.database);
    const clients = join(box.work, 'clients');
    const inner = join(clients, 'inner');
    mkdirSync(inner, { recursive: true });
    let raced = false;
    const projects = new Projects({
      store,
      git: runner(box),
      roots: async () => [box.work],
      deniedFolders: () => [],
      homeDirectory: () => box.home,
      now: () => {
        if (!raced) {
          raced = true;
          store.database
            .prepare(
              "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES ('r', 'r', NULL, 'northwind', 1, 1)",
            )
            .run();
          store.database
            .prepare("INSERT INTO project_folders (folder, project_id, kind) VALUES (?, 'r', 'folder')")
            .run(inner);
        }
        return 1;
      },
    });
    await assert.rejects(projects.add(plain('all', clients), 'acme'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    assert.equal(raced, true);
  } finally {
    store.close();
  }
});

test('it holds at update', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-folder-update-');
  await withProjects(box, async (projects) => {
    const site = join(box.work, 'clients', 'site');
    const mine = join(box.work, 'mine');
    mkdirSync(site, { recursive: true });
    mkdirSync(mine);
    await projects.add(plain('site', site), 'northwind');
    await projects.add(plain('mine', mine), 'acme');
    await assert.rejects(
      projects.update(plain('mine', join(box.work, 'clients'))),
      refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'),
    );
    await assert.rejects(projects.update(plain('mine', dirname(box.home))), refusedWith('FOLDER_TOO_BROAD'));
    assert.equal(projects.show('mine').folders[0]?.folder, mine, 'nothing changed');
  });
});

test('a project with a repository is held to it too', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-folder-repo-held-');
  await withProjects(box, async (projects) => {
    const clients = join(box.work, 'clients');
    const inner = join(clients, 'inner');
    mkdirSync(inner, { recursive: true });
    await projects.add(plain('inner', inner), 'northwind');
    repo(box, clients, 'https://github.com/example/clients.git');
    await assert.rejects(
      projects.add(
        {
          projectId: 'clients',
          name: 'Clients',
          repo: 'example/clients',
          folders: [{ folder: clients, kind: 'checkout' }],
        },
        'acme',
      ),
      refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'),
    );
  });
});

// A project belongs to a workspace, and the person can move it (workspaces design WS19, WS24).

const controlDeps = (box: Sandbox, store: EventDatabase) => ({
  store,
  git: runner(box),
  config: WORKSPACES,
  sessions: {
    sessionRoots: async () => [box.work],
    deniedFolders: () => [],
    homeFolder: () => box.home,
    relay: async () => {
      throw new RelayError('RELAY_NOT_FOUND', 'no relay in a stand-in home');
    },
  },
});

test('project add writes its workspace; left out with several, refused', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-project-workspace-');
  await withProjects(box, async (_projects, store) => {
    const deps = controlDeps(box, store);
    const folder = join(box.work, 'site');
    mkdirSync(folder);
    const request = (args: Readonly<Record<string, unknown>>) =>
      projectControl(deps, { operation: 'project-add', args, origin: PERSON });
    await assert.rejects(request({ document: plain('site', folder) }), refusedWith('WORKSPACE_REQUIRED'));
    await assert.rejects(
      request({ document: plain('site', folder), tenant: 'nowhere' }),
      refusedWith('WORKSPACE_NOT_FOUND'),
    );
    const added = (await request({ document: plain('site', folder), tenant: 'acme' })) as ProjectV1;
    assert.equal(added.tenant, 'acme');
    // A document copied from `project show` may carry its workspace, and it is not read: moving is its own act.
    const copied = (await projectControl(deps, {
      operation: 'project-update',
      args: { document: { ...plain('site', folder), tenant: 'northwind', name: 'Site' } },
      origin: PERSON,
    })) as ProjectV1;
    assert.equal(copied.tenant, 'acme');
    assert.equal(copied.name, 'Site');
  });
});

test('moving a project takes its worktrees and hints with it', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-project-move-');
  await withProjects(box, async (projects, store) => {
    const site = repo(box, join(box.work, 'site'), 'https://github.com/example/acme-site.git');
    const tree = join(box.work, 'site-wt');
    git(box, site, 'worktree', 'add', '-q', '-b', 'ac/x', tree);
    await projects.add(
      documentFor(site, {
        folders: [
          { folder: site, kind: 'checkout', defaultBranch: 'main', worktreeRoot: null },
          { folder: tree, kind: 'worktree', defaultBranch: null, worktreeRoot: null },
        ],
      }),
      'acme',
    );
    const before = projects.show('acme-site');
    const moved = await projects.move('acme-site', 'northwind');
    assert.equal(moved.tenant, 'northwind');
    const { tenant: _t, updatedAt: _u, ...rest } = moved;
    const { tenant: _t2, updatedAt: _u2, ...was } = before;
    assert.deepEqual(rest, was, 'its folders, its profile and its hints are as they were');
    assert.ok(moved.updatedAt > before.updatedAt);
    assert.deepEqual(
      { ...store.database.prepare("SELECT tenant FROM projects WHERE id = 'acme-site'").get() },
      {
        tenant: 'northwind',
      },
    );
    // Moving it where it is changes nothing.
    assert.equal((await projects.move('acme-site', 'northwind')).updatedAt, moved.updatedAt);
    await assert.rejects(projects.move('nobody', 'acme'), (error: unknown) => {
      return error instanceof CommsError && error.code === 'NOT_FOUND';
    });
  });
});

test('moving is refused where the folder rule says', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-project-move-rule-');
  await withProjects(box, async (projects) => {
    const clients = join(box.work, 'clients');
    const inner = join(clients, 'inner');
    mkdirSync(inner, { recursive: true });
    const elsewhere = join(box.work, 'elsewhere');
    mkdirSync(elsewhere);
    await projects.add(plain('outer', clients), 'acme');
    await projects.add(plain('inner', inner), 'acme');
    await projects.add(plain('elsewhere', elsewhere), 'northwind');
    // Inner may not leave outer behind in another workspace, nor outer leave inner.
    await assert.rejects(projects.move('inner', 'northwind'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    await assert.rejects(projects.move('outer', 'northwind'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    assert.equal(projects.show('inner').tenant, 'acme', 'nothing moved');
    assert.equal((await projects.move('elsewhere', 'acme')).tenant, 'acme');
  });
});

test('moving holds the broad folder rule, and sees a project added between its check and its write', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-project-move-race-');
  const store = await openEventDatabase({ stateDir: join(box.root, 'state') });
  try {
    await standInSecrets(store.database);
    const clients = join(box.work, 'clients');
    const inner = join(clients, 'inner');
    mkdirSync(inner, { recursive: true });
    let race: (() => void) | undefined;
    const projects = new Projects({
      store,
      git: runner(box),
      roots: async () => [box.work],
      deniedFolders: () => [],
      homeDirectory: () => box.home,
      now: () => {
        race?.();
        race = undefined;
        return 1;
      },
    });
    await projects.add(plain('clients', clients), 'acme');
    const insert = (id: string, tenant: string, folder: string) => {
      store.database
        .prepare('INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES (?, ?, NULL, ?, 1, 1)')
        .run(id, id, tenant);
      store.database
        .prepare("INSERT INTO project_folders (folder, project_id, kind) VALUES (?, ?, 'folder')")
        .run(folder, id);
    };
    race = () => insert('inner', 'northwind', inner);
    await assert.rejects(projects.move('clients', 'personal'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    assert.equal(projects.show('clients').tenant, 'acme', 'nothing moved');
    // A row from before this rule, whose folder holds the home folder, cannot move either.
    insert('above', 'acme', dirname(box.home));
    await assert.rejects(projects.move('above', 'northwind'), refusedWith('FOLDER_TOO_BROAD'));
  } finally {
    store.close();
  }
});

test('moving is person-only: at the owner, and with no tool', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-project-move-person-');
  await withProjects(box, async (projects, store) => {
    const folder = join(box.work, 'site');
    mkdirSync(folder);
    await projects.add(plain('site', folder), 'acme');
    const deps = controlDeps(box, store);
    const moved = (await projectControl(deps, {
      operation: 'project-move',
      args: { projectId: 'site', tenant: 'northwind' },
      origin: PERSON,
    })) as ProjectV1;
    assert.equal(moved.tenant, 'northwind');
    await assert.rejects(
      projectControl(deps, { operation: 'project-move', args: { projectId: 'site' }, origin: PERSON }),
      (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
    );
    await assert.rejects(
      projectControl(deps, {
        operation: 'project-move',
        args: { projectId: 'site', tenant: 'nowhere' },
        origin: PERSON,
      }),
      refusedWith('WORKSPACE_NOT_FOUND'),
    );
  });
  const mcp = await readFile(new URL('../src/mcp/server.ts', import.meta.url), 'utf8');
  assert.ok(mcp.includes('addTarget'), 'the search must find an operation, or finding none would pass');
  assert.doesNotMatch(mcp, /projectMove|projectAdd|projectUpdate/u);
});

test('project update --workspace takes { projectId } alone, and project add its workspace, through the CLI', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-project-move-cli-');
  try {
    const moved = await cli(
      [
        '--state-dir',
        stateDir,
        '--json',
        'project',
        'update',
        '{"projectId":"site","name":"x"}',
        '--workspace',
        'acme',
      ],
      {},
    );
    assert.notEqual(moved.code, 0);
    assert.match(moved.stderr, /moving a project takes \{ projectId \} alone/u);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

// A worktree root is a place a project reaches, so the folder rule holds it too (WS38, finding 3).

const checkoutOf = (box: Sandbox, id: string, worktreeRoot: string | null = null) => {
  const folder = join(box.work, id);
  if (!existsSync(folder)) repo(box, folder, `https://github.com/example/${id}.git`);
  return {
    folder,
    document: {
      projectId: id,
      name: id,
      repo: `example/${id}`,
      folders: [{ folder, kind: 'checkout', worktreeRoot }],
    },
  };
};

test('a worktree root inside another workspace’s project is refused at add and at update', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-root-inside-');
  await withProjects(box, async (projects) => {
    const clients = join(box.work, 'clients');
    const north = join(clients, 'north-client');
    mkdirSync(north, { recursive: true });
    await projects.add(plain('north-client', north), 'northwind');
    const inside = join(north, 'worktrees');
    const named = checkoutOf(box, 'acme-site', inside);
    await assert.rejects(projects.add(named.document, 'acme'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    assert.throws(() => projects.show('acme-site'), /there is no project/u, 'nothing was added');
    await projects.add(checkoutOf(box, 'acme-two').document, 'acme');
    await assert.rejects(
      projects.update(checkoutOf(box, 'acme-two', inside).document),
      refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'),
    );
    // A root that holds their project is refused as one inside it is.
    await assert.rejects(
      projects.update(checkoutOf(box, 'acme-two', clients).document),
      refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'),
    );
  });
});

test('a default worktree root that is another workspace’s project is refused, whichever came first', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-root-default-');
  await withProjects(box, async (projects) => {
    const first = checkoutOf(box, 'acme-site');
    mkdirSync(`${first.folder}-wt`);
    await projects.add(plain('north-trees', `${first.folder}-wt`), 'northwind');
    await assert.rejects(projects.add(first.document, 'acme'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));

    const second = checkoutOf(box, 'acme-two');
    await projects.add(second.document, 'acme');
    mkdirSync(`${second.folder}-wt`);
    await assert.rejects(
      projects.add(plain('north-two', `${second.folder}-wt`), 'northwind'),
      refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'),
    );
    mkdirSync(join(`${second.folder}-wt`, 'inner'));
    await assert.rejects(
      projects.add(plain('north-inner', join(`${second.folder}-wt`, 'inner')), 'northwind'),
      refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'),
    );
    // Its own workspace may: nesting inside one is allowed.
    assert.equal((await projects.add(plain('acme-trees', `${second.folder}-wt`), 'acme')).tenant, 'acme');
  });
});

test('moving holds the worktree root too: its own, and the other side’s', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-root-move-');
  await withProjects(box, async (projects) => {
    const clients = join(box.work, 'clients');
    mkdirSync(clients);
    await projects.add(plain('clients', clients), 'acme');
    const site = checkoutOf(box, 'acme-site', join(clients, 'trees'));
    await projects.add(site.document, 'acme');
    // Either one leaving the other behind in another workspace would put the worktrees in another client's folder.
    await assert.rejects(projects.move('acme-site', 'northwind'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    await assert.rejects(projects.move('clients', 'northwind'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    assert.equal(projects.show('acme-site').tenant, 'acme', 'nothing moved');

    const beside = checkoutOf(box, 'acme-two');
    await projects.add(beside.document, 'acme');
    mkdirSync(`${beside.folder}-wt`);
    await projects.add(plain('two-trees', `${beside.folder}-wt`), 'acme');
    await assert.rejects(projects.move('acme-two', 'northwind'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    await assert.rejects(projects.move('two-trees', 'northwind'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
  });
});

test('a project added in the moment before the write is seen against worktree roots too', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-root-race-');
  const store = await openEventDatabase({ stateDir: join(box.root, 'state') });
  try {
    await standInSecrets(store.database);
    let race: (() => void) | undefined;
    const projects = new Projects({
      store,
      git: runner(box),
      roots: async () => [box.work],
      deniedFolders: () => [],
      homeDirectory: () => box.home,
      now: () => {
        race?.();
        race = undefined;
        return 1;
      },
    });
    const site = checkoutOf(box, 'acme-site');
    race = () => {
      store.database
        .prepare(
          "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES ('north', 'north', NULL, 'northwind', 1, 1)",
        )
        .run();
      store.database
        .prepare("INSERT INTO project_folders (folder, project_id, kind) VALUES (?, 'north', 'folder')")
        .run(`${site.folder}-wt`);
    };
    await assert.rejects(projects.add(site.document, 'acme'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
  } finally {
    store.close();
  }
});

test('project folder says of another workspace’s worktree root what add will say', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-root-read-');
  await withProjects(box, async (projects) => {
    const site = checkoutOf(box, 'acme-site');
    await projects.add(site.document, 'acme');
    mkdirSync(`${site.folder}-wt`);
    assert.deepEqual(await projects.folder(`${site.folder}-wt`, 'northwind'), {
      state: 'other-workspace',
      project: 'acme-site',
      tenant: 'acme',
    });
    // Its own workspace's: where its checkout makes worktrees is that project's, the nearest that holds it (finding 1).
    assert.deepEqual(await projects.folder(`${site.folder}-wt`, 'acme'), {
      state: 'in-project',
      projectId: 'acme-site',
    });
  });
});

// A person moves a folder and leaves a link, or a session swaps one in: the stored path is no longer the folder (finding 4).

const moveAndLeaveLink = (from: string, to: string): void => {
  renameSync(from, to);
  symlinkSync(to, from);
};

test('another workspace cannot take the real folder a moved project’s path still leads to', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-moved-taken-');
  await withProjects(box, async (projects) => {
    const old = join(box.work, 'old-name');
    const moved = join(box.work, 'new-name');
    mkdirSync(old);
    await projects.add(plain('north-three', old), 'northwind');
    moveAndLeaveLink(old, moved);
    await assert.rejects(projects.add(plain('acme-three', moved), 'acme'), refusedWith('FOLDER_IN_ANOTHER_PROJECT'));
    // Inside it, or around it, a link holds nothing: only the one folder it leads to is spoken for.
    mkdirSync(join(moved, 'docs'));
    assert.equal((await projects.add(plain('acme-docs', join(moved, 'docs')), 'acme')).tenant, 'acme');
  });
});

test('a link planted at a stored folder cannot make a broad or foreign path that project’s', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-moved-swap-');
  await withProjects(box, async (projects) => {
    const north = join(box.work, 'north-two');
    const clients = join(box.work, 'clients');
    mkdirSync(north);
    mkdirSync(join(clients, 'site'), { recursive: true });
    await projects.add(plain('north-two', north), 'northwind');
    rmSync(north, { recursive: true });
    symlinkSync(clients, north);
    // It holds nothing, so what is under where it leads is free, and a move isn't judged by where a link leads.
    assert.equal((await projects.add(plain('site', join(clients, 'site')), 'acme')).tenant, 'acme');
    rmSync(north);
    symlinkSync(box.home, north);
    assert.equal((await projects.move('north-two', 'personal')).tenant, 'personal');
  });
});

test('a project’s folder that is not there still holds its place by its words', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-moved-missing-');
  await withProjects(box, async (projects) => {
    const clients = join(box.work, 'clients');
    const drive = join(clients, 'drive');
    mkdirSync(drive, { recursive: true });
    await projects.add(plain('north', drive), 'northwind');
    // An unplugged drive is not a folder given up: when it is back, it would be inside this.
    rmSync(drive, { recursive: true });
    await assert.rejects(projects.add(plain('over', clients), 'acme'), refusedWith('FOLDER_HOLDS_OTHER_WORKSPACE'));
    assert.deepEqual(await projects.folder(drive, 'acme'), { state: 'not-allowed', why: 'not-whole' });
  });
});

test('project list and project show say a folder has moved or gone, and neither crashes', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-moved-list-');
  await withProjects(box, async (projects, store) => {
    const old = join(box.work, 'old-name');
    const moved = join(box.work, 'new-name');
    const away = join(box.work, 'away');
    const fine = join(box.work, 'fine');
    for (const folder of [old, away, fine]) mkdirSync(folder);
    await projects.add(plain('moved', old), 'acme');
    await projects.add(plain('away', away), 'acme');
    await projects.add(plain('fine', fine), 'acme');
    moveAndLeaveLink(old, moved);
    rmSync(away, { recursive: true });
    const deps = controlDeps(box, store);
    const listed = (await projectControl(deps, { operation: 'projects-list', args: {}, origin: PERSON })) as {
      readonly projects: readonly ProjectV1[];
    };
    const of = (id: string) => listed.projects.find((project) => project.projectId === id);
    assert.deepEqual(of('moved')?.folderProblems, [{ folder: old, state: 'moved', leadsTo: moved }]);
    assert.deepEqual(of('away')?.folderProblems, [{ folder: away, state: 'gone', leadsTo: null }]);
    assert.equal(Object.hasOwn(of('fine') as object, 'folderProblems'), false, 'nothing to say says nothing');
    const shown = (await projectControl(deps, {
      operation: 'project-show',
      args: { projectId: 'moved' },
      origin: PERSON,
    })) as ProjectV1;
    assert.deepEqual(shown.folderProblems, [{ folder: old, state: 'moved', leadsTo: moved }]);
    assertB3ControlContractVectorV1({
      name: 'show',
      request: { operation: 'project-show', args: { projectId: 'moved' } },
      result: shown,
    });
    assertB3ControlContractVectorV1({
      name: 'list',
      request: { operation: 'projects-list', args: {} },
      result: listed,
    });
    // The way out, as the refusal says it: the document copied from `project show`, with the new folder.
    await assert.rejects(projects.update(shown), refusedWith('FOLDER_NOT_REAL'));
    const fixed = await projects.update({ ...shown, folders: [{ folder: moved, kind: 'folder' }] });
    assert.deepEqual(
      fixed.folders.map(({ folder }) => folder),
      [moved],
    );
  });
});

test('project folder says what a moved folder is, on either side of the wall', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-moved-read-');
  await withProjects(box, async (projects) => {
    const old = join(box.work, 'old-name');
    const moved = join(box.work, 'new-name');
    mkdirSync(old);
    await projects.add(plain('site', old), 'acme');
    moveAndLeaveLink(old, moved);
    const said = { state: 'moved', projectId: 'site', folder: old };
    assert.deepEqual(await projects.folder(moved, 'acme'), said);
    assert.deepEqual(await projects.folder(old, 'acme'), said, 'by its old path, which leads there');
    assert.deepEqual(await projects.folder(moved, 'northwind'), {
      state: 'other-workspace',
      project: 'site',
      tenant: 'acme',
    });
  });
});

test('the same folder by another name of the data volume is a system folder here', () => {
  const input = { home: '/example/home', systemFolders: SYSTEM_FOLDERS, denied: [] };
  assert.equal(broadFolderProblem('/System/Volumes/Data', input), 'system');
  assert.equal(broadFolderProblem('/System/Volumes/Data/example/home/work/site', input), 'system');
  assert.equal(broadFolderProblem('/example/home/work/site', input), null, 'its own name is the one to use');
});

// A project from before workspaces that nothing has placed (finding 5): its `personal` is only a column's default.

test('a project nothing has placed says so, in the list and to project folder', { skip: WINDOWS_SKIP }, async () => {
  const box = await sandbox('aev-unplaced-');
  await withProjects(box, async (projects, store) => {
    const old = join(box.work, 'old');
    mkdirSync(old);
    const added = await projects.add(plain('old', old), 'personal');
    assert.equal(Object.hasOwn(added, 'unplaced'), false, 'one a person added is placed');
    store.database.prepare("UPDATE projects SET placed_by = NULL WHERE id = 'old'").run();
    const shown = projects.show('old');
    assert.equal(shown.unplaced, true);
    assertB3ControlContractVectorV1({
      name: 'show',
      request: { operation: 'project-show', args: { projectId: 'old' } },
      result: shown,
    });
    assert.deepEqual(await projects.folder(old, 'personal'), { state: 'not-placed', projectId: 'old' });
    assert.deepEqual(await projects.folder(old, 'acme'), { state: 'not-placed', projectId: 'old' });
  });
});

test('through a real owner: what the owner sees of a moved folder, at the terminal', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-moved-e2e-');
  const stateDir = await shortTempDir('aev-moved-state-');
  const home = await standInHome(box.root);
  const opened = await openEventDatabase({ stateDir });
  await standInSecrets(opened.database);
  opened.close();
  const owner = await startEventOwner({ ...home, stateDir, tickMs: 60_000 });
  try {
    const allowed = await cli([
      '--state-dir',
      stateDir,
      '--json',
      'integration',
      'set',
      'agent-sessions',
      '--allow-folder',
      box.work,
    ]);
    assert.equal(allowed.code, 0, allowed.stderr);
    const old = join(box.work, 'old-name');
    const moved = join(box.work, 'new-name');
    mkdirSync(old);
    const added = await cli(['--state-dir', stateDir, '--json', 'project', 'add', '-'], {
      stdin: JSON.stringify(plain('site', old)),
    });
    assert.equal(added.code, 0, added.stderr);
    moveAndLeaveLink(old, moved);
    const listed = await cli(['--state-dir', stateDir, '--json', 'projects', 'list']);
    assert.equal(listed.code, 0, listed.stderr);
    const [project] = (JSON.parse(listed.stdout) as { projects: ProjectV1[] }).projects;
    assert.deepEqual(project?.folderProblems, [{ folder: old, state: 'moved', leadsTo: moved }]);
    // Copying what it shows back, as the person would, is refused with the path to give; and that path is taken.
    const refused = await cli(['--state-dir', stateDir, '--json', 'project', 'update', '-'], {
      stdin: JSON.stringify(project),
    });
    assert.notEqual(refused.code, 0);
    assert.ok(refused.stderr.includes(moved), refused.stderr);
    const fixed = await cli(['--state-dir', stateDir, '--json', 'project', 'update', '-'], {
      stdin: JSON.stringify({ ...project, folders: [{ folder: moved, kind: 'folder' }] }),
    });
    assert.equal(fixed.code, 0, fixed.stderr);
    const after = await cli(['--state-dir', stateDir, '--json', 'project', 'show', 'site']);
    assert.equal(Object.hasOwn(JSON.parse(after.stdout) as object, 'folderProblems'), false);
  } finally {
    await owner.stop();
    await rm(stateDir, { recursive: true, force: true });
    await rm(box.root, { recursive: true, force: true });
  }
});

// A folder held by two workspaces (WS38): what no command makes, if it stands anyway, the person is told.

test('project list says a folder is held by two workspaces, naming neither, and project folder says what the wall says', {
  skip: WINDOWS_SKIP,
}, async () => {
  const box = await sandbox('aev-two-workspaces-');
  await withProjects(box, async (projects, store) => {
    const outer = join(box.work, 'outer');
    const inner = join(outer, 'inner');
    const beside = join(outer, 'beside');
    mkdirSync(inner, { recursive: true });
    mkdirSync(beside);
    await projects.add(plain('outer', outer), 'personal');
    await projects.add(plain('inner', inner), 'personal');
    const deps = controlDeps(box, store);
    const list = async () =>
      (
        (await projectControl(deps, { operation: 'projects-list', args: {}, origin: PERSON })) as {
          readonly projects: readonly ProjectV1[];
        }
      ).projects;
    for (const project of await list())
      assert.equal(Object.hasOwn(project, 'folderProblems'), false, 'a nest inside one workspace is allowed');
    store.database.prepare("UPDATE projects SET tenant = 'acme' WHERE id = 'inner'").run();
    const listed = await list();
    const problems = (id: string) => listed.find((project) => project.projectId === id)?.folderProblems;
    assert.deepEqual(problems('outer'), [{ folder: outer, state: 'two-workspaces', leadsTo: null }]);
    assert.deepEqual(problems('inner'), [{ folder: inner, state: 'two-workspaces', leadsTo: null }]);
    assertB3ControlContractVectorV1({
      name: 'list',
      request: { operation: 'projects-list', args: {} },
      result: { projects: listed },
    });
    // The person's own read of a folder agrees with the wall on each side, and this read may name the other project.
    assert.deepEqual(await projects.folder(inner, 'acme'), {
      state: 'other-workspace',
      project: 'outer',
      tenant: 'personal',
    });
    assert.deepEqual(await projects.folder(inner, 'personal'), {
      state: 'other-workspace',
      project: 'inner',
      tenant: 'acme',
    });
    assert.deepEqual(await projects.folder(outer, 'personal'), {
      state: 'other-workspace',
      project: 'inner',
      tenant: 'acme',
    });
    assert.deepEqual(await projects.folder(beside, 'personal'), { state: 'in-project', projectId: 'outer' });
  });
});
