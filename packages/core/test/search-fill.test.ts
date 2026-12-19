import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ActivityLineInput, ActivitySession } from '../src/activity.ts';
import type { DesktopOrigin } from '../src/desktop-origin.ts';
import { searchDeleteEverything, searchFill } from '../src/operations/search.ts';
import {
  type FillOutcome,
  type FillRead,
  fillReads,
  launcherReader,
  outcomeOfExit,
  readFillState,
} from '../src/search/fill.ts';
import { searchPaths } from '../src/search/folder.ts';
import { runMain } from './helpers/main-in-process.ts';
import { MAIL, type SearchMachine, SLACK, searchMachine } from './helpers/search.ts';

/*
 * Fill from the past 30 days (0.37.0, design 2026-11-11-sub-navigation T2): which messages the activity record names,
 * how each is read again — through the channel's own CLI, by its launcher — and that only a person starts it, once.
 * A temporary home and made-up ids; every read is a stand-in or a fake launcher script that records its words. Nothing
 * here talks to Gmail or Slack.
 */

const DAY = 86_400_000;
const AGENT: ActivitySession = {
  key: 'aaaaaaaaaaaaaaaa',
  process: 'p1',
  pid: 4242,
  folder: '/example/home/work/acme',
  grouped: true,
  surface: 'mcp',
};
/** A command run in an agent's window: it joined the window's session. */
const AGENT_SHELL: ActivitySession = { ...AGENT, process: 'p2', pid: 4343, surface: 'cli' };
/** A command the person ran, or the app's own read: a session of its own. */
const PERSON: ActivitySession = {
  ...AGENT,
  key: 'bbbbbbbbbbbbbbbb',
  process: 'p3',
  pid: 4444,
  grouped: false,
  surface: 'cli',
};

function ago(days: number): string {
  return new Date(Date.now() - days * DAY).toISOString();
}

function gmailLine(over: Partial<ActivityLineInput>): ActivityLineInput {
  return {
    at: ago(2),
    channel: 'gmail',
    account: { id: MAIL.id, alias: MAIL.alias },
    operation: 'gmail.message.read',
    kind: 'read',
    outcome: 'ok',
    session: AGENT,
    ms: 3,
    ...over,
  };
}

function slackLine(over: Partial<ActivityLineInput>): ActivityLineInput {
  return { ...gmailLine({}), channel: 'slack', account: { id: SLACK.id, alias: SLACK.alias }, ...over };
}

/** What agents read, and what they did not, in the past days: made-up ids only. */
async function recordReads(machine: SearchMachine): Promise<void> {
  const lines: ActivityLineInput[] = [
    // Read whole by an agent's server, and by a command in an agent's window: named.
    gmailLine({ at: ago(5), items: [{ id: 'msgA1' }] }),
    gmailLine({
      at: ago(4),
      operation: 'gmail.thread.read',
      session: AGENT_SHELL,
      items: [{ id: 'msgB1' }, { id: 'msgB2' }],
    }),
    // The person's own read, a search's snippets, a read that failed, a read of a send's draft: not named.
    gmailLine({ at: ago(3), session: PERSON, items: [{ id: 'msgP1' }] }),
    gmailLine({ at: ago(3), operation: 'gmail.search', items: [{ id: 'msgS1' }] }),
    gmailLine({ at: ago(3), outcome: 'failed', items: [{ id: 'msgF1' }] }),
    gmailLine({ at: ago(3), operation: 'gmail.draft.get', items: [{ id: 'r-1' }] }),
    // A history page and a thread in Slack: one read each.
    slackLine({
      at: ago(2),
      operation: 'slack.read',
      channelId: 'C0GENERAL',
      items: [
        { id: '1792900000.000300', conversation: 'general' },
        { id: '1792800000.000100', conversation: 'general' },
        { id: '1792850000.000200', conversation: 'general' },
      ],
    }),
    slackLine({
      at: ago(1),
      operation: 'slack.thread',
      items: [
        { id: '1792700000.000100', conversation: 'C0THREAD' },
        { id: '1792700100.000200', conversation: 'C0THREAD' },
      ],
    }),
    // The same message read again later is read once.
    gmailLine({ at: ago(1), items: [{ id: 'msgA1' }] }),
  ];
  for (const line of lines) assert.equal(await machine.core.activity.append(line), true);
}

