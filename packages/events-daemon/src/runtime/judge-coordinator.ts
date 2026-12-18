import { canonicalJson, newBoundary, wrapUntrusted } from '@agentcomms/core';
import {
  applyRepresentation,
  catalogueEntry,
  classifyMapped,
  compileMapping,
  evaluateMapping,
  type JsonValue,
  type MappedClassification,
  type MappedValue,
} from '@agentcomms/events';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { subscriptionRouteOfJudge } from '../domain/judge-routes.ts';
import type { CanonicalJudgeDocument, LayaJudgeDocument } from '../domain/judges.ts';
import { isHostedJudgeKind, JUDGE_KIND_LAYA } from '../domain/lifecycle.ts';
import type { EventDatabase } from '../store/database.ts';
import type { HostedJudgeKeyFor, JudgeAccountCheck } from './ai-keys.ts';
import {
  finalizeJudgeTransportRefusal,
  JudgeBudgetError,
  type JudgeReservation,
  JudgeReservationIoGate,
  reserveJudgeWork,
} from './judge-budget.ts';
import { type HostedJudgeCredential, JudgeTransport, type JudgeTransportResult } from './judge-transport.ts';
import { layaJudgeExecutorFor } from './laya/worker-supervisor.ts';
import { type LocalModelCheck, prepareJudgeRequestHere } from './local-judge-check.ts';
import {
  prepareSubscriptionJudgementHere,
  SUBSCRIPTION_JUDGE_RUNNER,
  type SubscriptionJudgeRunner,
} from './subscription-judge.ts';
import { type EventTaintRecorder, sanitiseSenderFields } from './untrusted.ts';

const QUESTION_NAME = 'decision';
const INPUT_ENVELOPE_VERSION = 1;

export interface JudgeInput {
  readonly state: string;
  readonly classification: MappedClassification;
}

/** The sole coordinator-owned request envelope shape a future local adapter may receive. */
export interface JudgeExecutionRequest {
  readonly state: string;
  readonly questionName: string;
  readonly instructions: string;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
}

/** The bounded answer shape adapters return to the existing coordinator settlement path. */
export interface JudgeAnswer {
  readonly value: number;
  readonly valueLabel: 'probability' | 'uncalibrated-score';
  readonly actualInputTokens: number;
}

export interface JudgeCoordinatorOptions {
  readonly store: EventDatabase;
  readonly taint: EventTaintRecorder;
  readonly transport?: JudgeTransport | undefined;
  readonly now?: (() => number) | undefined;
  readonly newId?: (() => string) | undefined;
  /** Whether this judge's AI account is enabled in the run's workspace (WS20.3). Refused, nothing else happens. */
  readonly judgeAccount: JudgeAccountCheck;
  /** B3's secret slot is read only at the hosted request boundary and is never retained here. */
  readonly hostedApiKeyFor?: HostedJudgeKeyFor | undefined;
  /** What a local judge's server says of its model, asked before a case's fields go to it: the owner process's one. */
  readonly localModels?: Pick<LocalModelCheck, 'staysHere'> | undefined;
  /** What runs a judge on the person's own subscription (owner decision 2026-11-18): the owner process's one. */
  readonly subscriptions?: Pick<SubscriptionJudgeRunner, 'execute'> | undefined;
}

export type JudgeCoordinatorResult =
  | {
      readonly kind: 'completed';
      readonly outcome: 'matched' | 'no-match' | 'hold';
      readonly value: number;
      readonly valueLabel: 'probability' | 'uncalibrated-score';
      readonly actualInputTokens: number;
      readonly metadata: Readonly<Record<string, unknown>>;
      readonly reservationId: string;
    }
  | { readonly kind: 'closed'; readonly reason: string; readonly reservationId: string | null }
  /** A pause or pre-I/O authority change leaves its encrypted projection for a resumed evaluator. */
  | { readonly kind: 'deferred'; readonly reservationId: string | null }
  /** Another live reservation owns this projection's only decision and recovery path. */
  | { readonly kind: 'owner-held' }
  | { readonly kind: 'not-applicable' };

