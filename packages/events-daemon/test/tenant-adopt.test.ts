import assert from 'node:assert/strict';
import { mkdirSync, realpathSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { canonicalJson, type DesktopOrigin, emptyConfig, openCore } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { run } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import type { EventsTenantAdoptResultV1 } from '../src/operations/tenants.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import { Projects } from '../src/runtime/projects.ts';
import { tenantAdoptApply } from '../src/runtime/tenant-control.ts';
import { bindWallHome, wallContext, wallProblems } from '../src/runtime/wall.ts';
import { applyMigrations } from '../src/store/migrations.ts';
import { placeItem, tenantOfItem } from '../src/store/tenant-items.ts';
import { sseSubscriber } from './support/events-owner.ts';
import { type FakeLinear, type FakeLinearWorkspace, startFakeLinear } from './support/fake-linear.ts';
import {
  ACCOUNT,
  dryRun,
  rule as harnessRule,
  type LaneHarness,
  lane,
  RULE,
  readDatabase,
  setUp,
  withLaneOwner,
} from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * Adoption's second half (design 2026-11-06-workspaces WS30 step 5, Review Focus 3): each AI account with a key or sign-in
 * is enabled in the workspaces whose active workflows use it, by the CLI, with the consent paths it lists. A real owner on a
 * temporary home, with fake keys. The lane harness's account is `events/gmail`, in the workspace `events`.
 */

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});

interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  json<T>(): T;
}

async function cli(
  folders: { readonly stateDir: string; readonly configDir: string },
  argv: readonly string[],
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly stdin?: string;
    readonly localModelAnswers?: () => Promise<boolean>;
  } = {},
): Promise<Ran> {
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  stdin.end(options.stdin ?? '');
  const stdout = Object.assign(new PassThrough(), { isTTY: false });
  const stderr = Object.assign(new PassThrough(), { isTTY: false });
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += chunk;
  });
  stderr.on('data', (chunk) => {
    err += chunk;
  });
  const code = await run(['--state-dir', folders.stateDir, '--config-dir', folders.configDir, '--json', ...argv], {
    streams: { stdin, stdout, stderr },
    env: { HOME: join(folders.configDir, '..'), PATH: '', ...options.env },
    desktopOrigin: ATTESTED,
    localModelAnswers: options.localModelAnswers ?? (async () => false),
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, out, err, json: <T>() => JSON.parse(out) as T };
}

/** Puts one active workflow in the owner's own database, with a judge on this account and a Codex session step. */
function seedActiveWorkflow(stateDir: string, ruleId: string, accountId: string): void {
  const judge = {
    judgeId: 'judge-local',
    version: 1,
    kind: 'local-endpoint',
    provider: 'ollama',
    model: 'nimble',
    endpoint: 'http://127.0.0.1:11434/v1/systemone',
    approvedAddressSet: ['127.0.0.1'],
    promptTemplate: 'ollama-noul-v1',
    protocol: 'noul',
  };
  const document = {
    ruleId,
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [accountId],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    agentic: {
      judge,
      question: 'Is it?',
      inputs: ['/subject'],
      threshold: 0.5,
      onUncertain: 'no-match',
      callsPerRollingHour: 10,
      inputTokensPerRolling30Days: 100_000,
      concurrency: 1,
      maxInputTokens: 10_000,
      maxOutputTokens: 64,
    },
    mapping: { subject: { $path: '/subject' } },
    targets: [
      {
        targetId: 'session-one',
        version: 1,
        kind: 'session',
        find: { folder: '/example/work/acme' },
        ifNone: 'start',
        provider: 'codex',
        mode: 'manual',
        ifBusy: 'queue',
        context: [
          { generate: { provider: 'openrouter', model: 'a/b', instruction: 'Sum it up.', from: ['/subject'] } },
        ],
      },
    ],
    subscribers: [],
    judges: [],
    deliveryRateCap: 10,
    retention: {
      ingestMs: 1,
      holdMs: 1,
      deliveryMs: 1,
      dryrunMs: 1,
      sseReplayMs: 1,
      deadLetterMs: 1,
      decisionMetadataMs: 1,
    },
  };
  const database = new DatabaseSync(eventPaths(stateDir).database);
  try {
    database
      .prepare(`INSERT INTO rule_versions
        (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
        VALUES (?, ?, 1, ?, ?, 'active', 'approval', 'activation', 1)`)
      .run(`${ruleId}@1`, ruleId, JSON.stringify(document), `digest-${ruleId}`);
    database
      .prepare(`INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at)
        VALUES ('rule', ?, 1, ?, 1)`)
      .run(ruleId, `cut-${ruleId}`);
  } finally {
    database.close();
  }
}

type Harness = LaneHarness & { readonly configDir: string; readonly file: string };

function onOwner(
  work: (harness: Harness) => Promise<void>,
  options: Parameters<typeof withLaneOwner>[1] = {},
): Promise<void> {
  return withLaneOwner(
    async (harness) => {
      const configDir = join(harness.stateDir, '..', 'config');
      await work({ ...harness, configDir, file: join(configDir, 'config.json') });
    },
    { aiAccountsOff: true, ...options },
  );
}

const onDisk = (file: string) => readFile(file, 'utf8');
const stored = async (file: string) =>
  JSON.parse(await onDisk(file)) as {
    aiAccounts?: Record<string, { in: unknown }>;
    tenants?: Record<string, { jobs?: unknown }>;
    inboxes: Record<string, { tenant?: unknown }>;
  };

async function programs(folder: string, scripts: Readonly<Record<string, string>>): Promise<string> {
  await mkdir(folder, { recursive: true });
  for (const [name, body] of Object.entries(scripts)) {
    await writeFile(join(folder, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(folder, name), 0o755);
  }
  return folder;
}

const setKey = async (harness: Harness, provider: string) => {
  const set = await cli(harness, ['provider', 'key', 'set', provider], { stdin: `fake-${provider}-key\n` });
  assert.equal(set.code, 0, set.err);
};

const signedIn = (root: string) =>
  programs(join(root, 'signed-in'), {
    claude: `echo '{"loggedIn":true}'`,
    codex: 'exit 0',
  });

test('each account with a key or sign-in is enabled in the workspaces whose active workflows use it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    await setKey(harness, 'openrouter');
    const bin = await signedIn(harness.configDir);
    const adopted = await cli(harness, ['workspace', 'adopt'], { env: { PATH: bin } });
    assert.equal(adopted.code, 0, adopted.err);
    const result = adopted.json<{ aiAccounts: { id: string; in: string[] }[] }>();
    assert.deepEqual(
      result.aiAccounts.map(({ id }) => id).sort(),
      ['codex', 'openrouter'],
      'the session step and the generate part; ollama has no server answering here, and is left',
    );
    const { aiAccounts } = await stored(harness.file);
    assert.deepEqual(aiAccounts?.codex, { in: ['events'] });
    assert.deepEqual(aiAccounts?.openrouter, { in: ['events'] });
  });
});

test('a subscription enabled by adoption is never made a workspace’s judging: that is the person’s choice', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    // The workflow's Codex session step enables Codex here; nothing with a key is, and no model server answers.
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    const bin = await signedIn(harness.configDir);
    const adopted = await cli(harness, ['workspace', 'adopt'], { env: { PATH: bin } });
    assert.equal(adopted.code, 0, adopted.err);
    assert.deepEqual((await stored(harness.file)).aiAccounts?.codex, { in: ['events'] });
    const jobs = (await stored(harness.file)).tenants?.events?.jobs as { judging?: unknown } | undefined;
    assert.equal(jobs?.judging, undefined, 'judging on the person’s plan is never filled in for them');
  });
});

test('a local model whose server answers here is enabled where a workflow’s judge uses it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    const adopted = await cli(harness, ['workspace', 'adopt'], { localModelAnswers: async () => true });
    assert.equal(adopted.code, 0, adopted.err);
    assert.deepEqual((await stored(harness.file)).aiAccounts?.ollama, { in: ['events'] });
    // With no hosted account there, Judging runs on this Mac, as the workflow's judge does.
    const jobs = (await stored(harness.file)).tenants?.events?.jobs as { judging?: unknown } | undefined;
    assert.equal(jobs?.judging, 'this-mac-ollama');
  });
});

test('one with no key or sign-in is left out, as it cannot be enabled (WS9)', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    const adopted = await cli(harness, ['workspace', 'adopt']);
    assert.equal(adopted.code, 0, adopted.err);
    assert.deepEqual(adopted.json<{ aiAccounts: unknown[] }>().aiAccounts, []);
    assert.equal((await stored(harness.file)).aiAccounts, undefined);
  });
});

test('Describe it and Analyse leave no record, so the preview offers their ticks', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    await setKey(harness, 'anthropic');
    const bin = await signedIn(harness.configDir);
    const preview = await cli(harness, ['workspace', 'adopt', '--dry-run'], { env: { PATH: bin } });
    assert.equal(preview.code, 0, preview.err);
    assert.deepEqual(preview.json<{ offers: string[] }>().offers, ['claude', 'anthropic']);
  });
});

test('jobs fill from what is enabled, and leave what the person chose', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    await setKey(harness, 'openrouter');
    const adopted = await cli(harness, ['workspace', 'adopt']);
    assert.equal(adopted.code, 0, adopted.err);
    assert.deepEqual((await stored(harness.file)).tenants?.events?.jobs, {
      judging: 'jev-1.14-openrouter',
      describe: 'openrouter',
      analyse: 'openrouter',
    });
    const again = await cli(harness, ['workspace', 'adopt']);
    assert.deepEqual(again.json<{ jobs: unknown[] }>().jobs, [], 'nothing left to fill');
  });
});

