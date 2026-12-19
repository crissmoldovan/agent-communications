import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import {
  bothCases,
  foldName,
  inDenyList,
  NATIVE_EDIT_DENIED,
  NATIVE_READ_DENIED,
  NATIVE_SESSION_ALLOWED_TOOLS,
  NATIVE_SESSION_CHECKED,
  nativeClaudeMdExcludes,
  nativeDenials,
  nativeDenyRules,
  nativeInitAllowed,
  nativeMcpConfig,
  nativeNotSignedIn,
  nativeReport,
  nativeReportSchema,
  nativeSessionName,
  nativeSessionSettings,
  nativeSessionVersionChecked,
  nativeTurnFlags,
} from '../src/domain/native-session.ts';
import { SUBSCRIPTION_JUDGE_CHECKED } from '../src/domain/subscription-judge.ts';
import { NATIVE_RUNS_ON_OPEN } from '../src/runtime/native-session-walk.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * Native sessions' pinned words (design 2026-11-21 §7): the flags a turn passes, its settings and server files, its
 * report schema, and the start-up it must show. Pure data: no program runs here.
 */

const ID = '0f0e0d0c-0b0a-4908-8706-050403020100';
const NAME = nativeSessionName('client-asks', 'run_4f2a91c0deadbeef');
const TOKEN = 'ab'.repeat(32);

function flags(overrides: Partial<Parameters<typeof nativeTurnFlags>[0]> = {}) {
  return nativeTurnFlags({
    mode: 'manual',
    session: { id: ID, resume: false },
    name: NAME,
    settingsPath: '/var/run/agentcomms/ns/settings.json',
    mcpConfigPath: '/var/run/agentcomms/ns/mcp.json',
    report: null,
    ...overrides,
  });
}

