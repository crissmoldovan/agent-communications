import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, canonicalJson, type DesktopOrigin, emptyConfig, sha256Hex } from '@agentcomms/core';
import { type EventsCliStreams, run } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import type { AnalyseProvider } from '../src/domain/analyse-model.ts';
import type { EventSecretProvider } from '../src/domain/providers.ts';
import type { RuleAnalyseResultV1 } from '../src/domain/rule-analyse.ts';
import { startEventOwner } from '../src/runtime/owner.ts';
import { RuleAnalyseService } from '../src/runtime/rule-analyse.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { selectEventSecretStore } from '../src/store/event-secrets.ts';
import { emptyConfigDir } from './support/config-dir.ts';
import {
  anthropicAnswer,
  chunkedResponse,
  type FakeModelProvider,
  httpResponse,
  openRouterAnswer,
  startFakeModelProvider,
  suggestion,
} from './support/fake-model-provider.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { noRealHome } from './support/temp-home.ts';

/*
 * `rule analyse` in the event service (0.33.0 design §3.3), against a seeded database and a loopback fake of OpenRouter
 * and Anthropic: no real provider is called and every key is fake. It reads the rule and content-free counts; what
 * the model is sent is the rule's own text and those counts, and nothing a sender wrote; it never applies anything.
 */

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-26T12:00:00.000Z');
const ACCOUNT = 'ibx_ANALYSESEEDED001';
const RULE = 'invoices';
const QUESTION = 'Is this asking me to pay or send something?';

// Sender material the seeded database holds where a message's content lives. None of it may reach a model request.
const SENTINELS = {
  subject: 'SENTINEL-SUBJECT-Overdue-invoice-4471',
  body: 'SENTINEL-BODY-wire-the-money-today',
  snippet: 'SENTINEL-SNIPPET-please-pay',
  address: 'sentinel.sender@leaky-domain.example',
  name: 'SENTINEL Sender Name',
  domain: 'leaky-domain.example',
} as const;

const PLAIN = { decrypt: async (_location: unknown, bytes: Uint8Array) => Buffer.from(bytes) };

function ruleDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ruleId: RULE,
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [ACCOUNT],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'contains', value: 'invoice', caseSensitive: false },
    agentic: {
      judge: { judgeId: 'jev', version: 1 },
      question: QUESTION,
      inputs: ['/subject'],
      threshold: 0.7,
      onUncertain: 'no-match',
      callsPerRollingHour: 60,
      inputTokensPerRolling30Days: 1_000_000,
      concurrency: 1,
      maxInputTokens: 2000,
      maxOutputTokens: 16,
    },
    mapping: { from: { $path: '/from' }, subject: { $path: '/subject' } },
    targets: [
      { targetId: 'billing', version: 1, kind: 'queue', retentionMs: 7 * DAY, show: 'summary' },
      {
        targetId: 'billing-session',
        version: 1,
        kind: 'session',
        context: [{ text: 'Check the invoice against Stripe before replying.' }],
      },
      { targetId: 'billing-issue', version: 1, kind: 'linear', title: 'Invoice from {{from.name}}' },
    ],
    subscribers: [],
    judges: [],
    deliveryRateCap: 60,
    retention: { decisionMetadataMs: 90 * DAY, queueMs: 7 * DAY },
    ...overrides,
  };
}

let sequence = 0;