test('--dry-run writes nothing', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    await setKey(harness, 'openrouter');
    const before = await onDisk(harness.file);
    const preview = await cli(harness, ['workspace', 'adopt', '--dry-run']);
    assert.equal(preview.code, 0, preview.err);
    const said = preview.json<{ dryRun: boolean; aiAccounts: { id: string }[]; jobs: unknown[] }>();
    assert.equal(said.dryRun, true);
    assert.deepEqual(
      said.aiAccounts.map(({ id }) => id),
      ['openrouter'],
    );
    assert.ok(said.jobs.length > 0, 'it says the jobs it would fill');
    assert.equal(await onDisk(harness.file), before);
  });
});

test('it never narrows what the person already enabled', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    await setKey(harness, 'openrouter');
    assert.equal((await cli(harness, ['ai', 'enable', 'openrouter', '--all'])).code, 0);
    const adopted = await cli(harness, ['workspace', 'adopt']);
    assert.equal(adopted.code, 0, adopted.err);
    assert.deepEqual(adopted.json<{ aiAccounts: unknown[] }>().aiAccounts, []);
    assert.deepEqual((await stored(harness.file)).aiAccounts?.openrouter, { in: 'all' });
    // A second run has nothing to do, and leaves the file's bytes alone.
    const before = await onDisk(harness.file);
    assert.equal((await cli(harness, ['workspace', 'adopt'])).code, 0);
    assert.equal(await onDisk(harness.file), before);
  });
});

test('with the event service off it says so, and writes nothing', { skip: WINDOWS_SKIP }, async () => {
  const root = await shortTempDir('aev-adopt-off-');
  const configDir = join(root, 'config');
  await mkdir(configDir, { recursive: true });
  const file = join(configDir, 'config.json');
  await writeFile(file, `${JSON.stringify({ version: 1, secrets: { store: 'file' } })}\n`);
  const before = await onDisk(file);
  const off = await cli({ stateDir: join(root, 'state'), configDir }, ['workspace', 'adopt']);
  assert.notEqual(off.code, 0);
  assert.match(off.err, /event service is off/u);
  assert.match(off.err, /run this again/u);
  assert.equal(await onDisk(file), before);
});

/**
 * Core's half, by the command a person runs: core's own built CLI, on these folders. In this process, since a child of a
 * test has no terminal and is not the app, and core's half asks for one or the other. It stands in only the answer to that.
 */
async function coreHalf(
  folders: { stateDir: string; configDir: string },
  env: NodeJS.ProcessEnv = {},
): Promise<number> {
  const entry = pathToFileURL(join(import.meta.dirname, '../../core/dist/cli.mjs')).href;
  const { main } = (await import(entry)) as {
    main(
      argv: readonly string[],
      env: NodeJS.ProcessEnv,
      platform: NodeJS.Platform,
      deps: { readonly appOrigin: () => Promise<DesktopOrigin> },
    ): Promise<number>;
  };
  const write = process.stdout.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    return await main(
      ['--config-dir', folders.configDir, '--state-dir', folders.stateDir, 'workspace', 'adopt', '--json'],
      { HOME: join(folders.configDir, '..'), PATH: '', AGENT_COMMS_UPDATE_CHECK: 'off', ...env },
      process.platform,
      { appOrigin: ATTESTED },
    );
  } finally {
    process.stdout.write = write;
  }
}

test('after a refused second half, core’s half stands and running again finishes', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    await setKey(harness, 'openrouter');
    const stopped = { stateDir: join(harness.stateDir, '..', 'no-service-here'), configDir: harness.configDir };
    assert.equal(await coreHalf(harness), 0);
    const afterCore = await onDisk(harness.file);
    assert.equal(
      (JSON.parse(afterCore) as { inboxes: Record<string, { tenant?: unknown }> }).inboxes['events/gmail']?.tenant,
      'events',
    );
    // Stopped halfway, two ways: the service off, and refused to an agent. Nothing half-written, and core's half stands.
    const off = await cli(stopped, ['workspace', 'adopt']);
    assert.notEqual(off.code, 0);
    assert.equal(await onDisk(harness.file), afterCore);
    const agent = await cli(harness, ['workspace', 'adopt'], { env: { CLAUDECODE: '1' } });
    assert.notEqual(agent.code, 0);
    assert.equal(await onDisk(harness.file), afterCore);
    // Run again, it finishes the job, and core's half has nothing more to do.
    const finished = await cli(harness, ['workspace', 'adopt']);
    assert.equal(finished.code, 0, finished.err);
    const written = await stored(harness.file);
    assert.deepEqual(written.aiAccounts?.openrouter, { in: ['events'] });
    assert.equal(written.inboxes['events/gmail']?.tenant, 'events');
    const bytes = await onDisk(harness.file);
    assert.equal(await coreHalf(harness), 0);
    assert.equal(await onDisk(harness.file), bytes, 'running core’s half again leaves the bytes alone');
  });
});

test('refused in an MCP process and an agent shell', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    const before = await onDisk(harness.file);
    for (const env of [{ AGENTCOMMS_MCP_SERVER: 'events' }, { CLAUDECODE: '1' }]) {
      const refused = await cli(harness, ['workspace', 'adopt', '--dry-run'], { env });
      assert.notEqual(refused.code, 0, JSON.stringify(env));
    }
    assert.equal(await onDisk(harness.file), before);
    // And the wire itself is the person's: an ordinary client gets no plan.
    await assert.rejects(
      () =>
        new EventControlClient({ stateDir: harness.stateDir, clientName: 'events-cli' }).request(
          'tenant-adopt-plan',
          {},
        ),
      { code: 'APPROVAL_REQUIRED' },
    );
  });
});

/*
 * Adoption's Linear step (WS30 step 6, §13): the one key becomes one connection, re-sealed, and the old slot still holds it
 * until the owner has tried connections, so an older release keeps working.
 */
const NORTH_TEAM = { id: '11111111-1111-4111-8111-111111111111', key: 'NOR', name: 'North' };
const FIELD_TEAM = { id: '22222222-2222-4222-8222-222222222222', key: 'FLD', name: 'Field' };
const LABS_TEAM = { id: '33333333-3333-4333-8333-333333333333', key: 'LAB', name: 'Labs' };
const NORTH_ORG = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'example-north', urlKey: 'example-north' };
const NORTH: FakeLinearWorkspace = { key: 'fake-north-key', organization: NORTH_ORG, teams: [NORTH_TEAM, FIELD_TEAM] };
const NORTH_AGAIN: FakeLinearWorkspace = { ...NORTH, key: 'fake-north-second-key' };
const LABS: FakeLinearWorkspace = {
  key: 'fake-labs-key',
  organization: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'example-labs', urlKey: 'example-labs' },
  teams: [LABS_TEAM],
};
const SECOND_ACCOUNT = 'ibx_NORTHWINDADOPT01';

const onLinear = async (work: (harness: Harness, fake: FakeLinear) => Promise<void>): Promise<void> => {
  const fake = await startFakeLinear({ workspaces: [NORTH, NORTH_AGAIN, LABS] });
  try {
    await onOwner((harness) => work(harness, fake), { linearClient: fake.clientOptions() });
  } finally {
    await fake.close();
  }
};

const setSlot = async (harness: Harness, key: string) => {
  const set = await cli(harness, ['provider', 'key', 'set', 'linear'], { stdin: `${key}\n` });
  assert.equal(set.code, 0, set.err);
};

/** One active workflow whose target adds an issue, and that target's stored version. */
function seedLinearWorkflow(
  stateDir: string,
  ruleId: string,
  accountIds: readonly string[],
  team: { readonly id: string; readonly key: string } = NORTH_TEAM,
): void {
  const target = {
    targetId: `${ruleId}-issues`,
    version: 1,
    kind: 'linear',
    team: { id: team.id, key: team.key },
    title: { text: '{{subject}}' },
    description: { text: '' },
    labels: [],
    assignee: null,
  };
  const document = {
    ruleId,
    version: 1,
    source: { channel: 'gmail', accountIds, options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false } },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    mapping: { subject: { $path: '/subject' } },
    targets: [target],
    subscribers: [],
    judges: [],
    deliveryRateCap: 10,
    retention: {
      ingestMs: 1,
      holdMs: 1,
      deliveryMs: 1,
      dryrunMs: 1,
      sseReplayMs: 1,
      deadLetterMs: 1,
      decisionMetadataMs: 1,
    },
  };
  const database = new DatabaseSync(eventPaths(stateDir).database);
  try {
    database
      .prepare(`INSERT INTO rule_versions
        (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
        VALUES (?, ?, 1, ?, ?, 'active', 'approval', 'activation', 1)`)
      .run(`${ruleId}@1`, ruleId, JSON.stringify(document), `digest-${ruleId}`);
    database
      .prepare(`INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at)
        VALUES ('rule', ?, 1, ?, 1)`)
      .run(ruleId, `cut-${ruleId}`);
    database
      .prepare('INSERT INTO target_versions (id, target_id, version, document, digest) VALUES (?, ?, 1, ?, ?)')
      .run(`${target.targetId}@1`, target.targetId, JSON.stringify(target), `digest-${target.targetId}`);
  } finally {
    database.close();
  }
}

function inDatabase<T>(stateDir: string, read: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(eventPaths(stateDir).database, { readOnly: true });
  try {
    return read(database);
  } finally {
    database.close();
  }
}