function standIn(outcomes: Partial<Record<string, FillOutcome>> = {}) {
  const reads: FillRead[] = [];
  const read = async (each: FillRead): Promise<FillOutcome> => {
    reads.push(each);
    return outcomes[each.ids[0] as string] ?? outcomes[each.channel] ?? 'read';
  };
  return { reads, read };
}

const attest = async () => {};
const kept = () => searchMachine({ enabled: 'on', accounts: [MAIL.id, SLACK.id] });

test('it names only what agents read whole from the accounts Search keeps, and says so before reading anything', async () => {
  const machine = kept();
  await recordReads(machine);
  const { reads, read } = standIn();
  const preview = await searchFill(machine.core, {}, 'cli', { env: machine.env, deps: machine.deps, read });
  assert.equal(preview.state, 'ready');
  assert.equal(preview.days, 30);
  assert.equal(preview.messages, 8);
  assert.deepEqual(preview.accounts.map((account) => [account.alias, account.messages]).sort(), [
    [MAIL.alias, 3],
    [SLACK.alias, 5],
  ]);
  assert.equal(preview.run, null);
  assert.equal(reads.length, 0, 'nothing is read without --confirm');
  assert.equal(existsSync(join(machine.stateDir, 'search', 'fill.json')), false);
});

test('each read is the channel’s own: a Gmail read per message, a Slack page or thread as it was read, newest first', async () => {
  const machine = kept();
  await recordReads(machine);
  const { reads, read } = standIn();
  const result = await searchFill(machine.core, { confirm: true, limit: 50 }, 'cli', {
    env: machine.env,
    deps: machine.deps,
    read,
    attest,
  });
  assert.deepEqual(
    reads.map((each) => each.words),
    [
      ['read', 'msgA1', '--inbox', MAIL.alias],
      ['thread', 'C0THREAD', '1792700000.000100', '--workspace', SLACK.alias, '--limit', '2'],
      [
        'read',
        'C0GENERAL',
        '--workspace',
        SLACK.alias,
        '--oldest',
        '1792800000.000100',
        '--latest',
        '1792900000.000300',
        '--limit',
        '3',
      ],
      ['read', 'msgB1', '--inbox', MAIL.alias],
      ['read', 'msgB2', '--inbox', MAIL.alias],
    ],
  );
  assert.equal(result.state, 'filled');
  assert.deepEqual(result.run, { read: 8, gone: 0, failed: 0, waiting: [] });
  assert.ok(result.filledAt !== null);
  // Once: filled, it reads nothing again, and says so.
  const again = await searchFill(machine.core, { confirm: true }, 'cli', {
    env: machine.env,
    deps: machine.deps,
    read,
    attest,
  });
  assert.equal(again.state, 'filled');
  assert.equal(again.run, null);
  assert.equal(reads.length, 5);
  const preview = await searchFill(machine.core, {}, 'cli', { env: machine.env, deps: machine.deps, read });
  assert.equal(preview.state, 'filled');
  const audit = JSON.stringify(await machine.core.audit.tail({ limit: 10 }));
  assert.match(audit, /"operation":"search\.fill"/u);
  assert.doesNotMatch(audit, /msgA1/u, 'the audit names no message');
});

test('a run makes at most its limit of reads, and the next goes on where it stopped', async () => {
  const machine = kept();
  await recordReads(machine);
  const { reads, read } = standIn();
  const options = { env: machine.env, deps: machine.deps, read, attest };
  const first = await searchFill(machine.core, { confirm: true, limit: 2 }, 'cli', options);
  assert.equal(first.state, 'ready');
  assert.equal(reads.length, 2);
  assert.equal(first.messages, 8 - 1 - 2);
  const state = await readFillState(searchPaths(machine.stateDir));
  assert.ok(state.startedAt !== null);
  assert.equal(state.filledAt, null);
  assert.deepEqual([...state.done].sort(), [
    `${SLACK.id} C0THREAD/1792700000.000100`,
    `${SLACK.id} C0THREAD/1792700100.000200`,
    `${MAIL.id} msgA1`,
  ]);
  const second = await searchFill(machine.core, { confirm: true, limit: 2 }, 'cli', options);
  assert.equal(second.state, 'ready');
  const third = await searchFill(machine.core, { confirm: true, limit: 2 }, 'cli', options);
  assert.equal(third.state, 'filled');
  // Every read once, in all.
  assert.equal(new Set(reads.map((each) => each.words.join(' '))).size, reads.length);
  assert.equal(reads.length, 5);
});

