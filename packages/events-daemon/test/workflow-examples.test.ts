import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, type DesktopOrigin } from '@agentcomms/core';
import { type EventsCliStreams, run } from '../src/cli/program.ts';
import { EventProjectionStore } from '../src/runtime/projections.ts';
import { caseControl } from '../src/runtime/workflow/case-control.ts';
import type { CaseMessageV1 } from '../src/runtime/workflow/cases.ts';
import type { ExampleHitV1, ExamplesRequestV1, ExamplesResultV1 } from '../src/runtime/workflow/examples.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { ACCOUNT, dryRun, RULE, rule, SENDER, SENDER_NAME } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { OWNER_EXAMPLE } from './support/step-context.ts';

/*
 * Real examples (0.37.0 round 3, design 2026-10-29-describe-test-bench §3; plan T3): candidates from the event
 * service's own record, for the trigger's accounts only and within `since`; hits from the app's own search classified
 * both ways; newest first, the ones that might start it first, at most the limit; every text neutralised. A real owner
 * reads a fake mailbox under a stand-in home; nothing reaches Gmail, Slack or a model.
 */

const PERSON = 'person-setup:terminal';

/** The harness's workflow, asking for invoices: what the examples are classified against. */
const invoices = (accountIds: readonly string[] = [ACCOUNT]) => ({
  ...rule(2, [dryRun], { path: '/subject', op: 'contains', value: 'invoice', caseSensitive: false }),
  source: {
    channel: 'gmail',
    accountIds,
    options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
  },
});

const request = (more: Partial<ExamplesRequestV1> = {}): ExamplesRequestV1 => ({
  document: invoices(),
  words: null,
  since: '90d',
  limit: 20,
  hits: null,
  ...more,
});

/**
 * A store holding what the record would: two retained Gmail messages of the account, one of another account, one of
 * long ago, one whose deadline passed and one of a revoked version — each a projection row the real store reads, whose
 * opened fields a stand-in cipher gives back. The event service keeps a message's fields only while its decision is
 * open (a hold, a chain); the reading is the owner's, through the projection store's own `row`.
 */
