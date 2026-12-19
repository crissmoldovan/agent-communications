import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { type ApprovalStore, CommsError, type ConfigStore } from '@agentcomms/core';
import {
  FAILURE_OUTCOMES,
  type FlowDocumentV1,
  type FlowStep,
  nextSteps,
  outcomesOf,
  STEP_OUTCOMES,
  type StepId,
  stepOrder,
  unreachableAfter,
} from '@agentcomms/events';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../../domain/activation-documents.ts';
import type { EventDatabase } from '../../store/database.ts';
import { isRemovedAccountError } from '../account-fence.ts';
import { assertDisclosable } from '../disclosure-fence.ts';
import type { ProjectionCipher } from '../projections.ts';
import { isWallStopped, wallContext, wallProblems } from '../wall.ts';
import { workspaceOfAccount } from '../workspace-of.ts';
import { type WriterQuiescer, withOwnEventWriterLease } from '../writer-quiescer.ts';
import { stepContextFor } from './context.ts';
import {
  type FlowActivationCheck,
  type FlowDeliveryRequest,
  NO_WORKFLOW_EVENTS,
  type Output,
  type PreparedEvents,
  type RunTransition,
  type RunView,
  type StepContext,
  type StepExecutors,
  type StepResult,
  type StepTransition,
  type WaitKind,
  type WorkflowEventSink,
} from './contracts.ts';
import { STEP_KIND_UNAVAILABLE } from './executors.ts';
import { type FlowAnswer, type FlowTestResultV1, TRY_READING_KINDS, tryRetainedFlow } from './flow-test.ts';
import { limitInTransaction } from './limits.ts';
import {
  anyRunMayStartInTransaction,
  type ClaimedStep,
  claimableSteps,
  claimStepInTransaction,
  endRunInTransaction,
  failRunInTransaction,
  isCurrentStepClaim,
  RUN_STEP_LEASE_MS,
  type RunRow,
  readRun,
  readSteps,
  runViewOf,
  type SettlePlan,
  type StepRow,
  settleStepInTransaction,
  startRunInTransaction,
  stepOutput,
  stepStates,
  takeRunsEndedElsewhere,
} from './runs.ts';
import {
  insertShadowRecordInTransaction,
  type PreparedShadowRecord,
  shadowHandles,
  shadowStep,
  withShadowEvents,
} from './shadow.ts';
import { SPLIT_OUTCOME } from './steps/split.ts';

/*
 * The workflow engine (workflows design §5, §7): inside the event service's owner, beside the dispatcher, under the same
 * writer lease, pumped by the scheduler's tick and woken when something a run waits on changes. Its pass runs apart from
 * the tick (0.37.0 §1), so a slow step holds back no poll and no delivery. One step at a time per run, and steps of
 * different runs side by side: claim it (an attempt, a lease token, a lease), fence the version's authority and its
 * account, run it through its kind's executor, and settle it in one transaction that proves the claim is still this
 * attempt's — its outcome, its closed output, the steps it makes ready, the steps it leaves unreachable as skipped, and
 * every transition's ticked events through the sink, prepared before the transaction and written inside it. A run
 * starts in turn as its limits allow and is never dropped; it ends done, failed, cancelled or expired, and its sealed
 * record goes with it.
 */

/** Where a test may stop the engine, as a crash would: after a claim, after an effect, or just before a settle commits. */
export type WorkflowFailpoint = 'after-claim' | 'after-effect' | 'before-settle-commit';

/** `runs cancel`'s result (plan I6). */
export interface RunCancelResultV1 {
  readonly runId: string;
  readonly state: 'cancelled';
  readonly cancelledDeliveries: number;
  readonly cancelledEvents: number;
  readonly interrupted: boolean;
}

/** The attempt a judging call belongs to: its run, step and attempt, under its run's switch generation. */
export interface JudgedAttempt {
  readonly run: RunView;
  readonly stepId: StepId;
  readonly attemptId: string;
  readonly switchGeneration: number;
  /** The run's source: its judge work is the source's, as the gate's is. */
  readonly source: CanonicalFullRuleDocument['source']['channel'];
}

/** B4's seam: a deliver step's delivery row, sealed before the settle and inserted inside it. */
export interface FlowDeliveries {
  prepare(input: {
    readonly run: RunView;
    readonly rule: CanonicalFullRuleDocument;
    readonly request: FlowDeliveryRequest;
    readonly context: StepContext;
  }): Promise<{ readonly deliveryId: string }>;
  insertInTransaction(database: EventDatabase['database'], prepared: { readonly deliveryId: string }): void;
}

export interface WorkflowEngineOptions {
  readonly store: EventDatabase;
  readonly cipher: ProjectionCipher;
  readonly approvals: Pick<ApprovalStore, 'get'>;
  readonly config: Pick<ConfigStore, 'load'>;
  readonly executors: StepExecutors;
  readonly sink?: WorkflowEventSink | undefined;
  readonly onRunEnded?: readonly ((run: RunView) => Promise<void>)[] | undefined;
  readonly activationChecks?: readonly FlowActivationCheck[] | undefined;
  /** B3's judging call, for one attempt of one step; until it is composed, every judge fails closed. */
  readonly judgeFor?: ((attempt: JudgedAttempt) => StepContext['judge']) | undefined;
  /** B4's deliveries; until they are composed, a deliver step fails closed. */
  readonly deliveries?: FlowDeliveries | undefined;
  /** Told after a step starts waiting on the relay — a turn's end or a free session — so its follower follows. */
  readonly onRelayWait?: (() => void) | undefined;
  /** B6's turn interrupt through the relay, for `runs cancel --interrupt`. */
  readonly interrupt?: ((run: RunView) => Promise<boolean>) | undefined;
  /** The owner's writer lease: each pass `pump` or a wake starts holds one of its own for its whole length. */
  readonly writerQuiescer?: WriterQuiescer | undefined;
  /**
   * Told each time a step of a pass has settled, and when a pass ends: the owner's event dispatcher goes, so what the
   * step raised goes out at once, not behind the pass's slower steps (W33).
   */
  readonly afterStep?: (() => void) | undefined;
  readonly now?: (() => number) | undefined;
  readonly newId?: (() => string) | undefined;
  readonly leaseMs?: number | undefined;
  /** How many steps one look of a pass claims at most. */
  readonly batch?: number | undefined;
  /** How long a pass claims new steps (0.37.0 §1: 5 seconds). Test seam only: production never supplies it. */
  readonly passBudgetMs?: number | undefined;
  /** Test seam only: throwing here is a crash at that point. Production never supplies it. */
  readonly failpoint?: ((point: WorkflowFailpoint) => void) | undefined;
}

