import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ActivityItem, ActivityLineInput, ActivitySession } from '../src/activity.ts';
import { type Core, openCore } from '../src/core.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import {
  ACTIVITY_WRITES_MAX,
  type ActivityWrite,
  type ActivityWritesResult,
  activityWrites,
} from '../src/operations/activity-writes.ts';
import { runMain } from './helpers/main-in-process.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Discover workflows (design 2026-11-22 §4, §8, §9, §11; plan R3): `activity writes`, what a workspace's agent sessions
 * did with its messages — each post, reply, draft, send and approval, and each read by its poster — from the activity
 * record alone. Every test runs against a temporary home, state and config folder, with made-up people and accounts.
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
  'CANARY-FILE-m8.pdf',
  'CANARY-REASON-k4',
  'CANARY-BODY-b2',
  'CANARY-TEXT-t5',
  'mpdm-jo--dana-1',
];

interface Machine {
  env: Record<string, string>;
  core: Core;
  home: string;
}

function machine(): Machine {
  const home = tempDir('comms-activity-writes-');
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
  return { env, core: openCore({ env, caller: CORE_CALLER }), home };
}

const PROJECT = '/example/home/work/acme-site';

function window(key: string, folder: string | null = PROJECT): ActivitySession {
  return {
    key,
    process: `p-${key}`,
    pid: 4242,
    client: { name: 'claude-code', version: '2.1.0' },
    folder,
    grouped: true,
    surface: 'mcp',
  };
}

/** A command a person typed alone: not an agent's. */
function typed(key: string): ActivitySession {
  return { key, process: `p-${key}`, pid: 5151, folder: PROJECT, grouped: false, surface: 'cli', ancestors: ['zsh'] };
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

function post(ts: string, conversation: string, name?: string, userId?: string): ActivityItem {
  return {
    id: ts,
    ...(name === undefined ? {} : { from: { name, ...(userId === undefined ? {} : { userId }) } }),
    conversation,
  };
}

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const ENVELOPE =
  /^<untrusted-content boundary="([^"]+)" field="([a-z-]+)">\n([\s\S]*)\n<\/untrusted-content boundary="\1">$/;

function inside(field: string | null | undefined, name: string): string {
  const held = ENVELOPE.exec(field ?? '');
  assert.ok(held, `not enveloped: ${field}`);
  assert.equal(held[2], name);
  return held[3] as string;
}

/** A write, as a test reads it: its kind, channel, place's text, the key's input, and its poster's name and id. */
function shownOf(write: ActivityWrite) {
  return {
    at: write.at,
    kind: write.kind,
    channel: write.channel,
    place: write.place === null ? null : (ENVELOPE.exec(write.place)?.[3] ?? '?'),
    poster:
      write.poster === null
        ? null
        : [write.poster.name === null ? null : inside(write.poster.name, 'display-name'), write.poster.userId],
  };
}

