import type { DatabaseSync } from 'node:sqlite';
import {
  assertAiAccount,
  CommsError,
  type Config,
  type ConfigStore,
  newBoundary,
  readTenants,
  tenantJobsEnabled,
  tenantOfAccountId,
} from '@agentcomms/core';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { aiAccountOf } from '../domain/ai-accounts.ts';
import {
  ANALYSE_ROUTES,
  type AnalyseCallRefusal,
  type AnalyseChoice,
  type AnalyseProvider,
  buildAnalyseRequest,
  isAnalyseChoice,
  isAnalyseSubscription,
  isHeaderSafeKey,
} from '../domain/analyse-model.ts';
import { KEPT_LIMITS } from '../domain/discover-findings.ts';
import {
  ANALYSE_SUBSCRIPTION_ROUTES,
  type AnalyseProgramRefusal,
  readSubscriptionAnalyseRun,
} from '../domain/subscription-analyse.ts';
import {
  envelopedFinding,
  parseWorkflowDiscoverRequest,
  readWorkflowDiscoverAnswer,
  subscriptionWorkflowDiscoverPrompt,
  WORKFLOW_DISCOVER_ANSWER_NAME,
  WORKFLOW_DISCOVER_ANSWER_SCHEMA,
  WORKFLOW_DISCOVER_BRIEF,
  WORKFLOW_DISCOVER_LIMITS,
  type WorkflowDiscoverAnswered,
  type WorkflowDiscoverFailure,
  type WorkflowDiscoverFinding,
  type WorkflowDiscoverKeptShown,
  type WorkflowDiscoverKnown,
  type WorkflowDiscoverRequest,
  type WorkflowDiscoverResult,
  type WorkflowDiscoverStep,
  workflowDiscoverFactKey,
  workflowDiscoverFailureOf,
  workflowDiscoverFingerprint,
  workflowDiscoverFits,
  workflowDiscoverInput,
  workflowDiscoverItemKey,
} from '../domain/workflow-discover.ts';
import {
  envelopedWriteup,
  newestHalf,
  parseWorkflowWriteupRequest,
  subscriptionWorkflowWriteupPrompt,
  validateWorkflowWriteup,
  WORKFLOW_WRITEUP_ANSWER_NAME,
  WORKFLOW_WRITEUP_ANSWER_SCHEMA,
  WORKFLOW_WRITEUP_BRIEF,
  type WorkflowWriteup,
  type WorkflowWriteupRequest,
  type WorkflowWriteupResult,
  workflowWriteupFits,
  workflowWriteupInput,
} from '../domain/workflow-discover-writeup.ts';
import {
  type DiscoverFindingStore,
  isNoKey,
  type KeptAuthor,
  type KeptFact,
  type KeptItem,
  type KeptOfGroup,
} from '../store/discover-findings.ts';
import { removedWorkflowIds } from '../store/workflow-removals.ts';
import { AnalyseTransport } from './analyse-transport.ts';
import { SUBSCRIPTION_JUDGE_RUNNER, type SubscriptionRunner } from './subscription-judge.ts';
import { workspaceOfLiveAccounts } from './wall.ts';

/*
 * `workflow discover -` in the event service (discover workflows design 2026-11-22 §5, §6; plan Track D): what came again
 * and again in one group the app read, asked once of the AI account the workspace uses for Analyse — or the one the
 * person picked under Run on — among those enabled there, exactly as people match asks: a key's OpenRouter or Anthropic
 * over Analyse's own pinned transport, or the person's signed-in Claude or Codex through the owner's one subscription
 * runner with Analyse's pinned flags (no tools, no MCP servers) in its own folder, emptied before and after. It never
 * talks to Gmail or Slack: the app read them, with each channel's own sign-in and envelope, and handed the group in.
 *
 * Beside the group it sends this workspace's workflows, read here — their ids and step kinds, content-free — so the
 * model can say a finding is one a workflow does already, and the group's kept findings (kept findings design
 * 2026-11-23 §5) — at most 20, found most recently first, by a run-local `k…` id with their title and what the person
 * did, inside the same envelope — so it can say one is found again. The answer is validated as people match's is; only
 * ids, closed words and the three texts — each inside the envelope — leave here, with each finding's fingerprint and
 * where it is kept.
 *
 * What it finds is kept, sealed, by the kept-findings store: a finding the model says is a kept one joins it; one the
 * model was not shown joins one with an equal fingerprint; anything else is a new row. A covered or timed finding is not
 * kept. Without the event service's key nothing is kept, and the answer says so once (`notKept`). Not useful is no
 * longer remembered: it removes the kept row, and a later run may find it again.
 *
 * `workflow discover writeup -` (discover hand-over design 2026-11-22 §4) asks the same way, of the AI that found the
 * finding or the workspace's Analyse account, over that one finding's own items and facts, for what was seen; a
 * subscription runs it in a folder of its own (`subscription-writeup`). An answer cut at the output limit — the hosted
 * transport says so; a program's cannot, so there it is one that is not JSON — is asked once more with the newest half
 * of the items. It writes nothing.
 */

