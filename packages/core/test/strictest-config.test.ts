import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Config, classifyChange, parseConfig } from '../src/config.ts';
import { connectionKeyHash, newConnectionId, newConnectionKey, readConnections } from '../src/connections.ts';
import { STRICTEST_KNOBS, strictestConfig } from '../src/strictest-config.ts';

/** New in 0.38 and built on macOS: the fixture’s attach folder is a POSIX path. Windows follows after 0.38. */
const WINDOWS_LATER =
  process.platform === 'win32' && 'new in 0.38, Windows after it: the fixture’s attach folder is a POSIX path.';

/*
 * A settings repair whose live config.json was missing or did not load comes back at its strictest (design
 * 2026-11-20-backups-before-updates §4, the fourth review round): every setting classifyChange judges a loosening at the
 * strictest value it can hold. Measured by classifyChange itself, both ways: going to the strictest loosens nothing, and
 * coming back from it to the backup's loose values asks for every one. Made-up accounts and addresses only.
 */

const INBOX_ID = 'ibx_0000000000000001';
const SLACK_ID = 'acc_0000000000000001';
const NOW = new Date('2026-11-20T12:00:00.000Z');

/** A configuration as loose as each setting can be: what a backup made long ago might hold. */
function loose(): Config {
  return parseConfig(
    JSON.stringify({
      version: 3,
      naming: 2,
      secrets: { store: 'file' },
      inboxes: {
        'acme/gmail': {
          id: INBOX_ID,
          provider: 'gmail',
          email: 'jo@example.com',
          identity: 'oidc',
          sub: '1001',
          client: 'default',
          tier: 'organize',
          contacts: true,
          grantedScopes: [],
          secretRef: `gmail:refresh:${INBOX_ID}`,
          sendPolicy: 'chat',
          changePolicy: 'chat',
          internalDomains: ['example.com', 'partner.example'],
          createdAt: '2026-09-18T00:00:00.000Z',
        },
      },
      accounts: {
        'acme/slack': {
          id: SLACK_ID,
          platform: 'slack',
          workspace: 'T0MADEUP',
          userId: 'U0MADEUP',
          tier: 'send',
          mode: 'send',
          grantedScopes: [],
          secretRef: `slack:token:${SLACK_ID}`,
          sendPolicy: 'chat',
          changePolicy: 'chat',
          createdAt: '2026-09-18T00:00:00.000Z',
        },
      },
      defaults: {
        sendPolicy: 'chat',
        changePolicy: 'chat',
        riskEscalation: false,
        sendCaps: { perHour: 200, perDay: 2000 },
        attachRoots: ['/example/home/jo/Documents'],
        attachDeny: ['/example/home/jo/Documents/private'],
        downloadsDir: '/example/home/jo/Desktop/in',
        timezone: 'UTC',
        confirm: { elicitationClients: ['made-up-client'] },
        updates: 'never',
        updateCheck: 'off',
      },
      agentLabel: {
        word: 'helper',
        rules: [
          { account: 'acme/slack', accountId: SLACK_ID, as: 'me' },
          { account: 'acme/gmail', accountId: INBOX_ID, as: 'agent' },
        ],
        show: { word: false, icon: false },
        slackStyles: { [SLACK_ID]: 'labelled' },
        repeatName: { [SLACK_ID]: false },
        accounts: { [SLACK_ID]: { word: { on: false, value: 'bot' }, icon: { on: false } } },
      },
      activity: { record: 'on', retentionDays: 90 },
      search: { enabled: 'on', accounts: [INBOX_ID] },
      taking: {
        accounts: [
          {
            accountId: SLACK_ID,
            account: 'acme/slack',
            required: false,
            acknowledge: 'eyes',
            unclaimed: { afterMinutes: 240, notify: false },
          },
        ],
      },
      aiAccounts: { claude: { in: 'all' } },
      connections: {
        conn: {
          id: 'conn',
          name: 'Work — Cursor',
          app: 'cursor',
          where: { scope: 'user', folder: null, configDir: null },
          entry: { name: 'agentcomms', path: '/example/home/jo/.cursor/mcp.json' },
          launcher: 'managed',
          parts: [{ server: 'core' }, { server: 'gmail', readOnly: false }],
          keyHash: connectionKeyHash(newConnectionKey()),
          keyIssuedAt: '2026-10-27T09:00:00.000Z',
          createdAt: '2026-10-27T09:00:00.000Z',
          revokedAt: null,
        },
      },
    }),
  );
}

