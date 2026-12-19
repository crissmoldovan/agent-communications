import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { CommsError } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import {
  parseWorkflowDiscoverRequest,
  WORKFLOW_DISCOVER_ANSWER_SCHEMA,
  WORKFLOW_DISCOVER_BRIEF,
  type WorkflowDiscoverItem,
  type WorkflowDiscoverRequest,
  workflowDiscoverFingerprint,
} from '../src/domain/workflow-discover.ts';
import type { WorkflowWriteup } from '../src/domain/workflow-discover-writeup.ts';
import type { AnalyseTransport } from '../src/runtime/analyse-transport.ts';
import type { SubscriptionRunner } from '../src/runtime/subscription-judge.ts';
import { WorkflowDiscoverService } from '../src/runtime/workflow-discover.ts';
import { WriterQuiescer } from '../src/runtime/writer-quiescer.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { DiscoverFindingStore, type KeptUpsert } from '../src/store/discover-findings.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';

assertLoopbackSeal();

/*
 * A Discover run keeps what it finds (kept findings design 2026-11-23 §5; plan S1.2): each item's ref kept and never sent
 * to the model; the group's kept findings shown to it as k1…, inside the envelope; a finding the model says is one of them
 * (`again`) joining it, one it was not shown matched by fingerprint, anything else a new row; covered and timed ones
 * not kept; and with no key nothing kept, said once. The model is a fake transport, every key fake, every name made up.
 */

const hex = (text: string) => createHash('sha256').update(text).digest('hex');
const SLACK = 'acc_KEPTDISCOVER0001';
const SUPPORT = hex(`${SLACK}|C0SUPPORT1`);
const MIRA = hex('slack:T0ACME0001/U0MIRA0001');
const DANA = hex('slack:T0ACME0001/U0DANA0001');
const MINUTE = 60_000;

const item = (id: string, day: number, text: string, author = 'p1'): WorkflowDiscoverItem => ({
  id,
  source: 'slack',
  account: SLACK,
  place: '#support',
  placeKey: SUPPORT,
  ref: { sourceId: `1763000000.0000${String(day).padStart(2, '0')}`, userId: 'U0MIRA0001', files: [`shot-${day}.png`] },
  answered: { author, at: `2026-11-${String(day).padStart(2, '0')}T09:12:00.000Z`, text },
  yours: { at: `2026-11-${String(day).padStart(2, '0')}T09:20:00.000Z`, text: `Logged as WEB-2${day}.` },
});

function request(days: readonly number[] = [3, 10, 17], overrides: Partial<WorkflowDiscoverRequest> = {}) {
  return {
    workspace: 'acme',
    group: { kind: 'slack-conversation', key: SUPPORT, name: '#support' },
    authors: [
      { id: 'p1', key: MIRA, name: 'Mira Okafor', bot: false },
      { id: 'p2', key: DANA, name: 'Dana Reyes', bot: false },
    ],
    items: days.map((day, index) => item(`i${index + 1}`, day, `Bug ${day}: the export button does nothing.`)),
    facts: [],
    ...overrides,
  } satisfies WorkflowDiscoverRequest;
}

interface AnswerFinding {
  readonly title: string;
  readonly items: readonly string[];
  readonly again?: string | null;
  readonly steps?: readonly string[];
  readonly timed?: boolean;
  readonly covers?: string | null;
  readonly from?: readonly string[];
}

const finding = (each: AnswerFinding) => ({
  title: each.title,
  you: 'You make a Linear issue in WEB, then tell her its number.',
  items: each.items,
  from: each.from ?? ['p1'],
  steps: each.steps ?? ['judge', 'linear-issue', 'notify'],
  words: 'When Mira reports a bug in #support, make a Linear issue in WEB and tell me its number.',
  timed: each.timed ?? false,
  covers: each.covers ?? null,
  again: each.again ?? null,
});

const configValue = {
  inboxes: {},
  accounts: { 'acme/slack': { id: SLACK, platform: 'slack' } },
  tenants: { acme: { label: 'Acme', createdAt: 'x', jobs: { analyse: 'openrouter' } } },
  aiAccounts: { openrouter: { in: ['acme'] } },
} as never;

const noRunner: Pick<SubscriptionRunner, 'run'> = { run: async () => assert.fail('no program is run') };

