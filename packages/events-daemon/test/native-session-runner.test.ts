import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { throwawayVm } from '../../../test/helpers/throwaway-vm.mjs';
import {
  NATIVE_SESSION_ALLOWED_TOOLS,
  type NativeSessionMode,
  nativeSessionName,
  nativeTurnFlags,
} from '../src/domain/native-session.ts';
import {
  NativeSessionRunner,
  type NativeTurnSpec,
  nativeRuntimeRoot,
  ownTemporaryFolder,
  runtimeRootFolder,
} from '../src/runtime/native-session-runner.ts';
import type { Directory } from '../src/runtime/subscription-judge.ts';
import { shortTempDir } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * One native turn (design 2026-11-21 §7.4, §14 item 1), run against a stand-in `claude` (`fixtures/native-claude.mjs`)
 * under a throwaway home: it prints the recorded stream-json lines a scenario gives, records the flags, settings and
 * server file it was given, and can crash, hang or ignore SIGTERM. No real program, no sign-in. Every process a test
 * starts carries a marker the runner sweeps (on a throwaway VM; see `REAL_WATCHDOG`), and each test removes its folder
 * in a `finally`.
 */

const POSIX_ONLY: string | false = process.platform === 'win32' && 'native sessions run on macOS and Linux only';
const STAND_IN = pathToFileURL(join(import.meta.dirname, 'fixtures', 'native-claude.mjs')).href;
/**
 * The real watchdog and the real sweep send group kills and signal pids found by `ps`: on a throwaway VM only (owner's
 * rule, 2026-11-27). Everywhere else each turn runs under `fixtures/native-watchdog-stand-in.ts` — the real watchdog's
 * logic, ending its program by the handle it holds — and the sweep after it is recorded, not run. The watchdog's own
 * group kill and sweep are proven with stand-ins in `native-turn-watchdog.test.ts`.
 */
const REAL_WATCHDOG = throwawayVm();
const STAND_IN_WATCHDOG = fileURLToPath(new URL('./fixtures/native-watchdog-stand-in.ts', import.meta.url));
const NO_DIRECTORY: Directory = {
  dscl: () => Promise.reject(new Error('no directory in tests')),
  dsmemberutil: () => Promise.reject(new Error('no directory in tests')),
};
const SERVER = { command: '/usr/local/bin/agent-events', args: ['mcp', '--session'] };

interface Rig {
  readonly root: string;
  readonly bin: string;
  readonly home: string;
  readonly work: string;
  readonly worktree: string;
  readonly runtime: string;
  readonly close: () => Promise<void>;
}