/** The loose fixture with its connection under a real connection id. */
function looseConfig(): Config {
  const config = loose();
  const id = newConnectionId();
  const record = (config.connections as Record<string, Record<string, unknown>>).conn;
  return { ...config, connections: { [id]: { ...record, id } } };
}

test('a strictest repair loosens nothing, and every loose setting of the backup asks for the person again', {
  skip: WINDOWS_LATER,
}, () => {
  const backup = looseConfig();
  assert.equal(readConnections(backup).connections[0]?.readable, true, 'the made-up connection reads');
  const strict = strictestConfig(backup, NOW);
  // It reads back as a configuration, every key of its own kept.
  const written = parseConfig(JSON.stringify(strict));
  assert.equal(written.defaults.sendPolicy, 'never');
  // Going to it loosens nothing.
  assert.deepEqual(classifyChange(backup, written).loosened, []);
  // And from it back to the backup's values, every setting the backup held loose is a loosening the person approves.
  const asked = classifyChange(written, backup).loosened;
  for (const path of [
    'defaults.sendPolicy',
    'defaults.changePolicy',
    'defaults.riskEscalation',
    'defaults.updates',
    'defaults.sendCaps',
    'defaults.attachRoots',
    'defaults.downloadsDir',
    'defaults.confirm.elicitationClients',
    'inboxes.acme/gmail.sendPolicy',
    'inboxes.acme/gmail.changePolicy',
    'inboxes.acme/gmail.internalDomains',
    'accounts.acme/slack.sendPolicy',
    'accounts.acme/slack.changePolicy',
    'accounts.acme/slack.mode',
    'agentLabel.rules',
    'agentLabel.slackStyles',
    'agentLabel.show',
    'agentLabel.accounts',
    'behaviour.rules',
    'activity.record',
    'search.enabled',
    'taking.acme/slack.required',
    'taking.acme/slack.acknowledge',
    'taking.acme/slack.unclaimed.afterMinutes',
    'taking.acme/slack.unclaimed.notify',
    'aiAccounts.claude',
  ]) {
    assert.ok(asked.includes(path), `${path} asks again (asked: ${asked.join(', ')})`);
  }
  assert.ok(
    asked.some((path) => path.startsWith('connections')),
    `a connection served again asks (asked: ${asked.join(', ')})`,
  );
  // What it keeps, and why: the days and Search's accounts would delete if narrowed, the store names where secrets are.
  assert.deepEqual((written.activity as { retentionDays: number }).retentionDays, 90);
  assert.deepEqual((written.search as { accounts: string[] }).accounts, [INBOX_ID]);
  assert.equal(written.secrets?.store, 'file');
  assert.equal((written.agentLabel as { word: string }).word, 'helper');
  assert.deepEqual(written.defaults.attachDeny, ['/example/home/jo/Documents/private']);
  // Strictest twice is strictest once.
  assert.deepEqual(classifyChange(written, strictestConfig(written, NOW)).loosened, []);
  // The spec's list names each family the test found.
  const listed = STRICTEST_KNOBS.map((knob) => knob.path).join(' ');
  for (const family of [
    'defaults.sendPolicy',
    'inboxes.<name>.internalDomains',
    'accounts.<name>.mode',
    'agentLabel.rules',
    'behaviour.rules',
    'activity.record',
    'search.enabled',
    'taking.<name>.required',
    'aiAccounts.<id>',
    'connections[<connection>]',
    'secrets.store',
  ]) {
    assert.ok(listed.includes(family), `${family} is listed`);
  }
});
