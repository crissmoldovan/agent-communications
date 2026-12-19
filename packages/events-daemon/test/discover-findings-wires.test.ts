import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, type DesktopOrigin, emptyConfig } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { run as cliRun, type EventsCliStreams } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { PERSON_SETUP_ORIGINS } from '../src/domain/judge-setup.ts';
import { assertB3ControlContractVectorV1 } from '../src/operations/b3-contract.ts';
import type { AnalyseTransport } from '../src/runtime/analyse-transport.ts';
import { DiscoverFindingsService } from '../src/runtime/discover-findings.ts';
import type { FindDocument, FindEngine } from '../src/runtime/find/types.ts';
import { wordsOnlyFindEngine } from '../src/runtime/find/words-only.ts';
import { startEventOwner } from '../src/runtime/owner.ts';
import type { SubscriptionRunner } from '../src/runtime/subscription-judge.ts';
import { WorkflowDiscoverService } from '../src/runtime/workflow-discover.ts';
import { WriterQuiescer } from '../src/runtime/writer-quiescer.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { DiscoverFindingStore, type KeptItem, type KeptUpsert } from '../src/store/discover-findings.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { emptyConfigDir } from './support/config-dir.ts';
import { dryRun, rule } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';
import { noRealHome } from './support/temp-home.ts';

assertLoopbackSeal();

/*
 * Kept findings, the seven wires (kept findings design 2026-11-23 §6–§9, §12; plan S1.3): the list, a finding opened,
 * its write-up written once and kept, Not useful and Undo, made into a workflow, and find's documents — each the person's
 * alone, refused inside an agent's shell and an MCP server's process, and an id kept under another workspace missing.
 * The model is a fake transport and every key fake; every name, address and message is made up.
 */

const hex = (text: string) => createHash('sha256').update(text).digest('hex');
const INBOX = 'ibx_KEPTWIRES000001';
const GROUP_KEY = hex(`${INBOX}|ana@supplier.example`);
const ANA = { key: hex('email:ana@supplier.example'), name: 'Ana Example', bot: false };
const APPROVAL_EXIT = new CommsError('APPROVAL_REQUIRED', 'x').exitCode;
const MINUTE = 60_000;

const configValue = {
  inboxes: {
    'acme/gmail': { id: INBOX, provider: 'gmail' },
    'northwind/gmail': { id: 'ibx_KEPTWIRESNORTH01', provider: 'gmail' },
  },
  accounts: {},
  tenants: {
    acme: { label: 'Acme', createdAt: 'x', jobs: { analyse: 'openrouter' } },
    northwind: { label: 'Northwind', createdAt: 'x' },
  },
  aiAccounts: { openrouter: { in: ['acme'] } },
} as never;

function keptItem(minute: number, text: string): KeptItem {
  const at = new Date(Date.parse('2026-11-02T09:00:00.000Z') + minute * MINUTE).toISOString();
  const yours = new Date(Date.parse(at) + 5 * MINUTE).toISOString();
  return {
    key: hex(`item/1|mail|${INBOX}|${GROUP_KEY}|${yours}`),
    source: 'mail',
    account: INBOX,
    place: 'Ana Example',
    placeKey: GROUP_KEY,
    ref: { sourceId: `18c0ffee${String(minute).padStart(8, '0')}`, userId: null, files: [`invoice-${minute}.pdf`] },
    answered: { author: ANA, at, text },
    yours: { at: yours, text: 'Filed under Invoices, thanks.' },
  };
}

const MESSAGE = 'Invoice 2026-311 for the October delivery is attached.';

function upsertOf(overrides: Partial<KeptUpsert> = {}): KeptUpsert {
  return {
    workspace: 'acme',
    group: { kind: 'mail-correspondent', key: GROUP_KEY, name: 'Ana Example' },
    fingerprint: hex('supplier-invoices'),
    finding: {
      title: 'Ana sends a supplier invoice',
      you: 'You file it under Invoices and thank her.',
      words: 'When Ana sends a supplier invoice, file it under Invoices and thank her.',
      steps: ['judge', 'notify'],
      from: [ANA],
    },
    provider: 'openrouter',
    items: [keptItem(0, MESSAGE), keptItem(60, 'Invoice 2026-319 attached.'), keptItem(120, 'Invoice 2026-327.')],
    facts: [],
    match: { again: null, fingerprintCandidates: [] },
    ...overrides,
  };
}

