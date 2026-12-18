import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { gatedChange } from '../src/change-flow.ts';
import { serverFacts } from '../src/channel-servers.ts';
import { type Core, openCore } from '../src/core.ts';
import type { CommsError } from '../src/errors.ts';
import { askEventServiceWorkflowsOn, stopEventServiceWorkflow } from '../src/event-service-ask.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { launcherCli, launcherName, launcherPaths, switchPointer } from '../src/launcher.ts';
import { managedRuntimeDir } from '../src/mcp-install.ts';
import { resolveName } from '../src/names.ts';
import { tenantMoveChange } from '../src/operations/tenants.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Move to… for an account already in a workspace (workspaces design WS3 as the owner changed it on 2026-11-28, WS23;
 * screens rework design §4a). Every machine is a temporary home with the file secret store and no keychain module, and
 * the event service is a stand-in launcher in it that answers from a folder of marks: nothing here runs a real one. Acme
 * and Globex are made-up organisations.
 */

const WINDOWS_SKIP = process.platform === 'win32' ? 'launchers here are POSIX scripts' : false;
const CREATED = '2026-11-06T00:00:00.000Z';
const MAIL = 'ibx_AAAAAAAAAAAAAAAA';
const HQ = 'acc_AAAAAAAAAAAAAAAA';
const ACME_SLACK = 'acc_BBBBBBBBBBBBBBBB';
const TAKEN = 'acc_CCCCCCCCCCCCCCCC';

function inbox(id = MAIL, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    provider: 'gmail',
    email: 'ana@acme.example',
    identity: 'oidc',
    client: 'desktop',
    tier: 'read',
    contacts: false,
    grantedScopes: [],
    secretRef: `gmail:refresh:${id}`,
    internalDomains: ['acme.example'],
    createdAt: CREATED,
    ...over,
  };
}

function slack(id: string, team: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    platform: 'slack',
    workspace: team,
    userId: 'U_ANA',
    tier: 'read',
    mode: 'read',
    grantedScopes: [],
    secretRef: `slack/token/${id}`,
    createdAt: CREATED,
    ...over,
  };
}

const TENANTS = {
  acme: { label: 'Acme Studio', createdAt: CREATED },
  globex: { label: 'Globex', createdAt: CREATED },
};

interface Machine {
  readonly core: Core;
  readonly home: string;
  readonly file: string;
}

