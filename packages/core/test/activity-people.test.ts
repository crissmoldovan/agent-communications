import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ActivityItem, ActivityLineInput, ActivitySession } from '../src/activity.ts';
import { type Core, openCore } from '../src/core.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { type ActivityPeopleResult, activityPeople } from '../src/operations/activity-people.ts';
import { runMain } from './helpers/main-in-process.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Discover people (design 2026-11-20 §3, §9, §10; plan B3): `activity people`, who a workspace's agent sessions met —
 * the senders of what they read whole, and the recipients of what they sent — from the activity record alone. Every
 * test runs against a temporary home, state and config folder, with made-up people and accounts.
 */

const MAIL = { id: 'ibx_AAAAAAAAAAAAAAAA', alias: 'acme/gmail' };
const SLACK = { id: 'acc_AAAAAAAAAAAAAAAA', alias: 'acme/slack' };
const NORTH = { id: 'ibx_BBBBBBBBBBBBBBBB', alias: 'north/gmail' };
const CREATED = '2026-09-20T00:00:00.000Z';

function inbox(id: string, email: string) {
  return {
    id,
    provider: 'gmail',
    email,
    identity: 'oidc',
    client: 'desktop',
    tier: 'read',
    contacts: false,
    grantedScopes: [],
    secretRef: `gmail:refresh:${id}`,
    createdAt: CREATED,
  };
}

const CONFIG = {
  tenants: { acme: { createdAt: CREATED }, north: { createdAt: CREATED } },
  inboxes: { 'acme/gmail': inbox(MAIL.id, 'jo@acme.example'), 'north/gmail': inbox(NORTH.id, 'jo@north.example') },
  accounts: {
    'acme/slack': {
      id: SLACK.id,
      platform: 'slack',
      workspace: 'T0ACME',
      userId: 'U0JOJOJO',
      tier: 'read',
      mode: 'read',
      grantedScopes: [],
      secretRef: `slack:token:${SLACK.id}`,
      createdAt: CREATED,
    },
  },
};

/** Words only a sender, an agent or a person wrote — none of which may reach an answer. */
const CANARIES = [
  'CANARY-SUBJECT-7f3',
  'CANARY-QUERY-x1',
  'CANARY-CONVERSATION-c9',
  'CANARY-FILE-m8.pdf',
  'CANARY-REASON-k4',
  '/example/home/work/CANARY-FOLDER',
];

interface Machine {
  env: Record<string, string>;
  core: Core;
}

function machine(): Machine {
  const home = tempDir('comms-activity-people-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  writeFileSync(join(configDir, 'config.json'), `${JSON.stringify({ version: 2, ...CONFIG }, null, 2)}\n`);
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    PATH: join(home, 'bin'),
    AGENT_COMMS_CONFIG_DIR: configDir,
    AGENT_COMMS_STATE_DIR: join(home, 'state'),
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  return { env, core: openCore({ env, caller: CORE_CALLER }) };
}

function window(key: string): ActivitySession {
  return {
    key,
    process: `p-${key}`,
    pid: 4242,
    client: { name: 'claude-code', version: '2.1.0' },
    folder: '/example/home/work/CANARY-FOLDER',
    grouped: true,
    surface: 'mcp',
  };
}

/** A command a person typed alone: not an agent's read. */
function typed(key: string): ActivitySession {
  return { key, process: `p-${key}`, pid: 5151, folder: null, grouped: false, surface: 'cli', ancestors: ['zsh'] };
}

function ago(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function line(over: Partial<ActivityLineInput> & { session: ActivitySession }): ActivityLineInput {
  return {
    at: ago(30),
    channel: 'gmail',
    account: MAIL,
    operation: 'gmail.message.read',
    kind: 'read',
    outcome: 'ok',
    ms: 5,
    ...over,
  };
}

async function record(core: Core, lines: ActivityLineInput[]): Promise<void> {
  for (const each of lines) assert.equal(await core.activity.append(each), true);
}

function mail(id: string, name: string, address: string): ActivityItem {
  return { id, subject: 'CANARY-SUBJECT-7f3', from: { name, address } };
}

function post(ts: string, name: string, userId?: string): ActivityItem {
  return {
    id: ts,
    from: { name, ...(userId === undefined ? {} : { userId }) },
    conversation: 'CANARY-CONVERSATION-c9',
  };
}

const ENVELOPE =
  /^<untrusted-content boundary="([^"]+)" field="([a-z-]+)">\n([\s\S]*)\n<\/untrusted-content boundary="\1">$/;