async function recordTheWeek(core: Core): Promise<void> {
  const a = window('aaaaaaaaaaaaaaaa');
  const b = window('bbbbbbbbbbbbbbbb', '/example/home/work/client-acme');
  await record(core, [
    // A read of #support: once for each poster, by the conversation's id; a search's query is the agent's, and not kept.
    line({
      at: ago(300),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.read',
      query: 'CANARY-QUERY-x1',
      channelId: 'C0SUPPORT',
      items: [
        post('1700000001.000100', 'support', 'Mira Okafor', 'U0MIRA01'),
        post('1700000002.000100', 'support', 'Mira Okafor', 'U0MIRA01'),
        post('1700000003.000100', 'support', 'Dana Reyes', 'U0DANA01'),
      ],
    }),
    // A draft, its approval and its post in #launch: the post keeps only the id; its name is the approval's.
    line({
      at: ago(250),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.draft.create',
      kind: 'approval',
      items: [{ id: 'drf_launch', conversation: 'C0LAUNCH' }],
    }),
    line({
      at: ago(249),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.post.prepare',
      kind: 'approval',
      approvalId: 'apr_launch',
      items: [
        { id: 'drf_launch', conversation: '#launch' },
        { id: 'sha-of-a-file', name: 'CANARY-FILE-m8.pdf', size: 12 },
      ],
    }),
    line({
      at: ago(248),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.post.send',
      kind: 'write',
      approvalId: 'apr_launch',
      channelId: 'C0LAUNCH',
      thread: null,
      items: [{ id: '1700000009.000100', conversation: 'C0LAUNCH' }],
    }),
    // A reply in #support's thread: named by the read before it.
    line({
      at: ago(200),
      session: b,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.post.send',
      kind: 'write',
      approvalId: 'apr_reply',
      channelId: 'C0SUPPORT',
      thread: '1700000001.000100',
      items: [{ id: '1700000010.000100', conversation: 'C0SUPPORT' }],
    }),
    // An acknowledgement that replied, and one that only reacted; a reaction sent; an edit.
    line({
      at: ago(190),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.ack',
      kind: 'write',
      act: 'reply',
      items: [{ id: '1700000002.000100', conversation: 'C0SUPPORT' }],
    }),
    line({
      at: ago(189),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.ack',
      kind: 'write',
      act: 'reaction',
      items: [{ id: '1700000003.000100', conversation: 'C0SUPPORT' }],
    }),
    line({
      at: ago(188),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.react.send',
      kind: 'write',
      items: [{ id: '1700000003.000100', conversation: 'C0SUPPORT' }],
    }),
    // A group direct message: by its id, never by its name, which is its members' handles.
    line({
      at: ago(180),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.read',
      channelId: 'G0GROUP',
      items: [post('1700000020.000100', 'mpdm-jo--dana-1', 'Dana Reyes', 'U0DANA01')],
    }),
    // Mail: a read, a reply draft to it, its approval, its send — each tied to Dana by the message it answers.
    line({ at: ago(150), session: a, items: [mail('m1', 'Dana Reyes', 'DANA@Acme.Example')] }),
    line({
      at: ago(140),
      session: a,
      operation: 'gmail.draft.reply',
      kind: 'write',
      draftId: 'gd1',
      replyTo: { messageId: 'm1', threadId: 't1' },
      items: [{ id: 'gd1', subject: 'CANARY-SUBJECT-7f3' }],
    }),
    line({
      at: ago(139),
      session: a,
      operation: 'gmail.send.prepare',
      kind: 'approval',
      approvalId: 'gp1',
      draftId: 'gd1',
      recipients: ['dana@acme.example', 'mira@field.example'],
      items: [{ id: 'gd1', subject: 'CANARY-SUBJECT-7f3' }],
    }),
    line({
      at: ago(138),
      session: a,
      operation: 'gmail.send.execute',
      kind: 'write',
      approvalId: 'gp1',
      draftId: 'gd1',
      recipients: ['dana@acme.example', 'mira@field.example'],
      items: [{ id: 's1', subject: 'CANARY-SUBJECT-7f3', name: 'CANARY-FILE-m8.pdf' }],
    }),
    // A new message to one person: that person is the place's key.
    line({
      at: ago(120),
      session: b,
      operation: 'gmail.send.execute',
      kind: 'write',
      recipients: ['Mira@Field.Example'],
      items: [{ id: 's2', subject: 'CANARY-SUBJECT-7f3' }],
    }),
    // Left out: a refused send, a failed one, one a person typed alone, another workspace's, and one in no project.
    line({
      at: ago(110),
      session: a,
      operation: 'gmail.send.execute',
      kind: 'write',
      outcome: 'refused',
      reason: 'CANARY-REASON-k4',
      recipients: ['ola@acme.example'],
    }),
    line({
      at: ago(109),
      session: a,
      operation: 'gmail.send.execute',
      kind: 'write',
      outcome: 'failed',
      recipients: ['ola@acme.example'],
    }),
    line({
      at: ago(108),
      session: typed('cccccccccccccccc'),
      operation: 'gmail.send.execute',
      kind: 'write',
      recipients: ['ola@acme.example'],
    }),
    line({
      at: ago(107),
      session: a,
      account: NORTH,
      operation: 'gmail.send.execute',
      kind: 'write',
      recipients: ['nora@north.example'],
    }),
    // A search is no whole read, and lists nothing.
    line({ at: ago(100), session: a, operation: 'gmail.search', items: [mail('m3', 'Ola', 'ola@acme.example')] }),
  ]);
}