async function rig(): Promise<Rig> {
  const root = await realpath(await shortTempDir('aev-ns-'));
  await chmod(root, 0o700);
  const at = (name: string) => join(root, name);
  for (const name of ['bin', 'home', 'work', 'work/acme-site-wt/ns-4f2a91c0', 'runtime'])
    await mkdir(at(name), { recursive: true, mode: 0o700 });
  for (const name of ['bin']) await chmod(at(name), 0o755);
  await writeFile(join(at('bin'), 'claude'), `#!${process.execPath}\nimport(${JSON.stringify(STAND_IN)});\n`, {
    mode: 0o755,
  });
  return {
    root,
    bin: at('bin'),
    home: at('home'),
    work: at('work'),
    worktree: at('work/acme-site-wt/ns-4f2a91c0'),
    runtime: at('runtime'),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

function runner(r: Rig) {
  return new NativeSessionRunner({
    env: {
      HOME: r.home,
      PATH: r.bin,
      USER: 'jo',
      LOGNAME: 'jo',
      LANG: 'en_GB.UTF-8',
      ANTHROPIC_API_KEY: 'not-a-real-secret',
      NODE_OPTIONS: '--inspect',
    },
    temporary: [],
    candidates: [],
    directory: NO_DIRECTORY,
    graceMs: 300,
    ...(REAL_WATCHDOG ? {} : { watchdog: STAND_IN_WATCHDOG, endMarked: async () => 0 }),
  });
}

const TOOLS: Record<NativeSessionMode, readonly string[]> = {
  plan: ['Read', 'Grep', 'Glob'],
  manual: ['Read', 'Grep', 'Glob', 'Edit', 'Write'],
  acceptEdits: ['Read', 'Grep', 'Glob', 'Edit', 'Write'],
};
const PERMISSION: Record<NativeSessionMode, string> = { plan: 'plan', manual: 'dontAsk', acceptEdits: 'acceptEdits' };

function init(mode: NativeSessionMode, overrides: Record<string, unknown> = {}) {
  return {
    type: 'system',
    subtype: 'init',
    cwd: '{{cwd}}',
    session_id: '{{session}}',
    tools: [...TOOLS[mode], ...NATIVE_SESSION_ALLOWED_TOOLS, 'ListMcpResourcesTool', 'ReadMcpResourceTool'],
    mcp_servers: [{ name: 'agentcomms', status: 'connected' }],
    plugins: [
      { name: 'cc-plugin-agents-md', path: 'builtin', source: 'cc-plugin-agents-md@builtin' },
      { name: 'cc-plugin-plugin-authoring', path: 'builtin', source: 'cc-plugin-plugin-authoring@builtin' },
    ],
    skills: [],
    slash_commands: [],
    agents: ['claude', 'general-purpose', 'Explore', 'Plan'],
    permissionMode: PERMISSION[mode],
    ...overrides,
  };
}

const ASSISTANT = {
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'mcp__agentcomms__events_lane_item', input: {} }] },
};
function result(overrides: Record<string, unknown> = {}) {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Done.',
    session_id: '{{session}}',
    ...overrides,
  };
}

async function scenario(r: Rig, value: Record<string, unknown>): Promise<void> {
  await writeFile(join(r.home, 'scenario.json'), JSON.stringify(value));
}

function spec(r: Rig, overrides: Partial<NativeTurnSpec> = {}): NativeTurnSpec {
  return {
    sessionId: randomUUID(),
    resume: false,
    mode: 'manual',
    name: nativeSessionName('client-asks', 'run_4f2a91c0deadbeef'),
    worktree: r.worktree,
    prompt: '[Agent Comms] The workflow client-asks gives you item q_4f2a91c0.',
    report: null,
    token: randomBytes(32).toString('hex'),
    marker: randomBytes(16).toString('hex'),
    deadlineMs: 30_000,
    importsOutside: [],
    memoryFolder: null,
    sessionRoots: [r.work],
    ...overrides,
  };
}

async function records(r: Rig): Promise<Record<string, unknown>[]> {
  const names = (await readdir(r.home)).filter((name) => /^record-\d+\.json$/u.test(name)).sort();
  return Promise.all(names.map(async (name) => JSON.parse(await readFile(join(r.home, name), 'utf8'))));
}

const place = (r: Rig) => ({ runtimeRoot: r.runtime, server: SERVER });