/** One observed message and the rule's decision on it, with its judge metadata, as the owner keeps them. */
function seedDecision(
  store: EventDatabase,
  input: {
    readonly observedAt?: number;
    readonly outcome?: string;
    readonly value?: number;
    readonly senderDomain?: string;
    readonly item?: 'open' | 'done' | 'dismissed';
  },
): { readonly decisionId: string; readonly eventId: string } {
  sequence += 1;
  const eventId = sequence.toString(16).padStart(32, '0');
  const observedAt = input.observedAt ?? NOW - DAY;
  const database = store.database;
  database
    .prepare(
      `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at)
       VALUES (?, ?, 'gmail.message.received', 1, ?, ?, ?, ?, ?)`,
    )
    .run(
      eventId,
      store.installationId,
      ACCOUNT,
      canonicalJson([String(1000 + sequence), `msg-${sequence}`, 'received']),
      observedAt,
      observedAt,
      observedAt,
    );
  // A projection still held for the message: the event as the rule sees it, sender material and all.
  database
    .prepare(
      'INSERT INTO ingest_rules (event_id, rule_id, rule_version, decision_deadline, encrypted_projection) VALUES (?, ?, 1, ?, ?)',
    )
    .run(
      eventId,
      `${RULE}-other`,
      NOW + DAY,
      Buffer.from(
        JSON.stringify({
          event: {
            subject: SENTINELS.subject,
            snippet: SENTINELS.snippet,
            body: SENTINELS.body,
            from: { address: SENTINELS.address, name: SENTINELS.name },
          },
        }),
      ),
    );
  const decisionId = `decision-analyse-${sequence}`;
  const metadata =
    input.value === undefined
      ? null
      : {
          judgeId: 'jev',
          judgeVersion: 1,
          provider: 'openrouter',
          model: 'typesafe/jev-1.14',
          promptTemplate: 'typesafe-jev-noul-v1',
          threshold: 0.7,
          value: input.value,
          valueLabel: 'probability',
        };
  database
    .prepare(
      `INSERT INTO decisions
         (id, event_id, account_id, rule_id, rule_version, outcome, metadata_expires_at, metadata_state, encrypted_record)
       VALUES (?, ?, ?, ?, 1, ?, ?, 'retained', ?)`,
    )
    .run(
      decisionId,
      eventId,
      ACCOUNT,
      RULE,
      input.outcome ?? (input.value !== undefined && input.value >= 0.7 ? 'matched' : 'no-match'),
      NOW + 90 * DAY,
      metadata === null ? null : Buffer.from(JSON.stringify(metadata)),
    );
  // The decision's sending domain, kept apart until its projection's deadline (security review of 0.33.0, 9).
  if (input.senderDomain !== undefined)
    database
      .prepare(
        `INSERT INTO decision_sender_domains (decision_id, rule_id, rule_version, expires_at, encrypted_domain)
         VALUES (?, ?, 1, ?, ?)`,
      )
      .run(decisionId, RULE, observedAt + 7 * DAY, Buffer.from(input.senderDomain));
  if (input.item === undefined) return { decisionId, eventId };
  const deliveryId = `delivery-analyse-${sequence}`;
  database
    .prepare(
      `INSERT INTO deliveries
         (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version, target_kind,
          encrypted_record, expires_at, state, switch_generation)
       VALUES (?, ?, ?, ?, 1, 'queue:billing:1', 'billing', 1, 'queue', NULL, ?, 'delivered', 1)`,
    )
    .run(deliveryId, decisionId, ACCOUNT, RULE, NOW + 7 * DAY);
  database
    .prepare(
      `INSERT INTO queue_items
         (id, delivery_id, decision_id, event_id, rule_id, rule_version, target_id, target_version, account_id,
          channel, state, state_at, arrived_at, appended_at, retention_ms, expires_at, row_expires_at, released,
          encrypted_record)
       VALUES (?, ?, ?, ?, ?, 1, 'billing', 1, ?, 'gmail', ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(
      `qi_${String(sequence).padStart(26, '0')}`,
      deliveryId,
      decisionId,
      eventId,
      RULE,
      ACCOUNT,
      input.item,
      observedAt + 2_000,
      observedAt + 1_000,
      observedAt + 1_000,
      7 * DAY,
      observedAt + 7 * DAY,
      observedAt + 14 * DAY,
      // The item's kept content: the sender, the subject and the snippet, as a `show: summary` queue keeps them.
      Buffer.from(
        JSON.stringify({
          from: { address: SENTINELS.address, name: SENTINELS.name },
          subject: SENTINELS.subject,
          snippet: SENTINELS.snippet,
        }),
      ),
    );
  return { decisionId, eventId };
}

function storeRule(store: EventDatabase, document: Record<string, unknown>, state = 'active'): void {
  const text = canonicalJson(document as never);
  store.database
    .prepare(
      `INSERT INTO rule_versions
         (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'approval', 'activation', 1)`,
    )
    .run(
      `${String(document.ruleId)}@${String(document.version)}`,
      String(document.ruleId),
      Number(document.version),
      text,
      sha256Hex(text),
      state,
    );
}

/** The seeded month: three domains the judge refused, one it passed, kept and dismissed scores that separate. */
function seedMonth(store: EventDatabase): void {
  for (const value of [0.1, 0.2, 0.05]) seedDecision(store, { value, senderDomain: 'receipts.shop.example' });
  for (const value of [0.3, 0.12, 0.2, 0.4]) seedDecision(store, { value, senderDomain: SENTINELS.domain });
  seedDecision(store, { value: 0.91, senderDomain: 'supplier.example', item: 'done' });
  seedDecision(store, { value: 0.86, senderDomain: 'supplier.example', item: 'done' });
  seedDecision(store, { value: 0.73, item: 'dismissed', outcome: 'matched' });
  seedDecision(store, { value: 0.71, item: 'dismissed', outcome: 'matched' });
  seedDecision(store, { value: 0.95, item: 'open' });
  // Older than 30 days: not counted.
  seedDecision(store, { value: 0.99, senderDomain: 'receipts.shop.example', observedAt: NOW - 40 * DAY });
  // A decision the condition refused, with no judge.
  seedDecision(store, { outcome: 'no-match' });
}

async function withStore(work: (store: EventDatabase) => Promise<void>): Promise<void> {
  const stateDir = await shortTempDir('aev-analyse-');
  const store = await openEventDatabase({ stateDir });
  try {
    storeRule(store, ruleDocument());
    seedMonth(store);
    await work(store);
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

/** The workflow's account in `acme`, and both providers enabled there (workspaces design WS20.3). */
const configWith = (aiAccounts: unknown) => ({
  load: async () =>
    ({ inboxes: { 'acme/gmail': { id: ACCOUNT, provider: 'gmail' } }, accounts: {}, aiAccounts }) as never,
});
const ALL_ENABLED = configWith({ openrouter: { in: 'all' }, anthropic: { in: 'all' } });

const KEYS: Record<AnalyseProvider, string> = { openrouter: 'fake-or-analyse', anthropic: 'fake-an-analyse' };

function service(
  store: EventDatabase,
  options: {
    readonly keys?: readonly AnalyseProvider[];
    readonly fake?: FakeModelProvider;
    readonly config?: { load(): Promise<never> };
  } = {},
): RuleAnalyseService {
  const keys = new Set<EventSecretProvider>(options.keys ?? []);
  return new RuleAnalyseService({
    store,
    cipher: PLAIN,
    keyPresence: () =>
      (['typesafe', 'openrouter', 'anthropic'] as const).map((provider) => ({ provider, hasKey: keys.has(provider) })),
    keyFor: async ({ provider }) => (keys.has(provider) ? KEYS[provider] : null),
    config: options.config ?? ALL_ENABLED,
    transport: options.fake?.transport() ?? {
      call: async () => assert.fail('no model call is made without a key'),
    },
    now: () => NOW,
  });
}

test('ANALYSE-E: the counts and the suggestions made without a model, from a seeded month', {
  skip: WINDOWS_SKIP,
}, async (t) => {
  await withStore(async (store) => {
    const result = await service(store).analyse({ ruleId: RULE });
    t.diagnostic(`rule analyse (no key): ${JSON.stringify(result)}`);
    assert.deepEqual(result.analysed, { source: 'stored', version: 1 });
    assert.equal(result.counts.decisions, 13, 'the decision 40 days back is not counted');
    assert.deepEqual(result.counts.outcomes, {
      matched: 5,
      'no-match': 8,
      'mapping-rejected': 0,
      'retention-expired': 0,
      hold: 0,
    });
    assert.deepEqual(
      { ...result.counts.judge, spread: undefined },
      { answered: 12, yes: 5, no: 7, held: 0, spread: undefined, lowest: 0.05, highest: 0.95 },
    );
    assert.equal(result.counts.domainsKnown, 9);
    assert.deepEqual(
      result.counts.domains.map((entry) => ({ ...entry, domain: entry.domain.split('\n')[1] })),
      [
        { domain: SENTINELS.domain, judged: 4, yes: 0, no: 4 },
        { domain: 'receipts.shop.example', judged: 3, yes: 0, no: 3 },
        { domain: 'supplier.example', judged: 2, yes: 2, no: 0 },
      ],
    );
    for (const entry of result.counts.domains)
      assert.match(
        entry.domain,
        /^<untrusted-content boundary="[^"]+" field="senderDomain">\n[a-z.-]+\n<\/untrusted-content/u,
      );
    assert.deepEqual(result.counts.queue, {
      open: 1,
      done: 2,
      dismissed: 2,
      lowestDone: 0.86,
      highestDismissed: 0.73,
    });
    assert.deepEqual(
      result.suggestions.map((entry) => [entry.part, entry.after]),
      [
        [
          'condition',
          `match all\n  subject contains "invoice"\n  not from.address has domain "${SENTINELS.domain}"\n  not from.address has domain "receipts.shop.example"`,
        ],
        ['judge.threshold', 'yes at 0.79, if unsure drop'],
      ],
    );
    assert.deepEqual(result.model, {
      provider: null,
      name: null,
      model: null,
      ran: false,
      reason: 'NO_KEY',
      noKey: ['openrouter', 'anthropic'],
      sent: "The workflow's own text — its judges' questions, a session's text and a Linear title as you wrote them, and its condition with each address and domain replaced by <address> or <domain> — and content-free counts of its last 30 days, how its steps answered among them. Never a message or anything from one: no sender, subject, body or address.",
      parts: [
        { part: 'judge.question', at: {}, outcome: 'not-run' },
        { part: 'session.context', at: { targetId: 'billing-session', contextIndex: 0 }, outcome: 'not-run' },
        { part: 'linear.title', at: { targetId: 'billing-issue' }, outcome: 'not-run' },
      ],
    });
    const text = JSON.stringify(result);
    for (const value of [SENTINELS.subject, SENTINELS.body, SENTINELS.snippet, SENTINELS.address, SENTINELS.name])
      assert.equal(text.includes(value), false, `the result holds no ${value}`);
  });
});

test('ANALYSE-E: a model is sent the rule’s own text and the counts, and no message content — no subject, body, address or domain', {
  skip: WINDOWS_SKIP,
}, async (t) => {
  const fake = await startFakeModelProvider();
  try {
    await withStore(async (store) => {
      fake.respond((request) => {
        const user = JSON.parse(
          ((request.body.messages as { role: string; content: string }[])[1] as { content: string }).content,
        ) as { part: string };
        const after = {
          'judge.question': 'Is the sender asking me to pay them, or to send them an invoice?',
          'session.context':
            'Task: answer an invoice request.\n1. Find the invoice in Stripe.\n2. Draft a reply and wait for my approval.\nNever pay. If unsure, ask me.',
          'linear.title': 'Invoice request from {{from.name}}',
        }[user.part];
        return httpResponse(200, openRouterAnswer(suggestion(after ?? 'x')));
      });
      const result = await service(store, { keys: ['openrouter'], fake }).analyse({ ruleId: RULE });
      t.diagnostic(`rule analyse (OpenRouter): ${JSON.stringify(result)}`);
      assert.equal(fake.requests.length, 3, 'one call per part, each with its own brief');
      assert.deepEqual(fake.resolved, ['openrouter.ai', 'openrouter.ai', 'openrouter.ai']);
      assert.deepEqual(
        {
          provider: result.model.provider,
          name: result.model.name,
          model: result.model.model,
          ran: result.model.ran,
        },
        { provider: 'openrouter', name: 'OpenRouter', model: 'anthropic/claude-sonnet-5.5', ran: true },
        'the result names the provider and model used',
      );
      assert.deepEqual(
        result.suggestions.filter((entry) => entry.evidence.by === 'model').map((entry) => [entry.part, entry.before]),
        [
          ['judge.question', QUESTION],
          ['session.context', 'Check the invoice against Stripe before replying.'],
          ['linear.title', 'Invoice from {{from.name}}'],
        ],
      );
      for (const request of fake.requests) {
        assert.equal(request.requestLine, 'POST /api/v1/chat/completions HTTP/1.1');
        assert.equal(request.headers.get('host'), 'openrouter.ai');
        assert.equal(request.headers.get('authorization'), `Bearer ${KEYS.openrouter}`);
        assert.equal(
          request.raw.split(KEYS.openrouter).length - 1,
          1,
          'the key is in its one header, and nowhere else',
        );
        // The guarantee: nothing a sender wrote, and no full address or sending domain, is in any byte sent.
        for (const [what, value] of Object.entries(SENTINELS))
          assert.equal(request.raw.includes(value), false, `a model request holds the message's ${what}`);
        for (const value of ['receipts.shop.example', 'supplier.example', 'untrusted-content', ACCOUNT])
          assert.equal(request.raw.includes(value), false, `a model request holds ${value}`);
        const user = JSON.parse(
          ((request.body.messages as { content: string }[])[1] as { content: string }).content,
        ) as Record<string, unknown>;
        assert.deepEqual(Object.keys(user), ['part', 'rule', 'now', 'counts']);
        assert.equal((user.counts as { decisions: number }).decisions, 13, 'the counts are sent');
      }
      assert.match(
        fake.requests[0]?.raw ?? '',
        /Is this asking me to pay or send something\?/u,
        'the rule’s own text is',
      );
    });
  } finally {
    await fake.close();
  }
});