async function withRecord(
  work: (deps: Parameters<typeof caseControl>[0], ids: Readonly<Record<string, string>>) => Promise<void>,
): Promise<void> {
  const stateDir = await shortTempDir('aev-examples-record-');
  const store = await openEventDatabase({ stateDir });
  try {
    const now = Date.parse('2026-10-29T10:00:00.000Z');
    const database = store.database;
    for (const [version, state] of [
      [1, 'active'],
      [2, 'revoked'],
    ] as const)
      database
        .prepare(
          `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id,
             activated_at, revoked_at) VALUES (?, ?, ?, '{}', ?, ?, 'ap_1', 'act_1', 1, ?)`,
        )
        .run(`${RULE}@${version}`, RULE, version, String(version).repeat(64), state, state === 'revoked' ? 2 : null);
    const events = new Map<string, Record<string, unknown>>();
    const ids: Record<string, string> = {};
    const seen = (
      name: string,
      input: { account?: string; ago?: number; deadline?: number; version?: number; subject: string },
    ) => {
      const eventId = `${String(Object.keys(ids).length + 1).padStart(2, '0')}${'0'.repeat(30)}`;
      const messageId = `g-${name}`;
      ids[name] = messageId;
      const observed = now - (input.ago ?? 60_000);
      database
        .prepare(
          `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at,
             staged_at) VALUES (?, 'installation', 'gmail.message.received', 1, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          input.account ?? ACCOUNT,
          JSON.stringify(['7', messageId, 'received']),
          observed,
          observed,
          observed,
        );
      database
        .prepare(
          `INSERT INTO ingest_rules (event_id, rule_id, rule_version, decision_deadline, encrypted_projection)
           VALUES (?, ?, ?, ?, X'00')`,
        )
        .run(eventId, RULE, input.version ?? 1, input.deadline ?? now + 86_400_000);
      events.set(eventId, {
        type: 'gmail.message.received',
        from: { address: SENDER, name: SENDER_NAME },
        subject: input.subject,
        snippet: `snippet of ${input.subject}\u202e`,
      });
    };
    seen('invoice', { subject: 'The March invoice', ago: 120_000 });
    seen('lunch', { subject: 'Lunch on Friday' });
    seen('elsewhere', { subject: 'Another invoice', account: 'ibx_SOMEONEELSE001' });
    seen('old', { subject: 'An old invoice', ago: 3 * 86_400_000 });
    seen('decided', { subject: 'A decided invoice', deadline: now - 1 });
    seen('revoked', { subject: 'A revoked invoice', version: 2 });
    const real = new EventProjectionStore({
      store,
      cipher: {
        encrypt: async () => Buffer.alloc(0),
        decrypt: async () => {
          throw new Error('the stand-in opens nothing itself');
        },
      },
    });
    const opened: string[] = [];
    await work(
      {
        store,
        now: () => now,
        projections: {
          row: (eventId, ruleId, ruleVersion) => real.row(eventId, ruleId, ruleVersion),
          read: async (reference) => {
            opened.push(reference.eventId);
            return { event: events.get(reference.eventId) as Record<string, unknown> };
          },
        },
        accountLive: async ({ accountId }) => {
          if (accountId !== ACCOUNT) throw new Error('not connected');
        },
        accountName: async (accountId) => (accountId === ACCOUNT ? 'events/gmail' : null),
      },
      ids,
    );
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

test("the record gives candidates for the trigger's accounts only, within since, might-start first", {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRecord(async (deps, ids) => {
    const ask = (more: Partial<ExamplesRequestV1>) =>
      caseControl(deps, {
        operation: 'workflow-examples',
        args: { request: request(more) },
        origin: PERSON,
      }) as Promise<ExamplesResultV1>;
    const found = await ask({});
    assert.equal(found.looked, 'the messages the event service saw for events/gmail in the last 90 days');
    assert.deepEqual(
      found.candidates.map((candidate) => [candidate.kind, candidate.message.subject, candidate.source.sourceId]),
      [
        ['might-start', 'The March invoice', ids.invoice],
        ['might-start', 'An old invoice', ids.old],
        ['close', 'Lunch on Friday', ids.lunch],
      ],
      "another account's, a decided one's and a revoked version's are left out",
    );
    const [first] = found.candidates;
    assert.deepEqual(first?.message, {
      type: 'gmail.message.received',
      from: `${SENDER_NAME} <${SENDER}>`,
      where: null,
      subject: 'The March invoice',
      text: 'snippet of The March invoice',
      attachments: [],
      account: ACCOUNT,
    } satisfies CaseMessageV1);
    assert.deepEqual(first?.source, {
      kind: 'real',
      channel: 'gmail',
      account: ACCOUNT,
      sourceId: ids.invoice,
      at: '2026-10-29T09:58:00.000Z',
    });
    // Two days back leaves out the one seen three days ago.
    const recent = await ask({ since: '2d' });
    assert.deepEqual(
      recent.candidates.map((candidate) => candidate.source.sourceId),
      [ids.invoice, ids.lunch],
    );
    assert.equal(recent.looked, 'the messages the event service saw for events/gmail in the last 2 days');
    // With words, only close ones that have some.
    const worded = await ask({ words: 'nothing like it' });
    assert.deepEqual(
      worded.candidates.map((candidate) => candidate.kind),
      ['might-start', 'might-start'],
    );
    // Another account's workflow sees none of these; nothing of it is opened.
    const elsewhere = await ask({ document: invoices(['ibx_SOMEONEELSE001']) });
    assert.deepEqual(elsewhere.candidates, [], 'an account no longer connected is not opened');
    assert.equal(
      deps.store.database.prepare('SELECT COUNT(*) AS count FROM workflow_test_cases').get()?.count,
      0,
      'looking writes nothing',
    );
  });
});

const slackHit = (index: number, text: string, more: Partial<CaseMessageV1> = {}): ExampleHitV1 => ({
  message: {
    type: 'slack.message.posted',
    from: 'Sam',
    where: 'acme-site',
    subject: null,
    text,
    attachments: [],
    account: null,
    ...more,
  },
  source: {
    kind: 'real',
    channel: 'slack',
    account: 'acme/slack',
    sourceId: `C0123/17617${String(index).padStart(5, '0')}.000100`,
    at: new Date(Date.parse('2026-10-01T00:00:00.000Z') + index * 3_600_000).toISOString(),
  },
});

test('hits are classified both ways, newest first, at most the limit, their text neutralised', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-examples-');
  const store = await openEventDatabase({ stateDir });
  try {
    const document = {
      ...(structuredClone(OWNER_EXAMPLE) as unknown as Record<string, unknown>),
      condition: { path: '/text', op: 'contains', value: 'please', caseSensitive: false },
    };
    const ask = (more: Partial<ExamplesRequestV1>) =>
      caseControl(
        { store },
        { operation: 'workflow-examples', args: { request: request({ document, ...more }) }, origin: PERSON },
      ) as Promise<ExamplesResultV1>;
    const hits = [
      slackHit(1, 'please fix the site'),
      slackHit(2, 'the site is slow'),
      slackHit(3, 'please, the site is down‮'),
      slackHit(4, 'lunch?'),
      slackHit(5, 'please', { type: 'gmail.message.received', subject: 'x' }),
      slackHit(6, 'please', { account: 'other/slack' }),
    ];
    const found = await ask({ hits });
    assert.equal(found.looked, 'the 4 messages your search found', 'another type, or another account, is no example');
    assert.deepEqual(
      found.candidates.map((candidate) => [candidate.kind, candidate.source.sourceId.slice(-11, -7)]),
      [
        ['might-start', '0003'],
        ['might-start', '0001'],
        ['close', '0004'],
        ['close', '0002'],
      ],
      'the ones that might start it first, each newest first',
    );
    assert.equal(found.candidates[0]?.message.text.includes('‮'), false, "a sender's text is neutralised");
    // Words rank the close ones and leave out those with none.
    const worded = await ask({ hits, words: 'slow' });
    assert.deepEqual(
      worded.candidates.map((candidate) => [candidate.kind, candidate.source.sourceId.slice(-11, -7)]),
      [
        ['might-start', '0003'],
        ['might-start', '0001'],
        ['close', '0002'],
      ],
    );
    const many = Array.from({ length: 25 }, (_, index) => slackHit(index + 10, `please ${index}`));
    assert.equal((await ask({ hits: many })).candidates.length, 20, 'at most 20');
    assert.equal((await ask({ hits: many, limit: 3 })).candidates.length, 3);
    for (const bad of [
      { limit: 21 },
      { since: '91d' },
      { since: 'forever' },
      { hits: Array.from({ length: 201 }, () => hits[0] as ExampleHitV1) },
    ])
      await assert.rejects(
        ask(bad as Partial<ExamplesRequestV1>),
        (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
      );
    // A document that does not read is the caller's bad data (65), not a misuse of the command (64).
    await assert.rejects(
      ask({ hits, document: { ruleId: RULE } }),
      (error: unknown) => error instanceof CommsError && error.code === 'BAD_DATA',
    );
    await assert.rejects(
      caseControl(
        { store },
        { operation: 'workflow-examples', args: { request: request({ document, hits }) }, origin: 'events-cli' },
      ),
      (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_REQUIRED',
    );
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});

test("workflow examples exits 10 inside the MCP marker and an agent's shell, and 64 for a bad request", {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-examples-cli-');
  try {
    const cli = async (env: NodeJS.ProcessEnv, stdinText: string) => {
      const stdin = new PassThrough();
      stdin.end(stdinText);
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      let err = '';
      stderr.on('data', (chunk) => {
        err += String(chunk);
      });
      const streams: EventsCliStreams = { stdin, stdout, stderr };
      const code = await run(['--state-dir', stateDir, '--json', 'workflow', 'examples', '-'], {
        streams,
        env,
        desktopOrigin: ATTESTED,
      });
      return { code, err };
    };
    const body = JSON.stringify({ ...request(), document: { ruleId: RULE } });
    const inside = await cli({ AGENTCOMMS_MCP_SERVER: 'events' }, body);
    assert.equal(inside.code, 10, inside.err);
    assert.match(inside.err, /a workflow's test cases are for a person/u);
    const agent = await cli({ CLAUDECODE: '1' }, body);
    assert.equal(agent.code, 10, agent.err);
    const bad = await cli({}, JSON.stringify({ ...request(), limit: 0 }));
    assert.equal(bad.code, 64, bad.err);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
