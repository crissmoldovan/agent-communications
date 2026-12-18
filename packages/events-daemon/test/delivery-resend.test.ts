import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { CommsError, canonicalJson, sha256Hex } from '@agentcomms/core';
import { B3OperatorControl } from '../src/runtime/b3-operator-control.ts';
import { claimDeliveryInTransaction } from '../src/runtime/delivery-claim.ts';
import { JudgeSetupService, PERSON_SETUP_ORIGINS } from '../src/runtime/judge-setup.ts';
import { shortenB2DeadLetterDeadlines } from '../src/runtime/phase-d-b2-retention.ts';
import { classifyWebhookResponseStatus, settleWebhookOutcome } from '../src/runtime/webhook-dispatcher.ts';
import { WriterQuiescer } from '../src/runtime/writer-quiescer.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * Sending again a webhook delivery that gave up (screens rework §8; events design D7's note of 2026-11-16): the person's
 * act, one more try now, which lengthens nothing and is refused from every origin but the person's.
 */

const NOW = 1_000_000;
const DELIVERY_DEADLINE = NOW + 3_600_000;
const DEAD_LETTER_DEADLINE = NOW + 1_800_000;

type State = 'queued' | 'retryable' | 'disclosing' | 'dead-lettered' | 'delivered';

function seed(
  store: EventDatabase,
  input: {
    readonly id: string;
    readonly state?: State;
    readonly kind?: 'webhook' | 'dry-run';
    readonly retained?: boolean;
    readonly expiresAt?: number;
    readonly deadLetterExpiresAt?: number | null;
    readonly attempts?: number;
  },
): void {
  const kind = input.kind ?? 'webhook';
  const target =
    kind === 'webhook'
      ? {
          targetId: 'target-resend',
          version: 1,
          kind: 'webhook',
          url: { kind: 'plain', value: 'https://receiver.invalid:443/events' },
          approvedAddressSet: ['192.0.2.10'],
          signing: 'standard-webhooks',
          ordering: 'strict',
          retryLimit: 5,
          representation: 'plain',
        }
      : { targetId: 'target-resend', version: 1, kind: 'dry-run', retentionMs: 86_400_000 };
  const rule = canonicalJson({
    ruleId: 'rule-resend',
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: ['acc-resend'],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    targets: [target],
    subscribers: [],
    judges: [],
    retention: { deadLetterMs: 1_800_000 },
  });
  const state = input.state ?? 'dead-lettered';
  const deadLettered = state === 'dead-lettered';
  store.immediate(() => {
    store.database.prepare('UPDATE event_settings SET enabled = 1, switch_generation = 7 WHERE singleton = 1').run();
    store.database
      .prepare(
        `INSERT OR IGNORE INTO rule_versions
         (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
         VALUES ('rule-resend@1', 'rule-resend', 1, ?, ?, 'active', 'approval-resend', 'activation-resend', 1)`,
      )
      .run(rule, sha256Hex(rule));
    const targetDocument = canonicalJson(target);
    store.database
      .prepare(
        'INSERT OR IGNORE INTO target_versions (id, target_id, version, document, digest) VALUES (?, ?, 1, ?, ?)',
      )
      .run('target-resend@1', 'target-resend', targetDocument, sha256Hex(targetDocument));
    store.database
      .prepare(
        `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at)
         VALUES (?, ?, 'gmail.message.received', 1, 'acc-resend', ?, 1, 1, 1)`,
      )
      .run(`event-${input.id}`, store.installationId, input.id);
    store.database
      .prepare(
        `INSERT INTO decisions
         (id, event_id, account_id, rule_id, rule_version, outcome, metadata_expires_at, metadata_state)
         VALUES (?, ?, 'acc-resend', 'rule-resend', 1, 'deliver', 9999999999999, 'retained')`,
      )
      .run(`decision-${input.id}`, `event-${input.id}`);
    store.database
      .prepare(
        `INSERT INTO deliveries
         (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version,
          encrypted_record, attempts, next_at, expires_at, state, switch_generation, dead_lettered_at, dead_letter_expires_at,
          last_error_code, last_status)
         VALUES (?, ?, 'acc-resend', 'rule-resend', 1, ?, 'target-resend', 1, ?, ?, NULL, ?, ?, 7, ?, ?, 'HTTP_NON_SUCCESS', 500)`,
      )
      .run(
        input.id,
        `decision-${input.id}`,
        `${kind}:target-resend:1`,
        input.retained === false ? null : Buffer.from([1, 2, 3]),
        input.attempts ?? 5,
        input.expiresAt ?? DELIVERY_DEADLINE,
        state,
        deadLettered ? NOW - 1_000 : null,
        deadLettered
          ? input.deadLetterExpiresAt === undefined
            ? DEAD_LETTER_DEADLINE
            : input.deadLetterExpiresAt
          : null,
      );
    // A cap charge already made by its first try: sending it again charges none.
    store.database
      .prepare('INSERT INTO delivery_cap_charges (delivery_id, rule_id, rule_version, charged_at) VALUES (?, ?, 1, ?)')
      .run(input.id, 'rule-resend', NOW - 5_000);
  });
}

