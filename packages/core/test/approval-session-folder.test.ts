import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { approvalOutcome, publicApproval } from '../src/approval-outcome.ts';
import { decodeStored } from '../src/approval-stored.ts';
import type { CreateApprovalInput } from '../src/approvals.ts';
import { type Core, openCore } from '../src/core.ts';
import { type DesktopOrigin, desktopAppOrigin } from '../src/desktop-origin.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { createCoreMcpServer } from '../src/mcp/server.ts';
import { MCP_SERVER_MARKER } from '../src/mcp-marker.ts';
import { waitForApproval } from '../src/operations/approval-wait.ts';
import { type ListApprovalsPerson, listApprovals, revokeApproval } from '../src/operations/maintenance.ts';
import { liveConfig } from './helpers/live-config.ts';
import { runMain } from './helpers/main-in-process.ts';
import { tempDir } from './helpers/temp.ts';
import { edited, OWNER, T0, v2Record } from './helpers/v2-records.ts';

/*
 * The preflight's "The session" row (design 2026-11-06-workspaces WS36; board `SendPreflight`): the folder of the session
 * that prepared a send which crosses workspaces, for the app's Approvals. The record keeps only the session's key, never
 * shown; the folder is read from the activity log by that key and shown with the home as `~`. It is the person's view
 * (`activity sessions`), so it goes exactly where what the send says goes: the CLI the Agent Comms app runs, attested by
 * its running code — and no MCP tool, no wait, no list from a terminal or a shell. All made up: acme and northwind are
 * nobody's, and the home is a temporary folder.
 */

const LINE = 'This session is working on a message in acme. This would send from northwind/gmail, in northwind.';
const KEY = 'a1b2c3d4e5f60718';
const OTHER_KEY = '0f1e2d3c4b5a6978';
/** What the folder is shown as; and a word of it, to look for anywhere in an answer. */
const SHOWN = '~/work/acme/site';
const MARK = 'acme/site';