const connectionsOf = (stateDir: string) =>
  inDatabase(stateDir, (database) =>
    database
      .prepare('SELECT id, tenant, name, organization_id, organization_name, teams, updated_at FROM linear_connections')
      .all()
      .map((row) => ({ ...row })),
  ) as unknown as readonly {
    readonly id: string;
    readonly tenant: string;
    readonly name: string;
    readonly organization_id: string;
    readonly organization_name: string;
    readonly teams: string;
    readonly updated_at: number;
  }[];

const digestOf = (stateDir: string, kind: 'provider' | 'linear-connection') =>
  inDatabase(stateDir, (database) =>
    database
      .prepare(`SELECT owner_id, secret_digest, generation FROM event_secret_generations
        WHERE owner_kind = ? AND lifecycle = 'current' AND (owner_kind <> 'provider' OR owner_id = 'linear')`)
      .all(kind)
      .map((row) => ({ ...row })),
  ) as unknown as readonly { readonly owner_id: string; readonly secret_digest: string; readonly generation: number }[];

/** Puts a second account, in `northwind`, in the file: its word has no record, as a word in use needs none. */
async function addNorthwindAccount(file: string): Promise<void> {
  const config = JSON.parse(await onDisk(file)) as { inboxes: Record<string, unknown> };
  config.inboxes['northwind/gmail'] = { ...(config.inboxes['events/gmail'] as object), id: SECOND_ACCOUNT };
  await writeFile(file, `${JSON.stringify(config)}\n`);
}

test('WS30 step 6: the one key becomes one connection, in the workspace of the workflows that use it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness) => {
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setSlot(harness, NORTH.key);
    const adopted = await cli(harness, ['workspace', 'adopt']);
    assert.equal(adopted.code, 0, adopted.err);
    assert.deepEqual(adopted.json<{ linear: unknown }>().linear, {
      tenant: 'events',
      organization: 'example-north',
      teams: [NORTH_TEAM],
    });
    const [connection, ...others] = connectionsOf(harness.stateDir);
    assert.deepEqual(others, []);
    assert.equal(connection?.tenant, 'events');
    assert.equal(connection?.name, 'example-north');
    assert.equal(connection?.organization_id, NORTH_ORG.id);
    // Adoption never wrote the key anywhere it can be read back from its result.
    assert.doesNotMatch(adopted.out + adopted.err, /fake-north/u);
  });
});

test('WS30 step 6: with none using it, the person chooses, and nothing is written until they do', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness) => {
    await setSlot(harness, NORTH.key);
    const asked = await cli(harness, ['workspace', 'adopt']);
    assert.equal(asked.code, 0, asked.err);
    assert.deepEqual(asked.json<{ linear: unknown }>().linear, { needsChoice: true });
    assert.deepEqual(connectionsOf(harness.stateDir), []);
    assert.deepEqual(digestOf(harness.stateDir, 'linear-connection'), []);
    // A word that is no workspace is refused, and writes nothing.
    const nowhere = await cli(harness, ['workspace', 'adopt', '--linear-workspace', 'nowhere']);
    assert.notEqual(nowhere.code, 0);
    assert.deepEqual(connectionsOf(harness.stateDir), []);
    const chosen = await cli(harness, ['workspace', 'adopt', '--linear-workspace', 'personal']);
    assert.equal(chosen.code, 0, chosen.err);
    assert.deepEqual(chosen.json<{ linear: unknown }>().linear, {
      tenant: 'personal',
      organization: 'example-north',
      teams: [],
    });
    assert.equal(connectionsOf(harness.stateDir)[0]?.tenant, 'personal');
  });
});

test('WS30 step 6: workflows in two workspaces do not say, so the person chooses', { skip: WINDOWS_SKIP }, async () => {
  await onLinear(async (harness) => {
    await addNorthwindAccount(harness.file);
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    seedLinearWorkflow(harness.stateDir, 'northwind-issues', [SECOND_ACCOUNT]);
    await setSlot(harness, NORTH.key);
    const asked = await cli(harness, ['workspace', 'adopt']);
    assert.equal(asked.code, 0, asked.err);
    assert.deepEqual(asked.json<{ linear: unknown }>().linear, { needsChoice: true });
    const chosen = await cli(harness, ['workspace', 'adopt', '--linear-workspace', 'northwind']);
    assert.equal(chosen.code, 0, chosen.err);
    assert.equal(connectionsOf(harness.stateDir)[0]?.tenant, 'northwind');
  });
});

test('§13: with workflows in two workspaces on the one key and no choice made, both stop, and adoption lists them', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness) => {
    await addNorthwindAccount(harness.file);
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    seedLinearWorkflow(harness.stateDir, 'northwind-issues', [SECOND_ACCOUNT]);
    await setSlot(harness, NORTH.key);
    const crossing = (result: EventsTenantAdoptResultV1) =>
      result.crossing.filter(({ kind }) => kind === 'linear').map(({ ruleId }) => ruleId);
    const preview = await adopted(harness, '--dry-run');
    assert.deepEqual(preview.linear, { needsChoice: true });
    assert.deepEqual(crossing(preview), ['events-issues', 'northwind-issues'], 'the preview says so first');
    const asked = await adopted(harness);
    assert.deepEqual(asked.linear, { needsChoice: true });
    assert.deepEqual(crossing(asked), ['events-issues', 'northwind-issues']);
    // The person's word: only the workspace they did not choose is left stopped, and the preview says the same as the run.
    const chosen = await adopted(harness, '--dry-run', '--linear-workspace', 'northwind');
    assert.deepEqual(crossing(chosen), ['events-issues']);
    const run = await adopted(harness, '--linear-workspace', 'northwind');
    assert.deepEqual(crossing(run), ['events-issues']);
  });
});

test('§13: with workflows in one workspace, the preview lists nothing for a team it would connect, and lists one it would not', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness) => {
    seedLinearWorkflow(harness.stateDir, 'events-field', [ACCOUNT], FIELD_TEAM);
    seedLinearWorkflow(harness.stateDir, 'events-labs', [ACCOUNT], LABS_TEAM);
    await setSlot(harness, NORTH.key);
    const crossing = (result: EventsTenantAdoptResultV1) =>
      result.crossing.filter(({ kind }) => kind === 'linear').map(({ ruleId }) => ruleId);
    const preview = await adopted(harness, '--dry-run');
    assert.deepEqual(crossing(preview), ['events-labs'], 'that key does not see this team, so it stops');
    assert.deepEqual(crossing(await adopted(harness)), crossing(preview), 'and the run does what its preview said');
  });
});

test('WS30 step 6: a choice against what the workflows say is refused, rather than ignored', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness) => {
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setSlot(harness, NORTH.key);
    const refused = await cli(harness, ['workspace', 'adopt', '--linear-workspace', 'personal']);
    assert.notEqual(refused.code, 0);
    assert.match(refused.err, /workflows that use this key are in events/u);
    assert.deepEqual(connectionsOf(harness.stateDir), []);
  });
});

test('WS30 step 6: the key is re-sealed, and the slot still holds it', { skip: WINDOWS_SKIP }, async () => {
  await onLinear(async (harness, fake) => {
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setSlot(harness, NORTH.key);
    const before = digestOf(harness.stateDir, 'provider');
    assert.equal((await cli(harness, ['workspace', 'adopt'])).code, 0);
    assert.deepEqual(digestOf(harness.stateDir, 'provider'), before, 'the old slot is as it was');
    const [held] = digestOf(harness.stateDir, 'linear-connection');
    assert.equal(held?.secret_digest, before[0]?.secret_digest, 'the same key under both owners');
    assert.equal(held?.owner_id, connectionsOf(harness.stateDir)[0]?.id);
    // Each is read by what reads it: the same material goes to Linear from both.
    fake.requests.length = 0;
    const shown = await cli(harness, ['integration', 'show', 'linear']);
    assert.equal(shown.code, 0, shown.err);
    const viaConnection = await cli(harness, ['integration', 'show', 'linear', '--connection', held?.owner_id ?? '']);
    assert.equal(viaConnection.code, 0, viaConnection.err);
    assert.deepEqual(
      fake.requests.map(({ authorization }) => authorization),
      [NORTH.key, NORTH.key],
    );
    const providers = await cli(harness, ['provider', 'list']);
    assert.ok(
      providers
        .json<{ providers: { id: string; hasKey: boolean }[] }>()
        .providers.some(({ id, hasKey }) => id === 'linear' && hasKey),
      'an older release still finds its key',
    );
  });
});