test('a sign-in or a rate limit leaves the account’s messages for the next run; one gone is not asked again', async () => {
  const machine = kept();
  await recordReads(machine);
  const options = { env: machine.env, deps: machine.deps, attest };
  const waits = standIn({ gmail: 'sign-in', 'C0THREAD/1792700000.000100': 'busy' });
  const first = await searchFill(machine.core, { confirm: true, limit: 50 }, 'cli', { ...options, read: waits.read });
  // One Gmail read and one Slack read, then each account waits.
  assert.deepEqual(
    waits.reads.map((each) => each.ids[0]),
    ['msgA1', 'C0THREAD/1792700000.000100'],
  );
  assert.equal(first.state, 'ready');
  assert.equal(first.messages, 8);
  assert.deepEqual(first.run?.waiting, [
    { alias: MAIL.alias, reason: 'sign-in' },
    { alias: SLACK.alias, reason: 'busy' },
  ]);
  // Gone is done; a crash makes the account wait again, and its message stays.
  const ended = standIn({ msgA1: 'gone', msgB1: 'error' });
  const second = await searchFill(machine.core, { confirm: true, limit: 50 }, 'cli', { ...options, read: ended.read });
  assert.equal(second.state, 'ready');
  assert.deepEqual(second.run, { read: 5, gone: 1, failed: 0, waiting: [{ alias: MAIL.alias, reason: 'failed' }] });
  assert.equal(second.messages, 2);
  const third = await searchFill(machine.core, { confirm: true, limit: 50 }, 'cli', {
    ...options,
    read: standIn().read,
  });
  assert.equal(third.state, 'filled');
  assert.deepEqual(third.run, { read: 2, gone: 0, failed: 0, waiting: [] });
});

test('only a person: refused under an agent’s marker and in an MCP server, and a run only where attest finds them', async () => {
  const machine = kept();
  await recordReads(machine);
  const { reads, read } = standIn();
  for (const marker of [{ CLAUDECODE: '1' }, { AGENTCOMMS_MCP_SERVER: 'gmail' }]) {
    await assert.rejects(
      searchFill(machine.core, {}, 'cli', { env: { ...machine.env, ...marker }, deps: machine.deps, read }),
      (error: { code?: string }) => error.code === 'APPROVAL_REQUIRED',
    );
  }
  // No attest: refused, never read.
  await assert.rejects(
    searchFill(machine.core, { confirm: true }, 'cli', { env: machine.env, deps: machine.deps, read }),
    (error: { code?: string }) => error.code === 'APPROVAL_REQUIRED',
  );
  // An attest that finds no person: refused, never read.
  const refusing = async () => {
    throw Object.assign(new Error('only a person can'), { code: 'APPROVAL_REQUIRED' });
  };
  await assert.rejects(
    searchFill(machine.core, { confirm: true }, 'cli', {
      env: machine.env,
      deps: machine.deps,
      read,
      attest: refusing,
    }),
    /only a person can/u,
  );
  assert.equal(reads.length, 0);
});