test('activity writes: what sessions did with a workspace’s messages, newest first, by place and content-free', async () => {
  const m = machine();
  await recordTheWeek(m.core);
  const result = await activityWrites(m.core, { workspace: 'acme', since: '7d' }, { env: m.env });

  assert.equal(result.complete, true);
  assert.equal(result.recording, true);
  assert.equal(result.keptDays, 30);
  assert.deepEqual(
    result.writes.map((write) => {
      const { at: _at, ...rest } = shownOf(write);
      return rest;
    }),
    [
      { kind: 'send', channel: 'gmail', place: 'mira@field.example', poster: null },
      {
        kind: 'send',
        channel: 'gmail',
        place: 'dana@acme.example, mira@field.example',
        poster: null,
      },
      {
        kind: 'approval',
        channel: 'gmail',
        place: 'dana@acme.example, mira@field.example',
        poster: null,
      },
      // The draft has no recipients of its own: its approval's, by the draft they share.
      {
        kind: 'draft',
        channel: 'gmail',
        place: 'dana@acme.example, mira@field.example',
        poster: null,
      },
      { kind: 'read', channel: 'gmail', place: 'dana@acme.example', poster: ['Dana Reyes', null] },
      { kind: 'read', channel: 'slack', place: null, poster: ['Dana Reyes', 'U0DANA01'] },
      { kind: 'reply', channel: 'slack', place: 'support', poster: null },
      { kind: 'reply', channel: 'slack', place: 'support', poster: null },
      { kind: 'post', channel: 'slack', place: 'launch', poster: null },
      { kind: 'approval', channel: 'slack', place: 'launch', poster: null },
      { kind: 'draft', channel: 'slack', place: 'launch', poster: null },
      { kind: 'read', channel: 'slack', place: 'support', poster: ['Mira Okafor', 'U0MIRA01'] },
      { kind: 'read', channel: 'slack', place: 'support', poster: ['Dana Reyes', 'U0DANA01'] },
    ],
  );
  const times = result.writes.map((write) => write.at);
  assert.deepEqual(times, [...times].sort().reverse(), 'newest first');

  // Each write's fields are exactly these.
  for (const write of result.writes) {
    assert.deepEqual(Object.keys(write).sort(), [
      'account',
      'at',
      'channel',
      'kind',
      'place',
      'placeKey',
      'poster',
      'project',
    ]);
  }

  // Keys: a Slack conversation by its id, as `slack your-threads` names it; mail by the correspondent.
  const byKind = (kind: ActivityWrite['kind'], channel: ActivityWrite['channel']) =>
    result.writes.filter((write) => write.kind === kind && write.channel === channel);
  for (const write of result.writes.filter((each) => each.channel === 'slack' && shownOf(each).place === 'support')) {
    assert.equal(write.placeKey, sha(`${SLACK.id}|C0SUPPORT`));
  }
  for (const write of result.writes.filter((each) => shownOf(each).place === 'launch')) {
    assert.equal(write.placeKey, sha(`${SLACK.id}|C0LAUNCH`), 'the approval and the draft by the post’s id');
  }
  assert.equal(
    byKind('read', 'slack').find((write) => shownOf(write).place === null)?.placeKey,
    sha(`${SLACK.id}|G0GROUP`),
  );
  const dana = sha(`${MAIL.id}|dana@acme.example`);
  assert.equal(byKind('read', 'gmail')[0]?.placeKey, dana);
  assert.equal(byKind('draft', 'gmail')[0]?.placeKey, dana, 'the reply draft by the message it answers');
  assert.equal(byKind('approval', 'gmail')[0]?.placeKey, dana, 'two recipients, tied to Dana by its draft');
  assert.deepEqual(
    byKind('send', 'gmail').map((write) => write.placeKey),
    [sha(`${MAIL.id}|mira@field.example`), dana],
  );
  assert.ok(result.writes.every((write) => write.account === (write.channel === 'slack' ? SLACK.id : MAIL.id)));

  // Projects are the folder's last part.
  assert.deepEqual([...new Set(result.writes.map((write) => write.project))].sort(), ['acme-site', 'client-acme']);

  // One boundary for the whole answer.
  const boundaries = new Set(
    result.writes.flatMap((write) =>
      [write.place, write.poster?.name ?? null].flatMap((field) => /boundary="([^"]+)"/.exec(field ?? '')?.[1] ?? []),
    ),
  );
  assert.equal(boundaries.size, 1);

  // Never a subject, query, file name, reason, or a conversation's id; nobody left out.
  const said = JSON.stringify(result);
  for (const canary of [
    ...CANARIES,
    'ola@acme.example',
    'nora@north.example',
    'Ola',
    'C0SUPPORT',
    'C0LAUNCH',
    'G0GROUP',
  ])
    assert.ok(!said.includes(canary), canary);
});

