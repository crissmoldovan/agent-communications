import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { serverFacts } from '../src/channel-servers.ts';
import { type Core, openCore } from '../src/core.ts';
import { askEventServiceLinear, askEventServiceUses } from '../src/event-service-ask.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { launcherCli, launcherName, launcherPaths, switchPointer } from '../src/launcher.ts';
import { managedRuntimeDir } from '../src/mcp-install.ts';
import { doctor } from '../src/operations/maintenance.ts';
import { tenantRemove, tenantShow } from '../src/operations/tenants.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Core asks the event service what belongs to a workspace by its launcher (design 2026-11-06-workspaces §12), since it cannot
 * depend on it. A stand-in launcher in a temporary home answers: nothing here runs a real one. `acme` is a made-up word.
 */

const WINDOWS_SKIP = process.platform === 'win32' ? 'launchers here are POSIX scripts' : false;

interface Machine {
  readonly core: Core;
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly file: string;
}

function machine(): Machine {
  const home = tempDir('comms-ask-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  const file = join(configDir, 'config.json');
  writeFileSync(
    file,
    `${JSON.stringify({
      version: 2,
      secrets: { store: 'file' },
      tenants: { acme: { label: 'Acme', createdAt: '2026-11-06T00:00:00.000Z' } },
    })}\n`,
  );
  const env = {
    HOME: home,
    USERPROFILE: home,
    AGENT_COMMS_CONFIG_DIR: configDir,
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  return { core: openCore({ env, caller: CORE_CALLER }), env, home, file };
}

const asPerson = (m: Machine) => ({ env: m.env, surface: 'cli' as const });
const hasAcme = (m: Machine) =>
  'acme' in (JSON.parse(readFileSync(m.file, 'utf8')) as { tenants: Record<string, unknown> }).tenants;

/** A stand-in launcher that records its arguments and runs this shell, in the place core looks. */
async function standIn(m: Machine, body: string): Promise<string> {
  const packageName = serverFacts('events').packageName;
  const name = launcherName(packageName);
  const dataDir = m.core.paths.dataDir;
  const { launcher } = launcherPaths(dataDir, name);
  mkdirSync(dirname(launcher), { recursive: true });
  const recorded = join(m.home, 'launcher-argv');
  writeFileSync(launcher, `#!/bin/sh\nfor word in "$@"; do printf '%s\\n' "$word" >> '${recorded}'; done\n${body}\n`);
  chmodSync(launcher, 0o755);
  const runtime = managedRuntimeDir(dataDir, packageName, '0.37.0');
  const cli = launcherCli(runtime, name);
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '');
  await switchPointer(dataDir, name, runtime);
  return recorded;
}

const COUNTS = { projects: 2, targets: 1, subscribers: 0, linear: 1, workflows: 3, unreadableLinear: 0 };
const answering = (counts: object) => `printf '%s' '${JSON.stringify(counts)}'`;

test('no launcher on this Mac: no event service', { skip: WINDOWS_SKIP }, async () => {
  assert.equal(await askEventServiceUses(machine().core, 'acme'), 'no-service');
});

test('counts, asked with no shell: the word reaches it as one argument', { skip: WINDOWS_SKIP }, async () => {
  const m = machine();
  const recorded = await standIn(m, answering(COUNTS));
  assert.deepEqual(await askEventServiceUses(m.core, 'acme; echo pwned'), COUNTS);
  assert.deepEqual(readFileSync(recorded, 'utf8').trimEnd().split('\n'), [
    '--json',
    'workspace',
    'uses',
    'acme; echo pwned',
  ]);
});

for (const [why, body] of [
  ['a launcher that fails', 'exit 3'],
  ['words it cannot read', "printf 'not json'"],
  ['counts that are not counts', answering({ ...COUNTS, projects: -1 })],
  ['counts missing one', answering({ projects: 1 })],
] as const)
  test(`${why}: nobody knows`, { skip: WINDOWS_SKIP }, async () => {
    const m = machine();
    await standIn(m, body);
    assert.equal(await askEventServiceUses(m.core, 'acme'), 'unreadable');
  });

test('a launcher that hangs: nobody knows, within its bound', { skip: WINDOWS_SKIP }, async () => {
  const m = machine();
  // exec, so the bound's signal ends what is hanging, rather than leaving a child behind it.
  await standIn(m, 'exec sleep 30');
  const started = Date.now();
  assert.equal(await askEventServiceUses(m.core, 'acme', { timeoutMs: 200 }), 'unreadable');
  assert.ok(Date.now() - started < 10_000, 'it does not wait for the launcher');
});

test('a pointer it cannot read: nobody knows', { skip: WINDOWS_SKIP }, async () => {
  const m = machine();
  await standIn(m, answering(COUNTS));
  const name = launcherName(serverFacts('events').packageName);
  writeFileSync(launcherPaths(m.core.paths.dataDir, name).pointer, 'current=somewhere-else\n');
  assert.equal(await askEventServiceUses(m.core, 'acme'), 'unreadable');
});

const CONNECTIONS = {
  connections: [
    { id: 'lnc_AcmeLinear00000A', name: 'Acme Linear', tenant: 'acme', organization: 'Acme' },
    { id: 'lnc_NorthLinear0000C', name: 'North Linear', tenant: 'northwind', organization: 'Northwind' },
  ],
};

test('Linear connections, asked with no shell: each id with its workspace, and nothing else kept', {
  skip: WINDOWS_SKIP,
}, async () => {
  const m = machine();
  assert.equal(await askEventServiceLinear(m.core), 'no-service');
  const recorded = await standIn(m, answering(CONNECTIONS));
  assert.deepEqual(await askEventServiceLinear(m.core), [
    { id: 'lnc_AcmeLinear00000A', tenant: 'acme' },
    { id: 'lnc_NorthLinear0000C', tenant: 'northwind' },
  ]);
  assert.deepEqual(readFileSync(recorded, 'utf8').trimEnd().split('\n'), ['--json', 'linear', 'list']);
});

for (const [why, body] of [
  ['a launcher that fails', 'exit 3'],
  ['words it cannot read', "printf 'not json'"],
  ['no list of connections', answering({ connections: 'none' })],
  ['an id that is not one', answering({ connections: [{ id: 'lnc_short', tenant: 'acme' }] })],
  ['a connection with no workspace', answering({ connections: [{ id: 'lnc_AcmeLinear00000A' }] })],
] as const)
  test(`Linear connections, ${why}: nobody knows`, { skip: WINDOWS_SKIP }, async () => {
    const m = machine();
    await standIn(m, body);
    assert.equal(await askEventServiceLinear(m.core), 'unreadable');
  });

test('workspace remove asks the service, and refuses while anything belongs', { skip: WINDOWS_SKIP }, async () => {
  const m = machine();
  await standIn(m, answering(COUNTS));
  await assert.rejects(tenantRemove(m.core, 'acme', asPerson(m)), (error: unknown) => {
    const refused = error as { code: string; message: string; details: Record<string, unknown> };
    assert.equal(refused.code, 'USAGE');
    assert.match(refused.message, /2 projects/u);
    assert.match(refused.message, /3 workflows/u);
    assert.equal(refused.details.subscribers, 0);
    return true;
  });
  assert.equal(hasAcme(m), true, 'nothing was removed');
});

test('workspace remove passes when nothing belongs', { skip: WINDOWS_SKIP }, async () => {
  const m = machine();
  await standIn(
    m,
    answering({ projects: 0, targets: 0, subscribers: 0, linear: 0, workflows: 0, unreadableLinear: 2 }),
  );
  await tenantRemove(m.core, 'acme', asPerson(m));
  assert.equal(hasAcme(m), false);
});

test('no events CLI here: nothing can belong, and it passes', { skip: WINDOWS_SKIP }, async () => {
  const m = machine();
  await tenantRemove(m.core, 'acme', asPerson(m));
  assert.equal(hasAcme(m), false);
});

test('it can’t answer: refused, nothing removed', { skip: WINDOWS_SKIP }, async () => {
  const m = machine();
  await standIn(m, 'exit 3');
  await assert.rejects(tenantRemove(m.core, 'acme', asPerson(m)), (error: unknown) => {
    const refused = error as { code: string; details: Record<string, unknown> };
    assert.equal(refused.code, 'TRANSIENT');
    assert.equal(refused.details.reason, 'EVENT_SERVICE_UNREADABLE');
    return true;
  });
  assert.equal(hasAcme(m), true);
});

test('workspace show carries counts and no names', { skip: WINDOWS_SKIP }, async () => {
  const m = machine();
  await standIn(m, answering(COUNTS));
  assert.deepEqual((await tenantShow(m.core, 'acme')).uses, COUNTS);
});

test('workspace show says nothing when no service is here or it cannot say', { skip: WINDOWS_SKIP }, async () => {
  const none = machine();
  assert.equal((await tenantShow(none.core, 'acme')).uses, null);
  const failing = machine();
  await standIn(failing, 'exit 3');
  assert.equal((await tenantShow(failing.core, 'acme')).uses, null);
});

const linearChecks = async (m: Machine) => {
  const report = await doctor(m.core, m.env, { keyring: null, platform: 'darwin' });
  return report.checks.filter((check) => check.name === 'Linear connections');
};

test('doctor says a Linear connection it cannot read counts as none, as a warning, and names nothing', {
  skip: WINDOWS_SKIP,
}, async () => {
  const m = machine();
  await standIn(m, answering({ ...COUNTS, unreadableLinear: 2 }));
  const [check, ...more] = await linearChecks(m);
  assert.deepEqual(more, []);
  assert.equal(check?.ok, true, 'something to look at, not a failure');
  assert.equal(check?.warn, true);
  assert.match(check?.detail ?? '', /2 Linear connections cannot be read, so they count as no connection/u);
  assert.ok(check?.fix !== undefined);
});

test('doctor says nothing of Linear when every connection reads, no service is here, or it cannot say', {
  skip: WINDOWS_SKIP,
}, async () => {
  const fine = machine();
  await standIn(fine, answering(COUNTS));
  assert.deepEqual(await linearChecks(fine), []);
  assert.deepEqual(await linearChecks(machine()), []);
  const failing = machine();
  await standIn(failing, 'exit 3');
  assert.deepEqual(await linearChecks(failing), []);
});