test('Search off: nothing to fill; an account Search does not keep is never read; at most the past 30 days', async () => {
  const off = searchMachine({ enabled: 'off', accounts: [MAIL.id, SLACK.id] });
  await recordReads(off);
  const { reads, read } = standIn();
  const options = { env: off.env, deps: off.deps, read, attest };
  assert.equal((await searchFill(off.core, {}, 'cli', options)).state, 'off');
  await assert.rejects(searchFill(off.core, { confirm: true }, 'cli', options), (error: { code?: string }) => {
    return error.code === 'USAGE';
  });
  const mailOnly = searchMachine({ enabled: 'on', accounts: [MAIL.id] });
  await recordReads(mailOnly);
  const only = await searchFill(mailOnly.core, { confirm: true, limit: 50 }, 'cli', {
    env: mailOnly.env,
    deps: mailOnly.deps,
    read,
    attest,
  });
  assert.equal(only.state, 'filled');
  assert.ok(reads.every((each) => each.channel === 'gmail' && each.accountId === MAIL.id));
  // A shorter span leaves out what is older — here all but yesterday's; a longer one than 30 days is refused.
  const machine = kept();
  await recordReads(machine);
  const two = await searchFill(machine.core, { since: '2d' }, 'cli', { env: machine.env, deps: machine.deps, read });
  assert.equal(two.messages, 2 + 1);
  await assert.rejects(
    searchFill(machine.core, { since: '31d' }, 'cli', { env: machine.env, deps: machine.deps, read }),
    (error: { code?: string }) => error.code === 'USAGE',
  );
  await assert.rejects(
    searchFill(machine.core, { confirm: true, limit: 51 }, 'cli', {
      env: machine.env,
      deps: machine.deps,
      read,
      attest,
    }),
    (error: { code?: string }) => error.code === 'USAGE',
  );
});

test('nothing named twice, nothing already done or kept whole, and never more than the most a fill reads', () => {
  const session = AGENT;
  const lines = [1, 2, 3, 4].map((n) => ({
    ...gmailLine({}),
    at: ago(5 - n),
    session,
    items: [{ id: `msgN${n}` }, { id: 'msgN1' }],
  })) as unknown as Parameters<typeof fillReads>[0];
  const accounts = new Map([[MAIL.id, { alias: MAIL.alias, channel: 'gmail' as const }]]);
  const all = fillReads(lines, accounts, () => false);
  assert.deepEqual(
    all.reads.map((each) => each.ids[0]),
    ['msgN4', 'msgN1', 'msgN3', 'msgN2'],
  );
  assert.equal(all.capped, false);
  const skipped = fillReads(lines, accounts, (key) => key === `${MAIL.id} msgN3`);
  assert.deepEqual(
    skipped.reads.map((each) => each.ids[0]),
    ['msgN4', 'msgN1', 'msgN2'],
  );
  const capped = fillReads(lines, accounts, () => false, 2);
  assert.deepEqual(
    capped.reads.map((each) => each.ids[0]),
    ['msgN4', 'msgN1'],
  );
  assert.equal(capped.capped, true);
  // An id that is not a message's id, and an account of another channel, name nothing.
  const odd = fillReads(
    [{ ...lines[0], items: [{ id: '--inbox' }, { id: '../x' }] }] as unknown as Parameters<typeof fillReads>[0],
    accounts,
    () => false,
  );
  assert.equal(odd.reads.length, 0);
  const wrong = fillReads(lines, new Map([[MAIL.id, { alias: MAIL.alias, channel: 'slack' as const }]]), () => false);
  assert.equal(wrong.reads.length, 0);
  // A name a parser could take for an option is never a word of the command.
  const dashed = fillReads(lines, new Map([[MAIL.id, { alias: '--inbox', channel: 'gmail' as const }]]), () => false);
  assert.equal(dashed.reads.length, 0);
});

test('an exit status says how a read ended', () => {
  assert.equal(outcomeOfExit(0), 'read');
  assert.equal(outcomeOfExit(66), 'gone');
  assert.equal(outcomeOfExit(77), 'sign-in');
  assert.equal(outcomeOfExit(75), 'busy');
  assert.equal(outcomeOfExit(69), 'unavailable');
  assert.equal(outcomeOfExit(null), 'unavailable');
  // Only a message no longer there is the message's own end. A crash or bad data may be the message: tried again, and
  // given up only after a few runs. A refusal, a usage or a setup the command could not run with is never the message.
  assert.equal(outcomeOfExit(1), 'error');
  assert.equal(outcomeOfExit(65), 'error');
  for (const code of [10, 64, 78, 2, 127]) assert.equal(outcomeOfExit(code), 'refused', String(code));
});

// ── Through the channel's launcher, and at the terminal ───────────────────────────────────────────────────────

