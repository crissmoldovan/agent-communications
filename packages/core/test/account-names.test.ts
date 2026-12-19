import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readAccountNames } from '../src/account-names.ts';
import type { AppOriginCheck } from '../src/change-flow.ts';
import { type Core, openCore } from '../src/core.ts';
import { CommsError } from '../src/errors.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { accountName, accountNames } from '../src/operations/account-names.ts';
import { runMain } from './helpers/main-in-process.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Accounts named by who they are (design 2026-11-10-account-names §4, A1 to A4): a shown name for the person's screens,
 * kept with the identity it was given for, and only the person's to give or read. Every machine is a temporary home,
 * with the file secret store pinned and no keychain module: nothing here reads a real one. Larkspur and Northwind are
 * made-up organisations, and Mira Lane a made-up person.
 */

interface Machine {
  core: Core;
  env: Record<string, string>;
  file: string;
}

function machine(body: Record<string, unknown> = {}): Machine {
  const home = tempDir('comms-account-names-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  const file = join(configDir, 'config.json');
  writeFileSync(file, `${JSON.stringify({ version: 2, secrets: { store: 'file' }, ...body }, null, 2)}\n`);
  const env = {
    HOME: home,
    USERPROFILE: home,
    AGENT_COMMS_CONFIG_DIR: configDir,
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  return { core: openCore({ env, caller: CORE_CALLER }), env, file };
}

const onDisk = (m: Machine) => readFileSync(m.file, 'utf8');
const stored = (m: Machine) => (JSON.parse(onDisk(m)) as { accountNames?: Record<string, unknown> }).accountNames;
const asPerson = (m: Machine) => ({ env: m.env, surface: 'cli' as const });

const ATTESTED: AppOriginCheck = async () => ({ ok: true, build: 'release', identifier: 'com.cueplusplus.agentcomms' });
const NOT_THE_APP: AppOriginCheck = async () => ({ ok: false, reason: 'not-agent-comms' });

/** The CLI in this process, as the app runs it: what started it is the test's to say. */
function person(
  m: Machine,
  args: readonly string[],
  origin: AppOriginCheck = ATTESTED,
  env: Record<string, string> = {},
) {
  return runMain([...args], { ...m.env, ...env }, process.platform, { appOrigin: origin });
}

test('a name is set with the identity it is for, read back, and taken away again', async () => {
  const m = machine();
  const named = await accountName(
    m.core,
    { kind: 'gmail', id: 'larkspur/gmail', label: '  Larkspur billing ', identity: 'billing@larkspur.example' },
    asPerson(m),
  );
  assert.deepEqual(named, {
    kind: 'gmail',
    id: 'larkspur/gmail',
    label: 'Larkspur billing',
    identity: 'billing@larkspur.example',
  });
  assert.deepEqual(stored(m), {
    'gmail:larkspur/gmail': { label: 'Larkspur billing', identity: 'billing@larkspur.example' },
  });
  assert.deepEqual((await accountNames(m.core, asPerson(m))).names, [named]);

  const reset = await accountName(m.core, { kind: 'gmail', id: 'larkspur/gmail', reset: true }, asPerson(m));
  assert.deepEqual(reset, { kind: 'gmail', id: 'larkspur/gmail', label: null });
  assert.deepEqual(stored(m), {});
  assert.deepEqual((await accountNames(m.core, asPerson(m))).names, []);
});

test('an account with no identity keeps its name by id, and a rename without one drops the old identity', async () => {
  const m = machine();
  await accountName(
    m.core,
    { kind: 'slack', id: 'northwind/slack', label: 'Northwind', identity: 'Northwind · as Mira Lane' },
    asPerson(m),
  );
  const renamed = await accountName(m.core, { kind: 'slack', id: 'northwind/slack', label: 'NW' }, asPerson(m));
  assert.deepEqual(renamed, { kind: 'slack', id: 'northwind/slack', label: 'NW' });
  assert.deepEqual(stored(m), { 'slack:northwind/slack': { label: 'NW' } });
  const key = await accountName(m.core, { kind: 'ai', id: 'openrouter', label: 'Team router' }, asPerson(m));
  assert.equal(key.identity, undefined);
});

test('a later release’s field on an entry stays through a rename', async () => {
  const m = machine({
    accountNames: { 'resend:larkspur/resend': { label: 'Old', identity: 'x.example', setAt: 'later' } },
  });
  await accountName(m.core, { kind: 'resend', id: 'larkspur/resend', label: 'Mail out' }, asPerson(m));
  assert.deepEqual(stored(m), { 'resend:larkspur/resend': { setAt: 'later', label: 'Mail out' } });
});

test('the list is sorted by kind, then by id, and leaves out what it cannot read', async () => {
  const m = machine({
    accountNames: {
      'ai:claude': { label: 'Mira’s Claude', identity: 'mira@northwind.example' },
      'slack:northwind/slack': { label: 'Northwind' },
      'gmail:northwind/gmail': { label: 'Northwind mail' },
      'gmail:larkspur/gmail': { label: 'Larkspur billing', identity: 'billing@larkspur.example' },
      'gmail:bad label': { label: 'spaces in the id' },
      'pager:larkspur/pager': { label: 'no such kind' },
      'whatsapp:larkspur/whatsapp': { label: 'line\nbreak' },
      'linear:lnc_aaaaaaaa': { label: 'x'.repeat(61) },
      'resend:larkspur/resend': 'not a record',
      'linear:lnc_bbbbbbbb': { label: 'Triage', identity: 7 },
      nocolon: { label: 'x' },
    },
  });
  assert.deepEqual(readAccountNames(await m.core.config.load()), [
    { kind: 'gmail', id: 'larkspur/gmail', label: 'Larkspur billing', identity: 'billing@larkspur.example' },
    { kind: 'gmail', id: 'northwind/gmail', label: 'Northwind mail' },
    { kind: 'slack', id: 'northwind/slack', label: 'Northwind' },
    { kind: 'ai', id: 'claude', label: 'Mira’s Claude', identity: 'mira@northwind.example' },
  ]);
});

test('a name, a kind, an id and an identity are checked, and nothing is written when one is refused', async () => {
  const m = machine();
  const before = onDisk(m);
  const usage = (words: RegExp) => (error: unknown) =>
    error instanceof CommsError && error.code === 'USAGE' && words.test(error.message);
  const cases: [Parameters<typeof accountName>[1], RegExp][] = [
    [{ kind: 'gmail', id: 'larkspur/gmail', label: '   ' }, /needs some words/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'x'.repeat(61) }, /at most 60/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'Larkspur\nbilling' }, /control, line-break or bidirectional/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'Larkspur\tbilling' }, /control, line-break or bidirectional/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'Lark‮spur' }, /control, line-break or bidirectional/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'Lark\u001b[31mspur' }, /control, line-break or bidirectional/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'Lark​spur' }, /control, line-break or bidirectional/],
    [{ kind: 'pager', id: 'larkspur/pager', label: 'x' }, /not a kind of account/],
    [{ kind: 'gmail', id: 'larkspur gmail', label: 'x' }, /name for agents/],
    [{ kind: 'gmail', id: '', label: 'x' }, /name for agents/],
    [{ kind: 'gmail', id: 'gmail:x', label: 'x' }, /name for agents/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'x', identity: ' ' }, /identity needs some words/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'x', identity: 'a⁦b@larkspur.example' }, /identity can’t/],
    [{ kind: 'gmail', id: 'larkspur/gmail' }, /a name is needed/],
    [{ kind: 'gmail', id: 'larkspur/gmail', label: 'x', reset: true }, /takes no name/],
  ];
  for (const [request, words] of cases) {
    await assert.rejects(accountName(m.core, request, asPerson(m)), usage(words), JSON.stringify(request));
  }
  // Sixty characters, counted as characters: an emoji is one.
  const sixty = `${'é'.repeat(58)}🙂🙂`;
  assert.equal((await accountName(m.core, { kind: 'gmail', id: 'a/gmail', label: sixty }, asPerson(m))).label, sixty);
  assert.notEqual(onDisk(m), before);
});