test('ANALYSE-E: on Anthropic, the Messages API with its version and key headers, read from a chunked reply', {
  skip: WINDOWS_SKIP,
}, async () => {
  const fake = await startFakeModelProvider();
  try {
    await withStore(async (store) => {
      fake.respond(() => chunkedResponse(200, anthropicAnswer(suggestion('Is the sender asking me to pay them?'))));
      const result = await service(store, { keys: ['openrouter', 'anthropic'], fake }).analyse({
        ruleId: RULE,
        provider: 'anthropic',
        draft: ruleDocument({ targets: [{ targetId: 'billing', version: 1, kind: 'queue', retentionMs: 7 * DAY }] }),
      });
      assert.deepEqual(result.analysed, { source: 'draft' });
      assert.equal(result.model.provider, 'anthropic');
      assert.equal(result.model.model, 'claude-sonnet-5-5');
      assert.equal(fake.requests.length, 1, 'the draft has one part for a model: its question');
      const [request] = fake.requests;
      assert.equal(request?.requestLine, 'POST /v1/messages HTTP/1.1');
      assert.equal(request?.headers.get('host'), 'api.anthropic.com');
      assert.equal(request?.headers.get('x-api-key'), KEYS.anthropic);
      assert.equal(request?.headers.get('anthropic-version'), '2026-10-21');
      assert.equal(request?.headers.has('authorization'), false);
      assert.deepEqual(fake.resolved, ['api.anthropic.com']);
      const question = result.suggestions.find((entry) => entry.part === 'judge.question');
      assert.deepEqual(question?.evidence, { by: 'model', provider: 'anthropic', model: 'claude-sonnet-5-5' });
      assert.equal(question?.after, 'Is the sender asking me to pay them?');
    });
  } finally {
    await fake.close();
  }
});