/** A fake stable launcher for `name`: a shell script that writes the words it was given beside itself, and exits so. */
function fakeLauncher(machine: SearchMachine, name: 'gmail' | 'slack', exit: number, body = ''): string {
  const launch = join(machine.core.paths.dataDir, 'launch');
  mkdirSync(launch, { recursive: true });
  writeFileSync(join(launch, `${name}.current`), `current=0.37.0-${name}\n`);
  const script = join(launch, name);
  writeFileSync(
    script,
    `#!/bin/sh\nprintf '%s\\n' "$@" >> "\${0%/*}/${name}.argv"\nprintf '%s %s\\n' "$NO_COLOR" "$AGENT_COMMS_UPDATE_CHECK" > "\${0%/*}/${name}.env"\n${body}exit ${exit}\n`,
  );
  chmodSync(script, 0o700);
  return join(launch, `${name}.argv`);
}

const POSIX = process.platform !== 'win32';

test('the read runs the channel’s own launcher, its words then --json and this core’s folders, and reads only its exit', {
  skip: !POSIX,
}, async () => {
  const machine = kept();
  const argv = fakeLauncher(machine, 'gmail', 0);
  const reader = launcherReader(machine.core, machine.env);
  const read: FillRead = {
    channel: 'gmail',
    accountId: MAIL.id,
    alias: MAIL.alias,
    words: ['read', 'msgA1', '--inbox', MAIL.alias],
    ids: ['msgA1'],
  };
  const signal = new AbortController().signal;
  assert.equal(await reader(read, signal), 'read');
  const paths = machine.core.paths;
  assert.deepEqual(readFileSync(argv, 'utf8').trim().split('\n'), [
    'read',
    'msgA1',
    '--inbox',
    MAIL.alias,
    '--json',
    '--config-dir',
    paths.configDir,
    '--state-dir',
    paths.stateDir,
    '--data-dir',
    paths.dataDir,
    '--secrets-dir',
    paths.secretsDir,
  ]);
  assert.equal(readFileSync(join(paths.dataDir, 'launch', 'gmail.env'), 'utf8').trim(), '1 off');
  // Slack has no launcher here: not installed, and nothing runs.
  assert.equal(await reader({ ...read, channel: 'slack' }, signal), 'not-installed');
  fakeLauncher(machine, 'gmail', 77);
  assert.equal(await reader(read, signal), 'sign-in');
});

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});
const UNATTESTED = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' });

test('search fill at the surface: what it would read first, then --confirm from the app; refused where nothing attests it', {
  skip: !POSIX,
}, async () => {
  const machine = kept();
  await recordReads(machine);
  const gmail = fakeLauncher(machine, 'gmail', 0);
  const slack = fakeLauncher(machine, 'slack', 0);
  const cli = async (words: string[], appOrigin = ATTESTED) => {
    const run = await runMain(['--json', 'search', 'fill', ...words], machine.env, process.platform, {
      search: machine.deps,
      appOrigin,
    });
    return {
      code: run.code,
      envelope: run.json() as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } },
    };
  };
  const preview = await cli([]);
  assert.equal(preview.code, 0);
  assert.equal(preview.envelope.data?.state, 'ready');
  assert.equal(preview.envelope.data?.messages, 8);
  assert.equal(existsSync(gmail), false, 'nothing is read before --confirm');
  // --limit goes with --confirm only.
  assert.equal((await cli(['--limit', '2'])).code, 64);
  const refused = await cli(['--confirm'], UNATTESTED);
  assert.equal(refused.code, 10);
  assert.equal(refused.envelope.error?.code, 'APPROVAL_REQUIRED');
  assert.equal(existsSync(gmail), false);
  const ran = await cli(['--confirm', '--limit', '50']);
  assert.equal(ran.code, 0, JSON.stringify(ran.envelope));
  assert.equal(ran.envelope.data?.state, 'filled');
  assert.equal(
    readFileSync(gmail, 'utf8')
      .split('\n')
      .filter((word) => word === 'read').length,
    3,
  );
  assert.match(readFileSync(slack, 'utf8'), /^thread$/mu);
  const again = await cli(['--confirm']);
  assert.equal(again.envelope.data?.state, 'filled');
  // Its human words: the board's.
  const said = await runMain(['search', 'fill'], machine.env, process.platform, { search: machine.deps });
  assert.equal(said.stdout.trim(), 'Already filled from the past 30 days.');
});