function machine(body: Record<string, unknown>, version: 1 | 2 = 2): Machine {
  const home = tempDir('comms-tenant-move-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  const file = join(configDir, 'config.json');
  writeFileSync(
    file,
    `${JSON.stringify({ version, secrets: { store: 'file' }, tenants: TENANTS, ...body }, null, 2)}\n`,
  );
  const env = {
    HOME: home,
    USERPROFILE: home,
    AGENT_COMMS_CONFIG_DIR: configDir,
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  return { core: openCore({ env, caller: CORE_CALLER }), home, file };
}

/** Globex HQ, a Slack team on its own app, in Acme Studio as `acme/slack-2`, beside Acme's own team and mailbox. */
function hqInAcme(over: Record<string, unknown> = {}): Machine {
  return machine({
    inboxes: { 'acme/gmail': inbox(MAIL, { tenant: 'acme' }) },
    accounts: {
      'acme/slack': slack(ACME_SLACK, 'T_ACME', { tenant: 'acme' }),
      'acme/slack-2': slack(HQ, 'T_GLOBEX', { tenant: 'acme' }),
    },
    ...over,
  });
}

const onDisk = (m: Machine) => readFileSync(m.file, 'utf8');
const stored = (m: Machine) =>
  JSON.parse(onDisk(m)) as {
    inboxes: Record<string, { id: string; tenant?: unknown }>;
    accounts: Record<string, { id: string; tenant?: unknown }>;
    formerNames?: { inboxes: Record<string, unknown>; accounts: Record<string, { name: string; id: string }> };
  };

const move = (m: Machine, account: string, word: string, approvalId?: string) =>
  gatedChange(m.core, tenantMoveChange(m.core, { account, word }, { surface: 'mcp' }), {
    channel: 'core',
    surface: 'mcp',
    approvalId,
  });

type Prepared = { prepared: { approvalId: string; summary: string; effects: string[]; preview: string } };

async function prepared(m: Machine, account: string, word: string): Promise<Prepared['prepared']> {
  const first = await move(m, account, word);
  assert.equal(first.status, 'approval-required');
  return (first as unknown as Prepared).prepared;
}

/**
 * A stand-in event service: `workflows list` answers with `rows`, each active until `workflow disable` marks it off,
 * and every call's words are kept, one per line. `refuse` names workflows whose disable fails and leaves them on. A row
 * with `after` is listed only once that workflow has been stopped: one switched on in the moment between.
 */
async function eventService(
  m: Machine,
  rows: readonly { id: string; accounts: readonly string[]; state?: string; after?: string }[],
  options: { refuse?: readonly string[]; list?: string } = {},
): Promise<{ argv(): string[][]; marks: string }> {
  const packageName = serverFacts('events').packageName;
  const name = launcherName(packageName);
  const dataDir = m.core.paths.dataDir;
  const { launcher } = launcherPaths(dataDir, name);
  mkdirSync(dirname(launcher), { recursive: true });
  const marks = join(m.home, 'event-marks');
  mkdirSync(marks, { recursive: true });
  const recorded = join(m.home, 'launcher-calls');
  const each = rows
    .map(({ id, accounts, state = 'active', after }) => {
      const ids = accounts.map((account) => `"${account}"`).join(',');
      const row = `if [ -f '${marks}/off-${id}' ]; then st=revoked; else st=${state}; fi
  [ "$first" = 1 ] || printf ','; first=0
  printf '{"rule_id":"%s","version":1,"state":"%s","accountIds":[%s]}' '${id}' "$st" '${ids}'`;
      return after === undefined ? row : `if [ -f '${marks}/off-${after}' ]; then\n  ${row}\n  fi`;
    })
    .join('\n  ');
  const refused = (options.refuse ?? []).map((id) => `[ "$4" = '${id}' ] && exit 3`).join('\n  ');
  writeFileSync(
    launcher,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${recorded}'
if [ "$2" = workflows ] && [ "$3" = list ]; then
  ${options.list ?? `first=1; printf '['\n  ${each}\n  printf ']'`}
  exit 0
fi
if [ "$2" = workflow ] && [ "$3" = disable ]; then
  ${refused}
  touch '${marks}/off-'"$4"
  printf '{"ruleId":"%s","disabled":true}' "$4"
  exit 0
fi
exit 3
`,
  );
  chmodSync(launcher, 0o755);
  const runtime = managedRuntimeDir(dataDir, packageName, '0.37.0');
  const cli = launcherCli(runtime, name);
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '');
  await switchPointer(dataDir, name, runtime);
  return {
    argv: () =>
      existsSync(recorded)
        ? readFileSync(recorded, 'utf8')
            .trimEnd()
            .split('\n')
            .map((line) => line.split(' '))
        : [],
    marks,
  };
}

const disables = (calls: string[][]) => calls.filter((words) => words[2] === 'disable').map((words) => words[3]);

// ── The account, its name and where it goes ──────────────────────────────────────────────────────────────────────

test('a placed account moves: approved first, then stamped and renamed to the new word in one write', async () => {
  const m = hqInAcme();
  const before = onDisk(m);
  const { approvalId, summary, effects } = await prepared(m, 'acme/slack-2', 'globex');
  assert.equal(summary, 'Move acme/slack-2 to the workspace Globex (globex)');
  assert.deepEqual(effects, [
    'its name for agents becomes globex/slack: the old name, acme/slack-2, tells agents the new one',
    'acme/slack-2 joins the workspace Globex (globex): its workflows, projects and agents may use it from then on, and those of Acme Studio (acme) no longer may',
    'its sign-in and settings go with it: nothing is signed in again',
  ]);
  assert.equal(onDisk(m), before, 'nothing is written before the approval');
  const second = await move(m, 'acme/slack-2', 'globex', approvalId);
  assert.equal(second.status, 'applied');
  assert.deepEqual((second as { result: unknown }).result, {
    account: 'acme/slack-2',
    word: 'globex',
    label: 'Globex',
    name: 'globex/slack',
    from: 'acme',
    stopped: [],
  });
  const now = stored(m);
  assert.equal(now.accounts['acme/slack-2'], undefined);
  assert.deepEqual(
    { id: now.accounts['globex/slack']?.id, tenant: now.accounts['globex/slack']?.tenant },
    { id: HQ, tenant: 'globex' },
  );
  assert.deepEqual(now.formerNames?.accounts['acme/slack-2'], { name: 'globex/slack', id: HQ });
  // Its sign-in is kept by its id, which did not change: nothing to sign in again.
  assert.equal((now.accounts['globex/slack'] as { secretRef?: string }).secretRef, `slack/token/${HQ}`);
  // The old name tells whoever uses it the new one.
  const config = await m.core.config.load();
  assert.throws(
    () => resolveName(config, 'account', 'acme/slack-2'),
    (error: CommsError) => error.details?.currentName === 'globex/slack',
  );
  const lines = (await m.core.audit.tail({})).filter((entry) => entry.operation === 'tenant.move');
  assert.deepEqual(
    lines.map((entry) => [entry.reason, entry.surface]),
    [['acme/slack-2 → globex as globex/slack', 'mcp']],
  );
});

test('the new name takes the next free number, past names in use and former names', async () => {
  const m = hqInAcme({
    accounts: {
      'acme/slack-2': slack(HQ, 'T_GLOBEX', { tenant: 'acme' }),
      'globex/slack': slack(TAKEN, 'T_OTHER', { tenant: 'globex' }),
    },
    formerNames: { inboxes: {}, accounts: { 'globex/slack-2': { name: 'globex/slack', id: TAKEN } } },
  });
  const { approvalId, effects } = await prepared(m, 'acme/slack-2', 'globex');
  assert.match(effects[0] ?? '', /becomes globex\/slack-3:/);
  await move(m, 'acme/slack-2', 'globex', approvalId);
  assert.equal(stored(m).accounts['globex/slack-3']?.id, HQ);
});

test('into Personal it takes Personal’s word, and a mailbox moves as an account does', async () => {
  const m = hqInAcme();
  const { approvalId, summary } = await prepared(m, 'acme/gmail', 'personal');
  assert.equal(summary, 'Move acme/gmail to the workspace Personal (personal)');
  await move(m, 'acme/gmail', 'personal', approvalId);
  assert.deepEqual(
    { id: stored(m).inboxes['personal/gmail']?.id, tenant: stored(m).inboxes['personal/gmail']?.tenant },
    { id: MAIL, tenant: 'personal' },
  );
});

test('a plain name stamped in a workspace keeps its name: it has no word to change', async () => {
  const m = machine({ inboxes: { work: inbox(MAIL, { tenant: 'acme' }) }, accounts: {} }, 1);
  const { approvalId, effects } = await prepared(m, 'work', 'globex');
  assert.ok(!effects.some((line) => line.includes('name for agents')), effects.join('\n'));
  await move(m, 'work', 'globex', approvalId);
  assert.equal(stored(m).inboxes.work?.tenant, 'globex');
});

test('an account on an organisation’s app stays where it is, and nothing is written', async () => {
  for (const [m, account] of [
    // A Slack team signed in through an organisation profile's Slack app.
    [
      hqInAcme({
        accounts: {
          'acme/slack': slack(ACME_SLACK, 'T_ACME', { tenant: 'acme', organisation: 'acme', profileApp: 'send' }),
        },
      }),
      'acme/slack',
    ],
    // A mailbox on an organisation's Google client.
    [
      hqInAcme({
        inboxes: { 'acme/gmail': inbox(MAIL, { tenant: 'acme', client: 'acme-1' }) },
        clients: {
          'acme-1': {
            provider: 'google',
            clientId: 'client-acme.apps.example',
            secretRef: 'gmail:client:acme-1',
            addedAt: CREATED,
            organisation: 'acme',
          },
        },
      }),
      'acme/gmail',
    ],
  ] as const) {
    const before = onDisk(m);
    await assert.rejects(move(m, account, 'globex'), (error: CommsError) => {
      assert.equal(error.code, 'USAGE');
      assert.equal(error.details?.reason, 'ORGANISATION_APP');
      assert.match(error.message, /organisation’s app/);
      return true;
    });
    assert.equal(onDisk(m), before, account);
  }
});

test('the workspace it is in already, and a stamp this release can’t read, are refused', async () => {
  const m = hqInAcme();
  await assert.rejects(
    move(m, 'acme/slack-2', 'acme'),
    (error: CommsError) => error.details?.reason === 'ALREADY_THERE',
  );
  const odd = machine({ inboxes: { 'acme-tech': inbox(MAIL, { tenant: 'NOT A WORD' }) }, accounts: {} }, 1);
  const before = onDisk(odd);
  await assert.rejects(
    move(odd, 'acme-tech', 'globex'),
    (error: CommsError) => error.details?.reason === 'TENANT_STAMP_UNREADABLE',
  );
  assert.equal(onDisk(odd), before);
});

test('a name taken between the preview and the yes is not what was approved: nothing is written', async () => {
  const m = hqInAcme();
  const { approvalId } = await prepared(m, 'acme/slack-2', 'globex');
  const now = JSON.parse(onDisk(m));
  now.accounts['globex/slack'] = slack(TAKEN, 'T_OTHER', { tenant: 'globex' });
  writeFileSync(m.file, `${JSON.stringify(now, null, 2)}\n`);
  const before = onDisk(m);
  await assert.rejects(move(m, 'acme/slack-2', 'globex', approvalId));
  assert.equal(onDisk(m), before);
});

// ── What stops: every workflow that watches it (WS23) ─────────────────────────────────────────────────────────────

test('the event service is asked which active workflows watch it, with no shell', { skip: WINDOWS_SKIP }, async () => {
  const m = hqInAcme();
  const service = await eventService(m, [
    { id: 'site-fixes', accounts: [HQ] },
    { id: 'bug-reports', accounts: [HQ, ACME_SLACK] },
    { id: 'old-one', accounts: [HQ], state: 'superseded' },
    { id: 'acme-digest', accounts: [ACME_SLACK] },
    { id: 'site-fixes', accounts: [HQ] },
  ]);
  assert.deepEqual(await askEventServiceWorkflowsOn(m.core, HQ), ['bug-reports', 'site-fixes']);
  assert.deepEqual(service.argv(), [['--json', 'workflows', 'list']]);
  assert.equal(await stopEventServiceWorkflow(m.core, 'site-fixes'), 'stopped');
  assert.deepEqual(service.argv().at(-1), ['--json', 'workflow', 'disable', 'site-fixes']);
  // A workflow id that could be read as an option, or as anything but words, is never passed on.
  assert.equal(await stopEventServiceWorkflow(m.core, '--all'), 'unreadable');
  assert.equal(service.argv().length, 2);
});

for (const [why, list] of [
  ['an answer that is not a list', `printf '{}'`],
  ['a row with no accounts', `printf '[{"rule_id":"a","version":1,"state":"active"}]'`],
  [
    'a watching workflow named with odd words',
    `printf '[{"rule_id":"a b","version":1,"state":"active","accountIds":["${HQ}"]}]'`,
  ],
] as const)
  test(`${why}: what stops can't be read`, { skip: WINDOWS_SKIP }, async () => {
    const m = hqInAcme();
    await eventService(m, [], { list });
    assert.equal(await askEventServiceWorkflowsOn(m.core, HQ), 'unreadable');
  });

test('no event service on this Mac: nothing can stop, and nothing is asked', async () => {
  const m = hqInAcme();
  assert.equal(await askEventServiceWorkflowsOn(m.core, HQ), 'no-service');
  const { effects } = await prepared(m, 'acme/slack-2', 'globex');
  assert.ok(!effects.some((line) => line.startsWith('stops')), effects.join('\n'));
});

test('the preview names every workflow that stops, and the claim stops each before it moves', {
  skip: WINDOWS_SKIP,
}, async () => {
  const m = hqInAcme();
  const service = await eventService(m, [
    { id: 'bug-reports', accounts: [HQ] },
    { id: 'daily-digest', accounts: [HQ, ACME_SLACK] },
    { id: 'globex-requests', accounts: [HQ] },
    { id: 'acme-digest', accounts: [ACME_SLACK] },
  ]);
  const { approvalId, effects, preview } = await prepared(m, 'acme/slack-2', 'globex');
  assert.equal(
    effects.at(-1),
    'stops 3 workflows that watch it, each to be approved again in Globex (globex): bug-reports, daily-digest, globex-requests',
  );
  assert.match(preview, /globex-requests/);
  assert.deepEqual(disables(service.argv()), [], 'nothing stops before the approval');
  const second = await move(m, 'acme/slack-2', 'globex', approvalId);
  assert.equal(second.status, 'applied');
  assert.deepEqual((second as { result: { stopped: readonly string[] } }).result.stopped, [
    'bug-reports',
    'daily-digest',
    'globex-requests',
  ]);
  assert.deepEqual(disables(service.argv()), ['bug-reports', 'daily-digest', 'globex-requests']);
  assert.ok(!existsSync(join(service.marks, 'off-acme-digest')), 'a workflow that does not watch it goes on');
  assert.equal(stored(m).accounts['globex/slack']?.tenant, 'globex');
  const [line] = (await m.core.audit.tail({})).filter((entry) => entry.operation === 'tenant.move');
  assert.equal(line?.reason, 'acme/slack-2 → globex as globex/slack, 3 workflows stopped');
});

test('what stops can’t be read: nothing is prepared, and nothing moves', { skip: WINDOWS_SKIP }, async () => {
  const m = hqInAcme();
  await eventService(m, [], { list: 'exit 3' });
  const before = onDisk(m);
  await assert.rejects(move(m, 'acme/slack-2', 'globex'), (error: CommsError) => {
    assert.equal(error.code, 'TRANSIENT');
    assert.equal(error.details?.reason, 'EVENT_SERVICE_UNREADABLE');
    return true;
  });
  assert.equal(onDisk(m), before);
});

test('a workflow that won’t stop: the account stays where it is', { skip: WINDOWS_SKIP }, async () => {
  const m = hqInAcme();
  const service = await eventService(
    m,
    [
      { id: 'bug-reports', accounts: [HQ] },
      { id: 'site-fixes', accounts: [HQ] },
    ],
    { refuse: ['site-fixes'] },
  );
  const { approvalId } = await prepared(m, 'acme/slack-2', 'globex');
  const before = onDisk(m);
  await assert.rejects(move(m, 'acme/slack-2', 'globex', approvalId), (error: CommsError) => {
    assert.equal(error.details?.reason, 'WORKFLOWS_NOT_STOPPED');
    assert.match(error.message, /site-fixes/);
    assert.deepEqual(error.details?.stopped, ['bug-reports']);
    return true;
  });
  assert.equal(onDisk(m), before, 'nothing moved');
  // What is left is tried once more before the move gives up.
  assert.deepEqual(disables(service.argv()), ['bug-reports', 'site-fixes', 'site-fixes']);
});

test('one switched on as the others stop is stopped too, and the result names it', { skip: WINDOWS_SKIP }, async () => {
  const m = hqInAcme();
  const service = await eventService(m, [
    { id: 'bug-reports', accounts: [HQ] },
    { id: 'late-one', accounts: [HQ], after: 'bug-reports' },
  ]);
  const { approvalId, effects } = await prepared(m, 'acme/slack-2', 'globex');
  assert.match(effects.at(-1) ?? '', /: bug-reports$/);
  const second = await move(m, 'acme/slack-2', 'globex', approvalId);
  assert.deepEqual((second as { result: { stopped: readonly string[] } }).result.stopped, ['bug-reports', 'late-one']);
  assert.deepEqual(disables(service.argv()), ['bug-reports', 'late-one']);
  assert.equal(stored(m).accounts['globex/slack']?.tenant, 'globex');
});

test('a workflow switched on between the preview and the yes: the approval is not this change', {
  skip: WINDOWS_SKIP,
}, async () => {
  const m = hqInAcme();
  const rows = [{ id: 'bug-reports', accounts: [HQ] }];
  await eventService(m, rows);
  const { approvalId } = await prepared(m, 'acme/slack-2', 'globex');
  const service = await eventService(m, [...rows, { id: 'new-one', accounts: [HQ] }]);
  const before = onDisk(m);
  await assert.rejects(move(m, 'acme/slack-2', 'globex', approvalId));
  assert.equal(onDisk(m), before);
  assert.deepEqual(disables(service.argv()), [], 'nothing stopped');
});

test('an account in no workspace moved into one stops its workflows too; into Personal nothing stops', {
  skip: WINDOWS_SKIP,
}, async () => {
  const m = machine({ inboxes: { jo: inbox() }, accounts: {} }, 1);
  const service = await eventService(m, [{ id: 'jo-digest', accounts: [MAIL] }]);
  const toPersonal = await prepared(m, 'jo', 'personal');
  assert.deepEqual(toPersonal.effects, ['jo is placed for good: it can move to another workspace, never back to none']);
  assert.deepEqual(service.argv(), [], 'into Personal, where it is read already, nothing is asked');
  const toAcme = await prepared(m, 'jo', 'acme');
  assert.equal(
    toAcme.effects.at(-1),
    'stops 1 workflow that watches it, to be approved again in Acme Studio (acme): jo-digest',
  );
});