test('taking away a name that is not there writes nothing, and says the default shows', async () => {
  const m = machine();
  const before = onDisk(m);
  const reset = await accountName(m.core, { kind: 'linear', id: 'lnc_aaaaaaaa', reset: true }, asPerson(m));
  assert.deepEqual(reset, { kind: 'linear', id: 'lnc_aaaaaaaa', label: null });
  assert.equal(onDisk(m), before);
  assert.equal((await m.core.audit.tail({})).filter((entry) => entry.operation.startsWith('account.')).length, 0);
});

test('a shell an agent runs, or a program an MCP server started, can neither name an account nor read the names', async () => {
  const m = machine({
    accountNames: { 'gmail:larkspur/gmail': { label: 'Larkspur', identity: 'billing@larkspur.example' } },
  });
  const before = onDisk(m);
  for (const [name, value, reason] of [
    ['CLAUDECODE', '1', 'AGENT_MARKER'],
    ['AGENTCOMMS_MCP_SERVER', 'core', 'MCP_SERVER_PROCESS'],
  ] as const) {
    const options = { env: { ...m.env, [name]: value }, surface: 'cli' as const };
    const refused = (error: unknown) =>
      error instanceof CommsError &&
      error.code === 'APPROVAL_REQUIRED' &&
      (error.details as { reason?: unknown }).reason === reason &&
      !/larkspur/i.test(`${error.message} ${error.hint ?? ''}`);
    await assert.rejects(accountName(m.core, { kind: 'gmail', id: 'larkspur/gmail', label: 'x' }, options), refused);
    await assert.rejects(accountName(m.core, { kind: 'gmail', id: 'larkspur/gmail', reset: true }, options), refused);
    await assert.rejects(accountNames(m.core, options), refused, name);
  }
  assert.equal(onDisk(m), before);
});