function machine(): { core: Core; home: string; env: Record<string, string> } {
  const home = tempDir('comms-session-folder-');
  const env = {
    HOME: home,
    USERPROFILE: home,
    AGENT_COMMS_CONFIG_DIR: join(home, 'config'),
    AGENT_COMMS_STATE_DIR: join(home, 'state'),
    AGENT_COMMS_DATA_DIR: join(home, 'data'),
    AGENT_COMMS_SECRETS_DIR: join(home, 'secrets'),
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  liveConfig(home, { inboxes: { 'acme/gmail': { id: OWNER, sendPolicy: 'chat' } } });
  return { core: openCore({ env, caller: CORE_CALLER }), home, env };
}

function send(over: Partial<CreateApprovalInput> = {}): CreateApprovalInput {
  return {
    channel: 'gmail',
    inboxId: OWNER,
    draftId: 'r-draft-1',
    draftMessageId: 'msg-v1',
    contentDigest: 'a'.repeat(64),
    sendEpoch: 0,
    policy: 'chat',
    requiredPolicy: 'confirm',
    riskFlags: ['other-workspace'],
    expect: { to: ['client@example.com'], cc: [], bcc: [], subject: 'March invoice' },
    ...over,
  };
}

/** A line the session `key` recorded, in `folder` — as an agent window's MCP server records one. */
async function recorded(core: Core, key: string, folder: string | null): Promise<void> {
  const written = await core.activity.append({
    channel: 'gmail',
    account: { id: OWNER, alias: 'acme/gmail' },
    operation: 'gmail.send.prepare',
    kind: 'write',
    outcome: 'ok',
    session: {
      key,
      process: 'p0a1b2c3d4e5',
      pid: 4242,
      folder,
      parent: { pid: 4000, startedAt: 'Mon Nov  9 10:00:00 2026', name: 'claude' },
      grouped: true,
      surface: 'mcp',
    },
    ms: 3,
  });
  assert.equal(written, true, 'the activity line is written');
}

/** A send the preflight raised, prepared by the session `KEY`, whose window recorded a line in `~/work/acme/site`. */
async function raisedOn(m: { core: Core; home: string }): Promise<string> {
  await recorded(m.core, KEY, `${m.home}/work/acme/site`);
  const record = await m.core.approvals.create(
    send({ otherWorkspaceLine: LINE, body: 'Hello.', preparedSessionKey: KEY }),
  );
  return record.approvalId;
}

function personOf(env: Record<string, string>, answer: () => Promise<boolean> = async () => true): ListApprovalsPerson {
  return { personsSurface: answer, env, platform: process.platform };
}

function mentions(value: unknown): boolean {
  const text = JSON.stringify(value);
  return text.includes(MARK) || text.includes('sessionFolder');
}

test('WS36: the person’s surface sees the folder of the session that prepared the send, with the home as ~', async () => {
  const m = machine();
  const approvalId = await raisedOn(m);
  const [listed] = await listApprovals(m.core, {}, personOf(m.env));
  assert.equal(listed?.approvalId, approvalId);
  assert.equal(listed?.sessionFolder, SHOWN);
  assert.equal(JSON.stringify(listed).includes(KEY), false, 'the session’s key is never shown');
  assert.equal(JSON.stringify(listed).includes(m.home), false, 'nor the home it is under');
});

test('WS36: a record that names no session, or a session no line of the log names, is not known — said, not left out', async () => {
  const m = machine();
  // The log holds another session's folder: none of these is it.
  await recorded(m.core, KEY, `${m.home}/work/acme/site`);
  const nameless = (await m.core.approvals.create(send({ otherWorkspaceLine: LINE, body: 'Hello.' }))).approvalId;
  const unrecorded = await m.core.approvals.create(
    send({ otherWorkspaceLine: LINE, body: 'Hello.', preparedSessionKey: OTHER_KEY }),
  );
  await recorded(m.core, '1234567890abcdef', null);
  const folderless = await m.core.approvals.create(
    send({ otherWorkspaceLine: LINE, body: 'Hello.', preparedSessionKey: '1234567890abcdef' }),
  );
  const shown = new Map((await listApprovals(m.core, {}, personOf(m.env))).map((each) => [each.approvalId, each]));
  for (const [why, id] of [
    ['no session on the record', nameless],
    ['no line names the session', unrecorded.approvalId],
    ['its lines hold no folder', folderless.approvalId],
  ] as const) {
    assert.equal(Object.hasOwn(shown.get(id) ?? {}, 'sessionFolder'), true, why);
    assert.equal(shown.get(id)?.sessionFolder, null, why);
  }
});

test('WS36: an activity log that cannot be read leaves every folder not known, and the list still answers', async () => {
  const m = machine();
  const approvalId = await raisedOn(m);
  const broken: Core = {
    ...m.core,
    activity: Object.assign(Object.create(m.core.activity), {
      sessions: async () => {
        throw new Error('EACCES: the activity folder could not be read');
      },
    }),
  };
  const [listed] = await listApprovals(broken, {}, personOf(m.env));
  assert.equal(listed?.approvalId, approvalId);
  assert.equal(listed?.sessionFolder, null);
});

test('WS36: nothing but the person’s surface sees it: no person, not the app, a check that throws', async () => {
  const m = machine();
  await raisedOn(m);
  const cases: [string, ListApprovalsPerson | undefined][] = [
    ['a list nobody attested', undefined],
    ['not the app', personOf(m.env, async () => false)],
    [
      'a check that throws',
      personOf(m.env, async () => {
        throw new Error('codesign could not be run');
      }),
    ],
    [
      'a check that throws before it answers',
      personOf(m.env, (() => {
        throw new Error('no codesign here');
      }) as () => Promise<boolean>),
    ],
    ['an answer that is not yes', personOf(m.env, (async () => 'yes') as unknown as () => Promise<boolean>)],
  ];
  for (const [why, person] of cases) {
    const listed = await listApprovals(m.core, {}, person);
    assert.equal(listed.length, 1, `${why}: the list still answers`);
    assert.equal(JSON.stringify(listed).includes(LINE), true, `${why}: with the line`);
    assert.equal(mentions(listed), false, why);
  }
});

test('WS36: asked once for the whole list, and only when a listed send could show it', async () => {
  const m = machine();
  let asked = 0;
  const person = personOf(m.env, async () => {
    asked += 1;
    return true;
  });
  await m.core.approvals.create(send({ riskFlags: [], requiredPolicy: 'chat', body: 'Nothing crosses.' }));
  await listApprovals(m.core, {}, person);
  assert.equal(asked, 0, 'no send the preflight raised: the app is not asked for, and no codesign runs');
  // A send the preflight raised with nothing to say still has a session: the check is asked for it too.
  await recorded(m.core, KEY, `${m.home}/work/acme/site`);
  await m.core.approvals.create(send({ otherWorkspaceLine: LINE, preparedSessionKey: KEY }));
  await m.core.approvals.create(send({ otherWorkspaceLine: LINE, body: 'Hello.', preparedSessionKey: KEY }));
  const listed = await listApprovals(m.core, {}, person);
  assert.equal(asked, 1, 'asked once, for two sends');
  assert.deepEqual(listed.map((each) => each.sessionFolder ?? 'absent').sort(), ['absent', SHOWN, SHOWN].sort());
});

test('WS36: a send the preflight did not raise shows no folder, even to the person', async () => {
  const m = machine();
  await recorded(m.core, KEY, `${m.home}/work/acme/site`);
  await m.core.approvals.create(
    send({ riskFlags: [], requiredPolicy: 'chat', body: 'Nothing crosses.', preparedSessionKey: KEY }),
  );
  const [listed] = await listApprovals(m.core, {}, personOf(m.env));
  assert.equal(Object.hasOwn(listed ?? {}, 'sessionFolder'), false);
});

test('WS36: a spent approval shows no folder, as it shows nothing of what it said', async () => {
  const m = machine();
  const approvalId = await raisedOn(m);
  await revokeApproval(m.core, approvalId, 'cli');
  let asked = 0;
  const listed = await listApprovals(
    m.core,
    {},
    personOf(m.env, async () => {
      asked += 1;
      return true;
    }),
  );
  assert.equal(listed[0]?.state, 'revoked');
  assert.equal(mentions(listed), false);
  assert.equal(asked, 0, 'nothing in the list could show one: not asked');
  const now = new Date(T0 + 60_000);
  for (const state of ['revoked', 'expired', 'used'] as const) {
    const record = edited(v2Record({ kind: 'send', state }), { otherWorkspaceLine: LINE, preparedSessionKey: KEY });
    const stored = decodeStored(record.approvalId, JSON.stringify(record), null, now);
    const outcome = approvalOutcome(stored, { action: 'inspect', live: null, now });
    const folders = new Map([[KEY, SHOWN]]);
    assert.equal(mentions(publicApproval(stored, outcome, { sessionFolders: folders })), false, state);
  }
});

test('WS36: publicApproval shows no folder unless it is handed the folders', async () => {
  const now = new Date(T0 + 60_000);
  const record = edited(v2Record({ kind: 'send', state: 'pending' }), {
    otherWorkspaceLine: LINE,
    preparedSessionKey: KEY,
  });
  const stored = decodeStored(record.approvalId, JSON.stringify(record), null, now);
  const outcome = approvalOutcome(stored, { action: 'inspect', live: null, now });
  assert.equal(Object.hasOwn(publicApproval(stored, outcome), 'sessionFolder'), false, 'by default');
  assert.equal(Object.hasOwn(publicApproval(stored, outcome, { bodyExcerpt: true }), 'sessionFolder'), false);
  assert.equal(publicApproval(stored, outcome, { sessionFolders: new Map([[KEY, SHOWN]]) }).sessionFolder, SHOWN);
  assert.equal(publicApproval(stored, outcome, { sessionFolders: new Map() }).sessionFolder, null);
});

// ── Where it never goes ──────────────────────────────────────────────────────────────────────────────────────────

async function mcpOf(core: Core, env: Record<string, string>) {
  const { server } = await createCoreMcpServer({ core, env, keyring: null, platform: 'darwin' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean };
    assert.notEqual(result.isError, true, `${name}: ${JSON.stringify(result)}`);
    return result;
  };
  return { call, close: () => Promise.all([client.close(), server.close()]) };
}

test('WS36: no MCP tool shows the folder — not the list, not a wait', async () => {
  const m = machine();
  const approvalId = await raisedOn(m);
  const mcp = await mcpOf(m.core, m.env);
  try {
    for (const args of [{}, { state: 'pending' }]) {
      const listed = await mcp.call('comms_approvals_list', args);
      assert.equal(JSON.stringify(listed).includes(LINE), true, 'the line is there: the list did show the record');
      assert.equal(mentions(listed), false, `comms_approvals_list ${JSON.stringify(args)}`);
    }
    const waited = await mcp.call('comms_approval_wait', { approvalId, waitSeconds: 0 });
    assert.equal(mentions(waited), false, 'comms_approval_wait');
  } finally {
    await mcp.close();
  }
  assert.equal(mentions(await waitForApproval(m.core, approvalId, { waitSeconds: 0, channel: null })), false, 'a wait');
});

const RELEASE_APP = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});

