import {
  aiAccountEnabledIn,
  assertAiAccount,
  CommsError,
  type Config,
  type ConfigStore,
  canonicalJson,
  newBoundary,
  parseOrganisation,
  tenantJobsEnabled,
  tenantOfAccounts,
  wrapUntrusted,
} from '@agentcomms/core';
import { type JsonValue, STEP_OUTCOMES } from '@agentcomms/events';
import { aiAccountOf } from '../domain/ai-accounts.ts';
import {
  ANALYSE_CHOICES_IN_WORDS,
  ANALYSE_PROVIDERS,
  ANALYSE_ROUTES,
  type AnalyseChoice,
  type AnalyseProvider,
  type AnalyseSubscription,
  buildAnalyseRequest,
  chooseAnalyseProvider,
  isAnalyseChoice,
  isAnalyseSubscription,
  isHeaderSafeKey,
} from '../domain/analyse-model.ts';
import { ANALYSE_PROMPTS } from '../domain/analyse-prompts.ts';
import { MESSAGE_DECISION_OUTCOMES, type MessageDecisionOutcome } from '../domain/messages.ts';
import type { EventSecretProvider } from '../domain/providers.ts';
import {
  ANALYSE_SENT,
  ANALYSE_WINDOW_MS,
  type AnalysedStep,
  analysedSteps,
  deterministicSuggestions,
  type JudgedFact,
  type ModelPartRequest,
  modelInput,
  modelPartsPlan,
  type QueueFact,
  type RuleAnalyseFacts,
  type RuleAnalyseModelV1,
  type RuleAnalyseResultV1,
  type RuleSuggestionV1,
  readModelAnswer,
  type StepQueueFact,
  type StepRunFact,
  summariseAnalyseFacts,
} from '../domain/rule-analyse.ts';
import {
  ANALYSE_SUBSCRIPTION_ROUTES,
  readSubscriptionAnalyseRun,
  subscriptionAnalyseRequest,
} from '../domain/subscription-analyse.ts';
import type { EventDatabase } from '../store/database.ts';
import { type EventRecordCipher, RecordStorageError } from '../store/records.ts';
import { AnalyseTransport } from './analyse-transport.ts';
import { senderDomainLocation } from './sender-domains.ts';
import { SUBSCRIPTION_JUDGE_RUNNER, type SubscriptionRunner } from './subscription-judge.ts';

/**
 * `rule analyse <ruleId> [--draft -]` in the event service (0.33.0 design §3.3): the person's view, reached only from
 * the CLI and the app. It reads the rule's stored version (the active one, else the newest) or the person's draft, and
 * content-free counts of the rule's last 30 days: its decisions and their outcomes; the judge's answers, their spread
 * and, per sending domain, what it said — from each decision's encrypted judge metadata, which holds numbers and that
 * domain, never a message; and its queue items done or dismissed against the judge's number. It reads no ingest
 * projection, no queue item's content, no delivery record and no dry-run log, so no subject, body, snippet or address.
 *
 * It suggests from the counts alone, and then asks a model — on the provider the person picks among those with a key, or
 * on their own signed-in Claude or Codex when they or their workspace's Analyse job name it (owner decision 2026-11-18)
 * — to improve the judge's question, a session's text and a Linear title, each through its fixed brief, sending only the
 * rule's own text and the counts. It never applies anything and writes nothing.
 *
 * A workflow with a flow (design 2026-10-29-describe-test-bench §4.4): each judge, route and condition step's closed
 * outcomes in the runs started in the window, counted only where the step was of the same kind in the version that ran;
 * and a judge step's number, the one value of a step's output read — in SQL, as a JSON number and nothing else, since
 * other kinds' outputs hold words (a route's project name, a session's id) — joined to the queue items its runs made. A
 * step's output is never read whole, and nothing from it but that number leaves the database.
 */

/** At most this many of the newest judged decisions are read; the counts say how many decisions there were in all. */
export const ANALYSE_MAX_DECISIONS_READ = 2_000;
/** At most this many of a workflow's newest runs in the window have their steps read. */
export const ANALYSE_MAX_RUNS_READ = 2_000;
/** A draft is at most this large, as JSON: it travels in one control frame. */
export const ANALYSE_DRAFT_MAX_BYTES: number = 48 * 1024;