test('an unreadable accountNames refuses a write and leaves the file, and the list reads as none', async () => {
  for (const body of [{ accountNames: 7 }, { accountNames: { 'gmail:larkspur/gmail': 'not a record' } }]) {
    const m = machine(body);
    const before = onDisk(m);
    await assert.rejects(accountName(m.core, { kind: 'gmail', id: 'larkspur/gmail', label: 'x' }, asPerson(m)), {
      code: 'CONFIG',
    });
    assert.deepEqual((await accountNames(m.core, asPerson(m))).names, []);
    assert.equal(onDisk(m), before);
  }
});

test('naming and taking away are audited by account, with no name and no identity in the line', async () => {
  const m = machine();
  await accountName(
    m.core,
    { kind: 'gmail', id: 'larkspur/gmail', label: 'Secret name', identity: 'billing@larkspur.example' },
    asPerson(m),
  );
  await accountName(m.core, { kind: 'gmail', id: 'larkspur/gmail', reset: true }, asPerson(m));
  const lines = (await m.core.audit.tail({})).filter((entry) => entry.operation.startsWith('account.'));
  assert.deepEqual(
    lines.map((entry) => [entry.operation, entry.reason, entry.surface]),
    [
      ['account.name', 'gmail larkspur/gmail', 'cli'],
      ['account.name.reset', 'gmail larkspur/gmail', 'cli'],
    ],
  );
  assert.doesNotMatch(JSON.stringify(lines), /Secret name|billing@/);
});

// ── At the terminal, as the app runs it ───────────────────────────────────────────────────────────────────────────