interface Rig {
  readonly database: EventDatabase;
  readonly clock: { now: number };
  readonly findings: DiscoverFindingStore;
  readonly asked: string[];
  answer: unknown;
  readonly service: (findings?: DiscoverFindingStore | null) => WorkflowDiscoverService;
}

async function withRig(work: (rig: Rig) => Promise<void>): Promise<void> {
  const stateDir = await shortTempDir('aev-discover-kept-');
  const database = await openEventDatabase({ stateDir });
  try {
    await selectEventSecretStore(database.database, 'file');
    const secrets = await openEventSecretStore({
      database: database.database,
      paths: database.paths,
      configDir: '/synthetic/config',
      stores: { file: new MemorySecretStore('file'), keychain: new MemorySecretStore('keychain') },
    });
    const cipher = new EventRecordCipher(database.database, secrets, new WriterQuiescer());
    const clock = { now: Date.parse('2026-11-23T10:00:00.000Z') };
    const findings = new DiscoverFindingStore(database, { now: () => clock.now, cipher });
    const rig: Rig = {
      database,
      clock,
      findings,
      asked: [],
      answer: { findings: [] },
      service: (store = findings) =>
        new WorkflowDiscoverService({
          config: { load: async () => configValue },
          keyFor: async () => 'fake-openrouter-key',
          root: '/nowhere',
          workflows: () => [{ id: 'bug-reports', name: 'bug-reports', account: SLACK, steps: ['judge'] }],
          transport: {
            call: async (_route, wire) => {
              const body = JSON.parse(wire.body.toString()) as { messages: { content: string }[] };
              rig.asked.push(body.messages[1]?.content ?? '');
              clock.now += MINUTE;
              return { kind: 'answer', text: JSON.stringify(rig.answer) };
            },
          } satisfies Pick<AnalyseTransport, 'call'>,
          subscriptions: noRunner,
          ...(store === null ? {} : { findings: store }),
        }),
    };
    await work(rig);
  } finally {
    database.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

type Result = {
  kind: string;
  notKept: string | null;
  findings: { kept: { id: string; again: boolean } | null; covers: string | null; timed: boolean }[];
};

const discover = async (rig: Rig, args: WorkflowDiscoverRequest = request()) =>
  (await rig.service().discover({ ...args })) as unknown as Result;

/** A kept finding of the group, seeded through the store as a run keeps one. */
async function seed(rig: Rig, title: string, fingerprint: string = hex(title)): Promise<string> {
  rig.clock.now += MINUTE;
  const upsert: KeptUpsert = {
    workspace: 'acme',
    group: { kind: 'slack-conversation', key: SUPPORT, name: '#support' },
    fingerprint,
    finding: { title, you: `You handle ${title}.`, words: `When ${title}, handle it.`, steps: ['notify'], from: [] },
    provider: 'openrouter',
    items: [],
    facts: [],
    match: { again: null, fingerprintCandidates: [] },
  };
  return (await rig.findings.upsert(upsert)).id;
}

/** The fingerprint the run will make for a finding of `request()` from Mira with the default steps. */
const fingerprintOf = (steps: readonly string[] = ['judge', 'linear-issue', 'notify']) =>
  workflowDiscoverFingerprint(
    'acme',
    { ...finding({ title: 'x', items: ['i1'], steps }), steps } as never,
    request() as WorkflowDiscoverRequest,
  );

test("an item's ref is parsed (sourceId ≤ 200, userId or null, ≤ 10 files ≤ 200) and never in the model's input", {
  skip: WINDOWS_SKIP,
}, async () => {
  const parsed = parseWorkflowDiscoverRequest(request());
  assert.deepEqual(parsed.items[0]?.ref, {
    sourceId: '1763000000.000003',
    userId: 'U0MIRA0001',
    files: ['shot-3.png'],
  });
  const refused = (ref: unknown, what: string) =>
    assert.throws(
      () =>
        parseWorkflowDiscoverRequest({
          ...request(),
          items: [{ ...item('i1', 3, 'x'), ref }, item('i2', 4, 'y'), item('i3', 5, 'z')],
        }),
      (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
      what,
    );
  refused({ sourceId: 'x'.repeat(201), userId: null, files: [] }, 'a source id over 200');
  refused({ sourceId: '', userId: null, files: [] }, 'an empty source id');
  refused({ sourceId: 'm-1', userId: null, files: Array.from({ length: 11 }, (_, n) => `f${n}.pdf`) }, 'an 11th file');
  refused({ sourceId: 'm-1', userId: null, files: ['x'.repeat(201)] }, 'a file name over 200');
  refused({ sourceId: 'm-1', userId: 7, files: [] }, 'a user id that is not text');
  refused({ sourceId: 'm-1', userId: null, files: [], channel: 'C0SUPPORT1' }, 'another field');
  const { ref: _ref, ...noRef } = item('i1', 3, 'x');
  assert.throws(
    () => parseWorkflowDiscoverRequest({ ...request(), items: [noRef, item('i2', 4, 'y'), item('i3', 5, 'z')] }),
    (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
    'no ref',
  );
  // Fine at the bounds, and a mail message has no Slack author.
  const most = parseWorkflowDiscoverRequest({
    ...request(),
    items: [
      {
        ...item('i1', 3, 'x'),
        ref: { sourceId: 'm'.repeat(200), userId: null, files: Array.from({ length: 10 }, () => 'f'.repeat(200)) },
      },
      item('i2', 4, 'y'),
      item('i3', 5, 'z'),
    ],
  });
  assert.equal(most.items[0]?.ref?.files.length, 10);

  await withRig(async (rig) => {
    rig.answer = { findings: [finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'] })] };
    await discover(rig);
    const [user] = rig.asked;
    assert.ok(user !== undefined);
    for (const secret of ['1763000000', 'U0MIRA0001', 'shot-3.png', '"ref"', 'sourceId'])
      assert.equal(user.includes(secret), false, secret);
  });
});

test('kept ones of the group are shown as k1… inside the envelope, at most 20, most recently found first', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (rig) => {
    for (let n = 1; n <= 22; n += 1) await seed(rig, `Kept task ${n}`);
    // Another group's and a removed one are never shown.
    const removed = await seed(rig, 'Removed task');
    rig.findings.remove('acme', removed);
    await rig.findings.upsert({
      workspace: 'acme',
      group: { kind: 'slack-conversation', key: hex('elsewhere'), name: '#elsewhere' },
      fingerprint: hex('elsewhere'),
      finding: { title: 'Elsewhere task', you: 'x', words: 'y', steps: ['notify'], from: [] },
      provider: 'openrouter',
      items: [],
      facts: [],
      match: { again: null, fingerprintCandidates: [] },
    });
    await discover(rig);
    const user = rig.asked[0] ?? '';
    const inside = user.slice(user.indexOf('<untrusted-content'));
    const kept = inside
      .split('\n')
      .filter((line) => line.startsWith('{"kept":'))
      .map((line) => JSON.parse(line).kept as { id: string; title: string; you: string });
    assert.equal(kept.length, 20);
    assert.deepEqual(
      kept.slice(0, 3).map((each) => [each.id, each.title]),
      [
        ['k1', 'Kept task 22'],
        ['k2', 'Kept task 21'],
        ['k3', 'Kept task 20'],
      ],
    );
    assert.deepEqual(Object.keys(kept[0] ?? {}), ['id', 'title', 'you']);
    assert.equal(user.split('<untrusted-content').length - 1, 1, 'one envelope');
    for (const absent of ['Kept task 2"', 'Kept task 1"', 'Removed task', 'Elsewhere task', 'fnd_'])
      assert.equal(user.includes(absent), false, absent);
    assert.match(WORKFLOW_DISCOVER_BRIEF, /again/u);
    const properties = (
      WORKFLOW_DISCOVER_ANSWER_SCHEMA as { properties: { findings: { items: { required: string[] } } } }
    ).properties.findings.items.required;
    assert.ok(properties.includes('again'));
  });
});

test('again names a kept one → merged, mark again; an unopened New stays New', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    const opened = await seed(rig, 'Mira reports a bug');
    await rig.findings.show('acme', opened);
    rig.answer = { findings: [finding({ title: 'Mira files a bug', items: ['i1', 'i2', 'i3'], again: 'k1' })] };
    const result = await discover(rig);
    assert.deepEqual(result.findings[0]?.kept, { id: opened, again: true });
    const rows = await rig.findings.list('acme');
    assert.deepEqual(
      rows.map((row) => [row.id, row.mark, row.count]),
      [[opened, 'again', 3]],
    );
    // A second one never opened: found again, it stays New.
    const fresh = await seed(rig, 'Dana moves standup');
    rig.answer = { findings: [finding({ title: 'Dana moves standup', items: ['i1', 'i2', 'i3'], again: 'k1' })] };
    const second = await discover(rig, request([4, 11, 18]));
    assert.deepEqual(second.findings[0]?.kept, { id: fresh, again: true });
    assert.equal((await rig.findings.list('acme')).find((row) => row.id === fresh)?.mark, 'new');
  });
});

test('again on an unsent id reads as null', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    const kept = await seed(rig, 'Mira reports a bug');
    rig.answer = { findings: [finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'], again: 'k9' })] };
    const result = await discover(rig);
    assert.equal(result.findings.length, 1, 'kept, not refused');
    assert.notEqual(result.findings[0]?.kept?.id, kept);
    assert.equal(result.findings[0]?.kept?.again, false);
    // A fnd_ id is not a k id either.
    rig.answer = { findings: [finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'], again: kept })] };
    assert.notEqual((await discover(rig)).findings[0]?.kept?.id, kept);
  });
});

test('fingerprint matches only a kept one not shown', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    // The oldest of 21, past the 20 shown, has the run's fingerprint: it is joined.
    const unseen = await seed(rig, 'Old bug reports', fingerprintOf());
    for (let n = 1; n <= 20; n += 1) await seed(rig, `Kept task ${n}`);
    rig.answer = { findings: [finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'] })] };
    assert.deepEqual((await discover(rig)).findings[0]?.kept, { id: unseen, again: true });
  });
  await withRig(async (rig) => {
    // Shown and not named: never matched by fingerprint.
    const shown = await seed(rig, 'Old bug reports', fingerprintOf());
    rig.answer = { findings: [finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'] })] };
    const result = await discover(rig);
    assert.notEqual(result.findings[0]?.kept?.id, shown);
    assert.equal(result.findings[0]?.kept?.again, false);
  });
});

test('a row made in this run is never matched', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    // Two findings with one fingerprint (the same author and steps): the second is a row of its own.
    rig.answer = {
      findings: [
        finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'] }),
        finding({ title: 'Mira reports a crash', items: ['i4', 'i5', 'i6'] }),
      ],
    };
    const result = await discover(rig, request([3, 4, 5, 10, 11, 12]));
    const [first, second] = result.findings;
    assert.equal(first?.kept?.again, false);
    assert.equal(second?.kept?.again, false);
    assert.notEqual(first?.kept?.id, second?.kept?.id);
    assert.equal((await rig.findings.list('acme')).length, 2);
  });
});