test('a turn runs the checked program under its watchdog, with exactly its flags, files and environment', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  const r = await rig();
  try {
    await scenario(r, {
      lines: [
        init('manual'),
        ASSISTANT,
        result({ structured_output: { outcome: 'done', summary: 'Quoted 3 items.' } }),
      ],
    });
    const turn = spec(r, { report: ['done', 'needs-the-person'] });
    const ended = await runner(r).turn(turn, place(r));
    assert.deepEqual(ended, {
      kind: 'ended',
      outcome: 'completed',
      reason: null,
      report: { outcome: 'done', summary: 'Quoted 3 items.' },
      denials: [],
      counts: { events: 3, bytes: (ended as { counts: { bytes: number } }).counts.bytes, toolUses: 1 },
    });
    const [record] = await records(r);
    assert.ok(record !== undefined);
    const runtime = join(r.runtime, turn.sessionId);
    assert.deepEqual(
      record.argv,
      nativeTurnFlags({
        mode: 'manual',
        session: { id: turn.sessionId, resume: false },
        name: turn.name,
        settingsPath: join(runtime, 'settings.json'),
        mcpConfigPath: join(runtime, 'mcp.json'),
        report: ['done', 'needs-the-person'],
      }),
    );
    assert.equal(record.cwd, r.worktree);
    assert.equal(record.stdin, turn.prompt);
    const env = record.env as Record<string, string>;
    // macOS's CoreFoundation adds its text encoding to every process it starts, whatever its parent passed.
    assert.deepEqual(
      Object.keys(env)
        .filter((key) => key !== '__CF_USER_TEXT_ENCODING')
        .sort(),
      [
        'AGENTCOMMS_TURN',
        'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
        'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
        'HOME',
        'LANG',
        'LOGNAME',
        'PATH',
        'TMPDIR',
        'USER',
      ],
    );
    assert.equal(env.AGENTCOMMS_TURN, turn.marker);
    assert.equal(env.TMPDIR, join(runtime, 'tmp'));
    assert.equal(env.PATH, `/usr/bin:/bin:/usr/sbin:/sbin:${r.bin}`);
    // The token is in the server entry's env alone: never an argument, never the turn's environment.
    const all = JSON.stringify({ argv: record.argv, env });
    assert.ok(!all.includes(turn.token));
    const mcp = JSON.parse(record.mcp as string);
    assert.equal(mcp.mcpServers.agentcomms.env.AGENTCOMMS_SESSION_TOKEN, turn.token);
    const settings = JSON.parse(record.settings as string);
    assert.equal(settings.permissions.defaultMode, 'dontAsk');
    assert.equal(settings.autoMemoryDirectory, join(runtime, 'memory'));
    // The server file, which holds the token, is gone with its turn; the temporary folder is emptied.
    assert.deepEqual((await readdir(runtime)).sort(), ['memory', 'settings.json', 'tmp']);
    assert.equal((await readFile(join(r.home, 'versions'), 'utf8')).trim(), 'asked');
  } finally {
    await r.close();
  }
});

test('a resumed turn passes --resume, and a turn without report keeps no report', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  const r = await rig();
  try {
    await scenario(r, { lines: [init('plan'), result({ structured_output: { outcome: 'done', summary: 'x' } })] });
    const ended = await runner(r).turn(spec(r, { mode: 'plan', resume: true }), place(r));
    assert.equal(ended.kind === 'ended' && ended.outcome, 'completed');
    assert.equal(ended.kind === 'ended' && ended.report, null);
    const [record] = await records(r);
    assert.ok(record !== undefined && (record.argv as string[]).includes('--resume'));
  } finally {
    await r.close();
  }
});

for (const [what, lines] of [
  [
    'a start-up with a shell tool',
    [init('manual', { tools: [...TOOLS.manual, ...NATIVE_SESSION_ALLOWED_TOOLS, 'Bash'] }), result()],
  ],
  [
    'a start-up in Claude Code’s default mode: the settings did not load',
    [init('manual', { permissionMode: 'default' }), result()],
  ],
  [
    'a start-up with another MCP server',
    [
      init('manual', {
        mcp_servers: [
          { name: 'agentcomms', status: 'connected' },
          { name: 'github', status: 'connected' },
        ],
      }),
      result(),
    ],
  ],
  ['anything said before the start-up', [ASSISTANT, init('manual'), result()]],
] as const)
  test(`${what} stops the turn there (SETUP_UNEXPECTED)`, { skip: POSIX_ONLY, timeout: 60_000 }, async () => {
    const r = await rig();
    try {
      await scenario(r, { lines, behaviour: 'hang' });
      const started = Date.now();
      const ended = await runner(r).turn(spec(r), place(r));
      assert.equal(ended.kind, 'ended');
      assert.equal(ended.kind === 'ended' && ended.reason, 'SETUP_UNEXPECTED');
      assert.equal(ended.kind === 'ended' && ended.outcome, 'failed');
      assert.ok(Date.now() - started < 20_000, 'stopped long before its deadline');
      const [record] = await records(r);
      assert.throws(() => process.kill(record?.pid as number, 0), 'the stand-in is gone');
    } finally {
      await r.close();
    }
  });