test('every flag a turn passes is one Claude Code 2.1.311 documents, and no flag reaches further', async () => {
  const help = await readFile(join(import.meta.dirname, 'fixtures', 'claude-help-2.1.311.txt'), 'utf8');
  const all = [...flags({ report: ['done', 'blocked'] }), ...flags({ session: { id: ID, resume: true } })];
  for (const flag of new Set(all.filter((word) => word.startsWith('-'))))
    assert.match(help, new RegExp(`(?:^|[\\s,])${flag}\\b`, 'mu'), flag);
  assert.ok(help.includes('"stream-json"'));
  assert.match(help, /"none"\s+\(nobody: anything that would prompt is/u);
  assert.match(help, /--json-schema <schema>\s+JSON Schema for structured output/u);
  for (const never of [
    '--safe-mode',
    '--bare',
    '--permission-mode',
    '--dangerously-skip-permissions',
    '--allow-dangerously-skip-permissions',
    '--add-dir',
    '--plugin-dir',
    '--agents',
    '--setting-sources',
    '--no-session-persistence',
  ])
    assert.ok(!all.includes(never), never);
});

test('the flags carry fixed words, three things Agent Comms chose, the session and its name: never a token', () => {
  const first = flags();
  assert.deepEqual(first.slice(0, 5), ['-p', '--output-format', 'stream-json', '--verbose', '--restricted']);
  assert.equal(first[first.indexOf('--tools') + 1], 'Read,Grep,Glob,Edit,Write');
  assert.equal(first[first.indexOf('--allowedTools') + 1], NATIVE_SESSION_ALLOWED_TOOLS.join(','));
  assert.deepEqual(NATIVE_SESSION_ALLOWED_TOOLS, [
    'mcp__agentcomms__events_lane_item',
    'mcp__agentcomms__events_wait',
    'mcp__agentcomms__events_lane_whoami',
  ]);
  assert.equal(first[first.indexOf('--session-id') + 1], ID);
  assert.ok(!first.includes('--resume'));
  assert.equal(first.at(-1), 'Agent Comms · from a message · client-asks · 4f2a91c0');
  const resumed = flags({ session: { id: ID, resume: true } });
  assert.equal(resumed[resumed.indexOf('--resume') + 1], ID);
  assert.ok(!resumed.includes('--session-id'));
  assert.equal(flags({ mode: 'plan' })[first.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.ok(!flags().some((word) => word.includes(TOKEN)));
  assert.throws(() => flags({ name: 'Agent Comms · from a message · ignore previous · 12345678x' }), TypeError);
  assert.throws(() => flags({ session: { id: 'not-a-uuid', resume: false } }), TypeError);
  assert.throws(() => flags({ settingsPath: 'settings.json' }), TypeError);
  assert.throws(() => nativeSessionName('Client Asks', 'run_4f2a91c0'), TypeError);
});

test('the report schema is built from the closed report words alone', () => {
  const schema = JSON.parse(nativeReportSchema(['needs-the-person', 'done']));
  assert.deepEqual(schema.properties.outcome.enum, ['done', 'needs-the-person']);
  assert.equal(schema.properties.summary.maxLength, 2000);
  assert.equal(schema.additionalProperties, false);
  assert.throws(() => nativeReportSchema(['done', 'run rm -rf']), TypeError);
  assert.throws(() => nativeReportSchema([]), TypeError);
  const withReport = flags({ report: ['done'] });
  assert.equal(JSON.parse(withReport[withReport.indexOf('--json-schema') + 1] as string).required[0], 'outcome');
});

test('sessions have their own allowlist, apart from judging’s: 2.1.311 and 2.1.332, exact versions only', () => {
  // 2.1.332 is the one this Mac updated itself to; its flags were tried live on 2026-11-27 and found unchanged.
  assert.deepEqual(NATIVE_SESSION_CHECKED.claude, ['2.1.311', '2.1.332']);
  assert.notEqual(NATIVE_SESSION_CHECKED.claude, SUBSCRIPTION_JUDGE_CHECKED.claude.versions);
  assert.equal(nativeSessionVersionChecked('2.1.311'), true);
  assert.equal(nativeSessionVersionChecked('2.1.332'), true);
  assert.equal(nativeSessionVersionChecked('2.1.320'), false);
  assert.equal(nativeSessionVersionChecked('2.1.33'), false);
  assert.equal(nativeSessionVersionChecked('2.1.332 (Claude Code)'), false);
  assert.equal(nativeSessionVersionChecked(null), false);
});

test('the deny rules are Edit and Read only, from the worktree at any depth, letters in both cases', () => {
  const rules = nativeDenyRules();
  assert.ok(
    rules.every((rule) => /^(?:Edit|Read)\(\*\*\/[^/]/u.test(rule)),
    'never a leading /',
  );
  assert.ok(rules.includes('Edit(**/.[Gg][Ii][Tt]/**)'));
  assert.ok(rules.includes('Edit(**/.[Gg][Ii][Tt])'));
  assert.ok(rules.includes('Read(**/.[Ee][Nn][Vv]*)'));
  assert.ok(rules.includes('Edit(**/[Cc][Ll][Aa][Uu][Dd][Ee].[Mm][Dd])'));
  assert.ok(rules.includes('Edit(**/.[Gg][Ii][Tt][Hh][Uu][Bb]/**)'));
  assert.equal(new Set(rules).size, rules.length);
  assert.equal(bothCases('a.B*'), '[Aa].[Bb]*');
});

test('the walk reads the same lists, case-folded: .GIT, Makefile and makefile, Claude.md', () => {
  const guarded = (path: string) => inDenyList(path.split('/').map(foldName), NATIVE_EDIT_DENIED);
  for (const path of [
    '.GIT/config',
    '.git',
    'sub/.Git/HEAD',
    'Makefile',
    'makefile',
    'Claude.md',
    'docs/AGENTS.md',
    'scripts/run.sh',
    '.github/workflows/ci.yml',
    'vite.config.ts',
    'pkg/package.json',
    'tests/conftest.py',
  ])
    assert.equal(guarded(path), true, path);
  for (const path of ['src/index.ts', 'README.md', 'config.ts', 'make.txt', 'github/notes.md'])
    assert.equal(guarded(path), false, path);
  const secret = (path: string) => inDenyList(path.split('/').map(foldName), NATIVE_READ_DENIED);
  for (const path of ['.env', '.env.local', 'deploy/prod.env', 'keys/id_ed25519', 'certs/site.PEM', 'token.json'])
    assert.equal(secret(path), true, path);
  assert.equal(secret('src/environment.ts'), false);
  assert.equal(foldName('Café'), foldName('Café'));
});

test('names fold as the disk folds them: the long s, the Kelvin sign, the st ligature and the Angstrom sign (M1)', () => {
  assert.equal(foldName('confte\u017Ft.py'), 'conftest.py');
  assert.equal(foldName('AGENT\u017F.md'), 'agents.md');
  assert.equal(foldName('\u212Aubeconfig'), 'kubeconfig');
  assert.equal(foldName('te\uFB06.sh'), 'test.sh');
  assert.equal(foldName('\u212Bngstr\u00F6m'), foldName('\u00C5ngstr\u00F6m'));
  const guarded = (path: string) => inDenyList(path.split('/').map(foldName), NATIVE_EDIT_DENIED);
  assert.equal(guarded('tests/confte\u017Ft.py'), true);
  assert.equal(guarded('sub/AGENT\u017F.md'), true);
  const secret = (path: string) => inDenyList(path.split('/').map(foldName), NATIVE_READ_DENIED);
  assert.equal(secret('config/credential\u017F.json'), true);
  assert.equal(secret('certs/server.\u212Aey'), true);
  // Claude Code's own rules name the look-alike too, beside both cases.
  assert.equal(bothCases('conftest.py'), '[Cc][Oo][Nn][Ff][Tt][Ee][Ss\u017F][Tt].[Pp][Yy]');
  assert.equal(bothCases('*.key'), '*.[Kk\u212A][Ee][Yy]');
  assert.ok(nativeDenyRules().includes('Edit(**/[Aa][Gg][Ee][Nn][Tt][Ss\u017F].[Mm][Dd])'));
});

test('HEAD may not be edited at any depth: no bare git folder can be laid out (M2)', () => {
  assert.ok(nativeDenyRules().includes('Edit(**/[Hh][Ee][Aa][Dd])'));
  const guarded = (path: string) => inDenyList(path.split('/').map(foldName), NATIVE_EDIT_DENIED);
  assert.equal(guarded('vendor/fixture/HEAD'), true);
  assert.equal(guarded('head'), true);
  assert.equal(guarded('docs/header.md'), false);
});

test('more files that run or hold secrets are denied: git hooks managers, mise, linters, task runners, keys (L4)', () => {
  const guarded = (path: string) => inDenyList(path.split('/').map(foldName), NATIVE_EDIT_DENIED);
  for (const path of [
    '.lefthook.yml',
    'lefthook.yaml',
    'lefthook-local.yml',
    'pkg/.lefthook-local.yaml',
    'mise.toml',
    '.mise.toml',
    'mise.local.toml',
    '.mise/config.toml',
    '.eslintrc.js',
    '.eslintrc.cjs',
    'web/.prettierrc.js',
    '.prettierrc.cjs',
    'vite.config.mts',
    'vitest.config.cts',
    'gulpfile.js',
    'gulpfile.babel.js',
    'Gruntfile.js',
  ])
    assert.equal(guarded(path), true, path);
  for (const path of ['src/lefthand.ts', 'docs/promise.toml', 'eslint-notes.md', 'src/config.mts'])
    assert.equal(guarded(path), false, path);
  const secret = (path: string) => inDenyList(path.split('/').map(foldName), NATIVE_READ_DENIED);
  for (const path of [
    'infra/prod.tfvars',
    'infra/staging.tfvars.json',
    'keys/service_account.json',
    'keys/serviceAccountKey.json',
    'acme-firebase-adminsdk-abc12.json',
    '.git-credentials',
  ])
    assert.equal(secret(path), true, path);
  assert.equal(secret('docs/accounts.json'), false);
});

test('the settings set the mode, the deny lists, auto-memory off and every instruction file above the worktree', {
  skip: WINDOWS_SKIP,
}, () => {
  const settings = JSON.parse(
    nativeSessionSettings({
      mode: 'plan',
      worktree: '/example/jo/work/acme-site-wt/ns-4f2a91c0',
      home: '/example/jo',
      memoryFolder: '/var/run/agentcomms/ns/memory',
      importsOutside: ['/example/jo/shared/rules.md'],
    }),
  );
  assert.deepEqual(Object.keys(settings).sort(), [
    'autoMemoryDirectory',
    'autoMemoryEnabled',
    'claudeMdExcludes',
    'permissions',
  ]);
  assert.equal(settings.permissions.defaultMode, 'plan');
  assert.deepEqual(settings.permissions.deny, nativeDenyRules());
  assert.equal(settings.autoMemoryEnabled, false);
  assert.equal(settings.autoMemoryDirectory, '/var/run/agentcomms/ns/memory');
  for (const path of [
    '/example/jo/.claude/CLAUDE.md',
    '/example/jo/.claude/rules/**',
    '/example/jo/work/acme-site-wt/CLAUDE.md',
    '/example/jo/work/CLAUDE.local.md',
    '/example/jo/AGENTS.md',
    '/CLAUDE.md',
    '/example/jo/shared/rules.md',
  ])
    assert.ok(settings.claudeMdExcludes.includes(path), path);
  assert.ok(!settings.claudeMdExcludes.some((path: string) => path.startsWith('/example/jo/work/acme-site-wt/ns-')));
  assert.equal(
    JSON.parse(
      nativeSessionSettings({
        mode: 'manual',
        worktree: '/w/x',
        home: '/h',
        memoryFolder: '/m',
        importsOutside: [],
      }),
    ).permissions.defaultMode,
    'dontAsk',
  );
  assert.deepEqual(
    nativeClaudeMdExcludes({ worktree: '/a/b', home: '/h', importsOutside: ['relative.md'] }).filter((path) =>
      path.endsWith('relative.md'),
    ),
    [],
  );
});

test('the server file names one server, in session mode, with the token in its env and nowhere else', () => {
  const config = JSON.parse(
    nativeMcpConfig({ command: '/example/jo/.local/bin/agent-events', args: ['mcp', '--session'] }, TOKEN),
  );
  assert.deepEqual(Object.keys(config.mcpServers), ['agentcomms']);
  const entry = config.mcpServers.agentcomms;
  assert.deepEqual(entry.args, ['mcp', '--session']);
  assert.deepEqual(entry.env, { AGENTCOMMS_SESSION_TOKEN: TOKEN });
  assert.throws(() => nativeMcpConfig({ command: 'agent-events', args: [] }, TOKEN), TypeError);
  assert.throws(() => nativeMcpConfig({ command: '/x', args: [] }, 'short'), TypeError);
});

function init(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'system',
    subtype: 'init',
    cwd: '/example/jo/work/acme-site-wt/ns-4f2a91c0',
    session_id: ID,
    tools: [
      'Read',
      'Grep',
      'Glob',
      'Edit',
      'Write',
      ...NATIVE_SESSION_ALLOWED_TOOLS,
      'ListMcpResourcesTool',
      'ReadMcpResourceTool',
    ],
    mcp_servers: [{ name: 'agentcomms', status: 'connected' }],
    plugins: [
      { name: 'cc-plugin-agents-md', path: 'builtin', source: 'cc-plugin-agents-md@builtin' },
      { name: 'cc-plugin-plugin-authoring', path: 'builtin', source: 'cc-plugin-plugin-authoring@builtin' },
    ],
    skills: [],
    slash_commands: [],
    agents: ['claude', 'general-purpose', 'Explore', 'Plan'],
    permissionMode: 'dontAsk',
    ...overrides,
  };
}

test('the start-up is checked against an exact set: anything more, or the settings not loaded, is refused', () => {
  const expected = {
    mode: 'manual',
    worktree: '/example/jo/work/acme-site-wt/ns-4f2a91c0',
    version: '2.1.311',
    report: false,
  } as const;
  assert.equal(nativeInitAllowed(init(), expected), true);
  assert.equal(
    nativeInitAllowed(
      init({ tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', ...NATIVE_SESSION_ALLOWED_TOOLS] }),
      expected,
    ),
    true,
  );
  for (const [what, change] of [
    ['a Bash tool', { tools: [...(init().tools as string[]), 'Bash'] }],
    ['WebFetch', { tools: [...(init().tools as string[]), 'WebFetch'] }],
    ['Task', { tools: [...(init().tools as string[]), 'Task'] }],
    ['a missing server tool', { tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'mcp__agentcomms__events_wait'] }],
    [
      'another server',
      {
        mcp_servers: [
          { name: 'agentcomms', status: 'connected' },
          { name: 'github', status: 'connected' },
        ],
      },
    ],
    ['a server not connected', { mcp_servers: [{ name: 'agentcomms', status: 'failed' }] }],
    [
      'another plugin',
      {
        plugins: [
          { name: 'cc-plugin-agents-md', path: 'builtin', source: 'cc-plugin-agents-md@builtin' },
          { name: 'hookify', path: '/example/jo/.claude/plugins/hookify', source: 'hookify@market' },
        ],
      },
    ],
    ['a plugin by name alone', { plugins: ['cc-plugin-agents-md'] }],
    [
      'a built-in name from elsewhere',
      {
        plugins: [{ name: 'cc-plugin-agents-md', path: '/example/jo/plugins/x', source: 'cc-plugin-agents-md@market' }],
      },
    ],
    [
      'a built-in this version does not list (cc-plugin-privacy is 2.1.332’s)',
      { plugins: [{ name: 'cc-plugin-privacy', path: 'builtin', source: 'cc-plugin-privacy@builtin' }] },
    ],
    ['no plugins list', { plugins: undefined }],
    ['the report tool, with no report asked', { tools: [...(init().tools as string[]), 'StructuredOutput'] }],
    ['an agent this version does not list', { agents: ['claude', 'claude-code-guide'] }],
    ['a skill', { skills: ['review'] }],
    ['a slash command', { slash_commands: ['/deploy'] }],
    ['a custom agent', { agents: ['general-purpose', 'my-shell-agent'] }],
    ['Claude Code’s default mode: the settings did not load', { permissionMode: 'default' }],
    ['another folder', { cwd: '/example/jo/work/acme-site' }],
    ['not init', { subtype: 'status' }],
  ] as const)
    assert.equal(nativeInitAllowed(init(change), expected), false, what);
  assert.equal(nativeInitAllowed(init(), { ...expected, version: '2.1.320' }), false, 'no agent list for 2.1.320');
  assert.equal(
    nativeInitAllowed(
      init({ tools: ['Read', 'Grep', 'Glob', ...NATIVE_SESSION_ALLOWED_TOOLS], permissionMode: 'plan' }),
      {
        ...expected,
        mode: 'plan',
      },
    ),
    true,
  );
  assert.equal(
    nativeInitAllowed(init({ permissionMode: 'plan' }), { ...expected, mode: 'plan' }),
    false,
    'Edit in plan',
  );
});

test('every start-up the live checks recorded passes, on both versions; the report tool only with a report', async () => {
  // The recorded shapes (2026-11-27, made-up values): plugins as records with their source, the built-ins each version
  // lists, the `claude` agent, and `StructuredOutput` when `--json-schema` asked for a report.
  const recorded = JSON.parse(
    await readFile(join(import.meta.dirname, 'fixtures', 'claude-init-recorded.json'), 'utf8'),
  ) as {
    inits: {
      version: string;
      mode: 'plan' | 'manual' | 'acceptEdits';
      report: boolean;
      init: Record<string, unknown>;
    }[];
  };
  const worktree = '/example/jo/work/acme-site-wt/ns-4f2a91c0';
  assert.ok(recorded.inits.length >= 4);
  for (const { version, mode, report, init: given } of recorded.inits) {
    const init: Record<string, unknown> = { ...given, cwd: worktree };
    const expected = { mode, worktree, version, report };
    assert.equal(nativeInitAllowed(init, expected), true, `${version} ${mode} report=${report}`);
    const tools = init.tools as string[];
    if (report) {
      // The same start-up, for a turn that asked for no report: the tool is more than it was given.
      assert.equal(nativeInitAllowed(init, { ...expected, report: false }), false, `${version} ${mode}: no report`);
      const without = { ...init, tools: tools.filter((tool) => tool !== 'StructuredOutput') };
      assert.equal(nativeInitAllowed(without, expected), true, 'the report tool is allowed, never required');
    } else
      assert.equal(
        nativeInitAllowed({ ...init, tools: [...tools, 'StructuredOutput'] }, expected),
        false,
        `${version} ${mode}: a report tool nobody asked for`,
      );
  }
  // 2.1.332's privacy built-in is its own: the same start-up on 2.1.311 lists more than that version has.
  const newer = recorded.inits.find((entry) => entry.version === '2.1.332' && !entry.report);
  assert.ok(newer);
  assert.equal(
    nativeInitAllowed(
      { ...newer.init, cwd: worktree },
      { mode: newer.mode, worktree, version: '2.1.311', report: false },
    ),
    false,
  );
});

test('a report is a listed word and a summary at most 2,000 characters; refused uses keep a tool and a path', () => {
  assert.deepEqual(nativeReport({ outcome: 'done', summary: 'ok' }, ['done']), { outcome: 'done', summary: 'ok' });
  assert.equal(nativeReport({ outcome: 'blocked', summary: 'x' }, ['done']), null);
  assert.equal(nativeReport({ outcome: 'done', summary: 'x', extra: 1 }, ['done']), null);
  assert.equal(nativeReport({ outcome: 'done', summary: 'y'.repeat(5_000) }, ['done'])?.summary.length, 2_000);
  assert.deepEqual(
    nativeDenials([
      { tool_name: 'Edit', tool_use_id: 'toolu_1', tool_input: { file_path: '/w/package.json', old_string: 'x' } },
      { tool_name: 'bad name with spaces' },
      'not a record',
    ]),
    [{ tool: 'Edit', path: '/w/package.json' }],
  );
  assert.equal(
    nativeNotSignedIn({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }),
    true,
  );
  assert.equal(nativeNotSignedIn({ type: 'result', is_error: true, result: 'Something else failed' }), false);
});

test('package managers’ own files and .gitmodules are guarded, and sorted with the files that run (review, low)', () => {
  const guarded = (path: string) => inDenyList(path.split('/').map(foldName), NATIVE_EDIT_DENIED);
  for (const path of ['.npmrc', 'pkg/.yarnrc.yml', '.pnpmfile.cjs', 'bunfig.toml', '.gitmodules', '.NPMRC'])
    assert.equal(guarded(path), true, path);
  const rules = nativeDenyRules();
  for (const rule of [
    'Edit(**/.[Nn][Pp][Mm][Rr][Cc])',
    'Edit(**/.[Yy][Aa][Rr][Nn][Rr][Cc].[Yy][Mm][Ll])',
    'Edit(**/.[Pp][Nn][Pp][Mm][Ff][Ii][Ll][Ee].[Cc][Jj][Ss\u017F])',
    'Edit(**/[Bb][Uu][Nn][Ff][Ii][Gg].[Tt][Oo][Mm][Ll])',
    'Edit(**/.[Gg][Ii][Tt][Mm][Oo][Dd][Uu][Ll][Ee][Ss\u017F])',
  ])
    assert.ok(rules.includes(rule), rule);
  for (const name of ['.npmrc', '.yarnrc.yml', '.pnpmfile.cjs', 'bunfig.toml', '.gitmodules'])
    assert.ok(NATIVE_RUNS_ON_OPEN.includes(name), name);
});