/**
 * The step kinds a workflow's document holds, as Discover's steps name them (plan Track D): a flow's judge, route,
 * find-session, start-session and notify as themselves; a deliver step to a session as `deliver`, to Linear as
 * `linear-issue`, to a webhook as `webhook`; every other kind left out. A straight workflow is its judge, when it has
 * one, then a deliver per target. Each kind once, in the document's order.
 */
export function discoverStepsOf(document: CanonicalFullRuleDocument): readonly WorkflowDiscoverStep[] {
  const kinds = new Map(document.targets.map((target) => [target.targetId, target.kind as string]));
  const ofTarget = (targetId: string): WorkflowDiscoverStep | null => {
    const kind = kinds.get(targetId);
    if (kind === 'linear' || kind === 'linear-change') return 'linear-issue';
    if (kind === 'webhook') return 'webhook';
    if (kind === 'session') return 'deliver';
    return null;
  };
  const steps: (WorkflowDiscoverStep | null)[] = [];
  if (document.flow === undefined) {
    if (document.agentic !== undefined) steps.push('judge');
    for (const target of document.targets) steps.push(ofTarget(target.targetId));
  } else {
    for (const step of Object.values(document.flow.steps)) {
      switch (step.kind) {
        case 'judge':
        case 'route':
        case 'find-session':
        case 'start-session':
        case 'notify':
          steps.push(step.kind);
          break;
        case 'deliver':
          if (step.to !== undefined && 'session' in step.to) steps.push('deliver');
          else if (step.to !== undefined && 'issue' in step.to) steps.push('linear-issue');
          else steps.push(ofTarget(step.target.targetId));
          break;
        default:
          break;
      }
    }
  }
  return [...new Set(steps.filter((step): step is WorkflowDiscoverStep => step !== null))];
}

/** One of a workspace's workflows by its latest version: its id, that version's id, and its document. */
export interface WorkspaceWorkflowVersion {
  readonly ruleId: string;
  /** `rule_versions.id`: it changes when the workflow is saved again. */
  readonly versionId: string;
  readonly document: CanonicalFullRuleDocument;
}

/**
 * This workspace's workflows, each one not removed, by its latest version, held to the workspace its trigger's live
 * accounts are in, by id; a version this release cannot read is left out. Discover sends them to the model and find
 * (kept findings design 2026-11-23 §7) reads them, the same way.
 */
export function workspaceWorkflowVersions(
  database: DatabaseSync,
  config: Config,
  workspace: string,
): readonly WorkspaceWorkflowVersion[] {
  const rows = database
    .prepare('SELECT id, rule_id, document FROM rule_versions ORDER BY rule_id, version')
    .all() as unknown as readonly { readonly id: string; readonly rule_id: string; readonly document: string }[];
  const latest = new Map<string, { readonly id: string; readonly document: string }>();
  for (const row of rows) latest.set(row.rule_id, { id: row.id, document: row.document });
  const removed = removedWorkflowIds(database);
  const out: WorkspaceWorkflowVersion[] = [];
  for (const [ruleId, row] of latest) {
    if (removed.has(ruleId)) continue;
    let document: CanonicalFullRuleDocument;
    try {
      document = canonicalFullRuleDocument(JSON.parse(row.document));
    } catch {
      continue;
    }
    if (workspaceOfLiveAccounts(config, document.source.accountIds) !== workspace) continue;
    out.push({ ruleId, versionId: row.id, document });
  }
  return out;
}