test('the deadline stops a turn that hangs, and one that ignores SIGTERM (TURN_DEADLINE)', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  for (const behaviour of ['hang', 'stubborn']) {
    const r = await rig();
    try {
      await scenario(r, { lines: [init('manual')], behaviour });
      const ended = await runner(r).turn(spec(r, { deadlineMs: 1_500 }), place(r));
      assert.equal(ended.kind === 'ended' && ended.reason, 'TURN_DEADLINE', behaviour);
      assert.equal(ended.kind === 'ended' && ended.outcome, 'stopped');
      const [record] = await records(r);
      assert.throws(() => process.kill(record?.pid as number, 0), 'the stand-in is gone');
    } finally {
      await r.close();
    }
  }
});

test('Stop ends a running turn (STOPPED_BY_YOU)', { skip: POSIX_ONLY, timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    await scenario(r, { lines: [init('manual')], behaviour: 'hang' });
    const stop = new AbortController();
    const turn = runner(r).turn(
      spec(r, { signal: stop.signal, onStarted: () => setTimeout(() => stop.abort(), 700) }),
      place(r),
    );
    const ended = await turn;
    assert.equal(ended.kind === 'ended' && ended.reason, 'STOPPED_BY_YOU');
    assert.equal(ended.kind === 'ended' && ended.outcome, 'stopped');
    const [record] = await records(r);
    assert.throws(() => process.kill(record?.pid as number, 0));
  } finally {
    await r.close();
  }
});