function inputTemplate(inputs: readonly string[]): JsonValue {
  return {
    version: INPUT_ENVELOPE_VERSION,
    inputs: inputs.map((pointer) => ({ pointer, value: { $path: pointer } })),
  };
}

/**
 * Builds the judge's typed envelope by running the same mapping/provenance implementation used for external
 * deliveries.  Constants (the version and pointer labels) have constant provenance; copied values retain scalar,
 * parent and subtree provenance from their exact declared input pointers.
 */
export function buildJudgeInput(rule: CanonicalFullRuleDocument, event: Record<string, unknown>): JudgeInput | null {
  const agentic = rule.agentic;
  if (agentic === undefined) return null;
  const found = catalogueEntry(rule.event.type, rule.event.version);
  if (!found.ok) throw new Error(found.issues[0]?.message ?? 'the stored workflow event definition is unavailable');
  const compiled = compileMapping(found.value as never, inputTemplate(agentic.inputs));
  if (!compiled.ok) throw new Error(compiled.issues[0]?.message ?? 'the stored judge input mapping is unavailable');
  const sanitised = sanitiseSenderFields(found.value, event);
  const mapped: MappedValue = evaluateMapping(compiled.value, sanitised);
  const plainClassification = classifyMapped(found.value as never, sanitised as never, mapped);
  const boundary = newBoundary();
  const enveloped: MappedValue = {
    data: applyRepresentation(mapped.data, plainClassification, {
      kind: 'enveloped',
      envelope: (text) => wrapUntrusted(text, { field: 'judge-input' }, boundary),
    }),
    provenance: mapped.provenance,
  };
  const classification = classifyMapped(found.value as never, sanitised as never, enveloped);
  const state = canonicalJson(enveloped.data);
  return { state, classification };
}

function uncertainOutcome(rule: CanonicalFullRuleDocument, value: number): 'matched' | 'no-match' | 'hold' {
  const agentic = rule.agentic;
  if (agentic === undefined) return 'no-match';
  if (value >= agentic.threshold) return 'matched';
  const uncertainFloor = agentic.threshold >= 0.1 ? agentic.threshold - 0.1 : 0;
  return value >= uncertainFloor && agentic.onUncertain === 'hold' ? 'hold' : 'no-match';
}

function closedReason(result: JudgeTransportResult | { readonly kind: 'refused'; readonly code: string }): string {
  if (result.kind === 'answer') return 'completed';
  return result.code.toLowerCase().replaceAll('_', '-');
}

/**
 * The sole agentic execution coordinator.  It owns no ledger transition and no socket path: Task 5's budget
 * functions and Task 6's sealed transport remain the only owners of those effects.
 */
type EvaluationInput = Parameters<JudgeCoordinator['evaluate']>[0];

export class JudgeCoordinator {
  readonly #store: EventDatabase;
  readonly #taint: EventTaintRecorder;
  readonly #transport: JudgeTransport;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #judgeAccount: JudgeAccountCheck;
  readonly #hostedApiKeyFor: NonNullable<JudgeCoordinatorOptions['hostedApiKeyFor']>;
  readonly #localModels: Pick<LocalModelCheck, 'staysHere'> | undefined;
  readonly #subscriptions: Pick<SubscriptionJudgeRunner, 'execute'>;

  constructor(options: JudgeCoordinatorOptions) {
    this.#store = options.store;
    this.#taint = options.taint;
    this.#transport = options.transport ?? new JudgeTransport();
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId ?? (() => crypto.randomUUID());
    this.#judgeAccount = options.judgeAccount;
    this.#hostedApiKeyFor = options.hostedApiKeyFor ?? (async () => null);
    this.#localModels = options.localModels;
    this.#subscriptions = options.subscriptions ?? SUBSCRIPTION_JUDGE_RUNNER;
  }