function inside(field: string | null, name: string): { boundary: string; text: string } {
  const held = ENVELOPE.exec(field ?? '');
  assert.ok(held, `not enveloped: ${field}`);
  assert.equal(held[2], name);
  return { boundary: held[1] as string, text: held[3] as string };
}

const person = (result: ActivityPeopleResult, handle: string) => {
  const found = result.people.find((each) => each.handle === handle);
  assert.ok(found, `no ${handle} in ${JSON.stringify(result.people.map((each) => each.handle))}`);
  return found;
};

async function recordTheWeek(core: Core): Promise<void> {
  const a = window('aaaaaaaaaaaaaaaa');
  const b = window('bbbbbbbbbbbbbbbb');
  await record(core, [
    line({ at: ago(120), session: a, items: [mail('m1', 'Dana Reyes', 'DANA@Acme.Example')] }),
    // The same message read again, by another session: one message, two sessions. The newer name is kept.
    line({
      at: ago(100),
      session: b,
      operation: 'gmail.thread.read',
      items: [mail('m1', 'Dana R.', 'dana@acme.example'), mail('m2', 'Jo', 'jo@acme.example')],
    }),
    // A search's hits, a refused read and a person's own command read nothing whole: none counts.
    line({
      at: ago(95),
      session: a,
      operation: 'gmail.search',
      query: 'CANARY-QUERY-x1',
      items: [mail('m3', 'Ola', 'ola@acme.example')],
    }),
    line({
      at: ago(94),
      session: a,
      outcome: 'refused',
      reason: 'CANARY-REASON-k4',
      items: [mail('m4', 'Ola', 'ola@acme.example')],
    }),
    line({ at: ago(93), session: typed('cccccccccccccccc'), items: [mail('m5', 'Ola', 'ola@acme.example')] }),
    // A send that went: its recipients, once each; one refused: nothing.
    line({
      at: ago(80),
      session: a,
      operation: 'gmail.send.execute',
      kind: 'write',
      recipients: ['mira@field.example', 'jo@acme.example', 'not an address'],
      items: [{ id: 's1', subject: 'CANARY-SUBJECT-7f3', name: 'CANARY-FILE-m8.pdf' }],
    }),
    line({
      at: ago(79),
      session: a,
      operation: 'gmail.send.execute',
      kind: 'write',
      outcome: 'refused',
      recipients: ['ola@acme.example'],
    }),
    // Slack: a poster with a user id is a handle; one recorded before ids were kept is not; your own is left out.
    line({
      at: ago(60),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.read',
      channelId: 'C0ENG',
      items: [
        post('1700000001.000100', 'Mira Okafor', 'U0MIRA01'),
        post('1700000002.000100', 'Old Name'),
        post('1700000003.000100', 'Jo', 'U0JOJOJO'),
      ],
    }),
    // Another workspace's mailbox: counted, never read for its people.
    line({ at: ago(50), session: a, account: NORTH, items: [mail('n1', 'Nora North', 'nora@north.example')] }),
  ]);
}

test('activity people: the senders of what agents read whole and the recipients of what was sent, by handle', async () => {
  const m = machine();
  await recordTheWeek(m.core);
  const result = await activityPeople(m.core, { workspace: 'acme', since: '7d' }, { env: m.env });

  assert.deepEqual(
    result.people.map((each) => [each.handle, each.channel, each.messages, each.sessions]),
    [
      ['slack:T0ACME/U0MIRA01', 'slack', 1, 1],
      ['email:mira@field.example', 'gmail', 1, 1],
      ['email:dana@acme.example', 'gmail', 1, 2],
    ],
  );
  assert.deepEqual(result.leftOut, { own: 3, noHandle: 2, otherWorkspace: 1 });
  assert.equal(result.recording, true);
  assert.equal(result.keptDays, 30);

  const dana = person(result, 'email:dana@acme.example');
  assert.equal(inside(dana.name, 'display-name').text, 'Dana R.', 'the newest name');
  assert.equal(inside(dana.address, 'address').text, 'dana@acme.example');
  assert.deepEqual(dana.accounts, [{ id: MAIL.id, messages: 1 }]);
  const mira = person(result, 'slack:T0ACME/U0MIRA01');
  assert.equal(inside(mira.name, 'display-name').text, 'Mira Okafor');
  assert.equal(mira.address, null, 'an address is mail’s only');
  assert.equal(person(result, 'email:mira@field.example').name, null, 'a recipient comes with no name');

  // One boundary for the whole answer.
  const boundaries = new Set(
    result.people.flatMap((each) =>
      [each.name, each.address].flatMap((field) =>
        field === null ? [] : [inside(field, ENVELOPE.exec(field)?.[2] ?? '').boundary],
      ),
    ),
  );
  assert.equal(boundaries.size, 1);

  // Nothing but names and handles: no subject, query, conversation, folder, file name or reason, no one left out.
  const said = JSON.stringify(result);
  for (const canary of [...CANARIES, 'Ola', 'Nora', 'Old Name', 'C0ENG']) assert.ok(!said.includes(canary), canary);
});