// ── The security review of 2026-11-11 ─────────────────────────────────────────────────────────────────────────

test('Delete everything during a fill stops it: no more reads, and neither the folder nor fill.json comes back', async () => {
  const machine = kept();
  await recordReads(machine);
  const paths = searchPaths(machine.stateDir);
  const reads: FillRead[] = [];
  let deleting: Promise<unknown> | null = null;
  const read = async (each: FillRead): Promise<FillOutcome> => {
    reads.push(each);
    if (deleting === null) {
      deleting = searchDeleteEverything(machine.core, { all: true, confirm: true }, 'cli', {
        env: machine.env,
        deps: machine.deps,
      });
      for (let tries = 0; tries < 300 && !existsSync(paths.stop); tries += 1) await sleep(10);
      // Time enough for a delete that does not wait for the fill to have taken the folder.
      await sleep(300);
    }
    return 'read';
  };
  await searchFill(machine.core, { confirm: true, limit: 50 }, 'cli', {
    env: machine.env,
    deps: machine.deps,
    read,
    attest,
  });
  await deleting;
  assert.equal(reads.length, 1, 'nothing more is read once Delete everything began');
  assert.equal(existsSync(join(paths.dir, 'fill.json')), false);
  assert.equal(existsSync(paths.dir), false, 'the fill never makes the folder again');
});

test('a read that fails for the account — its setup, its words, a refusal — leaves its messages, and spends nothing', {
  skip: !POSIX,
}, async () => {
  const machine = kept();
  await recordReads(machine);
  fakeLauncher(machine, 'gmail', 78);
  fakeLauncher(machine, 'slack', 0);
  const options = { env: machine.env, deps: machine.deps, attest };
  for (let run = 0; run < 3; run += 1) {
    const result = await searchFill(machine.core, { confirm: true, limit: 50 }, 'cli', options);
    assert.equal(result.state, 'ready');
    assert.equal(result.messages, 3, 'Gmail’s three wait');
    assert.deepEqual(result.run?.waiting, [{ alias: MAIL.alias, reason: 'failed' }]);
    assert.equal(result.run?.failed, 0);
  }
  const state = await readFillState(searchPaths(machine.stateDir));
  assert.equal(state.filledAt, null);
  assert.ok(!state.done.some((key) => key.startsWith(MAIL.id)), 'no Gmail message is done');
});

test('a read that crashes is tried again on later runs, and only that message is given up after three', {
  skip: !POSIX,
}, async () => {
  const machine = kept();
  await recordReads(machine);
  fakeLauncher(machine, 'gmail', 1);
  fakeLauncher(machine, 'slack', 0);
  const options = { env: machine.env, deps: machine.deps, attest };
  const runs = [];
  for (let run = 0; run < 3; run += 1)
    runs.push(await searchFill(machine.core, { confirm: true, limit: 50 }, 'cli', options));
  assert.deepEqual(
    runs.map((result) => [result.state, result.messages, result.run?.failed]),
    [
      ['ready', 3, 0],
      ['ready', 3, 0],
      ['ready', 2, 1],
    ],
  );
  // One Gmail read a run: the account waits after it.
  const argv = readFileSync(join(machine.core.paths.dataDir, 'launch', 'gmail.argv'), 'utf8');
  assert.equal(argv.split('\n').filter((word) => word === 'msgA1').length, 3);
  assert.equal(argv.split('\n').filter((word) => word === 'msgB1').length, 0);
  assert.equal((await readFillState(searchPaths(machine.stateDir))).filledAt, null);
});

test('a read whose capture could not keep it is not counted as kept, and its messages wait', {
  skip: !POSIX,
}, async () => {
  const machine = kept();
  await recordReads(machine);
  const failure = join(searchPaths(machine.stateDir).dir, 'capture-failure.json');
  fakeLauncher(
    machine,
    'gmail',
    0,
    `printf '{"at":"%s","message":"the secret store did not give the key in time","pid":%s}\\n' "${new Date().toISOString()}" "$$" > '${failure}'\n`,
  );
  fakeLauncher(machine, 'slack', 0);
  const result = await searchFill(machine.core, { confirm: true, limit: 50 }, 'cli', {
    env: machine.env,
    deps: machine.deps,
    attest,
  });
  assert.equal(result.state, 'ready');
  assert.equal(result.run?.read, 5, 'only Slack’s five were kept');
  assert.deepEqual(result.run?.waiting, [{ alias: MAIL.alias, reason: 'not-kept' }]);
  assert.equal(result.messages, 3);
});