test('again named twice → first merged, second new', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    const kept = await seed(rig, 'Mira reports a bug', fingerprintOf());
    rig.answer = {
      findings: [
        finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3', 'i4'], again: 'k1' }),
        finding({ title: 'Mira reports a crash', items: ['i5', 'i6', 'i7'], again: 'k1' }),
      ],
    };
    const result = await discover(rig, request([3, 4, 5, 6, 10, 11, 12]));
    assert.deepEqual(result.findings[0]?.kept, { id: kept, again: true });
    assert.equal(result.findings[1]?.kept?.again, false);
    assert.notEqual(result.findings[1]?.kept?.id, kept);
  });
});

test('covered and timed are not kept (kept: null)', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    rig.answer = {
      findings: [
        finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'], covers: 'bug-reports' }),
        finding({ title: 'Standup moves on Fridays', items: ['i4', 'i5', 'i6'], timed: true }),
      ],
    };
    const result = await discover(rig, request([3, 4, 5, 10, 11, 12]));
    assert.deepEqual(
      result.findings.map((each) => each.kept),
      [null, null],
    );
    assert.equal(result.notKept, null);
    assert.deepEqual(await rig.findings.list('acme'), []);
  });
});

test('a merge keeps the first title, unions item keys, clears the write-up when keys were added', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (rig) => {
    rig.answer = { findings: [finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'] })] };
    const first = (await discover(rig, request([3, 10, 17]))).findings[0]?.kept?.id;
    assert.ok(first !== undefined);
    const writeup: WorkflowWriteup = {
      parts: {
        starts: [{ text: 'Mira posts a bug', count: null }],
        who: [{ text: 'Mira Okafor', count: null }],
        often: [],
        did: [{ text: 'Made a Linear issue', count: null }],
        different: [],
        needs: [],
        open: [],
      },
      examples: [],
      newest: null,
    };
    assert.equal(await rig.findings.setWriteup('acme', first, writeup, 'openrouter'), true);
    // The same three again: nothing added, the write-up stays.
    rig.answer = { findings: [finding({ title: 'Mira files bugs', items: ['i1', 'i2', 'i3'], again: 'k1' })] };
    await discover(rig, request([3, 10, 17]));
    assert.notEqual((await rig.findings.show('acme', first))?.writeup, null);
    // One old and two new: five counted, the first title kept, the write-up cleared.
    rig.answer = { findings: [finding({ title: 'Mira files bugs', items: ['i1', 'i2', 'i3'], again: 'k1' })] };
    await discover(rig, request([17, 20, 24]));
    const shown = await rig.findings.show('acme', first);
    assert.ok(shown !== null);
    assert.equal(shown.count, 5);
    assert.match(shown.title, /\nMira reports a bug\n/u);
    assert.equal(shown.writeup, null);
    assert.equal(shown.examples.length, 5);
    assert.equal(shown.last, '2026-11-24T09:20:00.000Z');
  });
});