test('the copier keeps only what activity writes reads: a line with a body, a subject and a query gives none of them', async () => {
  const m = machine();
  await recordTheWeek(m.core);
  // A line as a hand edit or an older build might hold it: words where no line keeps any.
  const at = ago(60);
  const raw = {
    ...line({
      at,
      session: window('dddddddddddddddd'),
      operation: 'gmail.thread.read',
      query: 'CANARY-QUERY-x1',
      reason: 'CANARY-REASON-k4',
      // A body is no field of an item: given here as a file written by hand would hold it.
      items: [
        {
          ...mail('m9', 'Tomas Reyes', 'tomas@acme.example'),
          name: 'CANARY-FILE-m8.pdf',
          size: 9,
          body: 'CANARY-BODY-b2',
        } as ActivityItem,
      ],
    }),
    body: 'CANARY-BODY-b2',
    text: 'CANARY-TEXT-t5',
    told: { rule: 'CANARY-TEXT-t5', target: 'CANARY-TEXT-t5' },
  };
  appendFileSync(join(m.core.paths.stateDir, 'activity', `${at.slice(0, 10)}.jsonl`), `${JSON.stringify(raw)}\n`);

  const lines = await m.core.activity.writeLines({ since: ago(60 * 24), until: ago(-1) });
  assert.ok(lines.length >= 20);
  const keys = new Set<string>();
  for (const each of lines) {
    for (const key of Object.keys(each)) keys.add(key);
    assert.deepEqual(Object.keys(each.account).sort(), ['alias', 'id']);
    assert.equal(each.account.alias, '');
    assert.deepEqual(Object.keys(each.session).sort(), ['folder', 'grouped', 'key', 'pid', 'process', 'surface']);
    for (const item of each.items ?? []) {
      for (const key of Object.keys(item)) assert.ok(['id', 'from', 'conversation'].includes(key), key);
      if (each.channel !== 'slack') assert.equal(item.conversation, undefined);
    }
  }
  for (const key of keys) {
    assert.ok(
      [
        'account',
        'act',
        'approvalId',
        'at',
        'channel',
        'channelId',
        'count',
        'draftId',
        'items',
        'kind',
        'ms',
        'operation',
        'outcome',
        'recipients',
        'replyTo',
        'session',
        'thread',
        'threadId',
      ].includes(key),
      key,
    );
  }
  const text = JSON.stringify(lines);
  for (const canary of CANARIES.filter((each) => each !== 'mpdm-jo--dana-1')) assert.ok(!text.includes(canary), canary);

  // And the answer gives the read, by its sender, with none of the words.
  const result = await activityWrites(m.core, { workspace: 'acme', since: '7d' }, { env: m.env });
  const tomas = result.writes.find((write) => write.poster?.name?.includes('Tomas Reyes'));
  assert.equal(tomas?.kind, 'read');
  assert.equal(inside(tomas?.place, 'address'), 'tomas@acme.example');
  const said = JSON.stringify(result);
  for (const canary of CANARIES) assert.ok(!said.includes(canary), canary);
});