/**
 * This workspace's workflows, for the model: its id (its name too, as the queue names a workflow), its trigger's first
 * account in this workspace, and its step kinds. At most 100, by id.
 */
export function workspaceWorkflows(
  database: DatabaseSync,
  config: Config,
  workspace: string,
): readonly WorkflowDiscoverKnown[] {
  return workspaceWorkflowVersions(database, config, workspace)
    .slice(0, WORKFLOW_DISCOVER_LIMITS.maxWorkflows)
    .map(({ ruleId, document }) => ({
      id: ruleId,
      name: ruleId,
      account: document.source.accountIds.find((id) => tenantOfAccountId(config, id) === workspace) ?? null,
      steps: discoverStepsOf(document),
    }));
}

/** Whether an Analyse choice is enabled in the workspace now: the AI that found a finding may since have left it. */
export function analyseChoiceEnabled(config: Config, workspace: string, choice: AnalyseChoice): boolean {
  try {
    assertAiAccount(config, { tenant: workspace, account: aiAccountOf({ analyse: choice }) });
    return true;
  } catch {
    return false;
  }
}

/** A write-up as the model wrote it, before its texts are enveloped: what a kept finding keeps (design §8). */
export type RawWriteupResult =
  | { readonly kind: 'writeup'; readonly provider: AnalyseChoice; readonly writeup: WorkflowWriteup }
  | Exclude<WorkflowWriteupResult, { readonly kind: 'writeup' }>;

export interface WorkflowDiscoverServiceOptions {
  /** What says which workspaces there are, what is enabled in each, and what each uses for Analyse. */
  readonly config: Pick<ConfigStore, 'load'>;
  /** The provider's key for this workspace, read at the call and never kept, or null when it has none. */
  readonly keyFor: (input: { readonly tenant: string; readonly provider: AnalyseProvider }) => Promise<string | null>;
  /** The event service's own folder (`EventPaths.root`): the subscription's run folder. */
  readonly root: string;
  /** Where what is found is kept (kept findings design §5): without it, as without a key, nothing is. */
  readonly findings?: Pick<DiscoverFindingStore, 'ofGroup' | 'upsert'> | undefined;
  /** This workspace's workflows, read by the event service itself. */
  readonly workflows: (config: Config, workspace: string) => readonly WorkflowDiscoverKnown[];
  readonly transport?: Pick<AnalyseTransport, 'call'> | undefined;
  /** What runs the signed-in `claude` or `codex`: the owner process's one runner, which judging and Analyse use too. */
  readonly subscriptions?: Pick<SubscriptionRunner, 'run'> | undefined;
}

const NO_ACCOUNT: { readonly kind: 'no-account' } = Object.freeze({ kind: 'no-account' });

/** The AI account a workspace's Analyse job names, held to what is enabled there when it is read. */
function analyseJob(config: Config, workspace: string): AnalyseChoice | undefined {
  const job = tenantJobsEnabled(config, workspace).analyse;
  return isAnalyseChoice(job) ? job : undefined;
}

/** Only the workspace in view, and one that exists: another workspace is never reached from here. */
function assertWorkspace(config: Config, workspace: string): void {
  if (!readTenants(config).has(workspace))
    throw new CommsError('NOT_FOUND', 'there is no workspace by that word', {
      hint: 'workspaces list gives every workspace.',
    });
}

/**
 * What one run keeps of a finding (kept findings design §5): its messages, each with its ref and key, and its acts, each
 * keyed; its authors by key, name and whether a bot. A Discover request's items always carry a ref.
 */