const WRITEUP_ANSWER = {
  parts: {
    starts: [{ text: 'Ana mails an invoice', kind: 'messages', ids: [], except: true }],
    who: [{ text: 'Ana Example', kind: null, ids: [], except: false }],
    often: [],
    did: [{ text: 'Filed it under Invoices', kind: 'messages', ids: [], except: true }],
    different: [],
    needs: [],
    open: [],
  },
  examples: [{ id: 'i1', acted: true }],
};

interface Rig {
  readonly database: EventDatabase;
  readonly store: DiscoverFindingStore;
  readonly service: DiscoverFindingsService;
  readonly clock: { now: number };
  readonly asked: string[];
  readonly documents: (readonly FindDocument[])[];
  answer: Awaited<ReturnType<AnalyseTransport['call']>>;
}

async function withRig(work: (rig: Rig) => Promise<void>): Promise<void> {
  const stateDir = await shortTempDir('aev-kept-wires-');
  const database = await openEventDatabase({ stateDir });
  try {
    await selectEventSecretStore(database.database, 'file');
    const secrets = await openEventSecretStore({
      database: database.database,
      paths: database.paths,
      configDir: '/synthetic/config',
      stores: { file: new MemorySecretStore('file'), keychain: new MemorySecretStore('keychain') },
    });
    const clock = { now: Date.parse('2026-11-23T10:00:00.000Z') };
    const store = new DiscoverFindingStore(database, {
      now: () => clock.now,
      cipher: new EventRecordCipher(database.database, secrets, new WriterQuiescer()),
    });
    const documents: (readonly FindDocument[])[] = [];
    const words = wordsOnlyFindEngine();
    const find: FindEngine = {
      find: async (text, given) => {
        documents.push(given);
        return words.find(text, given);
      },
    };
    const config = { load: async () => configValue };
    const rig: Rig = {
      database,
      store,
      clock,
      asked: [],
      documents,
      answer: { kind: 'answer', text: JSON.stringify(WRITEUP_ANSWER) },
      service: undefined as never,
    };
    const discover = new WorkflowDiscoverService({
      config,
      keyFor: async () => 'fake-openrouter-key',
      root: '/nowhere',
      workflows: () => [],
      transport: {
        call: async (_route, wire) => {
          const body = JSON.parse(wire.body.toString()) as { messages: { content: string }[] };
          rig.asked.push(body.messages[1]?.content ?? '');
          return rig.answer;
        },
      },
      subscriptions: { run: async () => assert.fail('no program is run') } as Pick<SubscriptionRunner, 'run'>,
    });
    Object.assign(rig, {
      service: new DiscoverFindingsService({ store, config, discover, database: database.database, find }),
    });
    await work(rig);
  } finally {
    database.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

/** A stored version of a workflow on the acme inbox, as `rule create` keeps one. */
function storeWorkflow(database: EventDatabase, ruleId: string, version = 1): void {
  const document = canonicalFullRuleDocument({
    ...rule(version, [dryRun]),
    ruleId,
    source: {
      channel: 'gmail',
      accountIds: [INBOX],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
  });
  database.database
    .prepare('INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES (?, ?, ?, ?, ?)')
    .run(`${ruleId}@${version}`, ruleId, version, JSON.stringify(document), hex(`${ruleId}@${version}`));
}

/** Each result as the B3 contract carries it: what the app reads is what the contract checks. */
function contract(operation: string, args: Record<string, unknown>, result: unknown): void {
  assertB3ControlContractVectorV1({ name: `${operation}-result`, request: { operation, args }, result });
}

test('list leaves out removed, keeps made rows with made set, and deletes made ones whose workflow is removed', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async ({ database, store, service, clock }) => {
    storeWorkflow(database, 'supplier-invoices');
    const kept = (await store.upsert(upsertOf())).id;
    clock.now += MINUTE;
    const removed = (await store.upsert(upsertOf({ group: { ...upsertOf().group, key: hex('removed') } }))).id;
    clock.now += MINUTE;
    const made = (await store.upsert(upsertOf({ group: { ...upsertOf().group, key: hex('made') } }))).id;
    store.remove('acme', removed);
    assert.deepEqual(service.made({ workspace: 'acme', id: made, ruleId: 'supplier-invoices' }), {
      kind: 'done',
      id: made,
      changed: true,
    });
    const listed = await service.list({ workspace: 'acme' });
    contract('workflow-findings-list', { workspace: 'acme' }, listed);
    assert.deepEqual(
      listed.findings.map((row) => [row.id, row.made]),
      [
        [made, 'supplier-invoices'],
        [kept, null],
      ],
    );
    assert.deepEqual(
      (await service.list({ workspace: 'northwind' })).findings,
      [],
      'another workspace’s list is its own',
    );
    // The workflow removed: the next list deletes the made one, record and all.
    database.database
      .prepare("INSERT INTO workflow_removals (rule_id, removed_at) VALUES ('supplier-invoices', 1)")
      .run();
    assert.deepEqual(
      (await service.list({ workspace: 'acme' })).findings.map((row) => row.id),
      [kept],
    );
    assert.equal(database.database.prepare('SELECT 1 FROM discover_findings WHERE id = ?').get(made), undefined);
  });
});

test('show clears the mark', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async ({ store, service }) => {
    const { id } = await store.upsert(upsertOf());
    assert.equal((await service.list({ workspace: 'acme' })).findings[0]?.mark, 'new');
    const shown = await service.show({ workspace: 'acme', id });
    contract('workflow-finding-show', { workspace: 'acme', id }, shown);
    assert.equal(shown.kind, 'finding');
    assert.equal((await service.list({ workspace: 'acme' })).findings[0]?.mark, null);
    assert.deepEqual(await service.show({ workspace: 'acme', id: 'fnd_0000000000000000' }), { kind: 'missing' });
  });
});