const RULE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

export interface RuleAnalyseServiceOptions {
  readonly store: EventDatabase;
  readonly cipher: Pick<EventRecordCipher, 'decrypt'>;
  /** Whether each AI provider has a key: presence only. */
  readonly keyPresence: () => readonly { readonly provider: EventSecretProvider; readonly hasKey: boolean }[];
  /** The provider's key for this workspace, read at the call and never kept, or null when it has none. */
  readonly keyFor: (input: {
    readonly tenant: string | null;
    readonly provider: AnalyseProvider;
  }) => Promise<string | null>;
  /** What says which workspace the workflow is in, and what is enabled there (workspaces design WS20.3). */
  readonly config: Pick<ConfigStore, 'load'>;
  readonly transport?: Pick<AnalyseTransport, 'call'> | undefined;
  /** What runs the signed-in `claude` or `codex`: the owner process's one runner, which judging uses too. */
  readonly subscriptions?: Pick<SubscriptionRunner, 'run'> | undefined;
  readonly now?: (() => number) | undefined;
}

interface DecisionRow {
  readonly id: string;
  readonly outcome: string;
  readonly metadata_state: string;
  readonly encrypted_record: Uint8Array | null;
  readonly hold_created_at: number | null;
}

/** A part's answer: a suggestion, nothing to change (null), or the closed word for why there is none. */
type AskResult = { readonly after: string; readonly why: string } | null | string;

/** A part asked of a subscription: its answer, and whether its program was ever started for it. */
interface ProgramAskResult {
  readonly answer: AskResult;
  readonly started: boolean;
}

interface JudgeMetadata {
  readonly value: number;
  readonly threshold: number;
  readonly judgeId: string | null;
}