/** How many rounds of claims one pass gives a run at most: a settle that makes a step ready is run in the same pass. */
const ROUNDS_PER_TICK = 16;
/** How many runs' steps one pass runs side by side (0.37.0 §1); two steps of one run never run at once. */
const PASS_CONCURRENCY = 4;
/** How long a pass claims new steps (0.37.0 §1); a step already running finishes, bounded by its own deadline. */
const PASS_BUDGET_MS = 5_000;
/** How many settle plans a step makes before it gives the settle up to a later tick. */
const SETTLE_TRIES = 3;
/** How many times an executor that throws is tried again before its step fails. */
const THROWN_TRIES = 3;
const LIVE = new Set(['ready', 'running', 'waiting']);
const SETTLED = new Set(['done', 'failed', 'skipped', 'cancelled']);

function isAuthorityGone(error: unknown): error is CommsError {
  return error instanceof CommsError && (error.code === 'APPROVAL_VOID' || isRemovedAccountError(error));
}

/** The refusal of a run that is no longer going: `runs cancel`'s, and a step's whose run ended while it ran. */
function runNotLive(): CommsError {
  return new CommsError('NOT_FOUND', 'no run that is still going has this id', { details: { reason: 'RUN_NOT_LIVE' } });
}

function isRunNotLive(error: unknown): boolean {
  return error instanceof CommsError && error.details?.reason === 'RUN_NOT_LIVE';
}

function reasonOf(error: CommsError): string {
  // Past the wall (WS22): the run's code says so, and names nothing else.
  if (isWallStopped(error)) return 'WALL';
  const reason = error.details?.reason;
  return typeof reason === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(reason) ? reason : error.code;
}