test('account name --json and account names --json print the shapes the app is built against', async () => {
  const m = machine();
  const named = await person(m, [
    'account',
    'name',
    'gmail',
    'cue/gmail',
    'Larkspur billing',
    '--identity',
    'billing@larkspur.example',
    '--json',
  ]);
  assert.equal(named.code, 0, named.stdout + named.stderr);
  assert.deepEqual(named.json().data, {
    kind: 'gmail',
    id: 'cue/gmail',
    label: 'Larkspur billing',
    identity: 'billing@larkspur.example',
  });
  const plain = await person(m, ['account', 'name', 'resend', 'larkspur/resend', 'Mail out', '--json']);
  assert.equal(plain.code, 0, plain.stdout + plain.stderr);
  assert.deepEqual(plain.json().data, { kind: 'resend', id: 'larkspur/resend', label: 'Mail out' });

  const listed = await person(m, ['account', 'names', '--json']);
  assert.equal(listed.code, 0, listed.stdout + listed.stderr);
  assert.deepEqual(listed.json().data, {
    names: [
      { kind: 'gmail', id: 'cue/gmail', label: 'Larkspur billing', identity: 'billing@larkspur.example' },
      { kind: 'resend', id: 'larkspur/resend', label: 'Mail out' },
    ],
  });

  const reset = await person(m, ['account', 'name', 'gmail', 'cue/gmail', '--reset', '--json']);
  assert.equal(reset.code, 0, reset.stdout + reset.stderr);
  assert.deepEqual(reset.json().data, { kind: 'gmail', id: 'cue/gmail', label: null });
});

test('the commands say it in words without --json', async () => {
  const m = machine();
  const named = await person(m, ['account', 'name', 'slack', 'northwind/slack', 'Northwind']);
  assert.equal(named.code, 0, named.stderr);
  assert.equal(named.stdout, 'slack northwind/slack is called Northwind.\n');
  const listed = await person(m, ['account', 'names']);
  assert.match(listed.stdout, /^slack {4}northwind\/slack {2}Northwind\n$/);
  const reset = await person(m, ['account', 'name', 'slack', 'northwind/slack', '--reset']);
  assert.equal(reset.stdout, 'slack northwind/slack shows its default name again.\n');
  assert.match((await person(m, ['account', 'names'])).stdout, /No account has a name of yours/);
});

test('a usage error exits 64 with the usage words, and --identity or --reset elsewhere is refused', async () => {
  const m = machine();
  const before = onDisk(m);
  for (const words of [
    ['account', 'name', 'gmail', 'cue/gmail'],
    ['account', 'name', 'gmail'],
    ['account', 'name', 'gmail', 'cue/gmail', 'One', 'Two'],
    ['account', 'name', 'gmail', 'cue/gmail', 'One', '--reset'],
    ['account', 'names', 'extra'],
    ['account', 'rename'],
  ]) {
    const run = await person(m, [...words, '--json']);
    assert.equal(run.code, 64, words.join(' '));
    const error = run.json().error as { code: string; message: string };
    assert.equal(error.code, 'USAGE', words.join(' '));
    assert.match(error.message, /^usage: account name/, words.join(' '));
  }
  for (const words of [
    ['workspaces', 'list', '--identity', 'x'],
    ['account', 'names', '--reset'],
    ['account', 'names', '--identity', 'x'],
  ]) {
    const run = await person(m, [...words, '--json']);
    assert.equal(run.code, 64, words.join(' '));
    assert.match((run.json().error as { message: string }).message, /of the account name command only/);
  }
  const badLabel = await person(m, ['account', 'name', 'gmail', 'cue/gmail', 'x'.repeat(61), '--json']);
  assert.equal(badLabel.code, 64);
  assert.equal(onDisk(m), before);
});

test('with no marker, no terminal and no app, naming an account is refused and writes nothing', async () => {
  const m = machine();
  const before = onDisk(m);
  for (const words of [
    ['account', 'name', 'gmail', 'cue/gmail', 'Totally the billing mailbox'],
    ['account', 'name', 'gmail', 'cue/gmail', '--reset'],
  ]) {
    const run = await person(m, [...words, '--json'], NOT_THE_APP);
    assert.equal(run.code, 10, run.stdout);
    const error = run.json().error as { code: string; details?: { reason?: unknown } };
    assert.equal(error.code, 'APPROVAL_REQUIRED');
    assert.equal(error.details?.reason, 'not-agent-comms');
  }
  const marked = await person(m, ['account', 'names', '--json'], ATTESTED, { CLAUDECODE: '1' });
  assert.equal(marked.code, 10);
  assert.equal((marked.json().error as { details?: { reason?: unknown } }).details?.reason, 'AGENT_MARKER');
  assert.equal(onDisk(m), before);
});