test('the copier keeps exactly what activity people reads, and a sender’s Slack user id only when it is one', async () => {
  const m = machine();
  await recordTheWeek(m.core);
  await record(m.core, [
    line({
      session: window('dddddddddddddddd'),
      channel: 'slack',
      account: SLACK,
      operation: 'slack.thread',
      items: [{ id: '1700000004.000100', from: { name: 'Odd', userId: 'not-an-id <b>' } }],
    }),
  ]);
  const lines = await m.core.activity.peopleLines({ since: ago(60 * 24), until: ago(-1) });
  assert.ok(lines.length >= 10);
  const keys = new Set<string>();
  for (const each of lines) {
    for (const key of Object.keys(each)) keys.add(key);
    assert.deepEqual(Object.keys(each.account).sort(), ['alias', 'id']);
    assert.equal(each.account.alias, '');
    assert.deepEqual(Object.keys(each.session).sort(), ['folder', 'grouped', 'key', 'pid', 'process', 'surface']);
    assert.equal(each.session.folder, null);
    for (const item of each.items ?? []) {
      assert.deepEqual(
        Object.keys(item).filter((key) => key !== 'from'),
        ['id'],
      );
      for (const key of Object.keys(item.from ?? {})) assert.ok(['name', 'address', 'userId'].includes(key), key);
    }
  }
  assert.deepEqual([...keys].sort(), [
    'account',
    'at',
    'channel',
    'count',
    'items',
    'kind',
    'ms',
    'operation',
    'outcome',
    'recipients',
    'session',
  ]);
  const odd = lines.flatMap((each) => each.items ?? []).find((item) => item.id === '1700000004.000100');
  assert.deepEqual(odd?.from, { name: 'Odd' }, 'an id that is not one is not kept');
  const text = JSON.stringify(lines);
  for (const canary of CANARIES) assert.ok(!text.includes(canary), canary);
});

test('activity people takes a workspace this machine has, and a window that runs forwards', async () => {
  const m = machine();
  await assert.rejects(activityPeople(m.core, { workspace: 'nowhere' }, { env: m.env }), { code: 'NOT_FOUND' });
  await assert.rejects(activityPeople(m.core, { workspace: 'acme', since: '1d', until: '2d' }, { env: m.env }), {
    code: 'USAGE',
  });
  const run = await runMain(['activity', 'people', '--json'], m.env, process.platform);
  assert.notEqual(run.code, 0, 'the workspace is required');
});

test('activity people is refused inside an MCP server’s process and under an agent’s marker, before anything is read', async () => {
  const m = machine();
  await recordTheWeek(m.core);
  for (const [marker, value, reason] of [
    ['AGENTCOMMS_MCP_SERVER', 'core', 'MCP_SERVER_PROCESS'],
    ['CLAUDECODE', '1', 'AGENT_MARKER'],
    ['CODEX_THREAD_ID', '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70', 'AGENT_MARKER'],
  ] as const) {
    const env = { ...m.env, [marker]: value };
    await assert.rejects(activityPeople(m.core, { workspace: 'acme' }, { env }), (error: unknown) => {
      const refused = error as { code?: string; details?: { reason?: string; marker?: string } };
      assert.equal(refused.code, 'APPROVAL_REQUIRED');
      assert.equal(refused.details?.reason, reason);
      return true;
    });
    const run = await runMain(['activity', 'people', '--workspace', 'acme', '--json'], env, process.platform);
    assert.equal(run.code, 10, run.stdout + run.stderr);
    assert.ok(!run.stdout.includes('dana@acme.example'), 'nothing is read before the refusal');
  }
  // As the person, the command answers what the operation does.
  const run = await runMain(
    ['activity', 'people', '--workspace', 'acme', '--since', '7d', '--json'],
    m.env,
    process.platform,
  );
  assert.equal(run.code, 0, run.stdout + run.stderr);
  const data = (run.json() as { data: ActivityPeopleResult }).data;
  assert.equal(data.people.length, 3);
});