test('writeup builds from the kept basis, keeps the answer, and a second call does not ask again', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async ({ store, service, asked }) => {
    const { id } = await store.upsert(upsertOf());
    const first = await service.writeup({ workspace: 'acme', id });
    contract('workflow-finding-writeup', { workspace: 'acme', id }, first);
    assert.equal(first.kind, 'writeup');
    assert.equal(asked.length, 1);
    // Asked over the kept messages, newest first, with fresh ids; no ref, key or account in it.
    const user = asked[0] ?? '';
    assert.ok(user.includes(MESSAGE));
    assert.ok(user.includes('"title":"Ana sends a supplier invoice"'));
    for (const secret of ['18c0ffee', 'invoice-0.pdf', INBOX, GROUP_KEY, ANA.key])
      assert.equal(user.includes(secret), false, secret);
    if (first.kind !== 'writeup') return;
    assert.equal(first.provider, 'openrouter', 'the AI that found it');
    assert.match(first.writeup.parts.starts[0]?.text ?? '', /field="writeup-line">\nAna mails an invoice\n/u);
    assert.deepEqual(first.writeup.parts.starts[0]?.count, { n: 3, of: 3, kind: 'messages' });
    const again = await service.writeup({ workspace: 'acme', id });
    assert.equal(asked.length, 1, 'not asked again');
    assert.deepEqual(
      again.kind === 'writeup' ? again.writeup.parts.did.map((line) => line.count) : null,
      first.writeup.parts.did.map((line) => line.count),
    );
    const shown = await service.show({ workspace: 'acme', id });
    assert.ok(shown.kind === 'finding' && shown.finding.writeup !== null);
  });
});

test('a failed writeup keeps nothing', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    const { id } = await rig.store.upsert(upsertOf());
    rig.answer = { kind: 'refused', code: 'NETWORK_DEADLINE_EXCEEDED' };
    const failed = await rig.service.writeup({ workspace: 'acme', id });
    contract('workflow-finding-writeup', { workspace: 'acme', id }, failed);
    assert.deepEqual(failed, { kind: 'failed', code: 'TIMEOUT' });
    rig.answer = { kind: 'answer', text: '{"parts":{}}' };
    assert.deepEqual(await rig.service.writeup({ workspace: 'acme', id }), { kind: 'failed', code: 'ANSWER_REFUSED' });
    const shown = await rig.service.show({ workspace: 'acme', id });
    assert.ok(shown.kind === 'finding' && shown.finding.writeup === null);
    // Try again asks again, and then keeps it.
    rig.answer = { kind: 'answer', text: JSON.stringify(WRITEUP_ANSWER) };
    assert.equal((await rig.service.writeup({ workspace: 'acme', id })).kind, 'writeup');
    assert.equal(rig.asked.length, 3);
  });
});