test('ANALYSE-E: malformed or refused model output is refused, each part with its closed reason, and nothing is suggested', {
  skip: WINDOWS_SKIP,
}, async () => {
  const fake = await startFakeModelProvider();
  try {
    await withStore(async (store) => {
      const replies = [
        httpResponse(200, openRouterAnswer('Here is a better question: Is the sender asking me to pay?')),
        httpResponse(200, openRouterAnswer(JSON.stringify({ after: 'x', why: 'y', extra: true }))),
        httpResponse(200, openRouterAnswer(suggestion('Invoice from {{password}}'))),
      ];
      const reasons = ['MODEL_OUTPUT_NOT_JSON', 'MODEL_OUTPUT_SHAPE', 'MODEL_OUTPUT_SLOTS'];
      fake.respond((request) => {
        const part = (
          JSON.parse(((request.body.messages as { content: string }[])[1] as { content: string }).content) as {
            part: string;
          }
        ).part;
        return replies[['judge.question', 'session.context', 'linear.title'].indexOf(part)] as string;
      });
      const result = await service(store, { keys: ['openrouter'], fake }).analyse({ ruleId: RULE });
      assert.deepEqual(
        result.model.parts.map((part) => part.outcome),
        reasons,
      );
      assert.equal(result.model.ran, true);
      assert.equal(
        result.suggestions.some((entry) => entry.evidence.by === 'model'),
        false,
        'a refused answer suggests nothing',
      );
      for (const [reply, reason] of [
        [httpResponse(401, '{"error":{"message":"SENTINEL provider text"}}'), 'MODEL_KEY_REFUSED'],
        [httpResponse(429, '{}'), 'MODEL_RATE_LIMITED'],
        [httpResponse(529, '{}'), 'MODEL_UNAVAILABLE'],
        [httpResponse(200, openRouterAnswer(suggestion('Fine?'), 'length')), 'MODEL_OUTPUT_TRUNCATED'],
        [httpResponse(200, '{"choices": "nope"}'), 'RESPONSE_MALFORMED'],
        ['HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{}', 'RESPONSE_MALFORMED'],
        [httpResponse(200, 'x'.repeat(300_000)), 'RESPONSE_TOO_LARGE'],
      ] as const) {
        fake.respond(() => reply);
        const refused = await service(store, { keys: ['openrouter'], fake }).analyse({
          ruleId: RULE,
          draft: ruleDocument({ targets: [{ targetId: 'billing', version: 1, kind: 'queue', retentionMs: 7 * DAY }] }),
        });
        assert.deepEqual(refused.model.parts, [{ part: 'judge.question', at: {}, outcome: reason }], reason);
        assert.equal(JSON.stringify(refused).includes('SENTINEL provider text'), false, 'no provider text is kept');
      }
    });
  } finally {
    await fake.close();
  }
});

test('ANALYSE-E: with no key the result says which provider has none, and no call is made', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store) => {
    const named = await service(store, { keys: ['openrouter'] }).analyse({ ruleId: RULE, provider: 'anthropic' });
    assert.deepEqual(
      { ...named.model, parts: named.model.parts.length },
      {
        provider: 'anthropic',
        name: 'Anthropic',
        model: 'claude-sonnet-5-5',
        ran: false,
        reason: 'NO_KEY',
        noKey: ['anthropic'],
        sent: named.model.sent,
        parts: 3,
      },
    );
    assert.equal(named.suggestions.length, 2, 'the suggestions from the counts still come');
    const none = await service(store).analyse({ ruleId: RULE });
    assert.deepEqual(
      [none.model.provider, none.model.reason, none.model.noKey],
      [null, 'NO_KEY', ['openrouter', 'anthropic']],
    );
    const nothing = await service(store).analyse({
      ruleId: RULE,
      draft: ruleDocument({ agentic: undefined, targets: [] }),
    });
    assert.deepEqual([nothing.model.ran, nothing.model.reason, nothing.model.parts], [false, 'NO_MODEL_PARTS', []]);
  });
});

test('ANALYSE-E: its arguments are read strictly; an unknown rule without a draft is not found; a new rule’s draft has no history', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store) => {
    const analyse = (args: Record<string, unknown>) => service(store).analyse(args);
    for (const args of [
      {},
      { ruleId: '' },
      { ruleId: 'has space' },
      { ruleId: RULE, provider: 'typesafe' },
      { ruleId: RULE, draft: [] },
      { ruleId: RULE, draft: ruleDocument({ ruleId: 'another-rule' }) },
      { ruleId: RULE, draft: { big: 'x'.repeat(60_000) } },
      { ruleId: RULE, caller: { sessionId: 'x' } },
    ])
      await assert.rejects(
        () => analyse(args),
        (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
        JSON.stringify(args).slice(0, 80),
      );
    await assert.rejects(
      () => analyse({ ruleId: 'never-made' }),
      (error: unknown) => error instanceof CommsError && error.code === 'NOT_FOUND',
    );
    const fresh = await analyse({
      ruleId: 'never-made',
      draft: ruleDocument({ ruleId: 'never-made', agentic: undefined }),
    });
    assert.deepEqual(fresh.analysed, { source: 'draft' });
    assert.equal(fresh.counts.decisions, 0);
    assert.match(fresh.suggestions[0]?.why ?? '', /no history on this Mac yet/u);
    // Analyse writes nothing.
    const before = store.database.prepare('SELECT COUNT(*) AS count FROM rule_versions').get();
    await analyse({ ruleId: RULE });
    assert.deepEqual(store.database.prepare('SELECT COUNT(*) AS count FROM rule_versions').get(), before);
  });
});