test('WS30 step 6: its teams are those active workflows name, listed in the preview, and none when none is named', {
  skip: WINDOWS_SKIP,
}, async () => {
  const teamsOf = (stateDir: string) =>
    (JSON.parse(connectionsOf(stateDir)[0]?.teams ?? '[]') as { id: string }[]).map(({ id }) => id);
  const teamsSaid = (result: EventsTenantAdoptResultV1) =>
    (result.linear as unknown as { teams: { id: string }[] }).teams.map(({ id }) => id);
  await onLinear(async (harness) => {
    // One the key sees, and one it does not: only what it sees can be allowed.
    seedLinearWorkflow(harness.stateDir, 'events-field', [ACCOUNT], FIELD_TEAM);
    seedLinearWorkflow(harness.stateDir, 'events-labs', [ACCOUNT], LABS_TEAM);
    await setSlot(harness, NORTH.key);
    const preview = await adopted(harness, '--dry-run');
    assert.deepEqual(preview.linear, {
      tenant: 'events',
      organization: 'example-north',
      teams: [FIELD_TEAM],
    });
    assert.deepEqual(teamsSaid(await adopted(harness)), [FIELD_TEAM.id], 'and the run does what its preview said');
    assert.deepEqual(teamsOf(harness.stateDir), [FIELD_TEAM.id]);
  });
  await onLinear(async (harness) => {
    // A target nobody approved chooses nothing: anyone's client can store one (keys review, finding 6).
    const inert = {
      targetId: 'inert-issues',
      version: 1,
      kind: 'linear',
      team: { id: NORTH_TEAM.id, key: NORTH_TEAM.key },
    };
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer
        .prepare('INSERT INTO target_versions (id, target_id, version, document, digest) VALUES (?, ?, 1, ?, ?)')
        .run('inert-issues@1', 'inert-issues', JSON.stringify(inert), 'd');
    } finally {
      writer.close();
    }
    seedLinearWorkflow(harness.stateDir, 'events-field', [ACCOUNT], FIELD_TEAM);
    await setSlot(harness, NORTH.key);
    assert.deepEqual(teamsSaid(await adopted(harness)), [FIELD_TEAM.id]);
    assert.deepEqual(teamsOf(harness.stateDir), [FIELD_TEAM.id]);
  });
  await onLinear(async (harness) => {
    // Nobody named one, so nobody chose one. The key's other teams are the person's to tick.
    await setSlot(harness, NORTH.key);
    const chosen = await adopted(harness, '--linear-workspace', 'events');
    assert.deepEqual(chosen.linear, { tenant: 'events', organization: 'example-north', teams: [] });
    assert.equal(connectionsOf(harness.stateDir).length, 1);
    assert.deepEqual(teamsOf(harness.stateDir), []);
  });
});

test('WS30 step 6: run again changes nothing, and asks nothing of Linear', { skip: WINDOWS_SKIP }, async () => {
  await onLinear(async (harness, fake) => {
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setSlot(harness, NORTH.key);
    assert.equal((await cli(harness, ['workspace', 'adopt'])).code, 0);
    const connections = connectionsOf(harness.stateDir);
    const keys = digestOf(harness.stateDir, 'linear-connection');
    fake.requests.length = 0;
    const again = await cli(harness, ['workspace', 'adopt']);
    assert.equal(again.code, 0, again.err);
    assert.equal(again.json<{ linear: unknown }>().linear, null);
    assert.deepEqual(connectionsOf(harness.stateDir), connections);
    assert.deepEqual(digestOf(harness.stateDir, 'linear-connection'), keys);
    assert.equal(fake.requests.length, 0);
  });
});

test('WS30 step 6: a Linear workspace connected by hand already is left as it is', { skip: WINDOWS_SKIP }, async () => {
  await onLinear(async (harness) => {
    await setSlot(harness, NORTH.key);
    const added = await cli(
      harness,
      ['linear', 'add', '--workspace', 'personal', '--name', 'mine', '--teams', NORTH_TEAM.id],
      { stdin: `${NORTH_AGAIN.key}\n` },
    );
    assert.equal(added.code, 0, added.err);
    const connections = connectionsOf(harness.stateDir);
    const adopted = await cli(harness, ['workspace', 'adopt']);
    assert.equal(adopted.code, 0, adopted.err);
    assert.equal(adopted.json<{ linear: unknown }>().linear, null);
    assert.deepEqual(connectionsOf(harness.stateDir), connections);
  });
});

test('WS30 step 6: no key in the old slot, nothing to do, and nothing asked', { skip: WINDOWS_SKIP }, async () => {
  await onLinear(async (harness, fake) => {
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    const adopted = await cli(harness, ['workspace', 'adopt']);
    assert.equal(adopted.code, 0, adopted.err);
    assert.equal(adopted.json<{ linear: unknown }>().linear, null);
    assert.equal(fake.requests.length, 0);
  });
});

test('WS30 step 6: --dry-run says what it would do, and writes nothing', { skip: WINDOWS_SKIP }, async () => {
  await onLinear(async (harness) => {
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setSlot(harness, NORTH.key);
    const preview = await cli(harness, ['workspace', 'adopt', '--dry-run']);
    assert.equal(preview.code, 0, preview.err);
    assert.deepEqual(preview.json<{ linear: unknown }>().linear, {
      tenant: 'events',
      organization: 'example-north',
      teams: [NORTH_TEAM],
    });
    assert.deepEqual(connectionsOf(harness.stateDir), []);
    assert.deepEqual(digestOf(harness.stateDir, 'linear-connection'), []);
  });
});

test('WS30 step 6: stopped by Linear, what else adoption did stands, it says what did not finish, and running again finishes', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness, fake) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setKey(harness, 'openrouter');
    await setSlot(harness, NORTH.key);
    fake.script('AgentCommsLinearWorkspace', { status: 503, body: {} });
    const stopped = await cli(harness, ['workspace', 'adopt']);
    assert.equal(stopped.code, 0, stopped.err);
    const { unfinished, linear } = stopped.json<EventsTenantAdoptResultV1>();
    assert.equal(linear, null);
    assert.equal(unfinished.length, 1);
    assert.equal(unfinished[0]?.step, 'linear');
    assert.match(unfinished[0]?.message ?? '', /The Linear key was not connected: .*Linear could not be reached/u);
    assert.ok((unfinished[0]?.hint ?? '').length > 0);
    assert.deepEqual((await stored(harness.file)).aiAccounts?.openrouter, { in: ['events'] });
    assert.deepEqual(connectionsOf(harness.stateDir), []);
    const finished = await cli(harness, ['workspace', 'adopt']);
    assert.equal(finished.code, 0, finished.err);
    assert.deepEqual(finished.json<EventsTenantAdoptResultV1>().unfinished, []);
    assert.equal(connectionsOf(harness.stateDir).length, 1);
  });
});

test('a revoked old key cannot stop steps 3 and 4: they are done, and the result says Linear did not finish', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness, fake) => {
    await addNorthwindAccount(harness.file);
    project(harness.stateDir, { id: 'events-site', name: 'events-site' });
    looseTarget(harness.stateDir, 'northwind-hook');
    namingWorkflow(harness.stateDir, 'crosses', [ACCOUNT], { targets: ['northwind-hook'] });
    await harness.control.request('addSubscriber', {
      document: sseSubscriber({ port: 49_999, patterns: ['acme.*.*.*'], subscriberId: 'events-stream' }),
      tenant: 'events',
    });
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer.prepare("DELETE FROM tenant_items WHERE kind = 'subscriber'").run();
    } finally {
      writer.close();
    }
    await setSlot(harness, NORTH.key);
    for (const run of [1, 2]) {
      fake.script('AgentCommsLinearWorkspace', { status: 401, body: { errors: [{ message: 'revoked' }] } });
      const adopted = await cli(harness, ['workspace', 'adopt']);
      assert.equal(adopted.code, 0, `run ${run}: a revoked key must not make every run fail: ${adopted.err}`);
      const result = adopted.json<EventsTenantAdoptResultV1>();
      assert.equal(result.unfinished.length, 1, `run ${run}`);
      assert.equal(result.unfinished[0]?.step, 'linear');
      assert.ok(!adopted.out.includes(NORTH.key), 'and it never says the key');
      // Step 4, on every run: it lists what crosses however Linear went.
      assert.deepEqual(result.crossing, [{ ruleId: 'crosses', kind: 'target', step: null }], `run ${run}`);
      if (run === 1) {
        // Step 3, once: and it stands.
        assert.deepEqual(result.placed.find(({ id }) => id === 'events-site')?.tenant, 'events');
        assert.deepEqual(result.placed.find(({ id }) => id === 'northwind-hook')?.tenant, 'northwind');
        assert.ok(result.placed.some(({ kind }) => kind === 'subscriber'));
      }
    }
    assert.equal(projectTenant(harness.stateDir, 'events-site'), 'events');
  });
});

test('the audit says when Linear did not finish, and that it finished when it did', {
  skip: WINDOWS_SKIP,
}, async () => {
  const linesOf = async (harness: Harness) =>
    (
      (await openCore({
        pathOverrides: { stateDir: harness.stateDir, configDir: harness.configDir },
      }).audit.tail({ limit: 100 })) as unknown as { operation: string; outcome: string; reason?: string }[]
    )
      .filter(({ operation }) => operation === 'events.tenantAdopt')
      .map(({ outcome, reason }) => ({ outcome, reason }));
  await onLinear(async (harness, fake) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setKey(harness, 'openrouter');
    await setSlot(harness, NORTH.key);
    fake.script('AgentCommsLinearWorkspace', { status: 401, body: { errors: [{ message: 'revoked' }] } });
    const stopped = await cli(harness, ['workspace', 'adopt']);
    assert.equal(stopped.code, 0, stopped.err);
    assert.equal(stopped.json<EventsTenantAdoptResultV1>().unfinished.length, 1);
    const said = await linesOf(harness);
    assert.ok(said.length > 0);
    for (const line of said)
      assert.deepEqual(line, { outcome: 'failed', reason: 'linear did not finish: LINEAR_KEY_REFUSED' });
    assert.ok(!JSON.stringify(said).includes(NORTH.key));

    const finished = await cli(harness, ['workspace', 'adopt']);
    assert.equal(finished.code, 0, finished.err);
    assert.deepEqual(finished.json<EventsTenantAdoptResultV1>().unfinished, []);
    const after = (await linesOf(harness)).slice(said.length);
    assert.ok(after.length > 0);
    for (const line of after) assert.deepEqual(line, { outcome: 'ok', reason: undefined });
  });
});