test('one fill at a time: a second, from the app or a terminal, is refused while the first reads', async () => {
  const machine = kept();
  await recordReads(machine);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered: () => void = () => {};
  const inFirst = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const options = { env: machine.env, deps: machine.deps, attest };
  const first = searchFill(machine.core, { confirm: true, limit: 1 }, 'cli', {
    ...options,
    read: async () => {
      entered();
      await gate;
      return 'read';
    },
  });
  await inFirst;
  const second: FillRead[] = [];
  await assert.rejects(
    searchFill(machine.core, { confirm: true, limit: 1 }, 'cli', {
      ...options,
      read: async (each: FillRead) => {
        second.push(each);
        return 'read' as const;
      },
    }),
    (error: { code?: string; message?: string }) =>
      error.code === 'TRANSIENT' && /already running/u.test(String(error.message)),
  );
  assert.equal(second.length, 0);
  release();
  assert.equal((await first).run?.read, 1);
  // Once it is done, the next goes on.
  const next = await searchFill(machine.core, { confirm: true, limit: 1 }, 'cli', {
    ...options,
    read: async () => 'read',
  });
  assert.equal(next.run?.read, 2);
});

test('a read past its time, or stopped, is ended: asked to stop, then killed, and gone before the fill goes on', {
  skip: !POSIX,
}, async () => {
  const machine = kept();
  const pidFile = join(machine.core.paths.dataDir, 'launch', 'gmail.pid');
  // A read that ignores being asked to stop.
  fakeLauncher(machine, 'gmail', 0, `trap '' TERM\nprintf '%s' "$$" > '${pidFile}'\nexec /bin/sleep 30\n`);
  const read: FillRead = {
    channel: 'gmail',
    accountId: MAIL.id,
    alias: MAIL.alias,
    words: ['read', 'msgA1', '--inbox', MAIL.alias],
    ids: ['msgA1'],
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const timed = launcherReader(machine.core, machine.env, { timeoutMs: 300, killGraceMs: 300 });
  const started = Date.now();
  assert.equal(await timed(read, new AbortController().signal), 'unavailable');
  assert.ok(Date.now() - started < 5_000);
  assert.equal(alive(Number(readFileSync(pidFile, 'utf8'))), false, 'killed, and gone');
  // Stopped from outside — Delete everything — the same way.
  const stopping = new AbortController();
  const stopped = launcherReader(machine.core, machine.env, { timeoutMs: 60_000, killGraceMs: 300 })(
    read,
    stopping.signal,
  );
  for (let tries = 0; tries < 300 && !existsSync(pidFile); tries += 1) await sleep(10);
  await sleep(100);
  stopping.abort();
  assert.equal(await stopped, 'unavailable');
  assert.equal(alive(Number(readFileSync(pidFile, 'utf8'))), false);
});

test('a fill of fewer days never marks the 30-day fill done; an unreadable fill.json is said, not hidden', async () => {
  const machine = kept();
  await recordReads(machine);
  const { read } = standIn();
  const options = { env: machine.env, deps: machine.deps, read, attest };
  const short = await searchFill(machine.core, { since: '2d', confirm: true, limit: 50 }, 'cli', options);
  assert.notEqual(short.state, 'filled');
  assert.equal(short.filledAt, null);
  assert.equal((await readFillState(searchPaths(machine.stateDir))).filledAt, null);
  const rest = await searchFill(machine.core, {}, 'cli', options);
  assert.equal(rest.state, 'ready');
  assert.equal(rest.messages, 8 - 3);
  // fill.json that cannot be read: read as nothing done, and the result says so.
  writeFileSync(join(searchPaths(machine.stateDir).dir, 'fill.json'), '{not json');
  const said = await searchFill(machine.core, {}, 'cli', options);
  assert.equal(said.messages, 8);
  assert.equal(said.problems.length, 1);
  assert.match(said.problems[0] as string, /could not be read/u);
});