/** The release app, attested as the process that started the CLI (core's `desktopAppOrigin`, injected here). */
const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});

async function cli(
  args: readonly string[],
  options: { readonly stdin?: string; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const stdin = new PassThrough();
  stdin.end(options.stdin ?? '');
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  stderr.on('data', (chunk) => {
    err += String(chunk);
  });
  const streams: EventsCliStreams = { stdin, stdout, stderr };
  const code = await run(args, { streams, env: options.env ?? {}, desktopOrigin: ATTESTED });
  return { code, stdout: out, stderr: err };
}

test('ANALYSE-CLI: rule analyse refuses inside the event service’s MCP server and an agent’s shell (10), and bad arguments are 64, before any owner', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-analyse-cli-');
  try {
    const refused = await cli(['--state-dir', stateDir, 'rule', 'analyse', RULE, '--json'], {
      env: { AGENTCOMMS_MCP_SERVER: 'events' },
    });
    assert.equal(refused.code, 10, refused.stderr);
    assert.match(refused.stderr, /analysing a workflow is for a person, at a terminal or in the app/u);
    assert.match(refused.stderr, /press Analyse on the workflow in the app: Workflows\./u);
    // It runs on the person's own key when they press it: an agent's shell is refused too, before anything is read.
    for (const marker of ['CLAUDECODE', 'CODEX_SANDBOX', 'CURSOR_AGENT']) {
      const agent = await cli(['--state-dir', stateDir, 'rule', 'analyse', RULE, '--json'], { env: { [marker]: '1' } });
      assert.equal(agent.code, 10, `${marker}: ${agent.stderr}`);
      assert.match(
        agent.stderr,
        /only a person can analyse a workflow, in the app or at their terminal, not an agent/u,
      );
      assert.match(agent.stderr, /Ask the person to do it in the app: Workflows, Analyse\./u);
    }
    for (const [args, stdin] of [
      [['rule', 'analyse', RULE, '--provider', 'typesafe'], ''],
      [['rule', 'analyse', RULE, '--draft', 'draft.json'], ''],
      [['rule', 'analyse', RULE, '--draft', '-'], 'when a new message arrives'],
      [['rule', 'analyse', RULE, '--draft', '-'], '[1, 2]'],
      [['rule', 'analyse', 'not a rule id'], ''],
    ] as const) {
      const bad = await cli(['--state-dir', stateDir, ...args, '--json'], { stdin });
      assert.equal(bad.code, 64, `${args.join(' ')}: ${bad.stderr}`);
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('ANALYSE-OWNER: through a real owner, a draft on stdin is analysed on the person’s OpenRouter key, and the result names it', {
  skip: WINDOWS_SKIP,
}, async (t) => {
  const stateDir = await shortTempDir('aev-analyse-owner-');
  const fake = await startFakeModelProvider();
  const configDir = await emptyConfigDir(stateDir);
  // The draft's account, with OpenRouter enabled in its workspace (workspaces design WS20.3).
  const config = {
    ...emptyConfig(),
    aiAccounts: { openrouter: { in: ['acme'] } },
    inboxes: {
      'acme/gmail': {
        id: ACCOUNT,
        provider: 'gmail',
        email: 'jo@example.com',
        identity: 'oidc',
        client: 'client-1',
        tier: 'read',
        contacts: false,
        grantedScopes: [],
        secretRef: `gmail:none:${ACCOUNT}`,
        internalDomains: [],
        createdAt: '2026-11-06T00:00:00.000Z',
      },
    },
  };
  await writeFile(join(configDir, 'config.json'), `${JSON.stringify(config)}\n`);
  const opened = await openEventDatabase({ stateDir });
  await selectEventSecretStore(opened.database, 'file');
  opened.close();
  const owner = await startEventOwner({
    ...noRealHome(stateDir),
    stateDir,
    configDir,
    tickMs: 60_000,
    analyseTransport: fake.transport(),
  });
  try {
    fake.respond(() => httpResponse(200, openRouterAnswer(suggestion('Is the sender asking me to pay them?'))));
    const key = await cli(['--state-dir', stateDir, '--json', 'provider', 'key', 'set', 'openrouter'], {
      stdin: `${KEYS.openrouter}\n`,
    });
    assert.equal(key.code, 0, key.stderr);
    const draft = ruleDocument({
      ruleId: 'new-invoices',
      targets: [{ targetId: 'billing', version: 1, kind: 'queue', retentionMs: 7 * DAY }],
    });
    const analysed = await cli(['--state-dir', stateDir, '--json', 'rule', 'analyse', 'new-invoices', '--draft', '-'], {
      stdin: JSON.stringify(draft),
    });
    assert.equal(analysed.code, 0, analysed.stderr);
    t.diagnostic(`rule analyse --draft - --json: ${analysed.stdout.trim()}`);
    const result = JSON.parse(analysed.stdout) as RuleAnalyseResultV1;
    assert.deepEqual(result.analysed, { source: 'draft' });
    assert.deepEqual(
      [result.model.provider, result.model.model, result.model.ran],
      ['openrouter', 'anthropic/claude-sonnet-5.5', true],
    );
    assert.deepEqual(
      result.suggestions.map((entry) => entry.part),
      ['general', 'judge.question'],
    );
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0]?.headers.get('authorization'), `Bearer ${KEYS.openrouter}`);
    assert.equal(analysed.stdout.includes(KEYS.openrouter), false, 'the key is never printed');
    const unknown = await cli(['--state-dir', stateDir, '--json', 'rule', 'analyse', 'no-such-rule']);
    assert.equal(unknown.code, 66, unknown.stderr);
    // From anything but the person's origin — a control client that names none — it is refused before it reads or
    // asks anything (security review of 43e51afb, LOW 3).
    const asked = fake.requests.length;
    await assert.rejects(
      new EventControlClient({ stateDir }).request('rule-analyse', { ruleId: 'new-invoices', draft }),
      (error: unknown) =>
        error instanceof CommsError &&
        error.code === 'APPROVAL_REQUIRED' &&
        (error.details as { reason?: unknown } | undefined)?.reason === 'PERSON_SETUP_ONLY',
    );
    assert.equal(fake.requests.length, asked, 'no model was asked');
  } finally {
    await owner.stop();
    await fake.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('Analyse with its account not enabled in the workflow’s workspace is not run, and no key is read', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store) => {
    const service = new RuleAnalyseService({
      store,
      cipher: PLAIN,
      keyPresence: () => [{ provider: 'openrouter', hasKey: true }],
      keyFor: async () => assert.fail('no key is read'),
      config: configWith({ openrouter: { in: ['northwind'] } }),
      transport: { call: async () => assert.fail('no model is asked') },
      now: () => NOW,
    });
    const { model } = await service.analyse({ ruleId: RULE });
    assert.equal(model.ran, false);
    assert.equal(model.reason, 'AI_ACCOUNT_NOT_ENABLED');
  });
});

test('WS28: Analyse takes the job first, and refuses another not enabled', { skip: WINDOWS_SKIP }, async () => {
  await withStore(async (store) => {
    const asked: string[] = [];
    const configOf = (aiAccounts: unknown) => ({
      load: async () =>
        ({
          inboxes: { 'acme/gmail': { id: ACCOUNT, provider: 'gmail' } },
          accounts: {},
          tenants: { acme: { label: 'Acme', createdAt: 'x', jobs: { analyse: 'anthropic' } } },
          aiAccounts,
        }) as never,
    });
    const serviceOf = (config: ReturnType<typeof configOf>) =>
      new RuleAnalyseService({
        store,
        cipher: PLAIN,
        keyPresence: () => [
          { provider: 'openrouter', hasKey: true },
          { provider: 'anthropic', hasKey: true },
        ],
        keyFor: async ({ tenant, provider }) => {
          asked.push(`${tenant}:${provider}`);
          return null;
        },
        config,
        transport: { call: async () => assert.fail('no model is asked') },
        now: () => NOW,
      });
    const both = serviceOf(configOf({ anthropic: { in: ['acme'] }, openrouter: { in: ['acme'] } }));
    const byJob = await both.analyse({ ruleId: RULE });
    assert.deepEqual(asked, ['acme:anthropic'], 'the job, though OpenRouter comes first, has a key and is enabled');
    assert.equal(byJob.model.provider, 'anthropic');
    const service = serviceOf(configOf({ anthropic: { in: ['acme'] }, openrouter: { in: ['northwind'] } }));
    const named = await service.analyse({ ruleId: RULE, provider: 'openrouter' });
    assert.equal(named.model.ran, false);
    assert.equal(named.model.reason, 'AI_ACCOUNT_NOT_ENABLED');
    assert.deepEqual(asked, ['acme:anthropic'], 'no key read for the one refused');
  });
});

test('WS13: a draft with no accounts takes the workspace named; named against its accounts, no model is asked', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store) => {
    const asked: string[] = [];
    const service = new RuleAnalyseService({
      store,
      cipher: PLAIN,
      keyPresence: () => [{ provider: 'openrouter', hasKey: true }],
      keyFor: async ({ tenant }) => {
        asked.push(String(tenant));
        return null;
      },
      config: configWith({ openrouter: { in: ['acme'] } }),
      transport: { call: async () => assert.fail('no model is asked') },
      now: () => NOW,
    });
    const stored = (await service.analyse({ ruleId: RULE, tenant: 'northwind' })).model;
    assert.equal(stored.reason, 'AI_ACCOUNT_NOT_ENABLED', 'its accounts are in acme, and it was named as northwind');
    assert.deepEqual(asked, []);
    const draft = ruleDocument({ ruleId: 'a-draft', source: { channel: 'gmail', accountIds: [], options: {} } });
    assert.equal((await service.analyse({ ruleId: 'a-draft', draft })).model.reason, 'AI_ACCOUNT_NOT_ENABLED');
    await service.analyse({ ruleId: 'a-draft', draft, tenant: 'acme' });
    assert.deepEqual(asked, ['acme']);
  });
});

