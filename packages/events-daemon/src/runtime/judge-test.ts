import { CommsError, canonicalJson } from '@agentcomms/core';
import { TEST_CLOUD_EVENT } from '@agentcomms/events';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { canonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { subscriptionRouteOfJudge } from '../domain/judge-routes.ts';
import {
  assertLayaJudgeKindAvailable,
  type CanonicalJudgeDocument,
  type LayaJudgeDocument,
  layaEnablementInputsFor,
} from '../domain/judges.ts';
import { EventDomainError, isHostedJudgeKind, JUDGE_KIND_LAYA } from '../domain/lifecycle.ts';
import type { EventDatabase } from '../store/database.ts';
import type { HostedJudgeKeyFor } from './ai-keys.ts';
import {
  assertPendingRuleJudgeTestAuthority,
  type PendingRuleJudgeTestAuthority,
} from './b3-pending-rule-judge-test.ts';
import {
  finalizeJudgeTransportRefusal,
  JudgeBudgetError,
  JudgeReservationIoGate,
  reserveJudgeTest,
  settleJudgeWork,
} from './judge-budget.ts';
import { type HostedJudgeCredential, JudgeTransport } from './judge-transport.ts';
import { layaJudgeExecutorFor } from './laya/worker-supervisor.ts';
import { type LocalModelCheck, prepareJudgeRequestHere } from './local-judge-check.ts';
import {
  prepareSubscriptionJudgementHere,
  SUBSCRIPTION_JUDGE_RUNNER,
  type SubscriptionJudgeRunner,
} from './subscription-judge.ts';
import type { EventTaintRecorder } from './untrusted.ts';

const TEST_ACCOUNT_ID = 'synthetic-judge-test';
const TEST_EVENT_ID = 'agentcomms-test-v1';
const TEST_QUESTION_NAME = 'judge-test';

interface ActiveRuleAuthority {
  readonly ruleId: string;
  readonly ruleVersion: number;
  /** The authority rule's trigger accounts: a judge test has no run, so these say which workspace it is in. */
  readonly accountIds: readonly string[];
  readonly judge: CanonicalJudgeDocument;
  readonly question: string;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
}

type JudgeTestAuthority = ActiveRuleAuthority | PendingRuleJudgeTestAuthority;

export type JudgeTestResult =
  | {
      readonly kind: 'completed';
      readonly judgeId: string;
      readonly version: number;
      readonly value: number;
      readonly valueLabel: 'probability' | 'uncalibrated-score';
      readonly reservationId: string;
    }
  | {
      readonly kind: 'refused';
      readonly judgeId: string;
      readonly version: number;
      readonly code: string;
    }
  | {
      readonly kind: 'deferred';
      readonly judgeId: string;
      readonly version: number;
      readonly code: string;
      readonly reservationId: string;
    };

function sameJudge(left: CanonicalJudgeDocument, judgeId: string, version: number): boolean {
  return left.judgeId === judgeId && left.version === version;
}

/**
 * Finds the immutable active rule that grants an ordinary judge test.  A caller cannot choose a prompt, input path,
 * event body or unapproved judge merely by presenting an otherwise valid judge id/version.
 */
function activeRuleAuthority(
  database: EventDatabase['database'],
  judgeId: string,
  version: number,
): ActiveRuleAuthority {
  const rows = database
    .prepare(
      `SELECT rule.rule_id, rule.version, rule.document
         FROM active_versions AS active
         JOIN rule_versions AS rule
           ON active.kind = 'rule' AND active.object_id = rule.rule_id AND active.version = rule.version
        ORDER BY rule.rule_id, rule.version`,
    )
    .all() as Array<{ rule_id: string; version: number; document: string }>;
  for (const row of rows) {
    let rule: CanonicalFullRuleDocument;
    try {
      rule = canonicalFullRuleDocument(JSON.parse(row.document));
    } catch {
      continue;
    }
    const agentic = rule.agentic;
    if (agentic === undefined || !sameJudge(agentic.judge, judgeId, version)) continue;
    return {
      ruleId: row.rule_id,
      ruleVersion: row.version,
      accountIds: rule.source.accountIds,
      judge: agentic.judge,
      question: agentic.question,
      maxInputTokens: agentic.maxInputTokens,
      maxOutputTokens: agentic.maxOutputTokens,
    };
  }
  throw new JudgeBudgetError('JUDGE_AUTHORITY_CHANGED', 'no active workflow grants this exact judge test');
}

/**
 * A live Laya judge version where this release or platform does not offer Laya: Laya's own closed reason (the
 * placeholder lock's `E2_EXTERNAL_REFERENCE_BLOCKED`, or the platform's or the sandbox's), read from the database's
 * own Laya inputs as a rule naming one is (E2 Task 10a). Undefined for any other judge, and wherever Laya is offered.
 */
function unofferedLayaJudge(
  database: EventDatabase['database'],
  input: { readonly judgeId: string; readonly version: number },
): string | undefined {
  const row = database
    .prepare('SELECT document FROM judge_versions WHERE judge_id = ? AND version = ? AND revoked_at IS NULL')
    .get(input.judgeId, input.version) as { document: string } | undefined;
  if (row === undefined) return undefined;
  let kind: unknown;
  try {
    kind = (JSON.parse(row.document) as { readonly kind?: unknown }).kind;
  } catch {
    return undefined;
  }
  if (kind !== JUDGE_KIND_LAYA) return undefined;
  try {
    assertLayaJudgeKindAvailable(layaEnablementInputsFor(database));
    return undefined;
  } catch (error) {
    if (error instanceof EventDomainError) return error.code;
    throw error;
  }
}

function switchGeneration(database: EventDatabase['database']): number {
  const row = database.prepare('SELECT switch_generation FROM event_settings WHERE singleton = 1').get() as
    | { switch_generation: number }
    | undefined;
  return row?.switch_generation ?? 0;
}

function refusal(
  judgeId: string,
  version: number,
  error: unknown,
): Extract<JudgeTestResult, { readonly kind: 'refused' }> {
  const code =
    error instanceof JudgeBudgetError ? error.code : error instanceof CommsError ? error.code : 'JUDGE_TEST_REFUSED';
  return { kind: 'refused', judgeId, version, code };
}

/**
 * Runs the one content-free synthetic judge test through the ordinary taint → durable reservation → sealed
 * transport → settlement path.  It deliberately has no caller-provided state, field selector or prompt override.
 */
export class JudgeTestControl {
  readonly #store: EventDatabase;
  readonly #taint: EventTaintRecorder;
  readonly #transport: JudgeTransport;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #judgeAccount: (input: {
    readonly accountIds: readonly string[];
    readonly judge: CanonicalJudgeDocument;
  }) => Promise<void>;
  readonly #hostedApiKeyFor: HostedJudgeKeyFor;
  readonly #localModels: Pick<LocalModelCheck, 'staysHere'> | undefined;
  readonly #subscriptions: Pick<SubscriptionJudgeRunner, 'execute'>;

  constructor(input: {
    readonly store: EventDatabase;
    readonly taint: EventTaintRecorder;
    readonly transport?: JudgeTransport | undefined;
    readonly now?: (() => number) | undefined;
    readonly newId?: (() => string) | undefined;
    /** Whether this judge's AI account is enabled in the authority rule's workspace (WS20.3). */
    readonly judgeAccount: (input: {
      readonly accountIds: readonly string[];
      readonly judge: CanonicalJudgeDocument;
    }) => Promise<void>;
    readonly hostedApiKeyFor?: HostedJudgeKeyFor | undefined;
    /** What a local judge's server says of its model, asked before the test's question goes to it. */
    readonly localModels?: Pick<LocalModelCheck, 'staysHere'> | undefined;
    /** What runs a judge on the person's own subscription (owner decision 2026-11-18): the owner process's one. */
    readonly subscriptions?: Pick<SubscriptionJudgeRunner, 'execute'> | undefined;
  }) {
    this.#store = input.store;
    this.#taint = input.taint;
    this.#transport = input.transport ?? new JudgeTransport();
    this.#now = input.now ?? Date.now;
    this.#newId = input.newId ?? (() => crypto.randomUUID());
    this.#judgeAccount = input.judgeAccount;
    this.#hostedApiKeyFor = input.hostedApiKeyFor ?? (async () => null);
    this.#localModels = input.localModels;
    this.#subscriptions = input.subscriptions ?? SUBSCRIPTION_JUDGE_RUNNER;
  }

  async test(input: { readonly judgeId: string; readonly version: number }): Promise<JudgeTestResult> {
    if (
      typeof input.judgeId !== 'string' ||
      input.judgeId.length === 0 ||
      !Number.isSafeInteger(input.version) ||
      input.version < 1
    )
      throw new CommsError('USAGE', 'judge test needs one exact judge id and positive version');
    // Where Laya is not offered, a Laya judge's test names that reason rather than the rule authority it could never
    // be granted here; nothing is reserved and no worker starts either way.
    const unoffered = unofferedLayaJudge(this.#store.database, input);
    if (unoffered !== undefined)
      return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: unoffered };
    let authority: ActiveRuleAuthority;
    try {
      authority = activeRuleAuthority(this.#store.database, input.judgeId, input.version);
    } catch (error) {
      return refusal(input.judgeId, input.version, error);
    }
    return this.#testWithAuthority(input, authority);
  }

  /** The owner calls this only after validating the terminal/app sidecar selector against one pending approval. */
  async testPending(authority: PendingRuleJudgeTestAuthority): Promise<JudgeTestResult> {
    return this.#testWithAuthority({ judgeId: authority.judge.judgeId, version: authority.judge.version }, authority);
  }

  async #testWithAuthority(
    input: { readonly judgeId: string; readonly version: number },
    authority: JudgeTestAuthority,
  ): Promise<JudgeTestResult> {
    // Before the Laya and hosted branches, so a local judge and a Laya judge meet it with no key in play.
    try {
      await this.#judgeAccount({ accountIds: authority.accountIds, judge: authority.judge });
    } catch {
      return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: 'AI_ACCOUNT_NOT_ENABLED' };
    }
    // This deliberately records the same ordinary taint phase used by evaluations. The fixed event contains no
    // untrusted observation, so the recorder has nothing content-bearing to persist, but a failed flush still blocks
    // the reservation and network boundary.
    await this.#taint.record({
      eventId: TEST_EVENT_ID,
      accountId: TEST_ACCOUNT_ID,
      channel: 'gmail',
      classification: { untrusted: [], addresses: [], handles: [] },
    });

    // D10: a Laya judge test runs the same fixed synthetic input through the database owner's one Laya worker, only
    // while the kind is enabled and its model is ready, under the same reservation and gate.
    if (authority.judge.kind === JUDGE_KIND_LAYA) return this.#testLaya(input, authority, authority.judge);

    // A decision model on the person's own subscription (owner decision 2026-11-18): the same fixed synthetic input, run
    // by the signed-in program on this Mac, with no key in play, under the same reservation and gate.
    if (subscriptionRouteOfJudge(authority.judge) !== undefined) return this.#testSubscription(input, authority);

    let hostedApiKey: HostedJudgeCredential | undefined;
    if (isHostedJudgeKind(authority.judge.kind)) {
      let key: HostedJudgeCredential | null;
      try {
        key = await this.#hostedApiKeyFor({
          judgeId: authority.judge.judgeId,
          judgeVersion: authority.judge.version,
          judge: authority.judge,
          accountIds: authority.accountIds,
        });
      } catch (error) {
        // Taken out between the gate above and this read: the same refusal.
        if (
          error instanceof CommsError &&
          (error.details as { reason?: unknown } | undefined)?.reason === 'AI_ACCOUNT_NOT_ENABLED'
        )
          return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: 'AI_ACCOUNT_NOT_ENABLED' };
        throw error;
      }
      if (key === null || !Number.isSafeInteger(key.generation) || key.generation < 1 || key.material.length === 0)
        return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: 'HOSTED_KEY_UNAVAILABLE' };
      hostedApiKey = key;
    }
    const call = {
      judge: authority.judge,
      state: canonicalJson(TEST_CLOUD_EVENT),
      questionName: TEST_QUESTION_NAME,
      instructions: authority.question,
      maxInputTokens: authority.maxInputTokens,
      maxOutputTokens: authority.maxOutputTokens,
      ...(hostedApiKey === undefined ? {} : { hostedApiKey }),
    } as const;
    // The question is the person's own: a local judge's server is asked first, as before a case (keys review, finding 5).
    const prepared = await prepareJudgeRequestHere(call, this.#localModels);
    if (!('adapter' in prepared)) {
      if (prepared.kind !== 'refused') throw new Error('a prepared judge transport refusal is malformed');
      return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: prepared.code };
    }

    let reservation: ReturnType<typeof reserveJudgeTest>;
    try {
      reservation = this.#reserve(input, authority, prepared.request);
    } catch (error) {
      return refusal(input.judgeId, input.version, error);
    }
    const ioGate = new JudgeReservationIoGate({
      store: this.#store,
      reservationId: reservation.id,
      judgeKind: authority.judge.kind,
      now: this.#now,
      ...(prepared.hostedKeyGeneration === null
        ? {}
        : {
            hostedKey: {
              judgeId: authority.judge.judgeId,
              judgeVersion: authority.judge.version,
              generation: prepared.hostedKeyGeneration,
            },
          }),
    });
    const result = await this.#transport.execute(call, {
      finalGate: ioGate.finalGate,
      preparedRequest: prepared,
    });
    if (result.kind === 'answer') {
      settleJudgeWork({
        store: this.#store,
        reservationId: reservation.id,
        result: 'completed',
        actualInputTokens: result.usage.inputTokens,
        now: this.#now(),
      });
      return {
        kind: 'completed',
        judgeId: input.judgeId,
        version: input.version,
        value: result.value,
        valueLabel: result.valueLabel,
        reservationId: reservation.id,
      };
    }
    finalizeJudgeTransportRefusal({
      store: this.#store,
      reservationId: reservation.id,
      result:
        result.code === 'OUTPUT_TOKEN_LIMIT_EXCEEDED'
          ? 'output-token-limit'
          : result.code === 'NETWORK_DEADLINE_EXCEEDED'
            ? 'timeout'
            : 'transport-failure',
      now: this.#now(),
    });
    if (ioGate.firstGateError !== undefined) return refusal(input.judgeId, input.version, ioGate.firstGateError);
    return {
      kind: 'deferred',
      judgeId: input.judgeId,
      version: input.version,
      code: result.code,
      reservationId: reservation.id,
    };
  }

  /** The one synthetic-test admission: the active singleton's global ceilings and this judge version's test charge. */
  #reserve(
    input: { readonly judgeId: string; readonly version: number },
    authority: JudgeTestAuthority,
    finalEnvelope: Uint8Array,
  ): ReturnType<typeof reserveJudgeTest> {
    const reservationId = this.#newId();
    return reserveJudgeTest({
      store: this.#store,
      id: reservationId,
      workId: `judge-test:${reservationId}`,
      testWorkId: `judge-test:${reservationId}`,
      judge: authority.judge,
      finalEnvelope,
      switchGeneration: switchGeneration(this.#store.database),
      now: this.#now(),
      authority: {
        ruleId: authority.ruleId,
        ruleVersion: authority.ruleVersion,
        ...('activationId' in authority
          ? {
              activationId: authority.activationId,
              approval: authority.challenge,
            }
          : {}),
      },
      // Re-read the active rule or still-pending exact activation inside the reservation transaction after the
      // taint/key awaits. Synthetic tests intentionally do not use that rule's quota fields.
      assertAuthority: (database) => {
        if ('activationId' in authority) {
          const current = assertPendingRuleJudgeTestAuthority({
            database,
            activationId: authority.activationId,
            ruleId: authority.ruleId,
            ruleVersion: authority.ruleVersion,
            judgeId: input.judgeId,
            judgeVersion: input.version,
          });
          if (
            current.question !== authority.question ||
            current.maxInputTokens !== authority.maxInputTokens ||
            current.maxOutputTokens !== authority.maxOutputTokens
          )
            throw new JudgeBudgetError(
              'JUDGE_AUTHORITY_CHANGED',
              'the pending workflow authority changed before judge test admission',
            );
          return;
        }
        const current = activeRuleAuthority(database, input.judgeId, input.version);
        if (current.ruleId !== authority.ruleId || current.ruleVersion !== authority.ruleVersion)
          throw new JudgeBudgetError(
            'JUDGE_AUTHORITY_CHANGED',
            'the active workflow authority changed before judge test admission',
          );
      },
    });
  }

  async #testSubscription(
    input: { readonly judgeId: string; readonly version: number },
    authority: JudgeTestAuthority,
  ): Promise<JudgeTestResult> {
    const syntheticState = canonicalJson(TEST_CLOUD_EVENT);
    const prepared = prepareSubscriptionJudgementHere(
      {
        judge: authority.judge,
        state: syntheticState,
        instructions: authority.question,
        maxInputTokens: authority.maxInputTokens,
        maxOutputTokens: authority.maxOutputTokens,
      },
      this.#store.database,
    );
    if ('kind' in prepared)
      return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: prepared.code };
    let reservation: ReturnType<typeof reserveJudgeTest>;
    try {
      reservation = this.#reserve(input, authority, prepared.request);
    } catch (error) {
      return refusal(input.judgeId, input.version, error);
    }
    const ioGate = new JudgeReservationIoGate({
      store: this.#store,
      reservationId: reservation.id,
      judgeKind: authority.judge.kind,
      now: this.#now,
    });
    const result = await this.#subscriptions.execute(
      prepared,
      {
        // A hosted judge's reservation enters at its first physical action; here that is the program's start.
        beforeStart: () => ioGate.finalGate('dns'),
        beforeWrite: () => ioGate.finalGate('write'),
      },
      { root: this.#store.paths.root },
    );
    if (result.kind === 'answer') {
      settleJudgeWork({
        store: this.#store,
        reservationId: reservation.id,
        result: 'completed',
        actualInputTokens: result.inputTokens ?? prepared.request.byteLength,
        now: this.#now(),
      });
      return {
        kind: 'completed',
        judgeId: input.judgeId,
        version: input.version,
        value: result.value,
        valueLabel: result.valueLabel,
        reservationId: reservation.id,
      };
    }
    finalizeJudgeTransportRefusal({
      store: this.#store,
      reservationId: reservation.id,
      result: result.code === 'PROGRAM_DEADLINE_EXCEEDED' ? 'timeout' : 'transport-failure',
      now: this.#now(),
    });
    if (ioGate.firstGateError !== undefined) return refusal(input.judgeId, input.version, ioGate.firstGateError);
    // The program never started: it is not on this Mac where it is looked for, or another user could change it.
    if (result.preIo) return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: result.code };
    return {
      kind: 'deferred',
      judgeId: input.judgeId,
      version: input.version,
      code: result.code,
      reservationId: reservation.id,
    };
  }

  async #testLaya(
    input: { readonly judgeId: string; readonly version: number },
    authority: JudgeTestAuthority,
    judge: LayaJudgeDocument,
  ): Promise<JudgeTestResult> {
    const executor = layaJudgeExecutorFor(this.#store.database);
    if (executor === undefined)
      return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: 'ADAPTER_REFERENCE_BLOCKED' };
    const syntheticState = canonicalJson(TEST_CLOUD_EVENT);
    const laya = executor.prepare({ judge, state: syntheticState, instructions: authority.question });
    if (!laya.ok) return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: laya.code };
    let reservation: ReturnType<typeof reserveJudgeTest>;
    try {
      reservation = this.#reserve(input, authority, laya.request.body);
    } catch (error) {
      return refusal(input.judgeId, input.version, error);
    }
    const ioGate = new JudgeReservationIoGate({
      store: this.#store,
      reservationId: reservation.id,
      judgeKind: judge.kind,
      now: this.#now,
    });
    const result = await executor.execute(laya.request, {
      reservationId: reservation.id,
      finalGate: () => ioGate.finalGate('write'),
    });
    if (result.kind === 'answer') {
      settleJudgeWork({
        store: this.#store,
        reservationId: reservation.id,
        result: 'completed',
        actualInputTokens: result.inputTokens,
        now: this.#now(),
      });
      return {
        kind: 'completed',
        judgeId: input.judgeId,
        version: input.version,
        value: result.value,
        valueLabel: 'probability',
        reservationId: reservation.id,
      };
    }
    finalizeJudgeTransportRefusal({
      store: this.#store,
      reservationId: reservation.id,
      result: result.code === 'laya-timeout' ? 'timeout' : 'transport-failure',
      now: this.#now(),
    });
    if (ioGate.firstGateError !== undefined) return refusal(input.judgeId, input.version, ioGate.firstGateError);
    // Nothing reached the worker: the model is not ready, its boundary or load failed, or the selection changed.
    if (result.preIo) return { kind: 'refused', judgeId: input.judgeId, version: input.version, code: result.code };
    return {
      kind: 'deferred',
      judgeId: input.judgeId,
      version: input.version,
      code: result.code,
      reservationId: reservation.id,
    };
  }
}