function isOutputObject(value: unknown): value is Output {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class WorkflowEngine {
  /** Each composition's activation check, which the activation runtime runs after the flow's own. */
  readonly activationChecks: readonly FlowActivationCheck[];
  readonly #store: EventDatabase;
  readonly #cipher: ProjectionCipher;
  readonly #approvals: Pick<ApprovalStore, 'get'>;
  readonly #config: Pick<ConfigStore, 'load'>;
  readonly #executors: StepExecutors;
  readonly #sink: WorkflowEventSink;
  readonly #onRunEnded: readonly ((run: RunView) => Promise<void>)[];
  readonly #judgeFor: WorkflowEngineOptions['judgeFor'];
  readonly #deliveries: FlowDeliveries | undefined;
  readonly #interrupt: WorkflowEngineOptions['interrupt'];
  readonly #onRelayWait: WorkflowEngineOptions['onRelayWait'];
  readonly #quiescer: WriterQuiescer | undefined;
  readonly #afterStep: (() => void) | undefined;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #leaseMs: number;
  readonly #batch: number;
  readonly #passBudgetMs: number;
  readonly #failpoint: WorkflowEngineOptions['failpoint'];
  readonly #rules = new Map<string, CanonicalFullRuleDocument>();
  /**
   * The last of the passes in turn, each of which joins only once it holds its writer lease — the caller's, or one of
   * its own — so none ever waits for one that still waits for a lease: a rekey can always come between.
   */
  #inTurn: Promise<void> = Promise.resolve();
  /** The passes started and not yet ended: those in turn, and a pump's before it has its lease. */
  readonly #passes = new Set<Promise<unknown>>();
  /** The cleanups of cancelled runs still going: each waits for the passes in turn when it was asked, none for it. */
  readonly #cleanups = new Set<Promise<void>>();
  /** A pump came while a pass was going: the pass looks again, or — if it looked for the last time — another follows. */
  #again = false;
  /** Wakes the running pass from its wait for a step to end, so it looks again at once. */
  #nudge: (() => void) | undefined;
  /** Told when a pass `pump` started, or one that followed it, failed: the scheduler's content-free health record. */
  #passFailed: (() => void) | undefined;
  #wakeScheduled = false;
  #stopped = false;

  constructor(options: WorkflowEngineOptions) {
    this.#store = options.store;
    this.#cipher = options.cipher;
    this.#approvals = options.approvals;
    this.#config = options.config;
    this.#executors = options.executors;
    // A shadow run's ticked events, of the steps it does run and of the run, are dry-run records, never raised (§7.7).
    this.#sink = withShadowEvents({
      sink: options.sink ?? NO_WORKFLOW_EVENTS,
      cipher: options.cipher,
      installationId: options.store.installationId,
      now: options.now ?? Date.now,
    });
    this.#onRunEnded = options.onRunEnded ?? [];
    this.activationChecks = options.activationChecks ?? [];
    this.#judgeFor = options.judgeFor;
    this.#deliveries = options.deliveries;
    this.#interrupt = options.interrupt;
    this.#onRelayWait = options.onRelayWait;
    this.#quiescer = options.writerQuiescer;
    this.#afterStep = options.afterStep;
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId ?? (() => randomBytes(16).toString('hex'));
    this.#leaseMs = options.leaseMs ?? RUN_STEP_LEASE_MS;
    this.#batch = options.batch ?? 100;
    this.#passBudgetMs = options.passBudgetMs ?? PASS_BUDGET_MS;
    this.#failpoint = options.failpoint;
  }

  /**
   * One pass, awaited, under the caller's writer lease, in turn behind any pass going: the owner's manual tick seam,
   * for deterministic local embedding and tests. Expired runs end, held runs start in turn, and every step whose time
   * has come runs and settles. Content expiry runs whatever the switch; nothing is claimed while collection is off or
   * paused. Returns how many steps ran.
   */
  tick(): Promise<number> {
    if (this.#stopped) return Promise.resolve(0);
    return this.#going(this.#pass());
  }

  /**
   * The owner's ticks (0.37.0 §1): starts a pass apart from the caller, under a writer lease of its own, and returns at
   * once, as `EventDispatcher.pump` does. A pass going is never started twice: it looks again at once, or, if it has
   * looked for the last time, another follows it — the next tick would pump again in any case. `failed` is told when the
   * pass fails. True when this started one.
   */
  pump(failed?: () => void): boolean {
    if (failed !== undefined) this.#passFailed = failed;
    if (this.#stopped) return false;
    if (this.#passes.size > 0) {
      this.#again = true;
      this.#nudge?.();
      return false;
    }
    this.#apart();
    return true;
  }

  /** Something a run waits on changed: look again soon, in a pass of its own lease. Never throws. */
  wake(_runId: string): void {
    if (this.#wakeScheduled || this.#stopped) return;
    this.#wakeScheduled = true;
    setImmediate(() => {
      this.#wakeScheduled = false;
      this.pump();
    });
  }

  /**
   * Resolves once no pass is going — nor one that follows it — and no cancelled run's cleanup: the owner's manual tick
   * waits for this, outside its lease, so a pass that waits for a lease of its own is never waited for under one.
   */
  async idle(): Promise<void> {
    while (this.#passes.size > 0 || this.#cleanups.size > 0)
      await Promise.allSettled([...this.#passes, ...this.#cleanups]);
  }

  /**
   * The service stops: no pass starts after this, and the one in flight finishes while the database is still open — a
   * step a wake claimed as the follower stopped settles, rather than holding its claim's lease into the next start —
   * and so does each cancelled run's cleanup.
   */
  async stop(): Promise<void> {
    this.#stopped = true;
    await this.idle();
  }

  /** A pass apart from its caller, under a writer lease of its own, taken before it joins the passes in turn. */
  #apart(): void {
    const pass = () => this.#pass();
    void this.#going(this.#quiescer === undefined ? pass() : withOwnEventWriterLease(this.#quiescer, pass)).catch(
      () => {
        try {
          this.#passFailed?.();
        } catch {
          // The health record is the scheduler's; a pass that failed is taken up again by the next pump.
        }
      },
    );
  }

  /** Counts a pass as going until it ends; the last to end starts another when a pump came that it did not see. */
  #going<T>(pass: Promise<T>): Promise<T> {
    const going: Promise<T> = pass.finally(() => {
      this.#passes.delete(going);
      if (this.#passes.size === 0 && this.#again && !this.#stopped) {
        this.#again = false;
        this.#apart();
      }
    });
    this.#passes.add(going);
    return going;
  }

  /**
   * The person cancels a live run (§7.6), a tightening, at once: in its own transaction, never behind the pass in
   * flight, its waiting deliveries and undelivered events are cancelled, its waits dropped and its record purged, as an
   * ending of authority cancels it. A step of it the pass is running settles nothing further. With `interrupt`, the
   * turn's interrupt is asked as soon as the run has ended (0.37.0 §4): the turn came from the session dispatcher, not
   * from a step, so waiting for the pass would catch nothing more; `interrupted` says whether it happened. Only each
   * step's cleanup waits for the passes in flight, so it finds what their step left. It answers once the run has
   * ended; with `interrupt`, once the interrupt was tried.
   */
  async cancel(runId: string, input: { readonly interrupt: boolean }): Promise<RunCancelResultV1> {
    const row = readRun(this.#store.database, runId);
    if (row === undefined || !['held', 'running', 'waiting'].includes(row.state)) throw runNotLive();
    const rule = this.#ruleOf(row);
    const prepared = await this.#sink.prepare([this.#runTransition(row, rule, 'run-cancelled', 'CANCELLED_BY_PERSON')]);
    const ending = this.#store.immediate(() => {
      const ended = endRunInTransaction(this.#store.database, {
        runId,
        state: 'cancelled',
        code: 'CANCELLED_BY_PERSON',
        now: this.#now(),
      });
      if (ended !== null) this.#sink.commitInTransaction(this.#store.database, prepared);
      return ended;
    });
    if (ending === null) throw runNotLive();
    const interrupting =
      input.interrupt && this.#interrupt !== undefined ? this.#interrupt(runViewOf(row)) : Promise.resolve(false);
    this.#afterPasses(() => this.#ended(row, rule, 'cancelled'));
    // The run has ended whatever its cleanup or the relay does: neither fails the cancel.
    const interrupted = await interrupting.catch(() => false);
    return { runId, state: 'cancelled', ...ending, interrupted };
  }

  /** Work that waits for the passes in turn now — never for one that starts later — and that no pass waits for. */
  #afterPasses(work: () => Promise<void>): void {
    const cleanup: Promise<void> = this.#inTurn
      .then(work)
      .catch(() => undefined)
      .finally(() => this.#cleanups.delete(cleanup));
    this.#cleanups.add(cleanup);
  }

  /**
   * `workflow test-retained` for a workflow with a flow (§7.7): the person's try on a recent message. A condition, a
   * judge, Which project? and a find answer for real, through this engine's own executors, reading only — a find by
   * thread with the message's own ids; every effect and event is a "would". No run is made and nothing is written.
   */
  tryRetained(input: {
    readonly rule: CanonicalFullRuleDocument;
    readonly event: Record<string, unknown>;
    readonly eventId: string;
  }): Promise<FlowTestResultV1> {
    return tryRetainedFlow({
      rule: input.rule,
      event: input.event,
      eventId: input.eventId,
      answer: this.#answer(input.rule),
      installationId: this.#store.installationId,
      now: this.#now,
      workspaceOf: workspaceOfAccount(this.#config),
    });
  }

  /** A try's reading steps, answered by their executors with a context that charges, fences and keeps nothing. */
  #answer(rule: CanonicalFullRuleDocument): FlowAnswer {
    // One attempt id per try: a judge a try asks is real work, on the workflow's budget, as the gate's is (§7.7).
    const attemptId = `workflow-try-${randomUUID()}`;
    const generation = (
      this.#store.database.prepare('SELECT switch_generation FROM event_settings WHERE singleton = 1').get() as
        | { switch_generation: number }
        | undefined
    )?.switch_generation;
    // Asked once, and only if a route comes up. Which project? reads each candidate's words and hands them to its judge, so a
    // workflow the wall stops, which at use would never get here, gets no real answer: that may be another workspace's project.
    let stopped: Promise<boolean> | undefined;
    const wallStops = (): Promise<boolean> => {
      stopped ??= this.#config
        .load()
        .then((config) => wallProblems(rule, wallContext(this.#store.database, config)))
        .then((problems) => problems.length > 0);
      return stopped;
    };
    return async ({ run, message, fields, stepId, step, outputs }) => {
      if (!TRY_READING_KINDS.has(step.kind)) return null;
      try {
        if (step.kind === 'route' && (await wallStops())) return null;
        const executor = this.#executors.get(step.kind);
        const judge =
          generation === undefined
            ? undefined
            : this.#judgeFor?.({ run, stepId, attemptId, switchGeneration: generation, source: rule.source.channel });
        const context: StepContext = {
          run,
          rule,
          stepId,
          step,
          attempt: { id: attemptId, number: 1 },
          now: this.#now,
          fields: async () => fields,
          trigger: async () => null,
          message: async () => message,
          output: (id) => outputs.get(id) ?? null,
          // A try makes nothing, so nothing counts against a limit.
          charge: () => ({ ok: true }),
          judge: judge ?? (async () => ({ kind: 'failed', code: 'JUDGE_NOT_COMPOSED' })),
          fence: async () => {},
        };
        const result = await executor.run(context);
        return result.kind === 'settled' ? { outcome: result.outcome, output: result.output } : null;
      } catch {
        // A kind not composed here, or one that cannot answer now, takes the outcome named for it, or its first.
        return null;
      }
    };
  }

  /**
   * One pass in turn: it joins the passes in turn once it holds its writer lease — the caller's, or its own — then
   * waits for the one before it, so two passes never run at once. None runs after the service stops.
   */
  async #pass(): Promise<number> {
    const before = this.#inTurn;
    let ended: () => void = () => {};
    this.#inTurn = new Promise<void>((resolve) => {
      ended = resolve;
    });
    try {
      await before;
      return this.#stopped ? 0 : await this.#run();
    } finally {
      ended();
      try {
        this.#afterStep?.();
      } catch {
        // The owner's dispatcher is its own: what a pass raised goes out at its next pump.
      }
    }
  }

  /**
   * A pass's work (0.37.0 §1): runs ended elsewhere finish, expired runs end, and — collection on and not paused — held
   * runs start in turn and every step whose time has come runs and settles. Steps of different runs run side by side,
   * at most `PASS_CONCURRENCY` at a time; a run's own steps run one after another, in the order the claim reads them,
   * each claimed and settled as before, so a run's steps keep their order. A run whose steps ran comes round again in
   * the same pass for those its settles made ready, at most `ROUNDS_PER_TICK` times; one whose round ran nothing waits
   * for the next pass. Once the budget is spent the pass claims no new step, and the steps it is running finish,
   * bounded by their own deadlines. Returns how many steps ran.
   */
  async #run(): Promise<number> {
    await this.#finishEndedElsewhere();
    await this.#expire();
    if (!this.#collecting()) return 0;
    const claimUntil = performance.now() + this.#passBudgetMs;
    // Each run with a round going, its rounds in this pass, and the runs whose last round ran nothing.
    const going = new Map<string, Promise<void>>();
    const rounds = new Map<string, number>();
    const resting = new Set<string>();
    let ran = 0;
    try {
      while (performance.now() < claimUntil) {
        // This look sees whatever a pump came for since the last.
        this.#again = false;
        await this.#startHeld();
        for (const [runId, stepIds] of this.#claimableByRun()) {
          if (going.size >= PASS_CONCURRENCY) break;
          const round = rounds.get(runId) ?? 0;
          if (going.has(runId) || resting.has(runId) || round >= ROUNDS_PER_TICK) continue;
          rounds.set(runId, round + 1);
          const turn = this.#round(runId, stepIds, claimUntil)
            .then((progressed) => {
              ran += progressed;
              if (progressed === 0) resting.add(runId);
            })
            .finally(() => {
              going.delete(runId);
              try {
                this.#afterStep?.();
              } catch {
                // The owner's dispatcher is its own: what this step raised goes out at its next pump.
              }
            });
          going.set(runId, turn);
        }
        if (going.size === 0) break;
        // Until a step ends, or a pump asks this pass to look again.
        await Promise.race([
          ...going.values(),
          new Promise<void>((resolve) => {
            this.#nudge = resolve;
          }),
        ]);
        this.#nudge = undefined;
      }
    } finally {
      this.#nudge = undefined;
      await Promise.all(going.values());
    }
    return ran;
  }

  /** The steps the claim would take now, each run's in the order it reads them, the runs oldest first. */
  #claimableByRun(): ReadonlyMap<string, readonly StepId[]> {
    const byRun = new Map<string, StepId[]>();
    for (const { runId, stepId } of claimableSteps(this.#store.database, this.#now(), this.#batch)) {
      const steps = byRun.get(runId);
      if (steps === undefined) byRun.set(runId, [stepId]);
      else steps.push(stepId);
    }
    return byRun;
  }

  /** One round of one run: its steps one after another, none claimed once the pass's budget is spent. */
  async #round(runId: string, stepIds: readonly StepId[], claimUntil: number): Promise<number> {
    let progressed = 0;
    for (const stepId of stepIds) {
      if (performance.now() >= claimUntil) break;
      try {
        if (await this.#runStep(runId, stepId)) progressed += 1;
      } catch {
        // One step's failure never holds back the others: its claim lapses and a later pass claims it again, each
        // claim counted, so a step that always fails ends its run at the step limit.
      }
    }
    return progressed;
  }

  /**
   * The runs an ending of authority cancelled outside the engine — a revocation, disable-all or an account's removal,
   * each in its own transaction, raising no event (W10) — finish here, after that commit: each step they ran gets its
   * executor's `finish`, as a run the engine ends does. Best-effort, whatever the switch: a run still live (its
   * transaction rolled back) is passed over, and a finish that fails changes nothing about the cancel.
   */
  async #finishEndedElsewhere(): Promise<void> {
    for (const id of takeRunsEndedElsewhere(this.#store.database)) {
      try {
        const row = readRun(this.#store.database, id);
        if (row?.state !== 'cancelled') continue;
        await this.#ended(row, this.#ruleOf(row), 'cancelled');
      } catch {
        // A run whose version cannot be read finishes nothing; it stays cancelled.
      }
    }
  }

  #collecting(): boolean {
    const settings = this.#store.database
      .prepare('SELECT enabled, paused FROM event_settings WHERE singleton = 1')
      .get() as { enabled: number; paused: number } | undefined;
    return settings?.enabled === 1 && settings.paused === 0;
  }

  /** A run's version, canonical, read once: a run finishes under the version it started on (W10). */
  #ruleOf(row: Pick<RunRow, 'rule_id' | 'rule_version'>): CanonicalFullRuleDocument {
    const key = `${row.rule_id}@${row.rule_version}`;
    const cached = this.#rules.get(key);
    if (cached !== undefined) return cached;
    const stored = this.#store.database
      .prepare('SELECT document FROM rule_versions WHERE rule_id = ? AND version = ?')
      .get(row.rule_id, row.rule_version) as { document: string } | undefined;
    if (stored === undefined) throw new CommsError('NOT_FOUND', 'the run’s workflow version is not stored');
    const rule = canonicalFullRuleDocument(JSON.parse(stored.document));
    if (rule.flow === undefined) throw new CommsError('BAD_DATA', 'the run’s workflow version has no flow');
    this.#rules.set(key, rule);
    return rule;
  }

  /** Runs past their deadline end expired (§5): their steps cancelled, their waiting deliveries too, their record purged. */
  async #expire(): Promise<void> {
    const now = this.#now();
    const due = this.#store.database
      .prepare(
        "SELECT id FROM workflow_runs WHERE state IN ('held', 'running', 'waiting') AND expires_at <= ? ORDER BY expires_at, id LIMIT ?",
      )
      .all(now, this.#batch) as Array<{ id: string }>;
    for (const { id } of due) await this.#expireOne(id).catch(() => undefined);
  }

  /** One expired run, on its own: a run that cannot be read holds back no other's expiry. */
  async #expireOne(id: string): Promise<void> {
    const row = readRun(this.#store.database, id);
    if (row === undefined) return;
    const rule = this.#ruleOf(row);
    const prepared = await this.#sink.prepare([this.#runTransition(row, rule, 'run-expired', 'RUN_EXPIRED')]);
    const ended = this.#store.immediate(() => {
      const current = readRun(this.#store.database, id);
      if (current === undefined || current.expires_at > this.#now()) return false;
      const ending = endRunInTransaction(this.#store.database, {
        runId: id,
        state: 'expired',
        code: 'RUN_EXPIRED',
        now: this.#now(),
      });
      if (ending === null) return false;
      this.#sink.commitInTransaction(this.#store.database, prepared);
      return true;
    });
    if (ended) await this.#ended(row, rule, 'expired');
  }

  /**
   * Held runs start in turn, oldest first (§5), each workflow's on its own: its oldest held runs, one after another,
   * while its own concurrent runs and its hour's runs allow. The first its limits still hold ends that workflow's turn
   * in this pass, so a backlog one workflow's limits hold — which a sender can build, since a held run is never dropped
   * — never hides another workflow's run (security review 0.36.0, M6). Every workflow's ceiling stops them all. Then
   * each held run not yet looked at is announced held, once. At most `batch` runs a pass, across every workflow.
   */
  async #startHeld(): Promise<void> {
    const database = this.#store.database;
    let budget = this.#batch;
    const workflows = database
      .prepare(
        `SELECT rule_id FROM workflow_runs WHERE state = 'held'
          GROUP BY rule_id ORDER BY MIN(started_at), rule_id LIMIT ?`,
      )
      .all(this.#batch) as Array<{ rule_id: string }>;
    for (const { rule_id: ruleId } of workflows) {
      if (budget <= 0) return;
      const held = database
        .prepare("SELECT id FROM workflow_runs WHERE rule_id = ? AND state = 'held' ORDER BY started_at, id LIMIT ?")
        .all(ruleId, budget) as Array<{ id: string }>;
      for (const { id } of held) {
        if (!anyRunMayStartInTransaction(database)) return;
        budget -= 1;
        // A run that cannot be read holds back no other's start; one its limits hold, its workflow's later runs.
        if ((await this.#startOne(id).catch(() => 'gone' as const)) === 'held') break;
      }
    }
    if (budget <= 0) return;
    const unseen = database
      .prepare(
        `SELECT id FROM workflow_runs AS run
          WHERE run.state = 'held' AND NOT EXISTS (SELECT 1 FROM workflow_steps AS step WHERE step.run_id = run.id)
          ORDER BY run.started_at, run.id LIMIT ?`,
      )
      .all(budget) as Array<{ id: string }>;
    for (const { id } of unseen) {
      if (!anyRunMayStartInTransaction(database)) return;
      await this.#startOne(id).catch(() => undefined);
    }
  }

  /**
   * One held run, on its own: started, still held by its limits — announced held when this is its first look — or gone
   * meanwhile. A run held for the first time is announced once; one that starts is announced started.
   */
  async #startOne(id: string): Promise<'started' | 'held' | 'gone'> {
    const database = this.#store.database;
    const row = readRun(database, id);
    if (row === undefined || row.state !== 'held') return 'gone';
    const rule = this.#ruleOf(row);
    const flow = rule.flow as FlowDocumentV1;
    const first = readSteps(database, id).length === 0;
    const now = this.#now();
    // Read only: whether it would start, so a run its hour still holds costs nothing until it frees.
    const own = database
      .prepare("SELECT COUNT(*) AS count FROM workflow_runs WHERE rule_id = ? AND state IN ('running', 'waiting')")
      .get(row.rule_id) as { count: number };
    const startable =
      own.count < flow.limits.concurrentRuns && limitInTransaction(database, row.rule_id, 'run', flow.limits, now).ok;
    if (!startable && !first) return 'held';
    const started = startable ? await this.#sink.prepare([this.#runTransition(row, rule, 'run-started', null)]) : null;
    const announced =
      first && !startable ? await this.#sink.prepare([this.#runTransition(row, rule, 'run-held', null)]) : null;
    const outcome = this.#store.immediate(() => {
      const outcome = startRunInTransaction(database, { runId: id, flow, now: this.#now() });
      if (outcome === 'started' && started !== null) this.#sink.commitInTransaction(database, started);
      if (outcome === 'held-first' && announced !== null) this.#sink.commitInTransaction(database, announced);
      return outcome;
    });
    return outcome === 'started' || outcome === 'gone' ? outcome : 'held';
  }

  /** One step: claimed, fenced, run through its executor, and settled once. True when it ran. */
  async #runStep(runId: string, stepId: StepId): Promise<boolean> {
    const database = this.#store.database;
    const row = readRun(database, runId);
    if (row === undefined || (row.state !== 'running' && row.state !== 'waiting')) return false;
    const rule = this.#ruleOf(row);
    const flow = rule.flow as FlowDocumentV1;
    const step = flow.steps[stepId];
    if (step === undefined) return false;
    const before = readSteps(database, runId);
    const first = (before.find((entry) => entry.step_id === stepId)?.attempts ?? 0) === 0;
    const startedEvents = first
      ? await this.#sink.prepare([this.#stepTransition(row, rule, before, stepId, 'started', { attempt: 1 })])
      : null;
    const claim = this.#store.immediate(() => {
      const claimed = claimStepInTransaction(database, {
        runId,
        stepId,
        now: this.#now(),
        leaseMs: this.#leaseMs,
        attemptId: this.#newId(),
        leaseToken: this.#newId(),
      });
      if (typeof claimed !== 'string' && claimed.first && startedEvents !== null)
        this.#sink.commitInTransaction(database, startedEvents);
      return claimed;
    });
    if (claim === 'none') return false;
    if (claim === 'step-limit') {
      await this.#endRun(row, rule, 'failed', 'STEP_LIMIT');
      return true;
    }
    this.#failpoint?.('after-claim');
    // Before the step runs, and before each effect it makes: its authority, and its claim still its own, in a run still
    // going. A run the person cancelled meanwhile — in its own transaction, not behind this pass — runs nothing more.
    const fence = async () => {
      await this.#fence(row);
      if (!isCurrentStepClaim(database, claim)) throw runNotLive();
    };
    try {
      await fence();
    } catch (error) {
      if (isRunNotLive(error)) return false;
      if (isAuthorityGone(error)) await this.#cancelForAuthority(row, rule, reasonOf(error));
      else this.#release(claim);
      return isAuthorityGone(error);
    }
    const outputs = new Map<StepId, Output>();
    for (const entry of before) {
      const output = entry.state === 'done' ? stepOutput(entry) : null;
      if (output !== null) outputs.set(entry.step_id, output);
    }
    const context = stepContextFor({
      store: this.#store,
      cipher: this.#cipher,
      run: runViewOf(row),
      rule,
      stepId,
      step,
      attempt: { id: claim.attemptId, number: claim.attempt },
      now: this.#now,
      sealedRecord: row.encrypted_record,
      outputs,
      judge: this.#judgeFor?.({
        run: runViewOf(row),
        stepId,
        attemptId: claim.attemptId,
        switchGeneration: row.switch_generation,
        source: rule.source.channel,
      }),
      fence,
    });
    let result: StepResult;
    let shadowRecord: PreparedShadowRecord | null = null;
    try {
      if (row.shadow === 1 && shadowHandles(step)) {
        // A shadow version (§7.7) runs no effect: each becomes a dry-run record, and a wait times out at once.
        const shadowed = await shadowStep({
          cipher: this.#cipher,
          run: runViewOf(row),
          rule,
          stepId,
          step,
          fields: await context.fields(),
          outputs,
          path: this.#path(before, null, false),
          installationId: this.#store.installationId,
          now: this.#now(),
          newDeliveryId: () => randomUUID(),
          workspaceOf: workspaceOfAccount(this.#config),
        });
        result = shadowed.result;
        shadowRecord = shadowed.record;
      } else {
        const executor = this.#executors.get(step.kind);
        result = claim.wake === null ? await executor.run(context) : await executor.resume(context, claim.wake);
      }
    } catch (error) {
      // The run ended while the step ran: what it had begun goes no further, and nothing settles.
      if (isRunNotLive(error)) return true;
      if (isAuthorityGone(error)) {
        await this.#cancelForAuthority(row, rule, reasonOf(error));
        return true;
      }
      result =
        error instanceof CommsError && error.details?.reason === STEP_KIND_UNAVAILABLE
          ? { kind: 'failed', code: STEP_KIND_UNAVAILABLE }
          : claim.attempt < THROWN_TRIES
            ? { kind: 'retry', at: this.#now() + 1_000 * 2 ** claim.attempt, code: 'STEP_THREW' }
            : { kind: 'failed', code: 'STEP_THREW' };
    }
    this.#failpoint?.('after-effect');
    let delivery: { readonly deliveryId: string } | null = null;
    if (result.kind === 'deliver') {
      if (this.#deliveries === undefined || step.kind !== 'deliver')
        result = { kind: 'failed', code: 'DELIVER_NOT_COMPOSED' };
      else {
        try {
          delivery = await this.#deliveries.prepare({ run: runViewOf(row), rule, request: result.delivery, context });
        } catch (error) {
          if (isAuthorityGone(error)) {
            await this.#cancelForAuthority(row, rule, reasonOf(error));
            return true;
          }
          // A delivery the run's record cannot make — its target, its source — fails the step, closed.
          result = { kind: 'failed', code: error instanceof CommsError ? reasonOf(error) : 'DELIVERY_UNPREPARED' };
        }
      }
    }
    await this.#settle(row, rule, claim, result, delivery, shadowRecord);
    return true;
  }

  /** The engine's fence before each step (§5, step 2): the version's authority and generation, the account, not paused. */
  async #fence(row: RunRow): Promise<void> {
    await assertDisclosable({
      database: this.#store.database,
      approvals: this.#approvals,
      config: this.#config,
      accountId: row.account_id,
      boundary: 'dispatch',
      ruleId: row.rule_id,
      ruleVersion: row.rule_version,
      switchGeneration: row.switch_generation,
    });
    if (!this.#collecting())
      throw new CommsError('TRANSIENT', 'collection is paused or off', { details: { reason: 'COLLECTION_PAUSED' } });
  }

  /** Gives a claim back unused: the step is as it was, and nothing counts as executed. */
  #release(claim: ClaimedStep): void {
    this.#store.immediate(() => {
      const database = this.#store.database;
      if (!isCurrentStepClaim(database, claim)) return;
      const back = claim.wake === null ? 'ready' : 'waiting';
      database
        .prepare(
          `UPDATE workflow_steps SET state = ?, attempt_id = NULL, lease_token = NULL, lease_until = NULL
            WHERE run_id = ? AND step_id = ? AND attempt_id = ? AND lease_token = ?`,
        )
        .run(back, claim.runId, claim.stepId, claim.attemptId, claim.leaseToken);
      if (claim.counted)
        database
          .prepare('UPDATE workflow_runs SET executed_steps = MAX(executed_steps - 1, 0) WHERE id = ?')
          .run(claim.runId);
    });
  }

  /** The settle (§5, step 5): planned from the run's steps as read, committed only if nothing moved since. */
  async #settle(
    row: RunRow,
    rule: CanonicalFullRuleDocument,
    claim: ClaimedStep,
    result: StepResult,
    delivery: { readonly deliveryId: string } | null,
    shadowRecord: PreparedShadowRecord | null = null,
  ): Promise<void> {
    const database = this.#store.database;
    for (let tries = 0; tries < SETTLE_TRIES; tries += 1) {
      const steps = readSteps(database, row.id);
      const planned = this.#plan(row, rule, steps, claim, result, delivery);
      const prepared: PreparedEvents = await this.#sink.prepare(planned.transitions);
      const settled = this.#store.immediate(() => {
        if (!settleStepInTransaction(database, planned.settle)) return false;
        if (delivery !== null) this.#deliveries?.insertInTransaction(database, delivery);
        if (shadowRecord !== null) insertShadowRecordInTransaction(database, row, shadowRecord);
        this.#sink.commitInTransaction(database, prepared);
        this.#failpoint?.('before-settle-commit');
        return true;
      });
      if (settled) {
        if (planned.settle.run.state === 'done' || planned.settle.run.state === 'failed')
          await this.#ended(row, rule, planned.settle.run.state);
        const waited = planned.settle.step;
        if (waited.state === 'waiting' && (waited.wait?.kind === 'turn-end' || waited.wait?.kind === 'session-idle'))
          this.#onRelayWait?.();
        return;
      }
      // Lost to a later attempt, or to the run's end: the settle is dropped. Otherwise a step moved: plan again.
      if (!this.#store.immediate(() => isCurrentStepClaim(database, claim))) return;
    }
  }

  /** What a settle writes and which transitions it raises, from the run's steps as `steps` holds them. */
  #plan(
    row: RunRow,
    rule: CanonicalFullRuleDocument,
    steps: readonly StepRow[],
    claim: ClaimedStep,
    result: StepResult,
    delivery: { readonly deliveryId: string } | null,
  ): { readonly settle: SettlePlan; readonly transitions: readonly StepTransition[] } {
    const flow = rule.flow as FlowDocumentV1;
    const step = flow.steps[claim.stepId] as FlowStep;
    const now = this.#now();
    const states = new Map(steps.map((entry) => [entry.step_id, entry.state as string]));
    const outcomes = new Map(steps.map((entry) => [entry.step_id, entry.outcome]));
    const durationMs = Math.max(0, now - claim.startedAt);
    const transitions: StepTransition[] = [];
    let ready: StepId[] = [];
    let update: SettlePlan['step'];
    const settledResult = this.#checked(step, result);
    switch (settledResult.kind) {
      case 'settled': {
        update = { state: 'done', outcome: settledResult.outcome, output: settledResult.output };
        states.set(claim.stepId, 'done');
        outcomes.set(claim.stepId, settledResult.outcome);
        ready = nextSteps(step, settledResult.outcome).filter((id) => !states.has(id) && flow.steps[id] !== undefined);
        for (const id of ready) states.set(id, 'ready');
        const failure = FAILURE_OUTCOMES[step.kind]?.includes(settledResult.outcome) === true;
        transitions.push(
          this.#stepTransition(row, rule, steps, claim.stepId, failure ? 'failed' : 'succeeded', {
            outcome: settledResult.outcome,
            output: settledResult.output,
            attempt: claim.attempt,
            durationMs,
            settled: true,
          }),
        );
        break;
      }
      case 'failed':
        update = { state: 'failed', code: settledResult.code };
        states.set(claim.stepId, 'failed');
        transitions.push(
          this.#stepTransition(row, rule, steps, claim.stepId, 'failed', {
            attempt: claim.attempt,
            durationMs,
            error: settledResult.code,
            settled: true,
          }),
        );
        break;
      case 'wait': {
        const wakeAt = Math.min(settledResult.wakeAt, row.expires_at);
        update = {
          state: 'waiting',
          wait: { kind: settledResult.wait, key: settledResult.key, wakeAt },
          deliveryId: null,
          output: settledResult.output ?? null,
        };
        states.set(claim.stepId, 'waiting');
        transitions.push(
          this.#stepTransition(row, rule, steps, claim.stepId, 'waiting', {
            attempt: claim.attempt,
            output: settledResult.output ?? null,
            wait: { kind: settledResult.wait, since: now },
          }),
        );
        break;
      }
      case 'deliver':
        update = { state: 'waiting', wait: null, deliveryId: delivery?.deliveryId ?? null, output: null };
        states.set(claim.stepId, 'waiting');
        transitions.push(this.#stepTransition(row, rule, steps, claim.stepId, 'waiting', { attempt: claim.attempt }));
        break;
      case 'retry':
        update = { state: 'ready', nextAt: Math.min(settledResult.at, row.expires_at), code: settledResult.code };
        states.set(claim.stepId, 'ready');
        transitions.push(
          this.#stepTransition(row, rule, steps, claim.stepId, 'retrying', {
            attempt: claim.attempt,
            error: settledResult.code,
            nextAt: settledResult.at,
          }),
        );
        break;
    }
    const live = new Set([...states].filter(([, state]) => LIVE.has(state)).map(([id]) => id));
    const settledIds = new Set([...states].filter(([, state]) => SETTLED.has(state)).map(([id]) => id));
    const skipped = unreachableAfter(flow, live, settledIds);
    for (const id of skipped) {
      states.set(id, 'skipped');
      transitions.push(this.#stepTransition(row, rule, steps, id, 'skipped', {}));
    }
    let run: SettlePlan['run'];
    if (live.size > 0) run = { state: [...live].some((id) => states.get(id) !== 'waiting') ? 'running' : 'waiting' };
    else {
      const failing = [...states].find(([id, state]) => {
        if (state === 'failed') return true;
        const outcome = outcomes.get(id);
        const entry = flow.steps[id];
        return (
          state === 'done' &&
          outcome !== null &&
          outcome !== undefined &&
          entry !== undefined &&
          FAILURE_OUTCOMES[entry.kind]?.includes(outcome) === true &&
          nextSteps(entry, outcome).length === 0
        );
      });
      run =
        failing === undefined
          ? { state: 'done', endCode: null }
          : {
              state: 'failed',
              endCode:
                failing[0] === claim.stepId && update.state === 'failed'
                  ? update.code
                  : (steps.find((entry) => entry.step_id === failing[0])?.last_error_code ?? 'STEP_FAILED'),
            };
      transitions.push(
        this.#runTransition(
          { ...row, executed_steps: row.executed_steps },
          rule,
          run.state === 'done' ? 'run-finished' : 'run-failed',
          run.endCode,
          this.#path(steps, claim.stepId, update.state === 'done' || update.state === 'failed'),
        ),
      );
    }
    return {
      settle: {
        runId: row.id,
        stepId: claim.stepId,
        attemptId: claim.attemptId,
        leaseToken: claim.leaseToken,
        expected: stepStates(steps, claim.stepId),
        step: update,
        ready,
        skipped,
        run,
        now,
      },
      transitions,
    };
  }

  /** A result an executor gave, held to its step: an outcome the step has, and a closed output that is an object. */
  #checked(step: FlowStep, result: StepResult): StepResult {
    if (result.kind !== 'settled') return result;
    // A team step's outcomes are its teams' own words, then none and unsure (design 2026-11-22-describe-linear §6.1).
    const outcomes =
      step.kind === 'split'
        ? [SPLIT_OUTCOME]
        : step.kind === 'team'
          ? outcomesOf(step)
          : (STEP_OUTCOMES[step.kind] ?? []);
    if (!outcomes.includes(result.outcome)) return { kind: 'failed', code: 'OUTCOME_UNKNOWN' };
    if (!isOutputObject(result.output)) return { kind: 'failed', code: 'OUTPUT_INVALID' };
    return result;
  }

  /** The run's path so far (W.2): its settled steps in the order they settled, and this one when it settles now. */
  #path(steps: readonly StepRow[], stepId: StepId | null, settlesNow: boolean): readonly StepId[] {
    const path = steps
      .filter((entry) => (entry.state === 'done' || entry.state === 'failed') && entry.settle_seq !== null)
      .sort((left, right) => (left.settle_seq as number) - (right.settle_seq as number))
      .map((entry) => entry.step_id);
    return stepId !== null && settlesNow && !path.includes(stepId) ? [...path, stepId] : path;
  }

  #stepTransition(
    row: RunRow,
    rule: CanonicalFullRuleDocument,
    steps: readonly StepRow[],
    stepId: StepId,
    transition: StepTransition['transition'],
    detail: {
      readonly outcome?: string;
      readonly output?: Output | null;
      readonly attempt?: number;
      readonly durationMs?: number;
      readonly error?: string;
      readonly nextAt?: number;
      readonly wait?: { readonly kind: WaitKind; readonly since: number };
      readonly settled?: boolean;
    },
  ): StepTransition {
    const flow = rule.flow as FlowDocumentV1;
    return {
      run: runViewOf(row),
      rule,
      stepId,
      transition,
      outcome: detail.outcome ?? null,
      output: detail.output ?? null,
      attempt: detail.attempt ?? 0,
      index: stepOrder(flow).indexOf(stepId) + 1,
      path: this.#path(steps, stepId, detail.settled === true),
      durationMs: detail.durationMs ?? null,
      error: detail.error ?? null,
      nextAt: detail.nextAt ?? null,
      wait: detail.wait ?? null,
      at: this.#now(),
    };
  }

  #runTransition(
    row: RunRow,
    rule: CanonicalFullRuleDocument,
    transition: RunTransition,
    endCode: string | null,
    path?: readonly StepId[],
  ): StepTransition {
    return {
      run: runViewOf(row),
      rule,
      stepId: null,
      transition,
      outcome: null,
      output: { steps: row.executed_steps, endCode },
      attempt: 0,
      index: 0,
      path: path ?? this.#path(readSteps(this.#store.database, row.id), null, false),
      durationMs: null,
      error: endCode,
      nextAt: null,
      wait: null,
      at: this.#now(),
    };
  }

  /**
   * Ends a run failed outside a settle — its 64 executed steps reached (§7.5) — with its event, as any other ending:
   * its deliveries still waiting are cancelled and purged, so none is handed over after it failed.
   */
  async #endRun(row: RunRow, rule: CanonicalFullRuleDocument, state: 'failed', code: string): Promise<void> {
    const prepared = await this.#sink.prepare([this.#runTransition(row, rule, 'run-failed', code)]);
    const ended = this.#store.immediate(() => {
      const database = this.#store.database;
      if (!failRunInTransaction(database, { runId: row.id, code, now: this.#now() })) return false;
      this.#sink.commitInTransaction(database, prepared);
      return true;
    });
    if (ended) await this.#ended(row, rule, state);
  }

  /** A run whose authority is gone (W10): cancelled at once, with no event, since nothing of it may go out. */
  async #cancelForAuthority(row: RunRow, rule: CanonicalFullRuleDocument, code: string): Promise<void> {
    const ended = this.#store.immediate(() =>
      endRunInTransaction(this.#store.database, { runId: row.id, state: 'cancelled', code, now: this.#now() }),
    );
    if (ended !== null) await this.#ended(row, rule, 'cancelled');
  }

  /** After a run ends: each step's executor finishes (a worktree's cleanup), then every composition's hook. Never throws. */
  async #ended(row: RunRow, rule: CanonicalFullRuleDocument, state: 'done' | 'failed' | 'cancelled' | 'expired') {
    const flow = rule.flow as FlowDocumentV1;
    const view = runViewOf(row);
    const steps = readSteps(this.#store.database, row.id);
    const outputs = new Map<StepId, Output>();
    for (const entry of steps) {
      const output = stepOutput(entry);
      if (output !== null) outputs.set(entry.step_id, output);
    }
    for (const entry of steps) {
      if (entry.attempts === 0) continue;
      const step = flow.steps[entry.step_id];
      if (step === undefined) continue;
      try {
        const executor = this.#executors.get(step.kind);
        if (executor.finish === undefined) continue;
        await executor.finish(
          stepContextFor({
            store: this.#store,
            cipher: this.#cipher,
            run: view,
            rule,
            stepId: entry.step_id,
            step,
            attempt: { id: entry.attempt_id ?? '', number: entry.attempts },
            now: this.#now,
            sealedRecord: null,
            outputs,
            fence: () => this.#fence(row),
          }),
          state,
        );
      } catch {
        // A finish never throws by contract; one that does leaves the run ended as it is.
      }
    }
    for (const hook of this.#onRunEnded) {
      try {
        await hook(view);
      } catch {
        // A composition's hook is its own; the run has ended whatever it does.
      }
    }
  }
}