test('WS30 step 6: the wire is the person’s, even for a preview', { skip: WINDOWS_SKIP }, async () => {
  await onLinear(async (harness, fake) => {
    await setSlot(harness, NORTH.key);
    const ordinary = new EventControlClient({ stateDir: harness.stateDir, clientName: 'events-cli' });
    for (const dryRun of [true, false])
      await assert.rejects(
        ordinary.request('tenant-adopt-apply', { dryRun, linear: { tenant: 'personal' } }),
        { code: 'APPROVAL_REQUIRED' },
        String(dryRun),
      );
    assert.equal(fake.requests.length, 0);
    assert.deepEqual(connectionsOf(harness.stateDir), []);
  });
});

test('§13: until the old slot goes, provider key set linear replaces the only connection’s key', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness) => {
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setSlot(harness, NORTH.key);
    assert.equal((await cli(harness, ['workspace', 'adopt'])).code, 0);
    await setSlot(harness, NORTH_AGAIN.key);
    const [slot] = digestOf(harness.stateDir, 'provider');
    const [held] = digestOf(harness.stateDir, 'linear-connection');
    assert.equal(held?.secret_digest, slot?.secret_digest, 'both hold the new key');
    assert.equal(held?.generation, 2);
    // Running adoption again sees nothing new.
    const again = await cli(harness, ['workspace', 'adopt']);
    assert.equal(again.json<{ linear: unknown }>().linear, null);
    // One that sees another Linear workspace is refused, and neither moves.
    const other = await cli(harness, ['provider', 'key', 'set', 'linear'], { stdin: `${LABS.key}\n` });
    assert.notEqual(other.code, 0);
    assert.match(other.err, /another Linear workspace/u);
    assert.deepEqual(digestOf(harness.stateDir, 'provider'), [slot]);
    assert.deepEqual(digestOf(harness.stateDir, 'linear-connection'), [held]);
    assert.doesNotMatch(other.out + other.err, /fake-labs|fake-north/u);
  });
});

test('§13: with several connections, provider key set linear refuses, and changes nothing', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness, fake) => {
    await setSlot(harness, NORTH.key);
    for (const [key, name, team] of [
      [NORTH.key, 'example-north', NORTH_TEAM.id],
      [LABS.key, 'example-labs', LABS_TEAM.id],
    ] as const) {
      const added = await cli(harness, ['linear', 'add', '--workspace', 'events', '--name', name, '--teams', team], {
        stdin: `${key}\n`,
      });
      assert.equal(added.code, 0, added.err);
    }
    const slot = digestOf(harness.stateDir, 'provider');
    const held = digestOf(harness.stateDir, 'linear-connection');
    fake.requests.length = 0;
    const refused = await cli(harness, ['provider', 'key', 'set', 'linear'], { stdin: `${NORTH_AGAIN.key}\n` });
    assert.notEqual(refused.code, 0);
    assert.match(refused.err, /several Linear connections/u);
    assert.deepEqual(digestOf(harness.stateDir, 'provider'), slot);
    assert.deepEqual(digestOf(harness.stateDir, 'linear-connection'), held);
    assert.equal(fake.requests.length, 0, 'it asks Linear nothing to find that out');
  });
});

test('§13: with no connection, provider key set linear is as it was, and asks Linear nothing', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onLinear(async (harness, fake) => {
    await setSlot(harness, 'fake-key-nobody-has-seen');
    assert.equal(digestOf(harness.stateDir, 'provider').length, 1);
    assert.equal(fake.requests.length, 0);
  });
});

test('WS30 step 6: a key that changes while Linear is asked connects nothing, and says to run it again', async () => {
  const database = new DatabaseSync(':memory:');
  applyMigrations(database);
  const result = await tenantAdoptApply(
    {
      database,
      immediate: (work) => work(),
      config: { load: async () => ({ ...emptyConfig(2) }) as never },
      connections: {
        list: () => [],
        check: async () => ({
          organization: NORTH_ORG,
          teams: [NORTH_TEAM],
          connectedIn: null,
        }),
        addSeen: async () => assert.fail('nothing is connected'),
      },
      slot: {
        linearSlotKey: async () => ({ generation: 1, secretDigest: 'd', material: NORTH.key }),
        withLinearSlotKey: async () => null,
      },
    },
    { dryRun: false, tenant: 'personal' },
  );
  assert.equal(result.linear, null);
  assert.equal(result.unfinished[0]?.reason, 'LINEAR_KEY_CHANGED');
  assert.match(result.unfinished[0]?.hint ?? '', /Run this again/u);
});

test('workspace uses counts what belongs, and each Linear connection this release cannot read', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    await harness.control.request('target-add', {
      document: { targetId: 'events-queue', version: 1, kind: 'queue', retentionMs: 86_400_000, show: 'summary' },
      tenant: 'events',
    });
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer
        .prepare(
          `INSERT INTO linear_connections
             (id, tenant, name, organization_id, organization_name, organization_url_key, teams, created_at, updated_at)
           VALUES ('lnc_UNREADABLE000000', 'northwind', 'unreadable', 'org-1', 'Northwind', 'northwind', '"not a list"', 1, 1)`,
        )
        .run();
    } finally {
      writer.close();
    }
    const events = await cli(harness, ['workspace', 'uses', 'events']);
    assert.equal(events.code, 0, events.err);
    assert.deepEqual(events.json(), {
      projects: 0,
      targets: 1,
      subscribers: 0,
      linear: 0,
      workflows: 1,
      unreadableLinear: 1,
    });
    assert.ok(!events.out.includes('events-queue'), 'counts, and no names');
    const northwind = await cli(harness, ['workspace', 'uses', 'northwind']);
    assert.deepEqual(northwind.json(), {
      projects: 0,
      targets: 0,
      subscribers: 0,
      linear: 1,
      workflows: 0,
      unreadableLinear: 1,
    });
  });
});

// ── Adoption's steps 3 and 4 (WS15, WS21, WS30): `acme` and `northwind` are made-up organisations ─────────────────────

/** A project as migration 40 left it: `personal`, and placed by nobody. */
function project(
  stateDir: string,
  input: {
    readonly id: string;
    readonly name?: string;
    readonly repo?: string | null;
    readonly folder?: string;
  },
): void {
  const database = new DatabaseSync(eventPaths(stateDir).database);
  try {
    database
      .prepare(
        "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at, placed_by) VALUES (?, ?, ?, 'personal', 1, 1, NULL)",
      )
      .run(input.id, input.name ?? input.id, input.repo ?? null);
    if (input.folder !== undefined)
      database
        .prepare("INSERT INTO project_folders (folder, project_id, kind) VALUES (?, ?, 'folder')")
        .run(input.folder, input.id);
  } finally {
    database.close();
  }
}

const projectTenant = (stateDir: string, id: string): string | undefined =>
  inDatabase(
    stateDir,
    (database) =>
      (database.prepare('SELECT tenant FROM projects WHERE id = ?').get(id) as { tenant: string } | undefined)?.tenant,
  );

const itemTenant = (stateDir: string, kind: string, id: string): string | undefined =>
  inDatabase(
    stateDir,
    (database) =>
      (
        database.prepare('SELECT tenant FROM tenant_items WHERE kind = ? AND id = ?').get(kind, id) as
          | { tenant: string }
          | undefined
      )?.tenant,
  );

/** A target or subscriber version as an older release stored it: no row saying where it belongs. */
function looseTarget(stateDir: string, id: string, kind: 'queue' | 'dry-run' = 'queue'): void {
  const database = new DatabaseSync(eventPaths(stateDir).database);
  try {
    database
      .prepare('INSERT INTO target_versions (id, target_id, version, document, digest) VALUES (?, ?, 1, ?, ?)')
      .run(`${id}@1`, id, JSON.stringify({ targetId: id, version: 1, kind }), 'd');
  } finally {
    database.close();
  }
}

/** Active workflows, in their accounts' workspace, that name these. */
function namingWorkflow(
  stateDir: string,
  ruleId: string,
  accountIds: readonly string[],
  names: { readonly targets?: readonly string[]; readonly folder?: string; readonly projectId?: string },
): void {
  const steps: Record<string, unknown> = {};
  let flow: unknown;
  if (names.folder !== undefined)
    steps.work = { kind: 'start-session', in: { folder: names.folder }, provider: 'claude', mode: 'plan', next: {} };
  if (Object.keys(steps).length > 0) flow = { flowVersion: 1, start: 'work', steps, limits: LIMITS };
  const targets = (names.targets ?? []).map((targetId) => ({
    targetId,
    version: 1,
    kind: 'queue',
    retentionMs: 86_400_000,
    show: 'summary',
  }));
  const base = harnessRule(1, flow === undefined ? [dryRun, ...targets] : targets);
  const document = {
    ...base,
    ruleId,
    source: { ...(base.source as object), accountIds },
    ...(flow === undefined ? {} : { flow }),
  };
  const database = new DatabaseSync(eventPaths(stateDir).database);
  try {
    database
      .prepare(
        `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
         VALUES (?, ?, 1, ?, 'd', 'active', 'a', 'c', 1)`,
      )
      .run(`${ruleId}@1`, ruleId, canonicalJson(document as never));
    database
      .prepare(
        "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', ?, 1, 'c', 1)",
      )
      .run(ruleId);
  } finally {
    database.close();
  }
}

const LIMITS = {
  runsPerHour: 10,
  concurrentRuns: 2,
  sessionsPerHour: 2,
  worktreesPerDay: 5,
  linearWritesPerHour: 30,
  eventsPerHour: 120,
  runMs: 259_200_000,
};