test('remove/restore/made answer changed false when nothing changed', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async ({ database, store, service }) => {
    storeWorkflow(database, 'supplier-invoices');
    const { id } = await store.upsert(upsertOf());
    const at = { workspace: 'acme', id };
    const done = (changed: boolean) => ({ kind: 'done', id, changed });
    assert.deepEqual(service.restore(at), done(false), 'not removed');
    const removed = service.remove(at);
    contract('workflow-finding-remove', at, removed);
    assert.deepEqual(removed, done(true));
    assert.deepEqual(service.remove(at), done(false));
    const restored = service.restore(at);
    contract('workflow-finding-restore', at, restored);
    assert.deepEqual(restored, done(true));
    const made = service.made({ ...at, ruleId: 'supplier-invoices' });
    contract('workflow-finding-made', { ...at, ruleId: 'supplier-invoices' }, made);
    assert.deepEqual(made, done(true));
    assert.deepEqual(service.made({ ...at, ruleId: 'supplier-invoices' }), done(false));
    // A workflow there is not: refused, and nothing changes.
    const fresh = (await store.upsert(upsertOf({ group: { ...upsertOf().group, key: hex('fresh') } }))).id;
    assert.throws(
      () => service.made({ workspace: 'acme', id: fresh, ruleId: 'never-saved' }),
      (error: unknown) => error instanceof CommsError && error.code === 'NOT_FOUND',
    );
    assert.equal((await service.list({ workspace: 'acme' })).findings.find((row) => row.id === fresh)?.made, null);
    // Removed, then gone for good: missing.
    service.remove({ workspace: 'acme', id: fresh });
    assert.deepEqual(service.made({ workspace: 'acme', id: fresh, ruleId: 'supplier-invoices' }), { kind: 'missing' });
  });
});

test('an id from another workspace is missing', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async ({ database, store, service, asked }) => {
    storeWorkflow(database, 'supplier-invoices');
    const { id } = await store.upsert(upsertOf());
    const elsewhere = { workspace: 'northwind', id };
    assert.deepEqual(await service.show(elsewhere), { kind: 'missing' });
    const writeup = await service.writeup(elsewhere);
    contract('workflow-finding-writeup', elsewhere, writeup);
    assert.deepEqual(writeup, { kind: 'missing' });
    assert.deepEqual(service.remove(elsewhere), { kind: 'missing' });
    assert.deepEqual(service.restore(elsewhere), { kind: 'missing' });
    assert.deepEqual(service.made({ ...elsewhere, ruleId: 'supplier-invoices' }), { kind: 'missing' });
    assert.equal(asked.length, 0, 'no model was asked');
    const [row] = (await service.list({ workspace: 'acme' })).findings;
    assert.deepEqual([row?.id, row?.mark, row?.made], [id, 'new', null], 'nothing changed');
  });
});

test("find documents: a workflow's name + latest rule text (1,000 chars), a finding's title, you, words and write-up lines, never messages", {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async ({ database, store, service, documents }) => {
    storeWorkflow(database, 'supplier_invoices-mail', 1);
    storeWorkflow(database, 'supplier_invoices-mail', 2);
    storeWorkflow(database, 'old-flow');
    database.database.prepare("INSERT INTO workflow_removals (rule_id, removed_at) VALUES ('old-flow', 1)").run();
    const { id } = await store.upsert(upsertOf());
    const made = (await store.upsert(upsertOf({ group: { ...upsertOf().group, key: hex('made') } }))).id;
    service.made({ workspace: 'acme', id: made, ruleId: 'supplier_invoices-mail' });
    const found = await service.find({ workspace: 'acme', words: 'supplier inv' });
    contract('workflow-find', { workspace: 'acme', words: 'supplier inv' }, found);
    assert.deepEqual(found, {
      kind: 'found',
      mode: 'words',
      note: 'no-model',
      workflows: [{ id: 'supplier_invoices-mail', near: null }],
      findings: [{ id, near: null }],
    });
    const [given] = documents;
    assert.ok(given !== undefined);
    assert.deepEqual(
      given.map((document) => [document.kind, document.id]),
      [
        ['workflow', 'supplier_invoices-mail'],
        ['finding', id],
      ],
      'the removed workflow and the made finding are not among them',
    );
    const [workflow, finding] = given;
    assert.equal(workflow?.version, 'supplier_invoices-mail@2', 'the latest version');
    const [name, ...rest] = (workflow?.text ?? '').split('\n');
    assert.equal(name, 'supplier invoices mail', 'dashes and underscores read as spaces');
    assert.ok([...rest.join('\n')].length <= 1000);
    assert.ok(rest.join('\n').length > 0, 'its rule text');
    assert.equal(
      finding?.text,
      [
        'Ana sends a supplier invoice',
        'You file it under Invoices and thank her.',
        'When Ana sends a supplier invoice, file it under Invoices and thank her.',
      ].join('\n'),
    );
    // Written up: its lines join, and its version moves; never a message, a name it came from or a ref.
    await service.writeup({ workspace: 'acme', id });
    await service.find({ workspace: 'acme', words: 'invoice' });
    const after = documents[1]?.find((document) => document.id === id);
    assert.ok(after?.text.includes('Ana mails an invoice'));
    assert.notEqual(after?.version, finding?.version);
    for (const secret of [MESSAGE, 'Filed under Invoices, thanks.', '18c0ffee', 'invoice-0.pdf'])
      assert.equal(after?.text.includes(secret), false, secret);
  });
});