function keptOf(
  request: WorkflowDiscoverRequest,
  finding: WorkflowDiscoverAnswered,
): { readonly items: KeptItem[]; readonly facts: KeptFact[]; readonly from: KeptAuthor[] } {
  const author = (id: string): KeptAuthor => {
    const found = request.authors.find((each) => each.id === id);
    return found === undefined
      ? { key: '', name: id, bot: false }
      : { key: found.key, name: found.name, bot: found.bot };
  };
  const named = new Set(finding.items);
  return {
    items: request.items
      .filter((each) => named.has(each.id) && each.ref !== undefined)
      .map((each) => ({
        key: workflowDiscoverItemKey(each),
        source: each.source,
        account: each.account,
        place: each.place,
        placeKey: each.placeKey,
        ref: each.ref ?? { sourceId: '', userId: null, files: [] },
        answered:
          each.answered === null
            ? null
            : { author: author(each.answered.author), at: each.answered.at, text: each.answered.text },
        yours: { at: each.yours.at, text: each.yours.text },
      })),
    facts: request.facts
      .filter((each) => named.has(each.id))
      .map((each) => ({
        key: workflowDiscoverFactKey(each, request),
        at: each.at,
        kind: each.kind,
        project: each.project,
        place: each.place,
        placeKey: each.placeKey,
        author: each.author === null ? null : author(each.author),
      })),
    from: finding.from.map(author),
  };
}

/** What one ask of the model came back with, before Discover or the write-up reads it. */
type Asked =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'no-account' }
  | { readonly kind: 'refused'; readonly code: AnalyseCallRefusal | AnalyseProgramRefusal };

/** What one ask a model makes: its system brief, its answer's schema, the subscription job and the program's stdin. */
interface Ask {
  readonly system: string;
  readonly answer: { readonly name: string; readonly schema: Readonly<Record<string, unknown>> };
  readonly job: 'discover' | 'writeup';
  readonly prompt: (user: string) => string;
}

const DISCOVER_ASK: Ask = {
  system: WORKFLOW_DISCOVER_BRIEF,
  answer: { name: WORKFLOW_DISCOVER_ANSWER_NAME, schema: WORKFLOW_DISCOVER_ANSWER_SCHEMA },
  job: 'discover',
  prompt: subscriptionWorkflowDiscoverPrompt,
};

const WRITEUP_ASK: Ask = {
  system: WORKFLOW_WRITEUP_BRIEF,
  answer: { name: WORKFLOW_WRITEUP_ANSWER_NAME, schema: WORKFLOW_WRITEUP_ANSWER_SCHEMA },
  job: 'writeup',
  prompt: subscriptionWorkflowWriteupPrompt,
};

/** One ask of the write-up: its result, or a cut answer and the closed word it fails with if it is not asked again. */
type WriteupAsked =
  | { readonly kind: 'done'; readonly result: RawWriteupResult }
  | { readonly kind: 'cut'; readonly code: WorkflowDiscoverFailure };

/** Whether a program's text is JSON at all: where the transport cannot say the answer was cut, one that is not was. */
function isJson(text: string): boolean {
  try {
    JSON.parse(text.trim());
    return true;
  } catch {
    return false;
  }
}

export class WorkflowDiscoverService {
  readonly #config: WorkflowDiscoverServiceOptions['config'];
  readonly #keyFor: WorkflowDiscoverServiceOptions['keyFor'];
  readonly #root: string;
  readonly #workflows: WorkflowDiscoverServiceOptions['workflows'];
  readonly #transport: Pick<AnalyseTransport, 'call'>;
  readonly #subscriptions: Pick<SubscriptionRunner, 'run'>;
  readonly #findings: Pick<DiscoverFindingStore, 'ofGroup' | 'upsert'> | undefined;

  constructor(options: WorkflowDiscoverServiceOptions) {
    this.#config = options.config;
    this.#keyFor = options.keyFor;
    this.#root = options.root;
    this.#workflows = options.workflows;
    this.#transport = options.transport ?? new AnalyseTransport();
    this.#subscriptions = options.subscriptions ?? SUBSCRIPTION_JUDGE_RUNNER;
    this.#findings = options.findings;
  }