const adopted = async (harness: Harness, ...more: readonly string[]) => {
  const ran = await cli(harness, ['workspace', 'adopt', ...more]);
  assert.equal(ran.code, 0, ran.err);
  return ran.json<EventsTenantAdoptResultV1>();
};
const placedOf = (result: EventsTenantAdoptResultV1, id: string) => result.placed.find((each) => each.id === id);

test('a whole segment of the id, name or repo owner places it', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    project(harness.stateDir, { id: 'northwind-site' });
    project(harness.stateDir, { id: 'one', name: 'reports for northwind' });
    project(harness.stateDir, { id: 'two', repo: 'github.com/northwind/reports' });
    looseTarget(harness.stateDir, 'northwind-queue');
    const result = await adopted(harness);
    for (const id of ['northwind-site', 'one', 'two']) {
      assert.deepEqual(placedOf(result, id), { kind: 'project', id, tenant: 'northwind', how: 'word' }, id);
      assert.equal(projectTenant(harness.stateDir, id), 'northwind');
    }
    assert.deepEqual(placedOf(result, 'northwind-queue'), {
      kind: 'target',
      id: 'northwind-queue',
      tenant: 'northwind',
      how: 'word',
    });
    assert.equal(itemTenant(harness.stateDir, 'target', 'northwind-queue'), 'northwind');
  });
});

test('a partial word does not', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    project(harness.stateDir, { id: 'northwindish' });
    project(harness.stateDir, { id: 'old', repo: 'github.com/northwinds/reports' });
    const result = await adopted(harness);
    assert.equal(placedOf(result, 'northwindish')?.how, 'unplaced');
    assert.equal(placedOf(result, 'old')?.how, 'unplaced');
    assert.equal(projectTenant(harness.stateDir, 'northwindish'), 'personal');
  });
});

test('no word: the workspace of the workflows that name it, if they agree', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    looseTarget(harness.stateDir, 'agreed');
    namingWorkflow(harness.stateDir, 'first', [SECOND_ACCOUNT], { targets: ['agreed'] });
    namingWorkflow(harness.stateDir, 'second', [SECOND_ACCOUNT], { targets: ['agreed'] });
    const folder = realpathSync(await shortTempDir('aev-adopt-folder-'));
    try {
      project(harness.stateDir, { id: 'quiet', folder });
      namingWorkflow(harness.stateDir, 'third', [SECOND_ACCOUNT], { folder });
      const result = await adopted(harness);
      assert.deepEqual(placedOf(result, 'agreed'), {
        kind: 'target',
        id: 'agreed',
        tenant: 'northwind',
        how: 'workflows',
      });
      assert.deepEqual(placedOf(result, 'quiet'), {
        kind: 'project',
        id: 'quiet',
        tenant: 'northwind',
        how: 'workflows',
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

test('otherwise personal, listed Unplaced', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    project(harness.stateDir, { id: 'nothing-says' });
    looseTarget(harness.stateDir, 'split');
    namingWorkflow(harness.stateDir, 'in-events', [ACCOUNT], { targets: ['split'] });
    namingWorkflow(harness.stateDir, 'in-northwind', [SECOND_ACCOUNT], { targets: ['split'] });
    const result = await adopted(harness);
    assert.deepEqual(placedOf(result, 'nothing-says'), {
      kind: 'project',
      id: 'nothing-says',
      tenant: 'personal',
      how: 'unplaced',
    });
    assert.deepEqual(placedOf(result, 'split'), { kind: 'target', id: 'split', tenant: 'personal', how: 'unplaced' });
  });
});

test('word and workflows disagree: by the word, and listed', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    looseTarget(harness.stateDir, 'northwind-hook');
    namingWorkflow(harness.stateDir, 'in-events', [ACCOUNT], { targets: ['northwind-hook'] });
    const result = await adopted(harness);
    assert.deepEqual(placedOf(result, 'northwind-hook'), {
      kind: 'target',
      id: 'northwind-hook',
      tenant: 'northwind',
      how: 'disagreed',
    });
  });
});

test('a workflow that crosses is listed by name with each crossing, and stops', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    looseTarget(harness.stateDir, 'northwind-hook');
    namingWorkflow(harness.stateDir, 'in-events', [ACCOUNT], { targets: ['northwind-hook'] });
    namingWorkflow(harness.stateDir, 'on-both', [ACCOUNT, SECOND_ACCOUNT], {});
    const result = await adopted(harness);
    assert.deepEqual(result.crossing, [
      { ruleId: 'in-events', kind: 'target', step: null },
      { ruleId: 'on-both', kind: 'trigger-accounts', step: null },
    ]);
    assert.equal(itemTenant(harness.stateDir, 'target', 'northwind-hook'), 'northwind', 'never moved to hide it');
    assert.ok(
      inDatabase(harness.stateDir, (database) =>
        database.prepare("SELECT 1 FROM active_versions WHERE object_id = 'in-events'").get(),
      ),
      'and nothing is revoked: it is a stop, worked out at the fence',
    );
  });
});

test('a workflow this release cannot read is listed too: it reaches something nobody can name', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer
        .prepare(
          `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
           VALUES ('unread@1', 'unread', 1, '{"ruleId":"unread"}', 'd', 'active', 'a', 'c', 1)`,
        )
        .run();
      writer
        .prepare(
          "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'unread', 1, 'c', 1)",
        )
        .run();
    } finally {
      writer.close();
    }
    assert.deepEqual((await adopted(harness)).crossing, [{ ruleId: 'unread', kind: 'trigger-accounts', step: null }]);
  });
});

test('with no workflow crossing the list is empty', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    looseTarget(harness.stateDir, 'events-queue');
    namingWorkflow(harness.stateDir, 'in-events', [ACCOUNT], { targets: ['events-queue'] });
    assert.deepEqual((await adopted(harness)).crossing, []);
  });
});

test('a dry run writes nothing, and lists only what would still cross once it had run', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    project(harness.stateDir, { id: 'events-site' });
    looseTarget(harness.stateDir, 'events-queue');
    looseTarget(harness.stateDir, 'northwind-hook');
    namingWorkflow(harness.stateDir, 'fine', [ACCOUNT], { targets: ['events-queue'] });
    namingWorkflow(harness.stateDir, 'crosses', [ACCOUNT], { targets: ['northwind-hook'] });
    const preview = await adopted(harness, '--dry-run');
    assert.equal(placedOf(preview, 'events-queue')?.tenant, 'events');
    assert.equal(placedOf(preview, 'events-site')?.tenant, 'events');
    assert.deepEqual(preview.crossing, [{ ruleId: 'crosses', kind: 'target', step: null }]);
    assert.equal(projectTenant(harness.stateDir, 'events-site'), 'personal');
    assert.equal(itemTenant(harness.stateDir, 'target', 'events-queue'), undefined);
    const real = await adopted(harness);
    assert.deepEqual(real.placed, preview.placed, 'and the run does what its preview said');
    assert.deepEqual(real.crossing, preview.crossing);
  });
});

test('run again places only what is new, and never moves what the person moved', { skip: WINDOWS_SKIP }, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    project(harness.stateDir, { id: 'northwind-site' });
    project(harness.stateDir, { id: 'nothing-says' });
    const first = await adopted(harness);
    assert.equal(first.placed.length, 2);
    // The person moves it back, and another comes along with a word.
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer
        .prepare(
          "UPDATE projects SET tenant = 'personal', placed_by = 'person', updated_at = ? WHERE id = 'northwind-site'",
        )
        .run(Date.now());
    } finally {
      writer.close();
    }
    looseTarget(harness.stateDir, 'northwind-new');
    const second = await adopted(harness);
    assert.deepEqual(
      second.placed.map(({ id }) => id),
      ['northwind-new'],
    );
    assert.equal(projectTenant(harness.stateDir, 'northwind-site'), 'personal');
    const third = await adopted(harness);
    assert.deepEqual(third.placed, []);
    assert.deepEqual((await adopted(harness, '--dry-run')).placed, [], 'and a preview offers nothing it would not do');
  });
});

test('a project that would nest with one in another workspace stays personal, and is listed', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    const root = realpathSync(await shortTempDir('aev-adopt-nest-'));
    try {
      const inner = join(root, 'inner');
      mkdirSync(inner);
      project(harness.stateDir, { id: 'northwind-outer', folder: root });
      project(harness.stateDir, { id: 'events-inner', folder: inner });
      const result = await adopted(harness);
      assert.equal(placedOf(result, 'northwind-outer')?.how, 'unplaced');
      assert.equal(placedOf(result, 'events-inner')?.how, 'unplaced');
      assert.equal(projectTenant(harness.stateDir, 'northwind-outer'), 'personal');
      assert.equal(projectTenant(harness.stateDir, 'events-inner'), 'personal');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

test('a dry-run target is left unplaced: it touches nothing, and the wall asks nothing of it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    looseTarget(harness.stateDir, 'northwind-log', 'dry-run');
    assert.equal(placedOf(await adopted(harness), 'northwind-log'), undefined);
    assert.equal(itemTenant(harness.stateDir, 'target', 'northwind-log'), undefined);
  });
});

test('a choice the workflows refuse changes nothing else', { skip: WINDOWS_SKIP }, async () => {
  await onLinear(async (harness) => {
    seedLinearWorkflow(harness.stateDir, 'events-issues', [ACCOUNT]);
    await setSlot(harness, NORTH.key);
    project(harness.stateDir, { id: 'events-site' });
    const refused = await cli(harness, ['workspace', 'adopt', '--linear-workspace', 'personal']);
    assert.notEqual(refused.code, 0);
    assert.equal(projectTenant(harness.stateDir, 'events-site'), 'personal', 'nothing was placed');
    assert.deepEqual(connectionsOf(harness.stateDir), []);
  });
});

