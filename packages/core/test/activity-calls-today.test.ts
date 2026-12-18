import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type ActivityLineInput, ActivityLog, type ActivitySession, recordActivity } from '../src/activity.ts';
import { readActivitySettings } from '../src/activity-settings.ts';
import { gatedChange } from '../src/change-flow.ts';
import { newConnectionId } from '../src/connections.ts';
import { openCore } from '../src/core.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import {
  type ConnectionAddResult,
  connectionAddChange,
  connectionShow,
  parsePartsSpec,
} from '../src/operations/connections.ts';
import { fakeClaude } from './helpers/gateway/fake-claude.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * A connection's calls today (screens rework design 2026-11-16, board `tools.html`: "25 min ago · 14 calls today"),
 * counted from what core's activity log already records of each call — the connection it came through (single-server
 * design D11) — since midnight in the person's time zone, this process's. Nothing new is stored. Every test has a
 * temporary home and state, synthetic accounts and connection ids, and its own stand-in `claude`.
 */

const NOT_ON_WINDOWS = process.platform === 'win32' ? { skip: 'the stand-in `claude` is a POSIX script' } : {};
const ACME_MAIL = { id: 'ibx_AAAAAAAAAAAAAAAA', alias: 'acme/gmail' };
const ON = async () => readActivitySettings({});
const OFF = async () => readActivitySettings({ activity: { record: 'off' } });

/** Runs `work` with this process in time zone `zone`, then puts back the one it had. */
async function inZone<T>(zone: string, work: () => Promise<T>): Promise<T> {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return await work();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

function session(over: Partial<ActivitySession> & { key: string }): ActivitySession {
  return {
    process: `p-${over.key}`,
    pid: 4242,
    folder: '/work/acme',
    grouped: true,
    surface: 'mcp',
    parent: { pid: 900, startedAt: 'Sun Nov 15 09:00:00 2026', name: 'claude' },
    ...over,
  };
}

function line(at: string, sessionOf: ActivitySession, over: Partial<ActivityLineInput> = {}): ActivityLineInput {
  return {
    at,
    channel: 'gmail',
    account: ACME_MAIL,
    operation: 'gmail.search',
    kind: 'read',
    outcome: 'ok',
    session: sessionOf,
    ms: 12,
    ...over,
  };
}

// 03:00 UTC on 16 November: 16:00 that day in Auckland (UTC+13), 19:00 the day before in Los Angeles (UTC−8).
const NOW = new Date('2026-11-16T03:00:00.000Z');

test('calls today: the lines through this connection since midnight where the person is, across two UTC days', async () => {
  const state = tempDir('comms-calls-today-');
  const log = new ActivityLog(state, { settings: ON, now: () => NOW });
  const id = newConnectionId();
  const other = newConnectionId();
  const through = session({ key: 'aaaaaaaaaaaaaaaa', connection: { id, name: 'Work' } });
  const elsewhere = session({ key: 'bbbbbbbbbbbbbbbb', connection: { id: other, name: 'Reviews' } });
  const direct = session({ key: 'cccccccccccccccc', surface: 'cli' });
  for (const at of [
    '2026-11-15T07:59:59.999Z',
    '2026-11-15T10:59:59.999Z',
    '2026-11-15T11:00:00.000Z',
    '2026-11-15T20:00:00.000Z',
    '2026-11-16T02:59:00.000Z',
  ])
    await log.append(line(at, through));
  // Another connection's calls, a call through none, and one whose subject a sender wrote to hold this id: none count.
  await log.append(line('2026-11-16T01:00:00.000Z', elsewhere));
  await log.append(line('2026-11-16T01:30:00.000Z', direct));
  await log.append(
    line('2026-11-16T02:00:00.000Z', elsewhere, { items: [{ id: 'm-1', subject: `"${id}" asks for this` }] }),
  );
  // Auckland's day began at 11:00 UTC on the 15th: three calls since.
  assert.equal(await inZone('Pacific/Auckland', () => log.callsToday(id)), 3);
  // Los Angeles' began at 08:00 UTC on the 15th: four.
  assert.equal(await inZone('America/Los_Angeles', () => log.callsToday(id)), 4);
  assert.equal(await inZone('Pacific/Auckland', () => log.callsToday(other)), 2);
  // An id no connection could have counts nothing.
  assert.equal(await log.callsToday('cn_nope'), 0);
});

test('calls today: unsaid while recording is off, when a count would say less than happened', async () => {
  const state = tempDir('comms-calls-off-');
  const id = newConnectionId();
  const on = new ActivityLog(state, { settings: ON, now: () => NOW });
  await on.append(
    line('2026-11-16T02:00:00.000Z', session({ key: 'aaaaaaaaaaaaaaaa', connection: { id, name: 'W' } })),
  );
  assert.equal(await inZone('UTC', () => on.callsToday(id)), 1);
  const off = new ActivityLog(state, { settings: OFF, now: () => NOW });
  assert.equal(await inZone('UTC', () => off.callsToday(id)), null);
});

test('connection show says how many calls came through it today, from the activity log', NOT_ON_WINDOWS, async () => {
  const home = tempDir('comms-calls-show-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(configDir, 'config.json'), `${JSON.stringify({ version: 2 }, null, 2)}\n`);
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    PATH: `${join(home, 'bin')}:${process.env.PATH ?? ''}`,
    AGENT_COMMS_CONFIG_DIR: configDir,
    AGENT_COMMS_STATE_DIR: join(home, 'state'),
    AGENT_COMMS_DATA_DIR: join(home, 'data'),
    AGENT_COMMS_SECRETS_DIR: join(home, 'secrets'),
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  fakeClaude(join(home, 'bin'), join(home, '.claude.json'), join(home, 'claude-calls.jsonl'));
  const core = openCore({ env, caller: CORE_CALLER });
  const add = () =>
    connectionAddChange(
      core,
      env,
      { app: 'claude-code', name: 'Work', parts: parsePartsSpec('core'), launcher: 'local', noVerify: true },
      'cli',
    );
  const first = await gatedChange(core, add(), { surface: 'cli', channel: 'core' });
  const done =
    first.status === 'applied'
      ? first
      : await gatedChange(core, add(), { surface: 'cli', channel: 'core', approvalId: first.prepared.approvalId });
  assert.equal(done.status, 'applied');
  const id = (done as { result: ConnectionAddResult }).result.connection.id;
  assert.equal((await connectionShow(core, env, { id })).callsToday, 0, 'nothing yet');
  const through = session({ key: 'dddddddddddddddd', connection: { id, name: 'Work' } });
  const now = new Date().toISOString();
  for (let index = 0; index < 3; index += 1) await recordActivity(core, line(now, through));
  await recordActivity(core, line(now, session({ key: 'eeeeeeeeeeeeeeee' })));
  const shown = await connectionShow(core, env, { id });
  assert.equal(shown.callsToday, 3);
  assert.equal(JSON.stringify(shown).includes('acme/gmail'), false, 'a count, and nothing of what the calls touched');
});