test('a Stop that lands while the turn is prepared, or as its program starts, still holds (H1)', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  // A Stop just after the runner's first look at the signal, while it finds the program, asks its version and writes
  // its files: the signal reads "not stopped" once, then is stopped, before any listener is on it.
  {
    const r = await rig();
    try {
      await scenario(r, { lines: [init('manual')], behaviour: 'hang' });
      const stop = new AbortController();
      let reads = 0;
      const signal = new Proxy(stop.signal, {
        get(target, property) {
          if (property === 'aborted') {
            reads += 1;
            const was = target.aborted;
            if (reads === 1) stop.abort();
            return was;
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const begun = Date.now();
      const ended = await runner(r).turn(spec(r, { signal, deadlineMs: 6_000 }), place(r));
      // Nothing started, so it is not one of the session's turns: refused, by the Stop.
      assert.deepEqual(ended, { kind: 'refused', reason: 'STOPPED_BY_YOU' }, 'a Stop before the start holds');
      assert.ok(Date.now() - begun < 5_000, 'it never ran to its deadline');
      assert.deepEqual(await records(r), [], 'the program never started');
      // And one already given before the turn is asked for at all.
      assert.deepEqual(await runner(r).turn(spec(r, { signal: stop.signal }), place(r)), {
        kind: 'refused',
        reason: 'STOPPED_BY_YOU',
      });
      assert.deepEqual(await records(r), []);
    } finally {
      await r.close();
    }
  }
  // A Stop told as the program starts, before the runner listens for one.
  {
    const r = await rig();
    try {
      await scenario(r, { lines: [init('manual')], behaviour: 'hang' });
      const stop = new AbortController();
      const begun = Date.now();
      const ended = await runner(r).turn(
        spec(r, { signal: stop.signal, deadlineMs: 6_000, onStarted: () => stop.abort() }),
        place(r),
      );
      assert.equal(ended.kind === 'ended' && ended.reason, 'STOPPED_BY_YOU', 'a Stop as it starts holds');
      assert.ok(Date.now() - begun < 5_000, 'it never ran to its deadline');
      for (const record of await records(r)) assert.throws(() => process.kill(record.pid as number, 0));
    } finally {
      await r.close();
    }
  }
});

test('a version not checked runs nothing; the program is never taken from a folder a session may work in', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  const r = await rig();
  try {
    await scenario(r, { version: '2.1.320 (Claude Code)', lines: [init('manual'), result()] });
    assert.deepEqual(await runner(r).turn(spec(r), place(r)), {
      kind: 'refused',
      reason: 'PROGRAM_VERSION_NOT_CHECKED',
    });
    assert.deepEqual(await records(r), []);
    await scenario(r, { lines: [init('manual'), result()] });
    assert.deepEqual(await runner(r).turn(spec(r, { sessionRoots: [r.root] }), place(r)), {
      kind: 'refused',
      reason: 'PROGRAM_UNAVAILABLE',
    });
    assert.deepEqual(await records(r), []);
    const check = await runner(r).check([r.work]);
    assert.equal(check.ok, true);
  } finally {
    await r.close();
  }
});

test('a failed result is NOT_SIGNED_IN or PROGRAM_FAILED; refused tool uses are kept', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  const r = await rig();
  try {
    await scenario(r, {
      lines: [
        init('manual'),
        result({ is_error: true, subtype: 'error_during_execution', result: 'Not logged in · Please run /login' }),
      ],
    });
    let ended = await runner(r).turn(spec(r), place(r));
    assert.equal(ended.kind === 'ended' && ended.reason, 'NOT_SIGNED_IN');
    await scenario(r, { lines: [init('manual')], exit: 1 });
    ended = await runner(r).turn(spec(r), place(r));
    assert.equal(ended.kind === 'ended' && ended.reason, 'PROGRAM_FAILED');
    await scenario(r, {
      lines: [
        init('manual'),
        result({
          permission_denials: [
            { tool_name: 'Edit', tool_use_id: 'toolu_2', tool_input: { file_path: `${r.worktree}/package.json` } },
          ],
        }),
      ],
    });
    ended = await runner(r).turn(spec(r), place(r));
    assert.equal(ended.kind === 'ended' && ended.outcome, 'completed');
    assert.deepEqual(ended.kind === 'ended' && ended.denials, [{ tool: 'Edit', path: `${r.worktree}/package.json` }]);
    await scenario(r, { lines: [init('manual')], hugeLine: true, behaviour: 'hang' });
    ended = await runner(r).turn(spec(r), place(r));
    assert.equal(ended.kind === 'ended' && ended.reason, 'PROGRAM_FAILED', 'a line past 1 MiB');
  } finally {
    await r.close();
  }
});

test('Claude Code’s memory folder changed during a turn is named, never put back, and the turn goes on (M4)', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  const r = await rig();
  try {
    // The repository's memory folder, shared by every worktree of it: the person's own Claude Code writes it, here
    // while the turn runs (the stand-in plants a note in it, as the person's session in another worktree would).
    const memory = join(r.home, '.claude', 'projects', '-work-acme-site', 'memory');
    await mkdir(memory, { recursive: true });
    await writeFile(join(memory, 'notes.md'), 'kept\n');
    await scenario(r, { lines: [init('manual'), result()], writeMemory: memory });
    const ended = await runner(r).turn(spec(r, { memoryFolder: memory }), place(r));
    assert.equal(ended.kind === 'ended' && ended.outcome, 'completed');
    assert.equal(ended.kind === 'ended' && ended.reason, null);
    assert.deepEqual(ended.kind === 'ended' && ended.memoryChanged, ['MEMORY.md']);
    // Nothing of the person's is deleted or put back.
    assert.deepEqual((await readdir(memory)).sort(), ['MEMORY.md', 'notes.md']);
    assert.equal(await readFile(join(memory, 'MEMORY.md'), 'utf8'), 'planted\n');
    assert.equal(await readFile(join(memory, 'notes.md'), 'utf8'), 'kept\n');
    // Untouched, it names nothing.
    await scenario(r, { lines: [init('manual'), result()] });
    const again = await runner(r).turn(spec(r, { memoryFolder: memory }), place(r));
    assert.equal(again.kind === 'ended' && again.outcome, 'completed');
    assert.equal(again.kind === 'ended' && again.memoryChanged, undefined);
  } finally {
    await r.close();
  }
});