  async discover(args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<WorkflowDiscoverResult> {
    const request = parseWorkflowDiscoverRequest(args);
    let config: Config;
    try {
      config = await this.#config.load();
    } catch {
      // What cannot be read enables nothing: no account is asked.
      return NO_ACCOUNT;
    }
    assertWorkspace(config, request.workspace);
    // Every item is from one of this workspace's accounts: another workspace's message is refused, naming nothing.
    if (request.items.some((item) => tenantOfAccountId(config, item.account) !== request.workspace))
      throw new CommsError('USAGE', "an item's account is not one of this workspace's");
    // Run on, as the person picked it, must be enabled here (WS4); with none picked, the workspace's Analyse job.
    if (request.provider !== undefined)
      assertAiAccount(config, { tenant: request.workspace, account: aiAccountOf({ analyse: request.provider }) });
    const chosen = request.provider ?? analyseJob(config, request.workspace);
    if (chosen === undefined) return NO_ACCOUNT;
    const boundary = newBoundary();
    // The group's kept findings, found most recently first: the newest 20 may be shown, by a run-local id.
    const kept = (await this.#findings?.ofGroup(request.workspace, request.group.key)) ?? [];
    const sent = this.#fit(request, this.#workflows(config, request.workspace), kept, boundary);
    if (sent === null) return { kind: 'failed', code: 'LIMIT' };
    const known = new Set(sent.workflows.map((workflow) => workflow.id));
    const asked = await this.#ask(chosen, request.workspace, sent.user, DISCOVER_ASK, signal);
    if (asked.kind === 'no-account') return NO_ACCOUNT;
    if (asked.kind === 'refused') return { kind: 'failed', code: workflowDiscoverFailureOf(asked.code) };
    const found = readWorkflowDiscoverAnswer(asked.text, request, known, new Set(sent.shown.keys()));
    if (found === null) return { kind: 'failed', code: 'ANSWER_REFUSED' };
    return this.#keep(chosen, request, found, kept, sent.shown);
  }

  /**
   * What the model is sent, within Analyse's bound: the group, the workspace's workflows and the newest 20 of the
   * group's kept findings. When they do not fit together the oldest kept ones go first, one at a time, then the workflows,
   * then the kept ones again; only a group that does not fit by itself is a limit (null). A `covers` names only a
   * workflow that was sent, an `again` only a kept one that was.
   */
  #fit(
    request: WorkflowDiscoverRequest,
    all: readonly WorkflowDiscoverKnown[],
    kept: readonly KeptOfGroup[],
    boundary: string,
  ): {
    readonly user: string;
    readonly workflows: readonly WorkflowDiscoverKnown[];
    readonly shown: ReadonlyMap<string, string>;
  } | null {
    const newest = kept.slice(0, KEPT_LIMITS.shownToModel);
    for (const workflows of [all.slice(0, WORKFLOW_DISCOVER_LIMITS.maxWorkflows), []]) {
      for (let count = newest.length; count >= 0; count -= 1) {
        const shown: WorkflowDiscoverKeptShown[] = newest
          .slice(0, count)
          .map((each, index) => ({ id: `k${index + 1}`, title: each.title, you: each.you }));
        const user = workflowDiscoverInput(request, workflows, boundary, shown);
        if (workflowDiscoverFits(user))
          return {
            user,
            workflows,
            shown: new Map(newest.slice(0, count).map((each, index) => [`k${index + 1}`, each.id])),
          };
      }
    }
    return null;
  }

  /**
   * Each finding kept (kept findings design §5), its fingerprint made and its texts enveloped. A covered or timed one is
   * not kept. One the model names `again` joins that kept one — the first that names it; one named twice, the next is a
   * new row. Else one with an equal fingerprint the model was not shown, found before this run, joins it. Anything else
   * is a new row. Without a store or a key nothing is kept, and the answer says so once.
   */
  async #keep(
    provider: AnalyseChoice,
    request: WorkflowDiscoverRequest,
    found: readonly WorkflowDiscoverAnswered[],
    kept: readonly KeptOfGroup[],
    shown: ReadonlyMap<string, string>,
  ): Promise<WorkflowDiscoverResult> {
    const boundary = newBoundary();
    const wasShown = new Set(shown.values());
    // Only rows from before this run, and each at most once: a row this run made or joined is never joined again.
    const joined = new Set<string>();
    const findings: WorkflowDiscoverFinding[] = [];
    let notKept: 'NO_KEY' | null = this.#findings === undefined ? 'NO_KEY' : null;
    for (const { again, ...finding } of found) {
      const fingerprint = workflowDiscoverFingerprint(request.workspace, finding, request);
      if (finding.covers !== null || finding.timed || this.#findings === undefined || notKept !== null) {
        findings.push(envelopedFinding(finding, fingerprint, boundary, null));
        continue;
      }
      const named = again === null ? undefined : shown.get(again);
      const match =
        named !== undefined && !joined.has(named)
          ? { again: named, fingerprintCandidates: [] }
          : named !== undefined
            ? { again: null, fingerprintCandidates: [] }
            : {
                again: null,
                fingerprintCandidates: kept
                  .filter((each) => each.fingerprint === fingerprint && !wasShown.has(each.id) && !joined.has(each.id))
                  .map((each) => each.id),
              };
      const { items, facts, from } = keptOf(request, { again, ...finding });
      try {
        const keptAs = await this.#findings.upsert({
          workspace: request.workspace,
          group: request.group,
          fingerprint,
          finding: { title: finding.title, you: finding.you, words: finding.words, steps: finding.steps, from },
          provider,
          items,
          facts,
          match,
        });
        joined.add(keptAs.id);
        findings.push(envelopedFinding(finding, fingerprint, boundary, keptAs));
      } catch (error) {
        if (!isNoKey(error)) throw error;
        notKept = 'NO_KEY';
        findings.push(envelopedFinding(finding, fingerprint, boundary, null));
      }
    }
    return { kind: 'findings', provider, findings, notKept };
  }

  /**
   * The write-up of one finding (discover hand-over design §4): on the AI that found it, or the workspace's Analyse
   * account, as `discover` chooses one; every line's text and every `did` enveloped, every count made from the ids it
   * sent. An answer cut at the output limit is asked once more with the newest half of the items, and then says how
   * many it used (`newest`); cut again, or with no half to ask, it is the closed word the cut answer reads as.
   */
  async writeup(args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<WorkflowWriteupResult> {
    const result = await this.writeupFor(parseWorkflowWriteupRequest(args), signal);
    return result.kind === 'writeup' ? { ...result, writeup: envelopedWriteup(result.writeup) } : result;
  }

  /**
   * The write-up of a request already read, its texts as the model wrote them: `writeup` envelopes them for the app, and
   * a kept finding keeps them raw in its sealed record and envelopes them on every read (kept findings design §8).
   */
  async writeupFor(request: WorkflowWriteupRequest, signal?: AbortSignal): Promise<RawWriteupResult> {
    let config: Config;
    try {
      config = await this.#config.load();
    } catch {
      return NO_ACCOUNT;
    }
    assertWorkspace(config, request.workspace);
    if (request.items.some((item) => tenantOfAccountId(config, item.account) !== request.workspace))
      throw new CommsError('USAGE', "an item's account is not one of this workspace's");
    if (request.provider !== undefined)
      assertAiAccount(config, { tenant: request.workspace, account: aiAccountOf({ analyse: request.provider }) });
    const chosen = request.provider ?? analyseJob(config, request.workspace);
    if (chosen === undefined) return NO_ACCOUNT;
    const first = await this.#writeupOnce(chosen, request, signal);
    if (first.kind === 'done') return first.result;
    const half = newestHalf(request);
    if (half.items.length === request.items.length) return { kind: 'failed', code: first.code };
    const second = await this.#writeupOnce(chosen, half, signal);
    if (second.kind === 'cut') return { kind: 'failed', code: second.code };
    if (second.result.kind !== 'writeup') return second.result;
    return { ...second.result, writeup: { ...second.result.writeup, newest: half.items.length } };
  }

  /** One ask of the write-up, on what was chosen: the answer read, or cut, or a closed failure. */
  async #writeupOnce(
    chosen: AnalyseChoice,
    request: WorkflowWriteupRequest,
    signal: AbortSignal | undefined,
  ): Promise<WriteupAsked> {
    const user = workflowWriteupInput(request, newBoundary());
    if (!workflowWriteupFits(user)) return { kind: 'done', result: { kind: 'failed', code: 'LIMIT' } };
    const asked = await this.#ask(chosen, request.workspace, user, WRITEUP_ASK, signal);
    if (asked.kind === 'no-account') return { kind: 'done', result: NO_ACCOUNT };
    if (asked.kind === 'refused') {
      const code = workflowDiscoverFailureOf(asked.code);
      return asked.code === 'MODEL_OUTPUT_TRUNCATED'
        ? { kind: 'cut', code }
        : { kind: 'done', result: { kind: 'failed', code } };
    }
    // A program cannot say it stopped at its output limit: what it gave that is not JSON at all was cut.
    if (isAnalyseSubscription(chosen) && !isJson(asked.text)) return { kind: 'cut', code: 'ANSWER_REFUSED' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(asked.text.trim());
    } catch {
      return { kind: 'done', result: { kind: 'failed', code: 'ANSWER_REFUSED' } };
    }
    const writeup = validateWorkflowWriteup(parsed, request);
    if (writeup === null) return { kind: 'done', result: { kind: 'failed', code: 'ANSWER_REFUSED' } };
    return { kind: 'done', result: { kind: 'writeup', provider: chosen, writeup } };
  }

  /** One ask of the model, on a key or a subscription. */
  #ask(
    chosen: AnalyseChoice,
    workspace: string,
    user: string,
    ask: Ask,
    signal: AbortSignal | undefined,
  ): Promise<Asked> {
    return isAnalyseSubscription(chosen)
      ? this.#onSubscription(chosen, workspace, user, ask, signal)
      : this.#onKey(chosen, workspace, user, ask, signal);
  }

  /** On a key: Analyse's transport, Analyse's request with the ask's brief and closed answer schema. */
  async #onKey(
    provider: AnalyseProvider,
    workspace: string,
    user: string,
    ask: Ask,
    signal: AbortSignal | undefined,
  ): Promise<Asked> {
    const key = await this.#keyFor({ tenant: workspace, provider });
    if (key === null) return { kind: 'no-account' };
    // A key that is not one header value is the provider's problem, never sent.
    if (!isHeaderSafeKey(key)) return { kind: 'refused', code: 'KEY_MALFORMED' };
    const wire = buildAnalyseRequest({ provider, key, system: ask.system, user, answer: ask.answer });
    const result = await this.#transport.call(ANALYSE_ROUTES[provider], wire, signal);
    if (result.kind === 'refused') return { kind: 'refused', code: result.code };
    return { kind: 'text', text: result.text };
  }

  /**
   * On the person's signed-in Claude or Codex: one run of the ask's job, which the runner fixes — its folder, flags,
   * output cap and deadline. Each gate reads the account's reach again, as people match's do: taken out of the workspace
   * before the program starts or is sent anything, nothing is sent, and there is no account to run on.
   */
  async #onSubscription(
    subscription: 'claude' | 'codex',
    workspace: string,
    user: string,
    ask: Ask,
    signal: AbortSignal | undefined,
  ): Promise<Asked> {
    const { program } = ANALYSE_SUBSCRIPTION_ROUTES[subscription];
    let takenOut = false;
    const stillAllowed = async () => {
      if (signal?.aborted === true) throw new Error('the person who asked has gone');
      try {
        assertAiAccount(await this.#config.load(), {
          tenant: workspace,
          account: aiAccountOf({ analyse: subscription }),
        });
      } catch (error) {
        takenOut = true;
        throw error;
      }
    };
    const run = await this.#subscriptions.run(
      { job: ask.job, program, request: Buffer.from(ask.prompt(user), 'utf8'), signal },
      { beforeStart: stillAllowed, beforeWrite: stillAllowed },
      { root: this.#root },
    );
    if (takenOut && run.kind === 'refused' && run.code === 'JUDGE_FENCE_REFUSED') return { kind: 'no-account' };
    const read = readSubscriptionAnalyseRun(run);
    if (read.kind === 'refused') return { kind: 'refused', code: read.code };
    return { kind: 'text', text: read.text };
  }
}