test('find words are limited to 500 characters', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async ({ service }) => {
    const usage = (error: unknown) => error instanceof CommsError && error.code === 'USAGE';
    await assert.rejects(service.find({ workspace: 'acme', words: 'x'.repeat(501) }), usage);
    await assert.rejects(service.find({ workspace: 'acme', words: 'x', limit: 5 }), usage);
    await assert.rejects(service.find({ workspace: 'Acme Corp', words: 'x' }), usage);
    assert.equal((await service.find({ workspace: 'acme', words: 'é'.repeat(500) })).kind, 'found');
    await assert.rejects(service.find({ workspace: 'globex', words: 'x' }), { code: 'NOT_FOUND' });
  });
});

// ── The person's alone ─────────────────────────────────────────────────────────────────────────────────────────────

async function cli(
  stateDir: string,
  args: readonly string[],
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly stdin?: string;
    readonly desktopOrigin?: () => Promise<DesktopOrigin>;
  } = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  stdin.end(options.stdin ?? '');
  const stdout = Object.assign(new PassThrough(), { isTTY: false });
  const stderr = Object.assign(new PassThrough(), { isTTY: false });
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  stderr.on('data', (chunk) => {
    err += String(chunk);
  });
  const streams: EventsCliStreams = { stdin, stdout, stderr };
  const code = await cliRun(['--state-dir', stateDir, ...args], {
    env: options.env ?? {},
    streams,
    ...(options.desktopOrigin === undefined ? {} : { desktopOrigin: options.desktopOrigin }),
  });
  return { code, stdout: out, stderr: err };
}

const ATTESTED = async (): Promise<DesktopOrigin> => ({ ok: true, build: 'release', identifier: 'x' });
const ID = 'fnd_0123456789abcdef';
const COMMANDS: readonly (readonly string[])[] = [
  ['workflow', 'findings', 'list', '--workspace', 'acme'],
  ['workflow', 'finding', 'show', ID, '--workspace', 'acme'],
  ['workflow', 'finding', 'writeup', ID, '--workspace', 'acme'],
  ['workflow', 'finding', 'remove', ID, '--workspace', 'acme'],
  ['workflow', 'finding', 'restore', ID, '--workspace', 'acme'],
  ['workflow', 'finding', 'made', ID, '--rule', 'supplier-invoices', '--workspace', 'acme'],
  ['workflow', 'find', '-'],
];
const WIRES: readonly [string, Record<string, unknown>][] = [
  ['workflow-findings-list', { workspace: 'acme' }],
  ['workflow-finding-show', { workspace: 'acme', id: ID }],
  ['workflow-finding-writeup', { workspace: 'acme', id: ID }],
  ['workflow-finding-remove', { workspace: 'acme', id: ID }],
  ['workflow-finding-restore', { workspace: 'acme', id: ID }],
  ['workflow-finding-made', { workspace: 'acme', id: ID, ruleId: 'supplier-invoices' }],
  ['workflow-find', { workspace: 'acme', words: 'invoice' }],
];