  async evaluate(input: {
    readonly eventId: string;
    readonly accountId: string;
    readonly rule: CanonicalFullRuleDocument;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly event: Record<string, unknown>;
    readonly switchGeneration: number;
  }): Promise<JudgeCoordinatorResult> {
    const agentic = input.rule.agentic;
    if (agentic === undefined) return { kind: 'not-applicable' };
    let envelope: JudgeInput | null;
    try {
      envelope = buildJudgeInput(input.rule, input.event);
    } catch {
      // A stale/incomplete projection must not become a wider judge input, a reservation, or an I/O attempt.
      return { kind: 'closed', reason: 'invalid-judge-input', reservationId: null };
    }
    if (envelope === null) return { kind: 'not-applicable' };

    // Before the Laya and hosted branches, so a local judge and a Laya judge meet it with no key in play, and before the
    // taint flush and the reservation, so a refused judge reaches nothing and is charged nothing.
    try {
      await this.#judgeAccount({ accountId: input.accountId, judge: agentic.judge });
    } catch {
      return { kind: 'closed', reason: 'ai-account-not-enabled', reservationId: null };
    }

    // Flush is deliberately before the reservation: a failed event-origin taint write has no transport bytes and no
    // durable judge charge.  Callers recheck account/lifecycle after this await before committing a result.
    await this.#taint.record({
      eventId: input.eventId,
      accountId: input.accountId,
      channel: input.rule.source.channel,
      classification: envelope.classification,
    });

    // A Laya judge's one physical I/O is a frame to the isolated worker; the same reservation, gate and settlement
    // that guard a socket guard it.
    if (agentic.judge.kind === JUDGE_KIND_LAYA) return this.#evaluateLaya(input, agentic.judge, envelope);

    // A decision model on the person's own subscription (owner decision 2026-11-18): the signed-in program on this Mac,
    // with no key in play, under the same reservation, gate and settlement as a hosted call.
    if (subscriptionRouteOfJudge(agentic.judge) !== undefined)
      return this.#evaluateSubscription(input, agentic.judge, envelope);

    // The hosted key is material only at this boundary.  It participates in the exact request bytes, so a rule never
    // reserves the body while the sealed writer later sends a longer Authorization-bearing HTTP request.
    let hostedApiKey: HostedJudgeCredential | null | undefined;
    try {
      hostedApiKey = isHostedJudgeKind(agentic.judge.kind)
        ? await this.#hostedApiKeyFor({
            judgeId: agentic.judge.judgeId,
            judgeVersion: agentic.judge.version,
            judge: agentic.judge,
            accountId: input.accountId,
          })
        : undefined;
    } catch {
      return { kind: 'closed', reason: 'hosted-key-unavailable', reservationId: null };
    }
    if (
      isHostedJudgeKind(agentic.judge.kind) &&
      (hostedApiKey === null ||
        hostedApiKey === undefined ||
        !Number.isSafeInteger(hostedApiKey.generation) ||
        hostedApiKey.generation < 1 ||
        hostedApiKey.material.length === 0)
    )
      return { kind: 'closed', reason: 'hosted-key-unavailable', reservationId: null };

    const call = {
      judge: agentic.judge,
      state: envelope.state,
      questionName: QUESTION_NAME,
      instructions: agentic.question,
      maxInputTokens: agentic.maxInputTokens,
      maxOutputTokens: agentic.maxOutputTokens,
      ...(hostedApiKey === null || hostedApiKey === undefined ? {} : { hostedApiKey }),
    } as const;
    // A local judge's server is asked first, and one that runs the model elsewhere closes it here (keys review, finding 5).
    const prepared = await prepareJudgeRequestHere(call, this.#localModels);
    if ('kind' in prepared) return { kind: 'closed', reason: closedReason(prepared), reservationId: null };

    let reservation: JudgeReservation;
    try {
      reservation = reserveJudgeWork({
        store: this.#store,
        id: this.#newId(),
        workId: `judge:${input.eventId}:${input.ruleId}:${input.ruleVersion}`,
        scope: {
          scope: 'source-owned',
          source: input.rule.source.channel,
          accountId: input.accountId,
          eventId: input.eventId,
          ruleId: input.ruleId,
          ruleVersion: input.ruleVersion,
          judgeId: agentic.judge.judgeId,
          judgeVersion: agentic.judge.version,
        },
        judge: agentic.judge,
        limits: {
          callsPerRollingHour: agentic.callsPerRollingHour,
          inputTokensPerRolling30Days: agentic.inputTokensPerRolling30Days,
          concurrency: agentic.concurrency,
          maxInputTokens: agentic.maxInputTokens,
        },
        finalEnvelope: prepared.request,
        switchGeneration: input.switchGeneration,
        now: this.#now(),
      });
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error ? String((error as JudgeBudgetError).code) : 'budget-refused';
      if (code === 'JUDGE_PAUSED') return { kind: 'deferred', reservationId: null };
      if (code === 'JUDGE_WORK_OWNER_HELD') return { kind: 'owner-held' };
      return { kind: 'closed', reason: code, reservationId: null };
    }

    const ioGate = new JudgeReservationIoGate({
      store: this.#store,
      reservationId: reservation.id,
      judgeKind: agentic.judge.kind,
      now: this.#now,
      ...(prepared.hostedKeyGeneration === null
        ? {}
        : {
            hostedKey: {
              judgeId: agentic.judge.judgeId,
              judgeVersion: agentic.judge.version,
              generation: prepared.hostedKeyGeneration,
            },
          }),
    });
    const result = await this.#transport.execute(call, {
      // The sealed transport invokes this synchronous authority recheck directly beside every physical
      // DNS/TCP/TLS/write action; no await can sit between it and that I/O.
      finalGate: ioGate.finalGate,
      preparedRequest: prepared,
    });

    if (result.kind !== 'answer') {
      const settlement =
        result.code === 'OUTPUT_TOKEN_LIMIT_EXCEEDED'
          ? 'output-token-limit'
          : result.code === 'NETWORK_DEADLINE_EXCEEDED'
            ? 'timeout'
            : 'unknown';
      const disposition = finalizeJudgeTransportRefusal({
        store: this.#store,
        reservationId: reservation.id,
        result: settlement,
        now: this.#now(),
      });
      if (ioGate.firstGateError !== undefined) {
        if (ioGate.firstGateError instanceof JudgeBudgetError && ioGate.firstGateError.code === 'JUDGE_PAUSED')
          return { kind: 'deferred', reservationId: reservation.id };
        return {
          kind: 'closed',
          reason:
            ioGate.firstGateError instanceof Error && 'code' in ioGate.firstGateError
              ? String((ioGate.firstGateError as JudgeBudgetError).code)
              : 'authority-changed',
          reservationId: reservation.id,
        };
      }
      if (disposition === 'released') return { kind: 'deferred', reservationId: reservation.id };
      return { kind: 'closed', reason: closedReason(result), reservationId: reservation.id };
    }

    return {
      kind: 'completed',
      outcome: uncertainOutcome(input.rule, result.value),
      value: result.value,
      valueLabel: result.valueLabel,
      actualInputTokens: result.usage.inputTokens,
      reservationId: reservation.id,
      metadata: {
        judgeId: agentic.judge.judgeId,
        judgeVersion: agentic.judge.version,
        provider: agentic.judge.provider,
        model: agentic.judge.model,
        promptTemplate: agentic.judge.promptTemplate,
        threshold: agentic.threshold,
        value: result.value,
        valueLabel: result.valueLabel,
      },
    };
  }

  /**
   * A judge on the person's own subscription, in E's order: the deterministic prefilter, the minimised envelope and the
   * taint flush have run; the request is the exact stdin bytes, bounded before any reservation; E reserves them; the
   * reservation enters its I/O synchronously just before the program starts, and is checked again just before the
   * message is written; only a parsed probability comes back. Every failure is a closed reason and no-match: deferring
   * it would hold the source scope's cursor until the program is back. Only a pause leaves the work for its resume.
   */
  async #evaluateSubscription(
    input: EvaluationInput,
    judge: CanonicalJudgeDocument,
    envelope: JudgeInput,
  ): Promise<JudgeCoordinatorResult> {
    const agentic = input.rule.agentic;
    if (agentic === undefined) return { kind: 'not-applicable' };
    const prepared = prepareSubscriptionJudgementHere(
      {
        judge,
        state: envelope.state,
        instructions: agentic.question,
        maxInputTokens: agentic.maxInputTokens,
        maxOutputTokens: agentic.maxOutputTokens,
      },
      this.#store.database,
    );
    if ('kind' in prepared) return { kind: 'closed', reason: closedReason(prepared), reservationId: null };
    // The exact stdin bytes the program reads: what is reserved is what is sent.
    const stdin = prepared.request;

    let reservation: JudgeReservation;
    try {
      reservation = reserveJudgeWork({
        store: this.#store,
        id: this.#newId(),
        workId: `judge:${input.eventId}:${input.ruleId}:${input.ruleVersion}`,
        scope: {
          scope: 'source-owned',
          source: input.rule.source.channel,
          accountId: input.accountId,
          eventId: input.eventId,
          ruleId: input.ruleId,
          ruleVersion: input.ruleVersion,
          judgeId: judge.judgeId,
          judgeVersion: judge.version,
        },
        judge,
        limits: {
          callsPerRollingHour: agentic.callsPerRollingHour,
          inputTokensPerRolling30Days: agentic.inputTokensPerRolling30Days,
          concurrency: agentic.concurrency,
          maxInputTokens: agentic.maxInputTokens,
        },
        finalEnvelope: stdin,
        switchGeneration: input.switchGeneration,
        now: this.#now(),
      });
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error ? String((error as JudgeBudgetError).code) : 'budget-refused';
      if (code === 'JUDGE_PAUSED') return { kind: 'deferred', reservationId: null };
      if (code === 'JUDGE_WORK_OWNER_HELD') return { kind: 'owner-held' };
      return { kind: 'closed', reason: code, reservationId: null };
    }

    const ioGate = new JudgeReservationIoGate({
      store: this.#store,
      reservationId: reservation.id,
      judgeKind: judge.kind,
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
      // Read through the uncertain band as every judge's value is.
      const outcome = uncertainOutcome(input.rule, result.value);
      return {
        kind: 'completed',
        outcome,
        value: result.value,
        valueLabel: result.valueLabel,
        actualInputTokens: result.inputTokens ?? stdin.byteLength,
        reservationId: reservation.id,
        metadata: {
          judgeId: judge.judgeId,
          judgeVersion: judge.version,
          provider: judge.provider,
          model: judge.model,
          promptTemplate: judge.promptTemplate,
          threshold: agentic.threshold,
          value: result.value,
          valueLabel: result.valueLabel,
        },
      };
    }
    finalizeJudgeTransportRefusal({
      store: this.#store,
      reservationId: reservation.id,
      result: result.code === 'PROGRAM_DEADLINE_EXCEEDED' ? 'timeout' : 'unknown',
      now: this.#now(),
    });
    if (ioGate.firstGateError !== undefined) {
      if (ioGate.firstGateError instanceof JudgeBudgetError && ioGate.firstGateError.code === 'JUDGE_PAUSED')
        return { kind: 'deferred', reservationId: reservation.id };
      return {
        kind: 'closed',
        reason:
          ioGate.firstGateError instanceof Error && 'code' in ioGate.firstGateError
            ? String((ioGate.firstGateError as JudgeBudgetError).code)
            : 'authority-changed',
        reservationId: reservation.id,
      };
    }
    return { kind: 'closed', reason: closedReason(result), reservationId: reservation.id };
  }

  /**
   * E2's Laya adapter, in E's order: the deterministic prefilter, the minimised envelope and the taint flush have run;
   * here the database owner's Laya executor checks the enabled entry and template and bounds the request before any
   * reservation, E reserves the exact request payload, E's gate moves the reservation in flight immediately before the
   * one frame is written, and only the worker's bounded value and token count come back for E's final settlement.
   * Every failure is a closed reason and no-match: pre-I/O E releases the reservation, post-I/O E settles it.
   */
  async #evaluateLaya(
    input: EvaluationInput,
    judge: LayaJudgeDocument,
    envelope: JudgeInput,
  ): Promise<JudgeCoordinatorResult> {
    const agentic = input.rule.agentic;
    if (agentic === undefined) return { kind: 'not-applicable' };
    const executor = layaJudgeExecutorFor(this.#store.database);
    if (executor === undefined) return { kind: 'closed', reason: 'adapter-reference-blocked', reservationId: null };
    const laya = executor.prepare({ judge, state: envelope.state, instructions: agentic.question });
    if (!laya.ok) return { kind: 'closed', reason: laya.code.toLowerCase(), reservationId: null };

    let reservation: JudgeReservation;
    try {
      // The same source-owned reservation as every other judge kind, over the exact frame payload the worker gets.
      reservation = reserveJudgeWork({
        store: this.#store,
        id: this.#newId(),
        workId: `judge:${input.eventId}:${input.ruleId}:${input.ruleVersion}`,
        scope: {
          scope: 'source-owned',
          source: input.rule.source.channel,
          accountId: input.accountId,
          eventId: input.eventId,
          ruleId: input.ruleId,
          ruleVersion: input.ruleVersion,
          judgeId: judge.judgeId,
          judgeVersion: judge.version,
        },
        judge,
        limits: {
          callsPerRollingHour: agentic.callsPerRollingHour,
          inputTokensPerRolling30Days: agentic.inputTokensPerRolling30Days,
          concurrency: agentic.concurrency,
          maxInputTokens: agentic.maxInputTokens,
        },
        finalEnvelope: laya.request.body,
        switchGeneration: input.switchGeneration,
        now: this.#now(),
      });
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error ? String((error as JudgeBudgetError).code) : 'budget-refused';
      if (code === 'JUDGE_PAUSED') return { kind: 'deferred', reservationId: null };
      if (code === 'JUDGE_WORK_OWNER_HELD') return { kind: 'owner-held' };
      return { kind: 'closed', reason: code, reservationId: null };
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
      return {
        kind: 'completed',
        outcome: uncertainOutcome(input.rule, result.value),
        value: result.value,
        valueLabel: 'probability',
        actualInputTokens: result.inputTokens,
        reservationId: reservation.id,
        metadata: {
          judgeId: judge.judgeId,
          judgeVersion: judge.version,
          provider: judge.provider,
          model: judge.model,
          promptTemplate: judge.promptTemplate,
          threshold: agentic.threshold,
          value: result.value,
          valueLabel: 'probability',
        },
      };
    }
    const disposition = finalizeJudgeTransportRefusal({
      store: this.#store,
      reservationId: reservation.id,
      result: result.code === 'laya-timeout' ? 'timeout' : 'unknown',
      now: this.#now(),
    });
    if (ioGate.firstGateError !== undefined) {
      if (ioGate.firstGateError instanceof JudgeBudgetError && ioGate.firstGateError.code === 'JUDGE_PAUSED')
        return { kind: 'deferred', reservationId: reservation.id };
      return {
        kind: 'closed',
        reason:
          ioGate.firstGateError instanceof Error && 'code' in ioGate.firstGateError
            ? String((ioGate.firstGateError as JudgeBudgetError).code)
            : 'authority-changed',
        reservationId: reservation.id,
      };
    }
    // A Laya refusal before its frame was written — the model not ready or failed, a boundary or load failure, a purge
    // or a changed selection — is no-match, as an exhausted budget is: deferring it would hold the source scope's
    // cursor until the model is ready or its person acts. Only the owner's own stop leaves the work for its restart.
    if (disposition === 'released' && result.code === 'laya-stopped')
      return { kind: 'deferred', reservationId: reservation.id };
    return { kind: 'closed', reason: result.code.toLowerCase(), reservationId: reservation.id };
  }
}