test('the runtime root is in a folder of this user’s alone, never /tmp, where another user could make it first', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    const uid = process.getuid?.() ?? -1;
    const own = join(r.root, 'own-tmp');
    await mkdir(own, { mode: 0o700 });
    const shared = join(r.root, 'shared-tmp');
    await mkdir(shared);
    await chmod(shared, 0o1777);
    const home = '/example/jo';
    // macOS gives each user a temporary folder of their own: used when TMPDIR names one.
    assert.equal(ownTemporaryFolder(uid, { env: { TMPDIR: `${own}/` }, home, platform: 'darwin' }), own);
    // No TMPDIR: never the shared /tmp, but this user's own caches.
    assert.equal(ownTemporaryFolder(uid, { env: {}, home, platform: 'darwin' }), '/example/jo/Library/Caches');
    assert.notEqual(
      nativeRuntimeRoot(uid, ownTemporaryFolder(uid, { env: {}, home, platform: 'darwin' })),
      `/tmp/agentcomms-native-${uid}`,
    );
    // A TMPDIR others may write in, even sticky as /tmp is, or one not absolute: the same.
    for (const TMPDIR of [shared, '/tmp', 'relative/tmp'])
      assert.equal(
        ownTemporaryFolder(uid, { env: { TMPDIR }, home, platform: 'darwin' }),
        '/example/jo/Library/Caches',
        TMPDIR,
      );
    // Elsewhere: the runtime folder the login gives this user, else ~/.cache.
    assert.equal(ownTemporaryFolder(uid, { env: { XDG_RUNTIME_DIR: own }, home, platform: 'linux' }), own);
    assert.equal(
      ownTemporaryFolder(uid, { env: { XDG_RUNTIME_DIR: shared }, home, platform: 'linux' }),
      '/example/jo/.cache',
    );
    assert.equal(ownTemporaryFolder(uid, { env: {}, home, platform: 'linux' }), '/example/jo/.cache');
    // A folder of another user's is not this user's own: as one owned by nobody here would be.
    assert.equal(
      ownTemporaryFolder(uid + 1, { env: { TMPDIR: own }, home, platform: 'darwin' }),
      '/example/jo/Library/Caches',
    );
  } finally {
    await r.close();
  }
});

test('the runtime root is made and checked at every level: a link, a loose mode or an open parent is refused (M4)', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  const r = await rig();
  try {
    const uid = process.getuid?.() ?? -1;
    assert.equal(nativeRuntimeRoot(uid, '/example/tmp'), `/example/tmp/agentcomms-native-${uid}`);
    const made = await runtimeRootFolder(join(r.root, 'made'), uid);
    assert.equal(made, join(r.root, 'made'));
    assert.equal((await lstat(join(r.root, 'made'))).mode & 0o777, 0o700);
    // A link where the root goes, to a folder a session works in: refused, and never followed.
    await symlink(r.work, join(r.root, 'linked'));
    assert.equal(await runtimeRootFolder(join(r.root, 'linked'), uid), null);
    // One left loose (0755): refused, never repaired.
    await mkdir(join(r.root, 'loose'));
    await chmod(join(r.root, 'loose'), 0o755);
    assert.equal(await runtimeRootFolder(join(r.root, 'loose'), uid), null);
    assert.equal((await lstat(join(r.root, 'loose'))).mode & 0o777, 0o755);
    // A parent anyone may write in: refused unless sticky, as the shared temporary folder is.
    const open = join(r.root, 'open');
    await mkdir(open);
    await chmod(open, 0o777);
    assert.equal(await runtimeRootFolder(join(open, 'root'), uid), null);
    await chmod(open, 0o1777);
    assert.equal(await runtimeRootFolder(join(open, 'root'), uid), join(open, 'root'));
    // A turn whose root is refused runs nothing; nor one whose root is inside a folder kept from sessions.
    await scenario(r, { lines: [init('manual'), result()] });
    assert.deepEqual(await runner(r).turn(spec(r), { runtimeRoot: join(r.root, 'loose'), server: SERVER }), {
      kind: 'refused',
      reason: 'PROGRAM_UNAVAILABLE',
    });
    assert.deepEqual(await runner(r).turn(spec(r, { keptOutFolders: [r.root] }), place(r)), {
      kind: 'refused',
      reason: 'PROGRAM_UNAVAILABLE',
    });
    assert.deepEqual(await records(r), []);
  } finally {
    await r.close();
  }
});