async function cliList(env: Record<string, string>, origin: () => Promise<DesktopOrigin>) {
  let checked = 0;
  const run = await runMain(['approvals', 'list', '--state', 'pending', '--json'], env, process.platform, {
    appOrigin: async () => {
      checked += 1;
      return origin();
    },
  });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  return { shown: JSON.stringify(run.json()), checked };
}

test('WS36: `approvals list` shows the folder to the app the running code attests, and to nothing else', async () => {
  const m = machine();
  await raisedOn(m);
  const app = await cliList(m.env, RELEASE_APP);
  assert.equal(app.shown.includes(`"sessionFolder":"${SHOWN}"`), true, app.shown);
  assert.equal(app.checked, 1, 'asked once');
  for (const [why, origin] of [
    [
      'a parent that is not Agent Comms: a terminal, an agent’s shell',
      async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'not-agent-comms', parent: 'zsh' }),
    ],
    ['Session Board’s app', startedBy('session-board', desktopAppOrigin)],
    ['a platform nothing attests', async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' })],
    ['a Mac too busy to check', async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'check-timed-out' })],
    [
      'a check that throws',
      async (): Promise<DesktopOrigin> => {
        throw new Error('codesign could not be run');
      },
    ],
  ] as const) {
    const refused = await cliList(m.env, origin);
    assert.equal(mentions(refused.shown), false, why);
    assert.equal(refused.shown.includes(LINE), true, `${why}: the list itself still answers`);
  }
  // An agent's shell, or an MCP server's process, is not the app whatever its parent: codesign is never asked.
  for (const marker of [{ CLAUDECODE: '1' }, { [MCP_SERVER_MARKER]: 'core' }]) {
    const agent = await cliList({ ...m.env, ...marker }, RELEASE_APP);
    assert.equal(mentions(agent.shown), false, JSON.stringify(marker));
    assert.equal(agent.checked, 0, JSON.stringify(marker));
  }
});

test('WS36: the CLI started by anything but the app — here, this test — shows no folder, by the real check', async () => {
  const m = machine();
  await raisedOn(m);
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const run = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', cli, 'approvals', 'list', '--json'],
    { encoding: 'utf8', env: { ...m.env, PATH: '/usr/bin:/bin' } },
  );
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(run.stdout.includes(LINE), true, 'the list answers');
  assert.equal(mentions(run.stdout), false, 'and shows no folder');
});