test('activity writes keeps at most 400, the writes first, and says it stopped', async () => {
  const m = machine();
  const a = window('aaaaaaaaaaaaaaaa');
  const reads = Array.from({ length: 450 }, (_each, index) =>
    line({
      at: ago(500 - index),
      session: a,
      channel: 'slack',
      account: SLACK,
      operation: 'slack.thread',
      items: [post(`17000${String(index).padStart(5, '0')}.000100`, 'C0SUPPORT', 'Mira Okafor', 'U0MIRA01')],
    }),
  );
  const sends = Array.from({ length: 10 }, (_each, index) =>
    line({
      at: ago(900 + index),
      session: a,
      operation: 'gmail.send.execute',
      kind: 'write',
      recipients: ['mira@field.example'],
    }),
  );
  await record(m.core, [...sends.reverse(), ...reads]);
  const result = await activityWrites(m.core, { workspace: 'acme', since: '7d' }, { env: m.env });
  assert.equal(result.writes.length, ACTIVITY_WRITES_MAX);
  assert.equal(result.complete, false);
  assert.equal(result.writes.filter((write) => write.kind === 'send').length, 10, 'every write, though older');
  const times = result.writes.map((write) => write.at);
  assert.deepEqual(times, [...times].sort().reverse(), 'newest first');
  // A thread's read names its conversation by id alone: the key, and no place.
  const read = result.writes.find((write) => write.kind === 'read');
  assert.equal(read?.placeKey, sha(`${SLACK.id}|C0SUPPORT`));
  assert.equal(read?.place, null);
});

test('activity writes takes a workspace this machine has, a window that runs forwards, and names no shared folder', async () => {
  const m = machine();
  await record(m.core, [
    line({
      at: ago(10),
      session: window('eeeeeeeeeeeeeeee', m.home),
      operation: 'gmail.send.execute',
      kind: 'write',
      recipients: ['mira@field.example'],
    }),
    line({
      at: ago(9),
      session: window('ffffffffffffffff', null),
      operation: 'gmail.send.execute',
      kind: 'write',
      recipients: ['mira@field.example'],
    }),
  ]);
  const result = await activityWrites(m.core, { workspace: 'acme' }, { env: m.env });
  assert.deepEqual(
    result.writes.map((write) => write.project),
    [null, null],
    'the home folder and no folder name no project',
  );
  await assert.rejects(activityWrites(m.core, { workspace: 'nowhere' }, { env: m.env }), { code: 'NOT_FOUND' });
  await assert.rejects(activityWrites(m.core, { workspace: 'acme', since: '1d', until: '2d' }, { env: m.env }), {
    code: 'USAGE',
  });
  const run = await runMain(['activity', 'writes', '--json'], m.env, process.platform);
  assert.notEqual(run.code, 0, 'the workspace is required');
});

test('activity writes is refused inside an MCP server’s process and under an agent’s marker, before anything is read', async () => {
  const m = machine();
  await recordTheWeek(m.core);
  for (const [marker, value, reason] of [
    ['AGENTCOMMS_MCP_SERVER', 'core', 'MCP_SERVER_PROCESS'],
    ['CLAUDECODE', '1', 'AGENT_MARKER'],
    ['CODEX_THREAD_ID', '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70', 'AGENT_MARKER'],
  ] as const) {
    const env = { ...m.env, [marker]: value };
    await assert.rejects(activityWrites(m.core, { workspace: 'acme' }, { env }), (error: unknown) => {
      const refused = error as { code?: string; details?: { reason?: string } };
      assert.equal(refused.code, 'APPROVAL_REQUIRED');
      assert.equal(refused.details?.reason, reason);
      return true;
    });
    const run = await runMain(['activity', 'writes', '--workspace', 'acme', '--json'], env, process.platform);
    assert.equal(run.code, 10, run.stdout + run.stderr);
    assert.ok(!run.stdout.includes('dana@acme.example'), 'nothing is read before the refusal');
  }
  // As the person, the command answers what the operation does.
  const run = await runMain(
    ['activity', 'writes', '--workspace', 'acme', '--since', '7d', '--json'],
    m.env,
    process.platform,
  );
  assert.equal(run.code, 0, run.stdout + run.stderr);
  const data = (run.json() as { data: ActivityWritesResult }).data;
  assert.equal(data.writes.length, 13);
});