test('a dry run does not list the AI account this run would enable, and does list one it cannot', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    seedActiveWorkflow(harness.stateDir, 'events-mail', ACCOUNT);
    const accounts = (result: EventsTenantAdoptResultV1) =>
      result.crossing.filter(({ kind }) => kind === 'ai-account').length;
    const noKey = accounts(await adopted(harness, '--dry-run'));
    assert.ok(noKey > 0, 'no key: nothing can enable it, so it would still stop');
    await setKey(harness, 'openrouter');
    assert.equal(accounts(await adopted(harness, '--dry-run')), noKey - 1, 'with a key this run would enable it');
    assert.equal((await stored(harness.file)).aiAccounts, undefined, 'and nothing was written');
  });
});

test('what a person placed while this ran is left, and is not said to have been placed', async () => {
  const database = new DatabaseSync(':memory:');
  applyMigrations(database);
  database
    .prepare(
      "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at, placed_by) VALUES ('acme-site', 'acme-site', NULL, 'personal', 1, 1, NULL)",
    )
    .run();
  database
    .prepare('INSERT INTO target_versions (id, target_id, version, document, digest) VALUES (?, ?, 1, ?, ?)')
    .run('acme-queue@1', 'acme-queue', JSON.stringify({ targetId: 'acme-queue', version: 1, kind: 'queue' }), 'd');
  const result = await tenantAdoptApply(
    {
      database,
      // The person gets there first, between the reading and the write.
      immediate: (work) => {
        database.prepare("UPDATE projects SET tenant = 'northwind', placed_by = 'person' WHERE id = 'acme-site'").run();
        placeItem(database, 'target', 'acme-queue', 'northwind', 1);
        return work();
      },
      config: {
        load: async () =>
          ({
            ...emptyConfig(2),
            tenants: { acme: { label: 'Acme', createdAt: 'x' }, northwind: { label: 'N', createdAt: 'x' } },
          }) as never,
      },
      connections: { list: () => [], check: async () => assert.fail(), addSeen: async () => assert.fail() },
      slot: { linearSlotKey: async () => null, withLinearSlotKey: async () => null },
    },
    { dryRun: false },
  );
  assert.deepEqual(result.placed, []);
  assert.equal(
    (database.prepare("SELECT tenant FROM projects WHERE id = 'acme-site'").get() as { tenant: string }).tenant,
    'northwind',
  );
  assert.equal(tenantOfItem(database, 'target', 'acme-queue'), 'northwind');
});

test('the event service writes its tables, the CLI the config', async () => {
  const root = new URL('../src/runtime/', import.meta.url);
  const sources = (await readdir(root, { recursive: true })).filter((name) => name.endsWith('.ts'));
  assert.ok(sources.includes('tenant-control.ts'), 'the scan reads the file adoption is in');
  for (const name of sources)
    assert.doesNotMatch(await readFile(new URL(name, root), 'utf8'), /\bconfig\.update\(/u, `runtime/${name}`);
});

// Through a real owner, its fence and its lineage, on a store as migration 40 leaves one (finding 5).

/** The move, as it reaches an owner with work: the workflow stands, and what it names has no row and no word from anyone. */
function theMoveHappens(stateDir: string): void {
  const writer = new DatabaseSync(eventPaths(stateDir).database);
  try {
    writer.prepare('DELETE FROM tenant_items').run();
    writer.prepare('UPDATE projects SET placed_by = NULL').run();
    writer.prepare("DELETE FROM meta WHERE key = 'workspaces_settled'").run();
  } finally {
    writer.close();
  }
}

const outcomes = (stateDir: string): readonly string[] =>
  readDatabase(stateDir, (database) =>
    (
      database.prepare('SELECT outcome FROM decisions WHERE rule_id = ? ORDER BY rowid').all(RULE) as {
        outcome: string;
      }[]
    ).map(({ outcome }) => outcome),
  );

const deliveredCount = (stateDir: string): number =>
  readDatabase(
    stateDir,
    (database) =>
      (database.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE state = 'delivered'").get() as { n: number }).n,
  );

test('a message that arrives before adoption waits, undropped, and goes through once it has run', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    await setUp(harness, [lane(1)]);
    theMoveHappens(harness.stateDir);
    harness.mailbox.send('Waits for adoption');
    await harness.tick();
    await harness.tick();
    assert.deepEqual(outcomes(harness.stateDir), [], 'not decided, and so not dropped as wall-stopped');
    const rows = (await harness.control.request('rules-list')) as { stopped: unknown }[];
    assert.deepEqual(
      rows.map(({ stopped }) => stopped),
      [{ kind: 'target', step: null, waitsForAdoption: true }],
      'the person is told it waits',
    );
    await adopted(harness);
    await harness.tick();
    await harness.tick();
    assert.deepEqual(outcomes(harness.stateDir), ['matched']);
    assert.equal(deliveredCount(harness.stateDir), 1);
    const after = (await harness.control.request('rules-list')) as { stopped: unknown }[];
    assert.deepEqual(
      after.map(({ stopped }) => stopped),
      [null],
    );
  });
});

test('a message for a workflow adoption finds crossing stops, and nothing goes out', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    await addNorthwindAccount(harness.file);
    const crossing = { ...lane(1), targetId: 'northwind-lane' };
    await setUp(harness, [crossing]);
    theMoveHappens(harness.stateDir);
    harness.mailbox.send('Would cross');
    await harness.tick();
    await harness.tick();
    assert.deepEqual(outcomes(harness.stateDir), []);
    const result = await adopted(harness);
    assert.deepEqual(result.crossing, [{ ruleId: RULE, kind: 'target', step: null }]);
    await harness.tick();
    await harness.tick();
    assert.deepEqual(outcomes(harness.stateDir), ['wall-stopped']);
    assert.equal(deliveredCount(harness.stateDir), 0);
  });
});

test('a run waiting for adoption is not cancelled, and carries on once it has run', {
  skip: WINDOWS_SKIP,
}, async () => {
  await onOwner(async (harness) => {
    const queue = lane(1);
    const flow = {
      flowVersion: 1,
      start: 'hold',
      steps: {
        hold: {
          kind: 'wait',
          for: { time: { afterMs: 3_600_000 } },
          timeoutMs: 7_200_000,
          next: { elapsed: 'give' },
        },
        give: { kind: 'deliver', target: { targetId: queue.targetId, version: 1 }, next: {} },
      },
      limits: LIMITS,
      events: { namespace: 'events', workflow: 'held', run: ['started'] },
    };
    await harness.control.request('target-add', { document: queue, tenant: 'events' });
    await harness.control.request('rule-create', { document: { ...harnessRule(1, [queue]), flow } });
    await harness.approve(1);
    const enabled = (await harness.control.request('enable-all')) as { approvalId: string };
    const challenge = (await harness.control.request('approve-challenge', {
      approvalId: enabled.approvalId,
    })) as string;
    await harness.control.request('approve', { approvalId: enabled.approvalId, answer: challenge });
    harness.mailbox.send('Starts a run');
    await harness.tick();
    await harness.tick();
    const run = () =>
      readDatabase(harness.stateDir, (database) => ({
        ...(database.prepare('SELECT id, state, end_code FROM workflow_runs').get() as object),
      })) as { id: string; state: string; end_code: string | null };
    assert.equal(run().state, 'waiting');
    theMoveHappens(harness.stateDir);
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer.prepare('UPDATE workflow_waits SET wake_at = 1 WHERE run_id = ?').run(run().id);
    } finally {
      writer.close();
    }
    await harness.tick();
    await harness.tick();
    assert.notEqual(run().state, 'cancelled', 'it waits');
    assert.equal(run().end_code, null);
    await adopted(harness);
    await harness.tick();
    await harness.tick();
    await harness.tick();
    assert.equal(run().end_code, null);
    assert.equal(deliveredCount(harness.stateDir), 1, 'the step it was waiting at went out');
  });
});

// Adoption's nesting check (finding 6): it stays `personal` whichever is asked about first, however long the chain.

const TWO_WORDS = {
  load: async () =>
    ({
      ...emptyConfig(2),
      inboxes: {
        'acme/gmail': { id: 'ibx_ACMEACMEACMEACME', provider: 'gmail' },
        'northwind/gmail': { id: 'ibx_NORTHNORTHNORTHN', provider: 'gmail' },
        'personal/gmail': { id: 'ibx_PERSONALPERSONAL', provider: 'gmail' },
      },
      tenants: { acme: { label: 'Acme', createdAt: 'x' }, northwind: { label: 'Northwind', createdAt: 'x' } },
      aiAccounts: { claude: { in: 'all' } },
    }) as never,
};

const adoptingOn = (database: DatabaseSync) => {
  // As an owner says it as it opens its database: a home folder no project here is at, so none is the home project.
  bindWallHome(database, async () => ({ real: '/example/no-home-here', unheld: [] }));
  return tenantAdoptApply(
    {
      database,
      immediate: (work) => work(),
      config: TWO_WORDS,
      connections: { list: () => [], check: async () => assert.fail(), addSeen: async () => assert.fail() },
      slot: { linearSlotKey: async () => null, withLinearSlotKey: async () => null },
    },
    { dryRun: false },
  );
};