test('a re-run over the same items adds nothing to the count', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    rig.answer = { findings: [finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'] })] };
    const id = (await discover(rig)).findings[0]?.kept?.id;
    // Renumbered by the next run: the keys hold, so it counts the same three.
    rig.answer = { findings: [finding({ title: 'Mira reports a bug', items: ['i3', 'i1', 'i2'], again: 'k1' })] };
    const again = await discover(rig, {
      ...request(),
      items: request().items.map((each, index) => ({ ...each, id: `i${3 - index}` })),
    });
    assert.deepEqual(again.findings[0]?.kept, { id, again: true });
    assert.deepEqual(
      (await rig.findings.list('acme')).map((row) => row.count),
      [3],
    );
  });
});

test("a run with no findings keeps the group's kept ones", { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    const one = await seed(rig, 'Mira reports a bug');
    const two = await seed(rig, 'Dana moves standup');
    await rig.findings.show('acme', one);
    const before = await rig.findings.list('acme');
    rig.answer = { findings: [] };
    const result = await discover(rig);
    assert.deepEqual(result, { kind: 'findings', provider: 'openrouter', findings: [], notKept: null });
    const after = await rig.findings.list('acme');
    const plain = (rows: typeof before) => rows.map(({ id, mark, foundAt, count }) => ({ id, mark, foundAt, count }));
    assert.deepEqual(plain(after), plain(before));
    assert.deepEqual(
      after.map((row) => row.id),
      [two, one],
    );
  });
});