function usage(message: string): never {
  throw new CommsError('USAGE', message);
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

/** `rule analyse`'s arguments, read strictly: a rule id, an optional draft object, an optional provider. */
export function parseRuleAnalyseArguments(args: Readonly<Record<string, unknown>>): {
  readonly ruleId: string;
  readonly draft: Readonly<Record<string, unknown>> | undefined;
  readonly provider: AnalyseChoice | undefined;
  readonly tenant: string | undefined;
} {
  for (const key of Object.keys(args))
    if (!['ruleId', 'draft', 'provider', 'tenant'].includes(key))
      usage(`workflow analyse takes no ${key.slice(0, 40)}`);
  const { ruleId, draft, provider, tenant } = args;
  if (tenant !== undefined && (typeof tenant !== 'string' || parseOrganisation(tenant) === null))
    usage('a workspace is named by its word');
  if (typeof ruleId !== 'string' || !RULE_ID.test(ruleId))
    usage('a workflow id is a word of letters, digits and . _ : -');
  if (provider !== undefined && !isAnalyseChoice(provider)) usage(`Analyse's provider is ${ANALYSE_CHOICES_IN_WORDS}`);
  if (draft === undefined) return { ruleId, draft: undefined, provider, tenant };
  const document = record(draft);
  if (document === null) usage('a draft is one JSON object: a workflow document');
  let bytes: number;
  try {
    bytes = Buffer.byteLength(canonicalJson(document as JsonValue));
  } catch {
    usage('a draft is plain JSON');
  }
  if (bytes > ANALYSE_DRAFT_MAX_BYTES) usage(`a draft is at most ${ANALYSE_DRAFT_MAX_BYTES} bytes of JSON`);
  if (document.ruleId !== undefined && document.ruleId !== ruleId) usage('the draft is a version of another workflow');
  return { ruleId, draft: document, provider, tenant };
}

/**
 * The workspace Analyse works in: the one a workflow's trigger accounts belong to (WS18), and the one named, for a draft
 * that has none yet. Named and worked out must agree, and accounts of two have none, so a model is not asked.
 */
function workflowTenant(
  config: Config,
  document: Readonly<Record<string, unknown>>,
  named: string | undefined,
): string | null {
  const accountIds = record(document.source)?.accountIds;
  const ids = Array.isArray(accountIds) ? accountIds.filter((id): id is string => typeof id === 'string') : [];
  if (ids.length === 0) return named ?? null;
  const tenant = tenantOfAccounts(config, ids);
  return named === undefined || named === tenant ? tenant : null;
}

/** What a workspace's job names. A job is held to what is enabled when it is read, and takes only these. */
function analyseJob(config: Config, tenant: string | null): AnalyseChoice | undefined {
  const job = tenant === null ? undefined : tenantJobsEnabled(config, tenant).analyse;
  return isAnalyseChoice(job) ? job : undefined;
}

export class RuleAnalyseService {
  readonly #store: EventDatabase;
  readonly #cipher: Pick<EventRecordCipher, 'decrypt'>;
  readonly #keyPresence: RuleAnalyseServiceOptions['keyPresence'];
  readonly #keyFor: RuleAnalyseServiceOptions['keyFor'];
  readonly #config: RuleAnalyseServiceOptions['config'];
  readonly #transport: Pick<AnalyseTransport, 'call'>;
  readonly #subscriptions: Pick<SubscriptionRunner, 'run'>;
  readonly #now: () => number;

  constructor(options: RuleAnalyseServiceOptions) {
    this.#store = options.store;
    this.#cipher = options.cipher;
    this.#keyPresence = options.keyPresence;
    this.#keyFor = options.keyFor;
    this.#config = options.config;
    this.#transport = options.transport ?? new AnalyseTransport();
    this.#subscriptions = options.subscriptions ?? SUBSCRIPTION_JUDGE_RUNNER;
    this.#now = options.now ?? Date.now;
  }

  async analyse(args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<RuleAnalyseResultV1> {
    const { ruleId, draft, provider: named, tenant: tenantNamed } = parseRuleAnalyseArguments(args);
    const stored = this.#stored(ruleId);
    if (stored === null && draft === undefined)
      throw new CommsError('NOT_FOUND', 'the requested workflow does not exist', {
        hint: 'workflows list gives every workflow; a new workflow is analysed as a draft, with --draft -.',
      });
    const document = draft ?? (stored?.document as Readonly<Record<string, unknown>>);
    const facts = await this.#facts(ruleId, document);
    const boundary = newBoundary();
    const wrapDomain = (domain: string) => wrapUntrusted(domain, { field: 'senderDomain' }, boundary);
    const counts = summariseAnalyseFacts(facts, wrapDomain);
    const suggestions: RuleSuggestionV1[] = [
      ...deterministicSuggestions(document, facts, { hasHistory: stored !== null, wrapDomain }),
    ];
    const { model, suggested } = await this.#model(document, stored?.document, counts, named, tenantNamed, signal);
    suggestions.push(...suggested);
    return {
      ruleId,
      analysed: draft === undefined ? { source: 'stored', version: stored?.version as number } : { source: 'draft' },
      counts,
      suggestions,
      model,
    };
  }

  /** The rule's active version, else its newest; null when it has none. */
  #stored(ruleId: string): { readonly version: number; readonly document: unknown } | null {
    const rows = this.#store.database
      .prepare('SELECT version, document, state FROM rule_versions WHERE rule_id = ? ORDER BY version DESC')
      .all(ruleId) as unknown as { version: number; document: string; state: string | null }[];
    const chosen = rows.find((row) => row.state === 'active') ?? rows[0];
    return chosen === undefined ? null : { version: chosen.version, document: JSON.parse(chosen.document) };
  }

  /** The decision's judge metadata: its number, bar and judge; null when there is none, or none kept. */
  async #metadata(row: Pick<DecisionRow, 'id' | 'metadata_state' | 'encrypted_record'>): Promise<JudgeMetadata | null> {
    if (row.metadata_state === 'purged' || row.encrypted_record === null) return null;
    let metadata: Readonly<Record<string, unknown>> | null;
    try {
      metadata = record(
        JSON.parse(
          (
            await this.#cipher.decrypt(
              { table: 'decisions', column: 'encryptedRecord', key: [{ type: 'text', value: row.id }] },
              row.encrypted_record,
            )
          ).toString('utf8'),
        ),
      );
    } catch (error) {
      if (error instanceof RecordStorageError || error instanceof SyntaxError) return null;
      throw error;
    }
    // Only these three fields are read from it; nothing else in it could reach a result or a model.
    const value = metadata?.value;
    const threshold = metadata?.threshold;
    if (typeof value !== 'number' || !Number.isFinite(value) || typeof threshold !== 'number') return null;
    return {
      value,
      threshold,
      judgeId: typeof metadata?.judgeId === 'string' ? metadata.judgeId : null,
    };
  }

  /**
   * The sending domains this rule's decisions still keep — each only until its projection's deadline (security review
   * of 0.33.0, finding 9) — by decision id. A domain that cannot be opened is left out.
   */
  async #senderDomains(ruleId: string): Promise<ReadonlyMap<string, string>> {
    const rows = this.#store.database
      .prepare(
        `SELECT decision_id, encrypted_domain FROM decision_sender_domains
          WHERE rule_id = ? AND expires_at > ?
          LIMIT ?`,
      )
      .all(ruleId, this.#now(), ANALYSE_MAX_DECISIONS_READ) as unknown as {
      decision_id: string;
      encrypted_domain: Uint8Array;
    }[];
    const domains = new Map<string, string>();
    for (const row of rows) {
      try {
        domains.set(
          row.decision_id,
          (await this.#cipher.decrypt(senderDomainLocation(row.decision_id), row.encrypted_domain)).toString('utf8'),
        );
      } catch (error) {
        if (!(error instanceof RecordStorageError)) throw error;
      }
    }
    return domains;
  }

  async #facts(ruleId: string, document: Readonly<Record<string, unknown>>): Promise<RuleAnalyseFacts> {
    const since = this.#now() - ANALYSE_WINDOW_MS;
    const database = this.#store.database;
    // A decision is in the window when its event was observed in it, as `rule show` counts (the event service keeps no
    // decision time).
    const decisions = database
      .prepare(
        `SELECT d.id, d.outcome, d.metadata_state, d.encrypted_record, d.hold_created_at
           FROM decisions AS d JOIN ingest AS i ON i.event_id = d.event_id
          WHERE d.rule_id = ? AND i.observed_at >= ?
          ORDER BY i.observed_at DESC, d.id`,
      )
      .all(ruleId, since) as unknown as DecisionRow[];
    const outcomes = Object.fromEntries(MESSAGE_DECISION_OUTCOMES.map((outcome) => [outcome, 0])) as Record<
      MessageDecisionOutcome,
      number
    >;
    for (const row of decisions)
      if ((MESSAGE_DECISION_OUTCOMES as readonly string[]).includes(row.outcome))
        outcomes[row.outcome as MessageDecisionOutcome] += 1;
    const read = new Map<string, JudgeMetadata | null>();
    const metadataOf = async (row: Pick<DecisionRow, 'id' | 'metadata_state' | 'encrypted_record'>) => {
      if (!read.has(row.id)) read.set(row.id, await this.#metadata(row));
      return read.get(row.id) ?? null;
    };
    const domains = await this.#senderDomains(ruleId);
    const judged: JudgedFact[] = [];
    for (const row of decisions.slice(0, ANALYSE_MAX_DECISIONS_READ)) {
      const metadata = await metadataOf(row);
      if (metadata === null) continue;
      judged.push({
        value: metadata.value,
        yes: metadata.value >= metadata.threshold,
        held: row.outcome === 'hold' || row.hold_created_at !== null,
        senderDomain: domains.get(row.id) ?? null,
      });
    }
    // The judge's number for each item the person kept or dismissed — only this judge's, so the numbers compare.
    const judgeId = record(record(document.agentic)?.judge)?.judgeId;
    const items = database
      .prepare(
        `SELECT q.state, d.id, d.metadata_state, d.encrypted_record
           FROM queue_items AS q LEFT JOIN decisions AS d ON d.id = q.decision_id
          WHERE q.rule_id = ? AND q.arrived_at >= ?
          ORDER BY q.arrived_at DESC, q.id
          LIMIT ?`,
      )
      .all(ruleId, since, ANALYSE_MAX_DECISIONS_READ) as unknown as {
      state: QueueFact['state'];
      id: string | null;
      metadata_state: string | null;
      encrypted_record: Uint8Array | null;
    }[];
    const queue: QueueFact[] = [];
    for (const item of items) {
      const metadata =
        item.id === null || typeof judgeId !== 'string'
          ? null
          : await metadataOf({
              id: item.id,
              metadata_state: item.metadata_state ?? 'purged',
              encrypted_record: item.encrypted_record,
            });
      queue.push({
        state: item.state,
        score: metadata !== null && metadata.judgeId === judgeId ? metadata.value : null,
      });
    }
    const steps = analysedSteps(document);
    const flow = record(document.flow) !== null;
    return {
      since,
      decisions: decisions.length,
      outcomes,
      judged,
      queue,
      ...(flow ? { steps: { read: steps, ...this.#stepFacts(ruleId, since, steps) } } : {}),
    };
  }

  /**
   * Each of `ruleId`'s runs in the window, newest first, at most `ANALYSE_MAX_RUNS_READ`: what each step read settled
   * as, where it was a step of the same kind in the version that ran. Its closed outcome only, and for a judge step its
   * number, read in SQL as a JSON number and nothing else. The queue items those runs made, with that number.
   */
  #stepFacts(
    ruleId: string,
    since: number,
    read: readonly AnalysedStep[],
  ): { readonly runs: readonly StepRunFact[]; readonly queue: readonly StepQueueFact[] } {
    if (read.length === 0) return { runs: [], queue: [] };
    const database = this.#store.database;
    // Which kind each step was in each version: a draft may give an id another kind than the one it ran as.
    const kinds = new Map<number, ReadonlyMap<string, unknown>>();
    for (const row of database
      .prepare('SELECT version, document FROM rule_versions WHERE rule_id = ?')
      .all(ruleId) as unknown as { version: number; document: string }[]) {
      let steps: Readonly<Record<string, unknown>> | null = null;
      try {
        steps = record(record(record(JSON.parse(row.document))?.flow)?.steps);
      } catch {
        steps = null;
      }
      kinds.set(row.version, new Map(Object.entries(steps ?? {}).map(([id, step]) => [id, record(step)?.kind])));
    }
    const wanted = new Map(read.map((step) => [step.id, step.kind]));
    const same = (version: number, step: string) => {
      const kind = wanted.get(step);
      return kind !== undefined && kinds.get(version)?.get(step) === kind;
    };
    const ids = [...wanted.keys()];
    const marks = ids.map(() => '?').join(', ');
    // A judge step's output is `{ score }` (steps/judge.ts). Only that, only as a JSON number, ever leaves SQLite.
    const score = `CASE WHEN json_type(s.output, '$.score') IN ('integer', 'real') THEN json_extract(s.output, '$.score') END`;
    const runs = database
      .prepare(
        `SELECT r.rule_version AS version, s.step_id AS step, s.outcome AS outcome, ${score} AS score
           FROM workflow_steps AS s JOIN workflow_runs AS r ON r.id = s.run_id
          WHERE s.run_id IN (SELECT id FROM workflow_runs WHERE rule_id = ? AND started_at >= ?
                              ORDER BY started_at DESC, id LIMIT ?)
            AND s.state = 'done' AND s.step_id IN (${marks})
          ORDER BY r.started_at DESC, r.id, s.step_id`,
      )
      .all(ruleId, since, ANALYSE_MAX_RUNS_READ, ...ids) as unknown as {
      version: number;
      step: string;
      outcome: string | null;
      score: unknown;
    }[];
    const number = (value: unknown, step: string): number | null =>
      wanted.get(step) === 'judge' && typeof value === 'number' && Number.isFinite(value) ? value : null;
    const closed = (step: string, outcome: string | null): outcome is string => {
      const kind = wanted.get(step);
      return kind !== undefined && outcome !== null && (STEP_OUTCOMES[kind] as readonly string[]).includes(outcome);
    };
    const runFacts: StepRunFact[] = runs.flatMap((row) =>
      same(row.version, row.step) && closed(row.step, row.outcome)
        ? [{ step: row.step, outcome: row.outcome, score: number(row.score, row.step) }]
        : [],
    );
    const judges = ids.filter((id) => wanted.get(id) === 'judge');
    if (judges.length === 0) return { runs: runFacts, queue: [] };
    const items = database
      .prepare(
        `SELECT q.state AS state, r.rule_version AS version, s.step_id AS step, ${score} AS score
           FROM queue_items AS q
           JOIN workflow_runs AS r ON r.decision_id = q.decision_id
           JOIN workflow_steps AS s ON s.run_id = r.id
          WHERE q.rule_id = ? AND q.arrived_at >= ? AND s.state = 'done'
            AND s.step_id IN (${judges.map(() => '?').join(', ')})
          ORDER BY q.arrived_at DESC, q.id, s.step_id
          LIMIT ?`,
      )
      .all(ruleId, since, ...judges, ANALYSE_MAX_DECISIONS_READ) as unknown as {
      state: StepQueueFact['state'];
      version: number;
      step: string;
      score: unknown;
    }[];
    return {
      runs: runFacts,
      queue: items.flatMap((row) =>
        same(row.version, row.step) ? [{ step: row.step, state: row.state, score: number(row.score, row.step) }] : [],
      ),
    };
  }

  async #model(
    document: Readonly<Record<string, unknown>>,
    storedDocument: unknown,
    counts: RuleAnalyseResultV1['counts'],
    named: AnalyseChoice | undefined,
    tenantNamed: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly model: RuleAnalyseModelV1; readonly suggested: readonly RuleSuggestionV1[] }> {
    const presence = new Map(this.#keyPresence().map((entry) => [entry.provider, entry.hasKey]));
    const noKey = ANALYSE_PROVIDERS.filter((provider) => presence.get(provider) !== true);
    // Where a model is about to be asked (WS20.3): what cannot be read asks no model. The one the person names comes
    // first, then the workspace's job (WS28), then the first with a key that is enabled there.
    let config: Config | null = null;
    try {
      config = await this.#config.load();
    } catch {
      config = null;
    }
    // What is counted is the stored workflow's history, so a draft of it asks in the stored one's workspace or not at all.
    const drafted = config === null ? null : workflowTenant(config, document, tenantNamed);
    const inStored =
      config === null || storedDocument === undefined
        ? drafted
        : workflowTenant(config, storedDocument as Readonly<Record<string, unknown>>, drafted ?? undefined);
    const tenant = inStored === drafted ? drafted : null;
    const enabled = (provider: AnalyseProvider): boolean =>
      config !== null && tenant !== null && aiAccountEnabledIn(config, aiAccountOf({ analyse: provider }), tenant);
    const wanted = named ?? (config === null ? undefined : analyseJob(config, tenant));
    const plan = modelPartsPlan(document);
    // The person's own subscription, named or their workspace's job: never a default, and no key is read for it.
    if (isAnalyseSubscription(wanted))
      return this.#onSubscription(wanted, { document, counts, plan, noKey, config, tenant, signal });
    const chosen = chooseAnalyseProvider(
      wanted,
      (provider) => presence.get(provider) === true && (wanted !== undefined || enabled(provider as AnalyseProvider)),
    );
    const route = chosen === null ? null : ANALYSE_ROUTES[chosen.provider];
    const { parts: requests, leftOut } = plan;
    const base = {
      provider: route?.provider ?? null,
      name: route?.name ?? null,
      model: route?.model ?? null,
      noKey,
      sent: ANALYSE_SENT,
      ...(leftOut > 0 ? { partsLeftOut: leftOut } : {}),
    };
    const notRun = (reason: RuleAnalyseModelV1['reason']) => ({
      model: {
        ...base,
        ran: false,
        reason,
        parts: requests.map((request) => ({ part: request.part, at: request.at, outcome: 'not-run' })),
      },
      suggested: [],
    });
    if (requests.length === 0) return notRun('NO_MODEL_PARTS');
    // A key kept, and none of them enabled here: it is that, and not that there is no key.
    if (chosen === null && noKey.length < ANALYSE_PROVIDERS.length) return notRun('AI_ACCOUNT_NOT_ENABLED');
    if (chosen === null || route === null) return notRun('NO_KEY');
    if (!chosen.hasKey && enabled(chosen.provider)) return notRun('NO_KEY');
    try {
      if (config === null) return notRun('AI_ACCOUNT_NOT_ENABLED');
      assertAiAccount(config, { tenant, account: aiAccountOf({ analyse: chosen.provider }) });
    } catch {
      return notRun('AI_ACCOUNT_NOT_ENABLED');
    }
    if (!chosen.hasKey) return notRun('NO_KEY');
    const key = await this.#keyFor({ tenant, provider: chosen.provider });
    if (key === null) return notRun('NO_KEY');
    if (!isHeaderSafeKey(key))
      return {
        model: {
          ...base,
          ran: false,
          reason: null,
          parts: requests.map((request) => ({ part: request.part, at: request.at, outcome: 'KEY_MALFORMED' })),
        },
        suggested: [],
      };
    const answers = await Promise.all(
      requests.map(async (request) => this.#ask(chosen.provider, key, document, request, counts, signal)),
    );
    const { parts, suggested } = partsOf(requests, answers, route);
    return { model: { ...base, ran: true, reason: null, parts }, suggested };
  }

  /**
   * Analyse on the person's own signed-in Claude or Codex (owner decision 2026-11-18): only once that account is enabled
   * in the workflow's workspace, through its own enablement, as a key's is; no key is read. Each part is one run of the
   * program, as judging runs it, every part in a folder of its own so they run side by side. A part whose program never
   * started — none here, one somewhere another user could change, a version not checked — says why; when none started,
   * no model ran.
   */
  async #onSubscription(
    subscription: AnalyseSubscription,
    input: {
      readonly document: Readonly<Record<string, unknown>>;
      readonly counts: RuleAnalyseResultV1['counts'];
      readonly plan: { readonly parts: readonly ModelPartRequest[]; readonly leftOut: number };
      readonly noKey: readonly AnalyseProvider[];
      readonly config: Config | null;
      readonly tenant: string | null;
      readonly signal: AbortSignal | undefined;
    },
  ): Promise<{ readonly model: RuleAnalyseModelV1; readonly suggested: readonly RuleSuggestionV1[] }> {
    const route = ANALYSE_SUBSCRIPTION_ROUTES[subscription];
    const { parts: requests, leftOut } = input.plan;
    const base = {
      provider: route.provider,
      name: route.name,
      model: route.model,
      noKey: input.noKey,
      sent: ANALYSE_SENT,
      ...(leftOut > 0 ? { partsLeftOut: leftOut } : {}),
    };
    const notRun = (reason: RuleAnalyseModelV1['reason']) => ({
      model: {
        ...base,
        ran: false,
        reason,
        parts: requests.map((request) => ({ part: request.part, at: request.at, outcome: 'not-run' })),
      },
      suggested: [],
    });
    if (requests.length === 0) return notRun('NO_MODEL_PARTS');
    try {
      if (input.config === null) return notRun('AI_ACCOUNT_NOT_ENABLED');
      assertAiAccount(input.config, { tenant: input.tenant, account: aiAccountOf({ analyse: subscription }) });
    } catch {
      return notRun('AI_ACCOUNT_NOT_ENABLED');
    }
    const asked = await Promise.all(
      requests.map(async (request, index) =>
        this.#askProgram(subscription, input.document, request, input.counts, index, input.tenant, input.signal),
      ),
    );
    // Taken out of the workspace before any part's program started: the same as never enabled there.
    if (asked.every((each) => !each.started && each.answer === 'AI_ACCOUNT_NOT_ENABLED'))
      return notRun('AI_ACCOUNT_NOT_ENABLED');
    const { parts, suggested } = partsOf(
      requests,
      asked.map((each) => each.answer),
      route,
    );
    return { model: { ...base, ran: asked.some((each) => each.started), reason: null, parts }, suggested };
  }

  /** One part through its fixed brief: the model's answer read strictly, or the closed word for why there is none. */
  async #ask(
    provider: AnalyseProvider,
    key: string,
    document: Readonly<Record<string, unknown>>,
    request: ModelPartRequest,
    counts: RuleAnalyseResultV1['counts'],
    signal: AbortSignal | undefined,
  ): Promise<AskResult> {
    const wire = buildAnalyseRequest({
      provider,
      key,
      system: ANALYSE_PROMPTS[request.part],
      user: modelInput(document, request, counts),
    });
    const result = await this.#transport.call(ANALYSE_ROUTES[provider], wire, signal);
    if (result.kind === 'refused') return result.code;
    const answer = readModelAnswer(request, result.text);
    if (answer === null) return null;
    return 'refused' in answer ? answer.refused : answer;
  }

  /**
   * One part on the signed-in program: the same fixed brief and the same user turn the hosted call sends, on stdin; the
   * answer read as strictly. The person who asked going away stops it before the program starts, before it is sent
   * anything, and while it runs.
   */
  async #askProgram(
    subscription: AnalyseSubscription,
    document: Readonly<Record<string, unknown>>,
    request: ModelPartRequest,
    counts: RuleAnalyseResultV1['counts'],
    index: number,
    tenant: string | null,
    signal: AbortSignal | undefined,
  ): Promise<ProgramAskResult> {
    const { program } = ANALYSE_SUBSCRIPTION_ROUTES[subscription];
    const stdin = subscriptionAnalyseRequest({
      brief: ANALYSE_PROMPTS[request.part],
      user: modelInput(document, request, counts),
    });
    if (stdin === 'REQUEST_TOO_LARGE') return { answer: stdin, started: false };
    // Each gate reads the account's reach again, as judging reads its authority again beside the write (security review
    // of 43e51afb, LOW 1): a part that waited its turn behind another run does not start, or is sent nothing, once the
    // person has taken the account out of the workspace; and nothing runs once the person who asked has gone.
    let takenOut = false;
    const stillAllowed = async () => {
      if (signal?.aborted === true) throw new Error('the person who asked has gone');
      try {
        assertAiAccount(await this.#config.load(), { tenant, account: aiAccountOf({ analyse: subscription }) });
      } catch (error) {
        takenOut = true;
        throw error;
      }
    };
    const run = await this.#subscriptions.run(
      { job: 'analyse', program, slot: index, request: stdin, signal },
      { beforeStart: stillAllowed, beforeWrite: stillAllowed },
      { root: this.#store.paths.root },
    );
    const read = readSubscriptionAnalyseRun(run);
    if (read.kind === 'refused')
      return {
        answer:
          takenOut && run.kind === 'refused' && run.code === 'JUDGE_FENCE_REFUSED'
            ? 'AI_ACCOUNT_NOT_ENABLED'
            : read.code,
        started: !read.preIo,
      };
    const answer = readModelAnswer(request, read.text);
    if (answer === null) return { answer: null, started: true };
    return { answer: 'refused' in answer ? answer.refused : answer, started: true };
  }
}

/** Each part's answer as the result says it: a suggestion with what wrote it, or the part's closed outcome. */
function partsOf(
  requests: readonly ModelPartRequest[],
  answers: readonly AskResult[],
  route: { readonly provider: AnalyseChoice; readonly model: string | null },
): { readonly parts: RuleAnalyseModelV1['parts']; readonly suggested: readonly RuleSuggestionV1[] } {
  const suggested: RuleSuggestionV1[] = [];
  const parts = requests.map((request, index) => {
    const answer = answers[index] as AskResult;
    if (typeof answer === 'string') return { part: request.part, at: request.at, outcome: answer };
    if (answer === null) return { part: request.part, at: request.at, outcome: 'unchanged' };
    suggested.push({
      part: request.part,
      ...(request.step === undefined ? {} : { step: request.step }),
      before: request.current,
      after: answer.after,
      why: answer.why,
      evidence: {
        by: 'model',
        provider: route.provider,
        ...(route.model === null ? {} : { model: route.model }),
        ...request.at,
      } as Record<string, JsonValue>,
    });
    return { part: request.part, at: request.at, outcome: 'suggested' };
  });
  return { parts, suggested };
}