const fromBefore = (database: DatabaseSync, id: string, folder: string): void => {
  mkdirSync(folder, { recursive: true });
  database
    .prepare(
      "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at, placed_by) VALUES (?, ?, NULL, 'personal', 1, 1, NULL)",
    )
    .run(id, id);
  database.prepare("INSERT INTO project_folders (folder, project_id, kind) VALUES (?, ?, 'folder')").run(folder, id);
};

test('the review’s three projects: an inner project does not stay behind in acme when its outer one drops', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = realpathSync(await shortTempDir('aev-adopt-nest-'));
  const database = new DatabaseSync(':memory:');
  applyMigrations(database);
  try {
    fromBefore(database, 'acme-a-inner', join(root, 'o', 'i')); // sorts first, and its word says acme
    fromBefore(database, 'acme-outer', join(root, 'o')); // its word says acme, and it holds the other two
    fromBefore(database, 'northwind-x', join(root, 'o', 'n')); // its word says northwind, inside acme-outer
    const { placed } = await adoptingOn(database);
    assert.deepEqual(
      placed.map(({ id, tenant, how }) => [id, tenant, how]),
      [
        ['acme-a-inner', 'personal', 'unplaced'],
        ['acme-outer', 'personal', 'unplaced'],
        ['northwind-x', 'personal', 'unplaced'],
      ],
    );
    // One workspace reaches the inner folder, as WS38 says, and it isn't acme by accident of the order.
    const reaching = async (accountId: string) =>
      wallProblems(
        {
          ruleId: 'r',
          version: 1,
          source: { channel: 'gmail', accountIds: [accountId], options: {} },
          targets: [],
          subscribers: [],
          judges: [],
          flow: {
            flowVersion: 1,
            start: 's',
            limits: {},
            steps: {
              s: {
                kind: 'start-session',
                in: { folder: join(root, 'o', 'i') },
                provider: 'claude',
                mode: 'plan',
                next: {},
              },
            },
          },
        } as never,
        wallContext(database, (await TWO_WORDS.load()) as never),
      );
    assert.deepEqual(await reaching('ibx_PERSONALPERSONAL'), []);
    assert.deepEqual(
      (await reaching('ibx_ACMEACMEACMEACME')).map(({ kind, why }) => [kind, why]),
      [['folder', 'loose']],
    );
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('the answer does not depend on which name sorts first, and what nests with nothing stays', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = realpathSync(await shortTempDir('aev-adopt-order-'));
  try {
    for (const [inner, outer, other] of [
      ['acme-a', 'acme-b', 'northwind-c'],
      ['acme-b', 'acme-a', 'northwind-c'],
      ['acme-c', 'acme-b', 'northwind-a'],
      ['acme-b', 'acme-c', 'northwind-a'],
    ] as const) {
      const database = new DatabaseSync(':memory:');
      applyMigrations(database);
      const here = join(root, `${inner}-${outer}-${other}`);
      fromBefore(database, inner, join(here, 'o', 'i'));
      fromBefore(database, outer, join(here, 'o'));
      fromBefore(database, other, join(here, 'o', 'n'));
      fromBefore(database, 'acme-apart', join(here, 'apart'));
      const { placed } = await adoptingOn(database);
      assert.deepEqual(
        Object.fromEntries(placed.map(({ id, tenant }) => [id, tenant])),
        { [inner]: 'personal', [outer]: 'personal', [other]: 'personal', 'acme-apart': 'acme' },
        `${inner} in ${outer} beside ${other}`,
      );
      database.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// What the person said, kept apart from when a row was last touched (finding 9).

const asTheOwnerHasIt = (database: DatabaseSync, root: string) =>
  new Projects({
    store: { database, immediate: <T>(work: () => T): T => work() } as never,
    git: {} as never,
    roots: async () => [root],
    deniedFolders: () => [],
    homeDirectory: () => '/nonexistent-home',
    now: () => 1_800_000_000_000,
  });

const placedBy = (database: DatabaseSync, id: string): unknown =>
  (database.prepare('SELECT placed_by FROM projects WHERE id = ?').get(id) as { placed_by: unknown }).placed_by;

test('a person who says personal, of a project already in personal, has placed it: adoption leaves it', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = realpathSync(await shortTempDir('aev-adopt-word-'));
  const database = new DatabaseSync(':memory:');
  applyMigrations(database);
  try {
    fromBefore(database, 'acme-notes', join(root, 'notes'));
    const moved = await asTheOwnerHasIt(database, root).move('acme-notes', 'personal');
    assert.equal(moved.tenant, 'personal');
    assert.equal(Object.hasOwn(moved, 'unplaced'), false, 'the answer says it is placed');
    assert.equal(placedBy(database, 'acme-notes'), 'person');
    assert.deepEqual((await adoptingOn(database)).placed, []);
    assert.equal(
      (database.prepare("SELECT tenant FROM projects WHERE id = 'acme-notes'").get() as { tenant: string }).tenant,
      'personal',
      'its word says acme, and the person said otherwise',
    );
    // Saying it again changes nothing, and touches nothing.
    const again = await asTheOwnerHasIt(database, root).move('acme-notes', 'personal');
    assert.equal(again.updatedAt, moved.updatedAt);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('editing a project is not placing it: adoption still places it, or lists it as Unplaced', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = realpathSync(await shortTempDir('aev-adopt-edit-'));
  const database = new DatabaseSync(':memory:');
  applyMigrations(database);
  try {
    fromBefore(database, 'acme-edited', join(root, 'edited'));
    fromBefore(database, 'nothing-says', join(root, 'quiet'));
    const projects = asTheOwnerHasIt(database, root);
    for (const id of ['acme-edited', 'nothing-says']) {
      const shown = projects.show(id);
      const edited = await projects.update({ ...shown, profile: 'Edited since the move.' });
      assert.equal(edited.updatedAt, 1_800_000_000_000, 'it was touched');
      assert.equal(edited.unplaced, true, 'and still nothing has placed it');
      assert.equal(placedBy(database, id), null);
    }
    const { placed } = await adoptingOn(database);
    assert.deepEqual(
      placed.map(({ id, tenant, how }) => [id, tenant, how]),
      [
        ['acme-edited', 'acme', 'word'],
        ['nothing-says', 'personal', 'unplaced'],
      ],
    );
    assert.equal(placedBy(database, 'acme-edited'), 'adoption');
    assert.equal(placedBy(database, 'nothing-says'), 'adoption', 'listed once, and not asked about again');
    assert.deepEqual((await adoptingOn(database)).placed, []);
    // What adoption said a person may change, and adoption then stays out of it.
    await projects.move('nothing-says', 'acme');
    assert.equal(placedBy(database, 'nothing-says'), 'person');
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

// A nest across workspaces that adoption can't settle: it moves nothing a person placed, so the outer project stays `personal`
// around an acme one (WS38). The wall stops both sides, and adoption lists it.

function activeWorkflowNaming(database: DatabaseSync, ruleId: string, accountId: string, folder: string): void {
  const base = harnessRule(1, []);
  const document = {
    ...base,
    ruleId,
    source: { ...(base.source as object), accountIds: [accountId] },
    flow: {
      flowVersion: 1,
      start: 'work',
      limits: LIMITS,
      steps: { work: { kind: 'start-session', in: { folder }, provider: 'claude', mode: 'plan', next: {} } },
    },
  };
  database
    .prepare(
      `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
       VALUES (?, ?, 1, ?, 'd', 'active', 'a', 'c', 1)`,
    )
    .run(`${ruleId}@1`, ruleId, canonicalJson(document as never));
  database
    .prepare(
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', ?, 1, 'c', 1)",
    )
    .run(ruleId);
}

test('an outer project whose word says northwind, around a project placed in acme: adoption lists it, and neither side passes', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = realpathSync(await shortTempDir('aev-adopt-two-'));
  const database = new DatabaseSync(':memory:');
  applyMigrations(database);
  try {
    const outer = join(root, 'o');
    const inner = join(outer, 'i');
    fromBefore(database, 'northwind-outer', outer);
    fromBefore(database, 'inner-site', inner);
    // `project update --workspace` won't make this nest: the folder rule refuses it while the outer project is there.
    await assert.rejects(asTheOwnerHasIt(database, root).move('inner-site', 'acme'), (error: unknown) => {
      assert.equal((error as { details?: { reason?: unknown } }).details?.reason, 'FOLDER_HOLDS_OTHER_WORKSPACE');
      return true;
    });
    // So the row is written as it would stand if a person had placed it: this is the wall's own last line, for a state no
    // command makes today.
    database.prepare("UPDATE projects SET tenant = 'acme', placed_by = 'person' WHERE id = 'inner-site'").run();
    activeWorkflowNaming(database, 'acme-flow', 'ibx_ACMEACMEACMEACME', inner);
    activeWorkflowNaming(database, 'personal-flow', 'ibx_PERSONALPERSONAL', inner);
    const { placed, crossing } = await adoptingOn(database);
    assert.deepEqual(
      placed.map(({ id, tenant, how }) => [id, tenant, how]),
      [['northwind-outer', 'personal', 'unplaced']],
      'the one adoption could not place is listed as Unplaced',
    );
    assert.deepEqual(
      crossing,
      [
        { ruleId: 'acme-flow', kind: 'folder', step: 'work' },
        { ruleId: 'personal-flow', kind: 'folder', step: 'work' },
      ],
      'and every workflow that names the folder is listed as stopped',
    );
    assert.doesNotMatch(JSON.stringify(crossing), /northwind|inner-site/u, 'naming neither project');
    assert.equal(
      (database.prepare("SELECT tenant FROM projects WHERE id = 'inner-site'").get() as { tenant: string }).tenant,
      'acme',
      'and what the person placed stays where they put it',
    );
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