test('no cipher → every kept null, notKept NO_KEY; the result has no dismissed', { skip: WINDOWS_SKIP }, async () => {
  await withRig(async (rig) => {
    rig.answer = {
      findings: [
        finding({ title: 'Mira reports a bug', items: ['i1', 'i2', 'i3'] }),
        finding({ title: 'Mira reports a crash', items: ['i4', 'i5', 'i6'] }),
      ],
    };
    for (const store of [new DiscoverFindingStore(rig.database), null]) {
      const result = (await rig.service(store).discover({ ...request([3, 4, 5, 10, 11, 12]) })) as unknown as Result;
      assert.deepEqual(Object.keys(result), ['kind', 'provider', 'findings', 'notKept']);
      assert.equal(result.notKept, 'NO_KEY');
      assert.deepEqual(
        result.findings.map((each) => each.kept),
        [null, null],
      );
    }
    assert.equal(
      (rig.database.database.prepare('SELECT COUNT(*) AS count FROM discover_findings').get() as { count: number })
        .count,
      0,
    );
    // With a key: kept, and still no dismissed.
    const kept = await discover(rig, request([3, 4, 5, 10, 11, 12]));
    assert.deepEqual(Object.keys(kept), ['kind', 'provider', 'findings', 'notKept']);
    assert.equal(kept.notKept, null);
    assert.equal(
      kept.findings.every((each) => each.kept !== null),
      true,
    );
    assert.deepEqual(Object.keys(kept.findings[0] ?? {}), [
      'fingerprint',
      'title',
      'you',
      'words',
      'items',
      'from',
      'steps',
      'timed',
      'covers',
      'kept',
    ]);
  });
});