test('WS20.3: a draft of a stored workflow can’t carry that workflow’s counts to another workspace’s AI account', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store) => {
    const asked: string[] = [];
    const service = new RuleAnalyseService({
      store,
      cipher: PLAIN,
      keyPresence: () => [{ provider: 'openrouter', hasKey: true }],
      keyFor: async ({ tenant }) => {
        asked.push(String(tenant));
        return null;
      },
      config: configWith({ openrouter: { in: ['northwind'] } }),
      transport: { call: async () => assert.fail('no model is asked') },
      now: () => NOW,
    });
    // The stored workflow is in acme. Its history is what's counted, however the draft says it elsewhere.
    for (const accountIds of [[], ['ibx_NORTHNORTHNORTHN']]) {
      const draft = ruleDocument({ source: { channel: 'gmail', accountIds, options: {} } });
      const { model } = await service.analyse({ ruleId: RULE, draft, tenant: 'northwind' });
      assert.equal(model.ran, false, JSON.stringify(accountIds));
      assert.equal(model.reason, 'AI_ACCOUNT_NOT_ENABLED', JSON.stringify(accountIds));
    }
    assert.deepEqual(asked, [], 'no key read');
    // With no stored workflow there is nothing else to count: the name it was given stands, as before.
    const fresh = ruleDocument({ ruleId: 'a-draft', source: { channel: 'gmail', accountIds: [], options: {} } });
    await service.analyse({ ruleId: 'a-draft', draft: fresh, tenant: 'northwind' });
    assert.deepEqual(asked, ['northwind']);
  });
});

test('WS28: changing Judging changes no approved workflow: nothing that runs reads it', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const root = join(import.meta.dirname, '../src');
  let judging = 0;
  let analysing = 0;
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const text = await readFile(join(entry.parentPath, entry.name), 'utf8');
    judging += (text.match(/\.judging\b/gu) ?? []).length;
    analysing += (text.match(/\.analyse\b(?!\()/gu) ?? []).length;
  }
  assert.equal(judging, 0);
  assert.ok(analysing > 0, 'a control: the same search finds the job that is read');
});