test("each wire refuses inside an agent's shell and an MCP server's process (person-only)", {
  skip: WINDOWS_SKIP,
}, async (t) => {
  const stateDir = await shortTempDir('aev-kept-person-');
  const stdin = JSON.stringify({ workspace: 'acme', words: 'invoice' });
  const configDir = await emptyConfigDir(stateDir);
  await writeFile(
    join(configDir, 'config.json'),
    `${JSON.stringify({ ...emptyConfig(), tenants: { acme: { label: 'Acme', createdAt: '2026-11-23T00:00:00.000Z' } } })}\n`,
  );
  let owner: Awaited<ReturnType<typeof startEventOwner>> | undefined;
  try {
    for (const args of COMMANDS) {
      const what = args.slice(1, 3).join(' ');
      const mcp = await cli(stateDir, args, {
        stdin,
        env: { AGENTCOMMS_MCP_SERVER: 'events' },
        desktopOrigin: ATTESTED,
      });
      assert.equal(mcp.code, APPROVAL_EXIT, `${what} in the MCP server: ${mcp.stderr}`);
      for (const marker of ['CLAUDECODE', 'CODEX_SANDBOX', 'CURSOR_AGENT']) {
        const agent = await cli(stateDir, args, { stdin, env: { [marker]: '1' }, desktopOrigin: ATTESTED });
        assert.equal(agent.code, APPROVAL_EXIT, `${what} under ${marker}: ${agent.stderr}`);
        assert.match(agent.stderr, /not an agent/u);
        assert.match(agent.stderr, /Workflows, Found by Discover/u);
      }
      const stranger = await cli(stateDir, args, {
        stdin,
        desktopOrigin: async () => ({ ok: false, reason: 'not-agent-comms' }),
      });
      assert.equal(stranger.code, APPROVAL_EXIT, `${what} from a process the app did not start: ${stranger.stderr}`);
    }
    // A request that is not one is 64, before any owner.
    for (const args of [
      ['workflow', 'finding', 'show', 'finding-1', '--workspace', 'acme'],
      ['workflow', 'finding', 'made', ID, '--workspace', 'acme'],
      ['workflow', 'findings', 'list'],
    ]) {
      const bad = await cli(stateDir, args, { desktopOrigin: ATTESTED });
      assert.equal(bad.code, 64, `${args.join(' ')}: ${bad.stderr}`);
    }
    const long = await cli(stateDir, ['workflow', 'find', '-'], {
      stdin: JSON.stringify({ workspace: 'acme', words: 'x'.repeat(501) }),
      desktopOrigin: ATTESTED,
    });
    assert.equal(long.code, 64, long.stderr);

    try {
      owner = await startEventOwner({ ...noRealHome(stateDir), stateDir, configDir, tickMs: 60_000 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        t.skip('EPERM: the sandbox blocks the owner Unix listener');
        return;
      }
      throw error;
    }
    const refusedAs = (reason: string | undefined) => (error: unknown) =>
      error instanceof CommsError &&
      error.code === 'APPROVAL_REQUIRED' &&
      (error.details as { reason?: unknown } | undefined)?.reason === reason;
    const anyone = new EventControlClient({ stateDir });
    const person = new EventControlClient({ stateDir, clientName: PERSON_SETUP_ORIGINS.terminal });
    for (const [wire, args] of WIRES) {
      await assert.rejects(anyone.request(wire, args), refusedAs('PERSON_SETUP_ONLY'), `${wire} from no origin`);
      await assert.rejects(
        person.request(wire, { ...args, caller: 'window-1' }),
        refusedAs(undefined),
        `${wire} from a window`,
      );
    }
    // From the person: the list and find answer, through the CLI as the app runs it.
    const listed = await cli(stateDir, ['--json', 'workflow', 'findings', 'list', '--workspace', 'acme'], {
      desktopOrigin: ATTESTED,
    });
    assert.equal(listed.code, 0, listed.stderr);
    assert.deepEqual(JSON.parse(listed.stdout), { kind: 'findings', findings: [] });
    const found = await cli(stateDir, ['--json', 'workflow', 'find', '-'], { stdin, desktopOrigin: ATTESTED });
    assert.equal(found.code, 0, found.stderr);
    assert.deepEqual(JSON.parse(found.stdout), {
      kind: 'found',
      mode: 'words',
      note: 'no-model',
      workflows: [],
      findings: [],
    });
    const shown = await cli(stateDir, ['--json', 'workflow', 'finding', 'show', ID, '--workspace', 'acme'], {
      desktopOrigin: ATTESTED,
    });
    assert.equal(shown.code, 0, shown.stderr);
    assert.deepEqual(JSON.parse(shown.stdout), { kind: 'missing' });
  } finally {
    await owner?.stop();
    await rm(stateDir, { recursive: true, force: true });
  }
});