interface Row {
  readonly state: string;
  readonly attempts: number;
  readonly next_at: number | null;
  readonly expires_at: number;
  readonly dead_lettered_at: number | null;
  readonly dead_letter_expires_at: number | null;
  readonly retained: number;
  readonly rule_version: number;
  readonly target_version: number;
  readonly switch_generation: number;
}

function row(store: EventDatabase, id: string): Row {
  return store.database
    .prepare(
      `SELECT state, attempts, next_at, expires_at, dead_lettered_at, dead_letter_expires_at,
              encrypted_record IS NOT NULL AS retained, rule_version, target_version, switch_generation
         FROM deliveries WHERE id = ?`,
    )
    .get(id) as unknown as Row;
}

/** The owner's fence, as the delivery controls use it: it owns the one IMMEDIATE transaction its work runs in. */
function control(
  store: EventDatabase,
  fence: (input: Record<string, unknown>) => void = () => undefined,
  now = NOW,
): B3OperatorControl {
  return new B3OperatorControl({
    store,
    ports: {
      quiescer: new WriterQuiescer(),
      withDeliveryWriteFence: async (input: Record<string, unknown>, work: () => unknown) => {
        fence(input);
        return store.immediate(work);
      },
    } as never,
    now: () => now,
  });
}

async function withStore(prefix: string, body: (store: EventDatabase) => Promise<void>): Promise<void> {
  const stateDir = await shortTempDir(prefix);
  try {
    const store = await openEventDatabase({ stateDir });
    try {
      await body(store);
    } finally {
      store.close();
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
}

test(
  'a webhook delivery that gave up is sent again once, now, through the shared delivery fence, lengthening nothing',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withStore('aev-resend-ok-', async (store) => {
      seed(store, { id: 'gave-up' });
      const before = row(store, 'gave-up');
      const fenced: Record<string, unknown>[] = [];
      const result = await control(store, (input) => fenced.push(input)).resendDelivery('gave-up');
      assert.deepEqual(result, { kind: 'delivery-resent', deliveryId: 'gave-up', nextAt: NOW });
      assert.equal(fenced.length, 1, 'it enters the one fence every live authority is checked again in');
      assert.equal(fenced[0]?.ruleId, 'rule-resend');
      assert.equal(fenced[0]?.targetId, 'target-resend');
      assert.equal(fenced[0]?.switchGeneration, 7);
      const after = row(store, 'gave-up');
      assert.equal(after.state, 'retryable');
      assert.equal(after.next_at, NOW, 'due now');
      assert.equal(after.attempts, before.attempts, 'its attempts are kept: a failure gives up again at once');
      assert.equal(after.expires_at, Math.min(DELIVERY_DEADLINE, DEAD_LETTER_DEADLINE), 'the earlier deadline');
      assert.ok(after.expires_at <= before.expires_at, 'its delivery deadline is never lengthened');
      assert.equal(after.dead_letter_expires_at, before.dead_letter_expires_at, 'its dead-letter deadline is kept');
      assert.equal(after.dead_lettered_at, before.dead_lettered_at);
      assert.equal(after.retained, 1, 'the same retained payload, never remapped');
      assert.equal(after.rule_version, before.rule_version);
      assert.equal(after.target_version, before.target_version);
      assert.equal(after.switch_generation, before.switch_generation);
    }),
);

test(
  'the one more try that fails gives up again at once, keeping its first dead-letter deadline',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withStore('aev-resend-fail-', async (store) => {
      seed(store, { id: 'once-more', attempts: 5 });
      await control(store).resendDelivery('once-more');
      const claimed = claimDeliveryInTransaction({
        store,
        deliveryId: 'once-more',
        now: NOW + 10,
        leaseMs: 60_000,
        newAttemptId: () => 'attempt-again',
        newLeaseToken: () => 'lease-again',
      });
      assert.equal(claimed.kind, 'claimed', 'the dispatcher takes it at once, with no new cap charge');
      if (claimed.kind !== 'claimed') return;
      settleWebhookOutcome({ store, claim: claimed.claim, outcome: classifyWebhookResponseStatus(500), now: NOW + 20 });
      const after = row(store, 'once-more');
      assert.equal(after.state, 'dead-lettered', 'one try, then it gives up again: no automatic tries follow');
      assert.equal(after.attempts, 6);
      assert.equal(after.dead_letter_expires_at, DEAD_LETTER_DEADLINE, 'its first dead-letter deadline, not a new one');
      assert.equal(after.dead_lettered_at, NOW - 1_000);
      const charges = store.database
        .prepare('SELECT count(*) AS count FROM delivery_cap_charges WHERE delivery_id = ?')
        .get('once-more') as { count: number };
      assert.equal(charges.count, 1, 'sending again uses no more of the rate cap');
    }),
);

test(
  'a delivery is sent again once only: a second resend is refused, and its tries never pass its retry limit by more than one',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withStore('aev-resend-once-', async (store) => {
      const RETRY_LIMIT = 5;
      seed(store, { id: 'only-once', attempts: RETRY_LIMIT });
      const owner = control(store);
      await owner.resendDelivery('only-once');
      const resentAt = store.database.prepare('SELECT resent_at FROM deliveries WHERE id = ?').get('only-once') as {
        resent_at: number | null;
      };
      assert.equal(resentAt.resent_at, NOW, 'the same transaction records when it was sent again');
      // While its one more try waits, and after it fails and gives up again, each further resend is refused: the
      // review's probe made 4 resends give 4 tries, attempts 9 against a limit of 5, on one cap charge.
      const refusedNow = row(store, 'only-once');
      await assert.rejects(
        () => owner.resendDelivery('only-once'),
        (error: unknown) =>
          error instanceof CommsError &&
          error.code === 'APPROVAL_VOID' &&
          (error.details as { reason?: unknown } | undefined)?.reason === 'DELIVERY_ALREADY_RESENT' &&
          /already sent again once/u.test(error.message),
      );
      assert.deepEqual(row(store, 'only-once'), refusedNow, 'a refusal changes nothing');
      for (let round = 0; round < 3; round += 1) {
        const claimed = claimDeliveryInTransaction({
          store,
          deliveryId: 'only-once',
          now: NOW + 10 + round,
          leaseMs: 60_000,
          newAttemptId: () => `attempt-${round}`,
          newLeaseToken: () => `lease-${round}`,
        });
        if (claimed.kind === 'claimed')
          settleWebhookOutcome({
            store,
            claim: claimed.claim,
            outcome: classifyWebhookResponseStatus(500),
            now: NOW + 20 + round,
          });
        await assert.rejects(() => owner.resendDelivery('only-once'), /already sent again once/u);
      }
      const after = row(store, 'only-once');
      assert.equal(after.state, 'dead-lettered');
      assert.ok(after.attempts <= RETRY_LIMIT + 1, `attempts ${after.attempts} pass the retry limit by at most one`);
      assert.equal(after.attempts, RETRY_LIMIT + 1);
      const charges = store.database
        .prepare('SELECT count(*) AS count FROM delivery_cap_charges WHERE delivery_id = ?')
        .get('only-once') as { count: number };
      assert.equal(charges.count, 1);
    }),
);

test(
  'only a webhook dead letter still kept, inside both deadlines, can be sent again; a refusal changes nothing',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withStore('aev-resend-refused-', async (store) => {
      const cases: readonly [string, Parameters<typeof seed>[1], RegExp][] = [
        ['queued', { id: 'queued', state: 'queued' }, /only a delivery that gave up/u],
        ['retryable', { id: 'retryable', state: 'retryable' }, /only a delivery that gave up/u],
        ['disclosing', { id: 'disclosing', state: 'disclosing' }, /only a delivery that gave up/u],
        ['delivered', { id: 'delivered', state: 'delivered' }, /only a delivery that gave up/u],
        ['dropped', { id: 'dropped', retained: false }, /what this delivery kept is gone/u],
        ['dead letter ended', { id: 'ended', deadLetterExpiresAt: NOW }, /reached its end/u],
        ['delivery deadline passed', { id: 'late', expiresAt: NOW }, /retention deadline has passed/u],
      ];
      for (const [name, input, message] of cases) {
        seed(store, input);
        const before = row(store, input.id);
        await assert.rejects(
          () => control(store).resendDelivery(input.id),
          (error: unknown) =>
            error instanceof CommsError && error.code === 'APPROVAL_VOID' && message.test(error.message),
          name,
        );
        assert.deepEqual(row(store, input.id), before, `${name}: nothing changed`);
      }
    }),
);

test('a dry-run target’s delivery and a subscriber’s event delivery are not sent again', { skip: WINDOWS_SKIP }, () =>
  withStore('aev-resend-kinds-', async (store) => {
    seed(store, { id: 'dry', kind: 'dry-run' });
    await assert.rejects(() => control(store).resendDelivery('dry'), /webhook delivery that gave up/u);
    assert.equal(row(store, 'dry').state, 'dead-lettered');
    await assert.rejects(
      () => control(store).resendDelivery('wfe_0123456789abcdefghjkmnpqrs:events-dashboard'),
      /webhook delivery that gave up/u,
    );
  }),
);

test('a fence that refuses leaves the dead letter as it was', { skip: WINDOWS_SKIP }, () =>
  withStore('aev-resend-fence-', async (store) => {
    seed(store, { id: 'fenced' });
    const before = row(store, 'fenced');
    await assert.rejects(
      () =>
        control(store, () => {
          throw new CommsError('APPROVAL_VOID', 'the bound workflow version was revoked');
        }).resendDelivery('fenced'),
      /revoked/u,
    );
    assert.deepEqual(row(store, 'fenced'), before);
  }),
);

test('delivery retry, the tool an agent has, still refuses a delivery that gave up', { skip: WINDOWS_SKIP }, () =>
  withStore('aev-resend-retry-', async (store) => {
    seed(store, { id: 'agent-tries' });
    await assert.rejects(
      () => control(store).handle({ operation: 'retryDelivery', args: { deliveryId: 'agent-tries' } }),
      /only a retryable delivery may be scheduled again/u,
    );
    assert.equal(row(store, 'agent-tries').state, 'dead-lettered');
  }),
);

test(
  'a dead-letter tightening shortens a resent delivery’s kept deadline and its try, never lengthening them',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withStore('aev-resend-tighten-', async (store) => {
      seed(store, { id: 'tightened' });
      await control(store).resendDelivery('tightened');
      store.immediate(() =>
        shortenB2DeadLetterDeadlines(store.database, {
          ruleId: 'rule-resend',
          ruleVersions: [1],
          durationMs: 600_000,
          at: NOW + 1,
        }),
      );
      const shortened = row(store, 'tightened');
      assert.equal(shortened.state, 'retryable');
      assert.equal(shortened.dead_letter_expires_at, NOW - 1_000 + 600_000);
      assert.equal(shortened.expires_at, NOW - 1_000 + 600_000);
      // Past the new bound, it ends and what it kept is purged.
      store.immediate(() =>
        shortenB2DeadLetterDeadlines(store.database, {
          ruleId: 'rule-resend',
          ruleVersions: [1],
          durationMs: 1_000,
          at: NOW + 1,
        }),
      );
      const ended = row(store, 'tightened');
      assert.equal(ended.state, 'retention-expired');
      assert.equal(ended.retained, 0);
    }),
);

/** The person's setup service with only what sending again needs; the operator stands in as B3's owner service. */
function personService(
  store: EventDatabase,
  audit: Record<string, unknown>[],
  resend: (deliveryId: string) => Promise<unknown>,
  testProfile = false,
): JudgeSetupService {
  return new JudgeSetupService({
    store,
    b3: { handle: async () => undefined, resendDelivery: resend },
    activations: {} as never,
    secrets: {} as never,
    quiescer: new WriterQuiescer(),
    audit: { append: async (line: Record<string, unknown>) => void audit.push(line) } as never,
    testProfile: () => testProfile,
  });
}

test(
  'sending again is refused from every origin but the person’s, and each answer is audited by its id alone',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withStore('aev-resend-origin-', async (store) => {
      const audit: Record<string, unknown>[] = [];
      const sent: string[] = [];
      const service = personService(store, audit, async (id) => {
        sent.push(id);
        return { kind: 'delivery-resent', deliveryId: id, nextAt: NOW };
      });
      for (const origin of [
        undefined,
        'events-cli',
        'events-mcp',
        'interactive-terminal',
        'app',
        'person-setup:forged',
      ]) {
        await assert.rejects(
          () => service.resendDelivery({ deliveryId: 'gave-up' }, origin),
          (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_REQUIRED',
          String(origin),
        );
      }
      await assert.rejects(
        () => service.resendDelivery({ deliveryId: 'gave-up' }, PERSON_SETUP_ORIGINS.desktopAppUnattested),
        (error: unknown) =>
          error instanceof CommsError &&
          (error.details as { reason?: unknown } | undefined)?.reason === 'ORIGIN_UNATTESTED' &&
          /delivery resend gave-up/u.test(error.message),
      );
      await assert.rejects(
        () => service.resendDelivery({ deliveryId: 'gave-up' }, PERSON_SETUP_ORIGINS.desktopAppTestBuild),
        (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_REQUIRED',
        'the test build sends again only in its own test profile',
      );
      assert.deepEqual(sent, [], 'nothing was sent again for a refused origin');
      for (const origin of [PERSON_SETUP_ORIGINS.desktopApp, PERSON_SETUP_ORIGINS.terminal]) {
        assert.deepEqual(await service.resendDelivery({ deliveryId: 'gave-up' }, origin), {
          kind: 'delivery-resent',
          deliveryId: 'gave-up',
          nextAt: NOW,
        });
      }
      assert.deepEqual(sent, ['gave-up', 'gave-up']);
      // Bad words are the caller's: refused before the origin, and before anything is sent.
      await assert.rejects(
        () => service.resendDelivery({ deliveryId: '-x' }, PERSON_SETUP_ORIGINS.desktopApp),
        /USAGE|not a delivery id/u,
      );
      await assert.rejects(
        () =>
          service.resendDelivery(
            { deliveryId: 'gave-up', caller: { sessionId: 'x' } },
            PERSON_SETUP_ORIGINS.desktopApp,
          ),
        /only the delivery id/u,
      );
      const lines = audit.filter((line) => line.operation === 'events.deliveryResend');
      assert.equal(lines.length, 10);
      for (const line of lines) {
        const ids = line.ids as Record<string, unknown>;
        assert.equal(ids.deliveryId, 'gave-up');
        for (const key of Object.keys(ids))
          assert.ok(['deliveryId', 'approvedBy', 'originCheck'].includes(key), `an audit line names ${key}`);
      }
      assert.deepEqual(
        lines.map((line) => line.outcome),
        ['refused', 'refused', 'refused', 'refused', 'refused', 'refused', 'refused', 'refused', 'ok', 'ok'],
      );
      assert.equal(lines.at(-2)?.surface, 'app');
      assert.equal(lines.at(-1)?.surface, 'cli');
    }),
);