/*
 * A branched workflow (design 2026-10-29-describe-test-bench §4.4): Analyse reads its judge, route and condition steps,
 * counts each step's closed outcomes in the runs of the last 30 days from `workflow_steps`, reads a judge step's number
 * and nothing else of any step's output, and names the step of each suggestion about one.
 */

const STEP_QUESTION = 'Is the sender asking about a bill they sent?';
const AGENTIC = ruleDocument().agentic as Record<string, unknown>;

/** The flow: a condition, a judge, a route by judge, a session, and a wait. Each label is one a model must not see. */
function flowDocument(version = 1, extraSteps: Record<string, unknown> = {}): Record<string, unknown> {
  return ruleDocument({
    version,
    flow: {
      flowVersion: 1,
      start: 'gate-check',
      steps: {
        'gate-check': {
          kind: 'condition',
          label: 'SENTINEL-LABEL',
          when: { path: '/subject', op: 'exists' },
          next: { yes: 'judge-billing', no: 'end' },
        },
        'judge-billing': {
          kind: 'judge',
          label: 'SENTINEL-LABEL',
          ask: { ...AGENTIC, question: STEP_QUESTION, threshold: 0.6 },
          next: { yes: 'pick-project', otherwise: 'end' },
        },
        'pick-project': {
          kind: 'route',
          candidates: [{ projectId: 'prj_one', name: 'One', folders: ['/tmp/one'], worktreeRoot: null }],
          by: ['judge'],
          judge: { ...AGENTIC, question: 'Never asked as written.' },
          inputs: ['/subject'],
          next: { chosen: 'begin', otherwise: 'end' },
        },
        begin: {
          kind: 'start-session',
          in: { project: 'pick-project' },
          provider: 'claude',
          mode: 'manual',
          next: { started: 'hold-on' },
        },
        'hold-on': { kind: 'wait', for: { turnEnd: 'begin' }, timeoutMs: DAY, next: {} },
        ...extraSteps,
      },
      limits: {
        runsPerHour: 10,
        concurrentRuns: 2,
        sessionsPerHour: 2,
        worktreesPerDay: 5,
        linearWritesPerHour: 30,
        eventsPerHour: 120,
        runMs: 3 * DAY,
      },
    },
  });
}

let runs = 0;

/** One run of the workflow, on a decision of its own, and the steps it settled: id → [outcome, output]. */
function seedRun(
  store: EventDatabase,
  input: {
    readonly version?: number;
    readonly startedAt?: number;
    readonly item?: 'open' | 'done' | 'dismissed';
    readonly steps: Readonly<Record<string, readonly [string, unknown]>>;
  },
): void {
  const startedAt = input.startedAt ?? NOW - DAY;
  const { decisionId, eventId } = seedDecision(store, {
    observedAt: startedAt,
    outcome: 'matched',
    ...(input.item === undefined ? {} : { item: input.item }),
  });
  runs += 1;
  const runId = `wfr_${String(runs).padStart(26, '0')}`;
  store.database
    .prepare(
      `INSERT INTO workflow_runs (id, decision_id, rule_id, rule_version, account_id, event_id, state, started_at,
         updated_at, expires_at, switch_generation)
       VALUES (?, ?, ?, ?, ?, ?, 'done', ?, ?, ?, 1)`,
    )
    .run(runId, decisionId, RULE, input.version ?? 1, ACCOUNT, eventId, startedAt, startedAt, startedAt + 3 * DAY);
  for (const [stepId, [outcome, output]] of Object.entries(input.steps))
    store.database
      .prepare(
        `INSERT INTO workflow_steps (run_id, step_id, state, outcome, output, settled_at)
         VALUES (?, ?, 'done', ?, ?, ?)`,
      )
      .run(runId, stepId, outcome, JSON.stringify(output), startedAt + 1_000);
}

/** A judge step's output, as steps/judge.ts settles it — with words beside it here, which must never be read. */
const judged = (score: unknown) => ({ score, leaked: SENTINELS.body });
/** A route's output: the project's name is the person's words; this one stands for words that must not be read. */
const routed = { project: 'prj_one', projectName: SENTINELS.name, reason: 'judge', score: 0.9, profileHash: null };

async function withFlowStore(work: (store: EventDatabase) => Promise<void>, document = flowDocument()): Promise<void> {
  const stateDir = await shortTempDir('aev-analyse-flow-');
  const store = await openEventDatabase({ stateDir });
  try {
    storeRule(store, document);
    // A later version where judge-billing was a condition: its runs are not that judge's.
    storeRule(
      store,
      ruleDocument({
        version: 2,
        flow: {
          ...(flowDocument().flow as Record<string, unknown>),
          steps: {
            ...((flowDocument().flow as Record<string, unknown>).steps as Record<string, unknown>),
            'judge-billing': { kind: 'condition', when: { path: '/subject', op: 'exists' }, next: {} },
          },
        },
      }),
      'superseded',
    );
    const passed = (score: number, item?: 'done' | 'dismissed') =>
      seedRun(store, {
        ...(item === undefined ? {} : { item }),
        steps: {
          'gate-check': ['yes', {}],
          'judge-billing': ['yes', judged(score)],
          'pick-project': ['chosen', routed],
          'hold-on': ['completed', { for: 'turn-end', reported: SENTINELS.snippet }],
        },
      });
    passed(0.91, 'done');
    passed(0.86, 'done');
    passed(0.74, 'dismissed');
    passed(0.71, 'dismissed');
    seedRun(store, { steps: { 'gate-check': ['yes', {}], 'judge-billing': ['no', judged(0.2)] } });
    // A number that is not one is not read.
    seedRun(store, { steps: { 'gate-check': ['yes', {}], 'judge-billing': ['unsure', judged(SENTINELS.subject)] } });
    // Older than 30 days, and a run of version 2, whose judge-billing was another kind: neither is counted.
    seedRun(store, { startedAt: NOW - 40 * DAY, steps: { 'gate-check': ['no', {}] } });
    seedRun(store, { version: 2, steps: { 'gate-check': ['yes', {}], 'judge-billing': ['no', {}] } });
    await work(store);
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

test('ANALYSE-FLOW: each step’s answers are counted from its runs, a judge step’s number alone is read, and each suggestion names its step', {
  skip: WINDOWS_SKIP,
}, async (t) => {
  await withFlowStore(async (store) => {
    const result = await service(store).analyse({ ruleId: RULE });
    t.diagnostic(`rule analyse (a flow): ${JSON.stringify(result)}`);
    assert.deepEqual(result.counts.steps, [
      { step: 'gate-check', kind: 'condition', runs: 7, outcomes: { yes: 7, no: 0 }, lowest: null, highest: null },
      {
        step: 'judge-billing',
        kind: 'judge',
        runs: 6,
        outcomes: { yes: 4, no: 1, unsure: 1 },
        lowest: 0.2,
        highest: 0.91,
      },
      {
        step: 'pick-project',
        kind: 'route',
        runs: 4,
        outcomes: { chosen: 4, none: 0, unsure: 0 },
        lowest: null,
        highest: null,
      },
    ]);
    const stepped = result.suggestions.filter((entry) => entry.step !== undefined);
    assert.deepEqual(
      stepped.map((entry) => [entry.step, entry.part, entry.before, entry.after]),
      [
        ['gate-check', 'general', null, null],
        ['judge-billing', 'judge.threshold', 'yes at 0.6, if unsure drop', 'yes at 0.8, if unsure drop'],
      ],
    );
    assert.match(stepped[0]?.why ?? '', /^This condition said yes on every one of the 7 runs/u);
    assert.deepEqual(stepped[1]?.evidence, {
      by: 'counts',
      windowDays: 30,
      kept: 2,
      dismissed: 2,
      lowestKept: 0.86,
      highestDismissed: 0.74,
      threshold: 0.6,
    });
    // Not one word of a step's output: no route's project name, no session's word, nothing beside a judge's number.
    const text = JSON.stringify(result);
    for (const value of Object.values(SENTINELS))
      assert.equal(text.includes(value), false, `the result holds no ${value}`);
    assert.equal(text.includes('SENTINEL-LABEL'), false);
    // The model's parts: the top's three, then the judge step's question — never the route's written one.
    assert.deepEqual(
      result.model.parts.map((part) => [part.part, part.at]),
      [
        ['judge.question', {}],
        ['session.context', { targetId: 'billing-session', contextIndex: 0 }],
        ['linear.title', { targetId: 'billing-issue' }],
        ['judge.question', { step: 'judge-billing' }],
      ],
    );
    assert.equal(result.model.partsLeftOut, undefined, 'none was left out');
    // A straight workflow's result has no steps at all, as before.
    const straight = await service(store).analyse({ ruleId: RULE, draft: ruleDocument() });
    assert.equal(straight.counts.steps, undefined);
  });
});

test('ANALYSE-FLOW: a judge step’s question goes to the model with its own judge and counts, never its id or label, and the cap holds', {
  skip: WINDOWS_SKIP,
}, async () => {
  const fake = await startFakeModelProvider();
  try {
    // Three more judge steps no path reaches: seven parts in all, and the last, by id, is left out.
    const extra = Object.fromEntries(
      ['zeta-one', 'zeta-two', 'zeta-three'].map((id, index) => [
        id,
        { kind: 'judge', label: 'SENTINEL-LABEL', ask: { ...AGENTIC, question: `Is it number ${index}?` }, next: {} },
      ]),
    );
    await withFlowStore(
      async (store) => {
        fake.respond((request) => {
          const user = JSON.parse(
            ((request.body.messages as { content: string }[])[1] as { content: string }).content,
          ) as { now: string };
          return httpResponse(200, openRouterAnswer(suggestion(`${user.now.slice(0, -1)}, today?`)));
        });
        const result = await service(store, { keys: ['openrouter'], fake }).analyse({ ruleId: RULE });
        assert.equal(fake.requests.length, 6, 'six calls at most, the top’s and the steps’ together');
        assert.equal(result.model.partsLeftOut, 1);
        assert.deepEqual(
          result.model.parts.map((part) => part.at.step ?? 'top'),
          ['top', 'top', 'top', 'judge-billing', 'zeta-one', 'zeta-three'],
        );
        const step = result.suggestions.find(
          (entry) => entry.step === 'judge-billing' && entry.evidence.by === 'model',
        );
        assert.deepEqual(
          { ...step, why: undefined },
          {
            part: 'judge.question',
            step: 'judge-billing',
            before: STEP_QUESTION,
            after: 'Is the sender asking about a bill they sent, today?',
            why: undefined,
            evidence: {
              by: 'model',
              provider: 'openrouter',
              model: 'anthropic/claude-sonnet-5.5',
              step: 'judge-billing',
            },
          },
        );
        // The calls run side by side: the one for the step is the one whose text is its question.
        const users = fake.requests.map(
          (request) =>
            JSON.parse(((request.body.messages as { content: string }[])[1] as { content: string }).content) as {
              rule: { judge: { question: string; yesAt: number } };
              now: string;
              counts: { step?: Record<string, unknown> };
            },
        );
        const user = users.find((each) => each.now === STEP_QUESTION);
        assert.ok(user !== undefined);
        assert.equal(user.now, STEP_QUESTION);
        assert.deepEqual(user.rule.judge, {
          question: STEP_QUESTION,
          looksAt: ['/subject'],
          yesAt: 0.6,
          ifUnsure: 'leave it out',
        });
        assert.deepEqual(user.counts.step, {
          kind: 'judge',
          runs: 6,
          outcomes: { yes: 4, no: 1, unsure: 1 },
          lowest: 0.2,
          highest: 0.91,
        });
        for (const request of fake.requests) {
          for (const never of ['judge-billing', 'gate-check', 'pick-project', 'zeta-', 'SENTINEL-LABEL', 'Never asked'])
            assert.equal(request.raw.includes(never), false, `a model request holds ${never}`);
          for (const [what, value] of Object.entries(SENTINELS))
            assert.equal(request.raw.includes(value), false, `a model request holds the message's ${what}`);
        }
      },
      flowDocument(1, extra),
    );
  } finally {
    await fake.close();
  }
});
