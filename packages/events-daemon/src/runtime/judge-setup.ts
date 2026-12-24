import { type AuditLog, CommsError, canonicalJson } from '@agentcomms/core';
import { HumanSecret } from '../domain/human-secret.ts';
import {
  defaultJudgeRoute,
  type JudgeRoute,
  type JudgeSubscriptionRoute,
  judgeRouteById,
  judgeRouteFor,
  judgeSubscriptionRouteById,
  judgeSubscriptionRouteFor,
} from '../domain/judge-routes.ts';
import {
  type ApprovalAnswerApprover,
  appOfApprover,
  approvalAnswerApprover,
  changeAtTerminal,
  enableAllApprovalAtTerminal,
  isSetupJudgeKind,
  localSetupEndpoint,
  localSetupModel,
  type PersonSetupApprover,
  personSetupApprover,
  personSetupSurface,
  ruleApprovalAtTerminal,
  type SetupJudgeKind,
  setupBudgetDocument,
  setupJudgeDocument,
  subscriptionApprovalAtTerminal,
  testBuildElsewhere,
} from '../domain/judge-setup.ts';
import {
  type CanonicalJudgeBudgetDocument,
  canonicalJudge,
  isJevProvider,
  JEV_PROVIDERS,
  JUDGE_BUDGET_ID,
} from '../domain/judges.ts';
import {
  type HostedJudgeKind,
  isHostedJudgeKind,
  JUDGE_KIND_DECISION_MODEL,
  JUDGE_KIND_LAYA,
  JUDGE_KIND_TYPESAFE,
} from '../domain/lifecycle.ts';
import { EVENT_SECRET_PROVIDER_WORDS, type EventSecretProvider, isEventSecretProvider } from '../domain/providers.ts';
import { ImmutableVersions } from '../domain/versions.ts';
import type { B3OwnerService } from '../operations/b3-contract.ts';
import type { EventDatabase } from '../store/database.ts';
import type { ActivationRuntime, PreparedActivation } from './activations.ts';
import type { B3SecretControl } from './b3-secret-control.ts';
import { type LocalModelStatusV1, localModelRemote, readLocalModelStatus } from './local-model-status.ts';
import { type WriterQuiescer, withEventWriterLease } from './writer-quiescer.ts';

export { PERSON_SETUP_ORIGINS } from '../domain/judge-setup.ts';

/**
 * The providers a person keeps keys for, as the app names them: TypeSafe and OpenRouter in AI accounts, and Linear on a
 * workspace's Linear page (0.33.0 design §3.4).
 */
export const PROVIDER_NAMES: Readonly<Record<EventSecretProvider, string>> = Object.freeze({
  typesafe: 'TypeSafe',
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
  linear: 'Linear',
  vercel: 'Vercel AI Gateway',
  openai: 'OpenAI',
});

export interface ProviderListResultV1 {
  readonly providers: readonly { readonly id: EventSecretProvider; readonly name: string; readonly hasKey: boolean }[];
}

export interface ProviderKeyResultV1 {
  readonly provider: EventSecretProvider;
  readonly hasKey: boolean;
  /** Live Jev judge versions of this provider that now hold the key, or, after a removal, hold none; 0 for Linear. */
  readonly judges: number;
}

const APPROVAL_ID = /^ap_[0-9A-HJKMNP-TV-Z]{26}$/u;
/** A delivery's id as the app and the CLI name one (`grammar.json`'s `deliveryId`). */
const DELIVERY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;

/** What `rule approve` answers (0.33.0): the rule version now on, who approved it, and the activation's completion. */
export interface RuleApprovalResultV1 {
  readonly approvalId: string;
  readonly ruleId: string;
  readonly version: number;
  readonly approved: true;
  /** Where the person was, as the CLI found them: the release app, the test build, or Session Board's app (0.39.0). */
  readonly approvedBy: Exclude<ApprovalAnswerApprover, 'terminal'>;
  readonly completion: { readonly intentId: string; readonly status: 'completed'; readonly usedAt: string };
}

/**
 * What `collection approve` answers (0.34.0 design B4): the event service switched on from the app, who approved it, and
 * the active rule versions it now collects for — the ones the preview listed — with the activation's completion.
 */
export interface EnableAllApprovalResultV1 {
  readonly approvalId: string;
  readonly approved: true;
  /** Where the person was, as the CLI found them: the release app, the test build, or Session Board's app (0.39.0). */
  readonly approvedBy: Exclude<ApprovalAnswerApprover, 'terminal'>;
  readonly ruleVersions: readonly { readonly ruleId: string; readonly ruleVersion: number }[];
  readonly completion: { readonly intentId: string; readonly status: 'completed'; readonly usedAt: string };
}

/**
 * What `subscriber approve` answers (0.36.0, W29): the subscriber version whose events the person approved from the app,
 * after its preview, now its one active version, with the activation's completion.
 */
export interface SubscriptionApprovalResultV1 {
  readonly approvalId: string;
  readonly subscriberId: string;
  readonly version: number;
  readonly approved: true;
  /** Where the person was, as the CLI found them: the release app or the test build. */
  readonly approvedBy: Exclude<PersonSetupApprover, 'terminal'>;
  readonly completion: { readonly intentId: string; readonly status: 'completed'; readonly usedAt: string };
}

export interface JudgeSetupResultV1 {
  readonly kind: SetupJudgeKind;
  readonly enabled: true;
  /** Whether this run turned the kind on; false when it was on already. */
  readonly enabledNow: boolean;
  readonly judge: {
    readonly judgeId: string;
    readonly version: number;
    readonly provider: string;
    readonly model: string;
    readonly endpoint: string;
    /** Whether this run made the version; false when the same judge was set up already. */
    readonly created: boolean;
  };
  /** The daemon-wide judge budget in force, and whether this run approved it. */
  readonly budget: {
    readonly version: number;
    readonly approvedNow: boolean;
    readonly global: CanonicalJudgeBudgetDocument['global'];
    readonly provider: CanonicalJudgeBudgetDocument['providers'][number];
  };
  /** Jev's key: given from the provider's stored key, already there, or none (a local server needs none). */
  readonly key: 'stored' | 'unchanged' | 'none';
  /** Where the fields a rule names go when it asks this judge. */
  readonly destination: string;
  /**
   * Who approved the enablements: the person, where the CLI found them — the release app, the test build, the app
   * unattested (Windows, Linux) or a terminal. A label the control client declares: the control token is a same-user
   * file, so this is a speed bump, not a boundary.
   */
  readonly approvedBy: PersonSetupApprover;
}

/**
 * What `judge setup laya` answers (screens rework §8): Laya turned on as the person's act, and who approved its
 * enablement. Its runtime and model are downloaded after, under D11, and `judge model status` says how that goes.
 */
export interface LayaSetupResultV1 {
  readonly kind: typeof JUDGE_KIND_LAYA;
  readonly enabled: true;
  /** Whether this run turned it on; false when it was on already. */
  readonly enabledNow: boolean;
  /** Where a workflow's fields go when it asks Laya. */
  readonly destination: string;
  readonly approvedBy: PersonSetupApprover;
}

/** Where Laya's fields go: nowhere. It runs on this Mac, which macOS keeps off the network (D11). */
export const LAYA_DESTINATION =
  'This Mac only. macOS keeps Laya off the network; its runtime and model are downloaded once, when it is turned on.';

/** The plain words for where a judge's fields go: the disclosure the person agrees to by setting it up. */
export function judgeDestination(
  kind: SetupJudgeKind,
  judge: { readonly provider: string; readonly model: string; readonly endpoint: string },
  local?: LocalModelStatusV1,
): string {
  if (!isHostedJudgeKind(kind))
    return local?.state === 'nothing-answering' || local?.state === 'unrecognised'
      ? 'A model server on this machine. It could not be asked just now, so whether this model runs here is not checked.'
      : 'A model server on this machine. Nothing leaves it.';
  const route =
    judgeRouteFor(judge.provider, judge.model, judge.endpoint) ??
    judgeSubscriptionRouteFor(judge.provider, judge.model, judge.endpoint);
  if (route === undefined) throw new CommsError('USAGE', 'that judge has no route');
  return route.destination;
}

/**
 * The route a hosted setup means: the one named, or, for Jev, its provider's first; it must be of the kind set up. A
 * decision model may name a subscription's route (owner decision 2026-11-18), which holds no key.
 */
function setupRoute(kind: HostedJudgeKind, routeId: unknown, provider: unknown): JudgeRoute | JudgeSubscriptionRoute {
  if (routeId !== undefined) {
    const route = judgeRouteById(routeId) ?? judgeSubscriptionRouteById(routeId);
    if (route === undefined || route.kind !== kind)
      throw new CommsError('USAGE', `that is not a ${kind} route; judge routes lists them`);
    if (provider !== undefined && provider !== route.provider)
      throw new CommsError('USAGE', `that route is ${route.routeName}'s`);
    return route;
  }
  if (kind === JUDGE_KIND_DECISION_MODEL)
    throw new CommsError('USAGE', 'a decision model takes --route; judge routes lists them');
  const chosen = provider ?? JUDGE_KIND_TYPESAFE;
  if (!isJevProvider(chosen)) throw new CommsError('USAGE', `Jev’s provider is ${JEV_PROVIDERS.join(', ')}`);
  return defaultJudgeRoute(chosen);
}

function provider(value: unknown): EventSecretProvider {
  if (!isEventSecretProvider(value)) throw new CommsError('USAGE', `the provider is ${EVENT_SECRET_PROVIDER_WORDS}`);
  return value;
}

/** Every change `#audited` holds to the person's origins. */
type AuditedChange =
  | 'judgeSetup'
  | 'providerKeySet'
  | 'providerKeyRemove'
  | 'ruleApprove'
  | 'enableAllApprove'
  | 'subscriberApprove'
  | 'linearAdd'
  | 'linearKey'
  | 'linearTeams'
  | 'linearRemove'
  | 'linearApprove'
  | 'tenantAdopt'
  | 'deliveryResend';

/**
 * The person's setup: Jev or a local model server set up and turned on in one step, and the AI provider keys Jev uses.
 * Every enablement it needs — the judge kind and, when it has none for the provider, the daemon-wide budget — is D2's
 * own disclosure approval, prepared and approved here through the app channel, so the activation records and their
 * recovery are the same as a typed approval's; the command itself is the person's approval (owner decision 2026-10-26).
 */
export class JudgeSetupService {
  readonly #store: EventDatabase;
  readonly #b3: B3OwnerService;
  readonly #activations: Pick<ActivationRuntime, 'issueChallenge' | 'issueApprovalViewChallenge' | 'approve'>;
  readonly #secrets: Pick<
    B3SecretControl,
    'providerKeys' | 'providerKeySet' | 'providerKeyRemove' | 'syncJudgeKeyFromProvider'
  >;
  readonly #quiescer: WriterQuiescer;
  readonly #audit: Pick<AuditLog, 'append'> | undefined;
  readonly #now: () => number;
  readonly #testProfile: () => boolean;
  readonly #localStatus: typeof readLocalModelStatus;

  constructor(input: {
    readonly store: EventDatabase;
    readonly b3: B3OwnerService;
    readonly activations: Pick<ActivationRuntime, 'issueChallenge' | 'issueApprovalViewChallenge' | 'approve'>;
    readonly secrets: Pick<
      B3SecretControl,
      'providerKeys' | 'providerKeySet' | 'providerKeyRemove' | 'syncJudgeKeyFromProvider'
    >;
    readonly quiescer: WriterQuiescer;
    readonly audit?: Pick<AuditLog, 'append'> | undefined;
    readonly now?: (() => number) | undefined;
    /**
     * Whether this event service's own state folder is a test profile's (`isTestProfileState`): the only one the local
     * test build may change. None is, unless the owner says so.
     */
    readonly testProfile?: (() => boolean) | undefined;
    /** What asks a local model server about itself; a test may stand one in. */
    readonly localStatus?: typeof readLocalModelStatus | undefined;
  }) {
    this.#store = input.store;
    this.#b3 = input.b3;
    this.#activations = input.activations;
    this.#secrets = input.secrets;
    this.#quiescer = input.quiescer;
    this.#audit = input.audit;
    this.#now = input.now ?? Date.now;
    this.#testProfile = input.testProfile ?? (() => false);
    this.#localStatus = input.localStatus ?? readLocalModelStatus;
  }

  providerList(): ProviderListResultV1 {
    return {
      providers: this.#secrets
        .providerKeys()
        .map((entry) => ({ id: entry.provider, name: PROVIDER_NAMES[entry.provider], hasKey: entry.hasKey })),
    };
  }

  async providerKeySet(
    args: Readonly<Record<string, unknown>>,
    origin: string | undefined,
  ): Promise<ProviderKeyResultV1> {
    const id = provider(args.provider);
    return this.#audited('providerKeySet', origin, { provider: id }, async () => {
      if (typeof args.hidden !== 'string' || args.hidden.length === 0)
        throw new CommsError('USAGE', 'the provider key is required');
      if (/[\r\n]/u.test(args.hidden) || args.hidden.length > 4096)
        throw new CommsError('USAGE', 'a provider key is one line of at most 4096 characters');
      return this.#secrets.providerKeySet({ provider: id, hidden: HumanSecret.fromTrustedInput(args.hidden) });
    });
  }

  async providerKeyRemove(
    args: Readonly<Record<string, unknown>>,
    origin: string | undefined,
  ): Promise<ProviderKeyResultV1> {
    const id = provider(args.provider);
    return this.#audited('providerKeyRemove', origin, { provider: id }, () =>
      this.#secrets.providerKeyRemove({ provider: id }),
    );
  }

  async setup(args: Readonly<Record<string, unknown>>, origin: string | undefined): Promise<JudgeSetupResultV1> {
    const kind = args.kind;
    if (!isSetupJudgeKind(kind))
      throw new CommsError('USAGE', 'judge setup takes typesafe, decision-model or local-endpoint');
    // Every word is checked before anything is written, and so is the provider's key: a setup that cannot finish
    // turns nothing on.
    let wanted: Record<string, unknown>;
    let route: JudgeRoute | JudgeSubscriptionRoute | undefined;
    if (isHostedJudgeKind(kind)) {
      if (args.url !== undefined || args.model !== undefined)
        throw new CommsError('USAGE', 'a hosted judge takes --route or --provider, not a URL or a model');
      route = setupRoute(kind, args.route, args.provider);
      wanted = setupJudgeDocument({ kind, route });
    } else {
      if (args.provider !== undefined || args.route !== undefined)
        throw new CommsError('USAGE', 'a local model server takes --url and --model, not a provider');
      wanted = setupJudgeDocument({ kind, endpoint: localSetupEndpoint(args.url), model: localSetupModel(args.model) });
    }
    // The command is the person's approval of the enablements it makes (owner decision 2026-10-26); its audit line says
    // where they made it (`#audited`).
    const ids: Record<string, string> = {
      kind,
      ...(route === undefined ? {} : { provider: route.provider }),
    };
    // Where the person was, which `#audited` refuses the call without: the enablements are approved on that channel.
    const approver = personSetupApprover(origin) ?? 'terminal';
    return this.#audited('judgeSetup', origin, ids, async () => {
      // A plain name can still be a model the server runs elsewhere, so where the server answers it is asked, and that
      // is refused: every screen says nothing leaves this machine. What stays unknowable: a server that does not answer
      // cannot be asked, and turning a judge on stays allowed then (the lead's call), so such a setup says it was not
      // checked. A server can also start running a plain name elsewhere after this, which nothing here would see.
      const local = route === undefined ? await this.#localStatus({ url: args.url, model: args.model }) : undefined;
      if (local?.state === 'model-remote') throw localModelRemote(local.model);
      // A subscription's route holds no key: its program signs in itself, and enabling its AI account asked it.
      const keyed = route !== undefined && route.family !== 'subscription' ? route : undefined;
      if (
        keyed !== undefined &&
        !this.#secrets.providerKeys().some((entry) => entry.provider === keyed.provider && entry.hasKey)
      )
        throw new CommsError(
          'CONFIG',
          `there is no ${keyed.routeName} key yet: add one in AI accounts, or with provider key set at your terminal`,
          { details: { reason: 'PROVIDER_KEY_MISSING', provider: keyed.provider } },
        );
      // 1. The judge: the same version again when nothing changed, otherwise the next one.
      const judge = await this.#judgeVersion(wanted);
      ids.judgeId = judge.judgeId;
      ids.judgeVersion = String(judge.version);
      // 2. Its key, given from the provider's stored key.
      const key =
        keyed === undefined
          ? ('none' as const)
          : await this.#secrets.syncJudgeKeyFromProvider({
              judgeId: judge.judgeId,
              version: judge.version,
              provider: keyed.provider,
            });
      // 3. The daemon-wide budget, when there is none for the judge's provider.
      const budget = await this.#budget(judge.provider, approver);
      // 4. The kind, last: nothing is turned on until everything it needs is in place. A subscription's route needs an
      // enablement that names subscriptions; one approved before, naming only hosted hosts, does not cover it.
      const enabledNow =
        route?.family === 'subscription'
          ? await this.#enableSubscriptionJudging(approver)
          : await this.#enableKind(kind, approver);
      return {
        kind,
        enabled: true,
        enabledNow,
        judge,
        budget,
        key,
        destination: judgeDestination(kind, judge, local),
        approvedBy: approver,
      };
    });
  }

  /**
   * `judge setup laya` (screens rework §8): Laya, the local judge, turned on as the person's own act — D2's judge-kind
   * enablement, prepared, approved on the channel the person was on and claimed, exactly as judge setup turns Jev's kind
   * on. It makes no judge version and no budget: a workflow that asks Laya names its own judge, and its own approval.
   * Where Laya is not offered (another platform, a sandbox that fails, a release with no reviewed runtime) its closed
   * reason refuses it before anything is written. From the person's origins only, audited as judge setup is.
   */
  async setupLaya(args: Readonly<Record<string, unknown>>, origin: string | undefined): Promise<LayaSetupResultV1> {
    if (args.kind !== JUDGE_KIND_LAYA || Object.keys(args).some((key) => key !== 'kind'))
      throw new CommsError('USAGE', 'Laya’s setup takes no options');
    const approver = personSetupApprover(origin) ?? 'terminal';
    return this.#audited('judgeSetup', origin, { kind: JUDGE_KIND_LAYA }, async () => {
      const enabledNow = await this.#enableLaya(approver);
      return { kind: JUDGE_KIND_LAYA, enabled: true, enabledNow, destination: LAYA_DESTINATION, approvedBy: approver };
    });
  }

  async #enableLaya(approver: PersonSetupApprover): Promise<boolean> {
    const versions = new ImmutableVersions(this.#store.database);
    if (versions.activeVersion('judge-kind', JUDGE_KIND_LAYA) !== null) return false;
    const prepared = (await this.#b3.handle({ operation: 'enableJudgeKind', args: { kind: JUDGE_KIND_LAYA } })) as
      | PreparedActivation
      | { readonly code?: unknown }
      | null;
    if (prepared === null || typeof (prepared as { approvalId?: unknown }).approvalId !== 'string') {
      const code = (prepared as { code?: unknown } | null)?.code;
      throw new CommsError('CONFIG', 'Laya is not offered on this Mac, so nothing was turned on', {
        details: { reason: typeof code === 'string' ? code : 'LAYA_UNAVAILABLE' },
      });
    }
    await this.#approve(prepared as PreparedActivation, approver);
    return true;
  }

  /**
   * A rule's activation, approved by the person in the Agent Comms app after its preview (0.33.0 design §3.1): the
   * activation `rule enable` prepared and nothing else — not a judge kind, a budget or `enable-all`, which have their
   * own paths — for exactly the digest the person saw. As judge setup approves its enablements, the owner issues the
   * approval-view challenge and answers it on the app channel at once; the audit line says where the person was. From
   * the app's origins only: at a terminal the person types the challenge with `approve`.
   */
  async approveRule(
    args: Readonly<Record<string, unknown>>,
    origin: string | undefined,
  ): Promise<RuleApprovalResultV1> {
    const approvalId = args.approvalId;
    const digest = args.digest;
    if (typeof approvalId !== 'string' || !APPROVAL_ID.test(approvalId))
      throw new CommsError('USAGE', 'that is not an approval id');
    if (typeof digest !== 'string' || !DIGEST.test(digest))
      throw new CommsError('USAGE', 'the digest is the 64 hex digits its preview showed');
    const ids: Record<string, string> = { approvalId };
    // The person was shown this one, so Session Board's app may answer it (0.39.0), as the CLI found it.
    const approver = approvalAnswerApprover(origin);
    return this.#auditedAs(approver, 'ruleApprove', ids, async () => {
      if (approver === null || approver === 'terminal')
        throw new CommsError(
          'APPROVAL_REQUIRED',
          'at your terminal, approve a workflow with approve <approval-id>, which asks for its challenge',
        );
      const row = this.#store.database
        .prepare('SELECT document, digest, status FROM activation_intents WHERE approval_id = ?')
        .get(approvalId) as { document: string; digest: string; status: string } | undefined;
      if (row === undefined || row.status !== 'pending')
        throw new CommsError(
          'APPROVAL_VOID',
          'this approval is no longer waiting: it was approved, cancelled or replaced',
          { details: { reason: 'APPROVAL_NOT_WAITING' } },
        );
      if (row.digest !== digest)
        throw new CommsError('APPROVAL_VOID', 'the workflow changed after you saw its preview: review it again', {
          details: { reason: 'DIGEST_MISMATCH' },
        });
      const document = JSON.parse(row.document) as { kind?: unknown; rule?: { ruleId?: unknown; version?: unknown } };
      const ruleId = document.kind === 'rule' ? document.rule?.ruleId : undefined;
      const version = document.kind === 'rule' ? document.rule?.version : undefined;
      if (typeof ruleId !== 'string' || typeof version !== 'number')
        throw new CommsError(
          'APPROVAL_REQUIRED',
          "only a workflow's activation is approved here; approve anything else at your terminal",
        );
      ids.ruleId = ruleId;
      ids.ruleVersion = String(version);
      const challenge = await this.#activations.issueApprovalViewChallenge(approvalId, this.#now() + 5 * 60_000);
      if (challenge === null)
        throw new CommsError('TRANSIENT', 'the approval was being opened elsewhere: try again in a moment');
      const completion = await withEventWriterLease(this.#quiescer, () =>
        this.#activations.approve({ approvalId, answer: challenge, via: 'app', approvedBy: appOfApprover(approver) }),
      );
      return {
        approvalId,
        ruleId,
        version,
        approved: true,
        approvedBy: approver,
        completion: { intentId: completion.intentId, status: completion.status, usedAt: completion.usedAt },
      };
    });
  }

  /**
   * Switching the event service on, approved by the person in the Agent Comms app after its preview (0.34.0 design
   * B4): the activation `enable-all` prepared and nothing else — not a rule's, a judge kind's or a budget's — for exactly
   * the digest the person saw. As `approveRule` does, the owner issues the approval-view challenge and answers it on the
   * app channel at once; the audit line says where the person was. From the app's origins only: at a terminal the
   * person types the challenge with `approve`. A speed bump against agents, not a boundary against code running as the
   * person: the origin is a label a same-user control client declares.
   */
  async approveEnableAll(
    args: Readonly<Record<string, unknown>>,
    origin: string | undefined,
  ): Promise<EnableAllApprovalResultV1> {
    const approvalId = args.approvalId;
    const digest = args.digest;
    if (typeof approvalId !== 'string' || !APPROVAL_ID.test(approvalId))
      throw new CommsError('USAGE', 'that is not an approval id');
    if (typeof digest !== 'string' || !DIGEST.test(digest))
      throw new CommsError('USAGE', 'the digest is the 64 hex digits its preview showed');
    const ids: Record<string, string | string[]> = { approvalId };
    // The person was shown this one, so Session Board's app may answer it (0.39.0), as the CLI found it.
    const approver = approvalAnswerApprover(origin);
    return this.#auditedAs(approver, 'enableAllApprove', ids, async () => {
      if (approver === null || approver === 'terminal')
        throw new CommsError(
          'APPROVAL_REQUIRED',
          'at your terminal, switch the event service on with approve <approval-id>, which asks for its challenge',
          { details: { reason: 'AT_TERMINAL' } },
        );
      const row = this.#store.database
        .prepare('SELECT document, digest, status FROM activation_intents WHERE approval_id = ?')
        .get(approvalId) as { document: string; digest: string; status: string } | undefined;
      if (row === undefined || row.status !== 'pending')
        throw new CommsError(
          'APPROVAL_VOID',
          'this approval is no longer waiting: it was approved, cancelled or replaced',
          { details: { reason: 'APPROVAL_NOT_WAITING' } },
        );
      if (row.digest !== digest)
        throw new CommsError(
          'APPROVAL_VOID',
          'what switching on covers changed after you saw its preview: review it again',
          { details: { reason: 'DIGEST_MISMATCH' } },
        );
      const document = JSON.parse(row.document) as { kind?: unknown; ruleVersions?: unknown };
      const ruleVersions =
        document.kind === 'enable-all' && Array.isArray(document.ruleVersions)
          ? (document.ruleVersions as { ruleId?: unknown; ruleVersion?: unknown }[]).flatMap((entry) =>
              typeof entry.ruleId === 'string' && typeof entry.ruleVersion === 'number'
                ? [{ ruleId: entry.ruleId, ruleVersion: entry.ruleVersion }]
                : [],
            )
          : undefined;
      if (ruleVersions === undefined)
        throw new CommsError(
          'APPROVAL_REQUIRED',
          'this approval does not switch the event service on: approve a workflow with workflow approve, and anything else at your terminal',
          { details: { reason: 'NOT_ENABLE_ALL' } },
        );
      ids.ruleVersions = ruleVersions.map((entry) => `${entry.ruleId}@${entry.ruleVersion}`);
      const challenge = await this.#activations.issueApprovalViewChallenge(approvalId, this.#now() + 5 * 60_000);
      if (challenge === null)
        throw new CommsError('TRANSIENT', 'the approval was being opened elsewhere: try again in a moment');
      const completion = await withEventWriterLease(this.#quiescer, () =>
        this.#activations.approve({ approvalId, answer: challenge, via: 'app', approvedBy: appOfApprover(approver) }),
      );
      return {
        approvalId,
        approved: true,
        approvedBy: approver,
        ruleVersions,
        completion: { intentId: completion.intentId, status: completion.status, usedAt: completion.usedAt },
      };
    });
  }

  /**
   * A subscriber version's events, approved by the person in the Agent Comms app after its preview (0.36.0, W29): the
   * activation `subscriber enable` prepared and nothing else, for exactly the digest the person saw, on the app channel,
   * as a rule's is approved. From the app's origins only: at a terminal the person types the challenge with `approve`.
   * Never over MCP: no tool reaches this wire.
   */
  async approveSubscription(
    args: Readonly<Record<string, unknown>>,
    origin: string | undefined,
  ): Promise<SubscriptionApprovalResultV1> {
    const approvalId = args.approvalId;
    const digest = args.digest;
    if (typeof approvalId !== 'string' || !APPROVAL_ID.test(approvalId))
      throw new CommsError('USAGE', 'that is not an approval id');
    if (typeof digest !== 'string' || !DIGEST.test(digest))
      throw new CommsError('USAGE', 'the digest is the 64 hex digits its preview showed');
    const ids: Record<string, string> = { approvalId };
    const approver = personSetupApprover(origin);
    return this.#audited('subscriberApprove', origin, ids, async () => {
      if (approver === null || approver === 'terminal')
        throw new CommsError(
          'APPROVAL_REQUIRED',
          "at your terminal, approve a subscriber's events with approve <approval-id>, which asks for its challenge",
          { details: { reason: 'AT_TERMINAL' } },
        );
      const row = this.#store.database
        .prepare('SELECT document, digest, status FROM activation_intents WHERE approval_id = ?')
        .get(approvalId) as { document: string; digest: string; status: string } | undefined;
      if (row === undefined || row.status !== 'pending')
        throw new CommsError(
          'APPROVAL_VOID',
          'this approval is no longer waiting: it was approved, cancelled or replaced',
          { details: { reason: 'APPROVAL_NOT_WAITING' } },
        );
      if (row.digest !== digest)
        throw new CommsError('APPROVAL_VOID', 'the subscriber changed after you saw its preview: review it again', {
          details: { reason: 'DIGEST_MISMATCH' },
        });
      const document = JSON.parse(row.document) as {
        kind?: unknown;
        subscription?: { subscriberId?: unknown; version?: unknown };
      };
      const subscriberId = document.kind === 'subscription' ? document.subscription?.subscriberId : undefined;
      const version = document.kind === 'subscription' ? document.subscription?.version : undefined;
      if (typeof subscriberId !== 'string' || typeof version !== 'number')
        throw new CommsError(
          'APPROVAL_REQUIRED',
          "only a subscriber's events are approved here; approve anything else where it was prepared",
          { details: { reason: 'NOT_SUBSCRIPTION' } },
        );
      ids.subscriberId = subscriberId;
      ids.subscriberVersion = String(version);
      const challenge = await this.#activations.issueApprovalViewChallenge(approvalId, this.#now() + 5 * 60_000);
      if (challenge === null)
        throw new CommsError('TRANSIENT', 'the approval was being opened elsewhere: try again in a moment');
      const completion = await withEventWriterLease(this.#quiescer, () =>
        this.#activations.approve({ approvalId, answer: challenge, via: 'app', approvedBy: appOfApprover(approver) }),
      );
      return {
        approvalId,
        subscriberId,
        version,
        approved: true,
        approvedBy: approver,
        completion: { intentId: completion.intentId, status: completion.status, usedAt: completion.usedAt },
      };
    });
  }

  /** Reuses the latest live version when it is the judge wanted; otherwise adds the next version. */
  async #judgeVersion(wanted: Record<string, unknown>): Promise<JudgeSetupResultV1['judge']> {
    const judgeId = wanted.judgeId as string;
    const rows = this.#store.database
      .prepare('SELECT version, document, revoked_at FROM judge_versions WHERE judge_id = ? ORDER BY version')
      .all(judgeId) as Array<{ version: number; document: string; revoked_at: number | null }>;
    const live = rows.filter((row) => row.revoked_at === null).at(-1);
    const shape = (document: Record<string, unknown>) => canonicalJson({ ...document, version: 0 });
    const described = (document: Record<string, unknown>, version: number, created: boolean) => ({
      judgeId,
      version,
      provider: document.provider as string,
      model: document.model as string,
      endpoint: document.endpoint as string,
      created,
    });
    if (live !== undefined) {
      const stored = JSON.parse(live.document) as Record<string, unknown>;
      if (shape(stored) === shape(wanted)) return described(stored, live.version, false);
    }
    const version = (rows.at(-1)?.version ?? 0) + 1;
    const document = canonicalJudge({ ...wanted, version }) as unknown as Record<string, unknown>;
    await this.#b3.handle({ operation: 'addJudge', args: { document } });
    return described(document, version, true);
  }

  async #budget(judgeProvider: string, approver: PersonSetupApprover): Promise<JudgeSetupResultV1['budget']> {
    const versions = new ImmutableVersions(this.#store.database);
    const activePointer = versions.activeVersion('judge-budget', JUDGE_BUDGET_ID);
    const active = activePointer === null ? null : versions.loadJudgeBudget(activePointer.version);
    const latest = this.#store.database.prepare('SELECT max(version) AS version FROM judge_budget_versions').get() as {
      version: number | null;
    };
    const document = setupBudgetDocument(active, judgeProvider, (latest.version ?? 0) + 1);
    const applied = document ?? active;
    if (applied === null) throw new CommsError('BAD_DATA', 'the judge budget could not be read');
    const providerLimits = applied.providers.find((entry) => entry.provider === judgeProvider);
    if (providerLimits === undefined) throw new CommsError('BAD_DATA', 'the judge budget has no ceiling for the judge');
    if (document !== null) {
      const prepared = (await this.#b3.handle({ operation: 'updateBudget', args: { document } })) as PreparedActivation;
      await this.#approve(prepared, approver);
    }
    return {
      version: applied.version,
      approvedNow: document !== null,
      global: applied.global,
      provider: providerLimits,
    };
  }

  /**
   * The decision-model kind turned on to cover the person's own subscriptions too (security review of 2026-11-18, item
   * 3): the latest enablement version, when it already names them, or a new one that does, prepared through the same
   * owner wire as any kind's enablement — which prepares the latest version — and approved on the person's channel, so
   * its preview says that judgements run on their own plan. An active one that covers them already is left as it is.
   */
  async #enableSubscriptionJudging(approver: PersonSetupApprover): Promise<boolean> {
    const versions = new ImmutableVersions(this.#store.database);
    if (versions.subscriptionJudgingEnabled()) return false;
    this.#store.immediate(() => {
      const latest = this.#store.database
        .prepare('SELECT max(version) AS version FROM judge_kind_versions WHERE kind = ? AND revoked_at IS NULL')
        .get(JUDGE_KIND_DECISION_MODEL) as { version: number | null };
      if (latest.version !== null) {
        const document = versions.loadJudgeKind(JUDGE_KIND_DECISION_MODEL, latest.version);
        if ('subscriptions' in document && document.subscriptions === true) return;
      }
      const highest = this.#store.database
        .prepare('SELECT max(version) AS version FROM judge_kind_versions WHERE kind = ?')
        .get(JUDGE_KIND_DECISION_MODEL) as { version: number | null };
      versions.createJudgeKind({
        id: `judge-kind:${JUDGE_KIND_DECISION_MODEL}`,
        kind: JUDGE_KIND_DECISION_MODEL,
        version: (highest.version ?? 0) + 1,
        subscriptions: true,
      });
    });
    const prepared = (await this.#b3.handle({
      operation: 'enableJudgeKind',
      args: { kind: JUDGE_KIND_DECISION_MODEL },
    })) as PreparedActivation;
    if (typeof prepared?.approvalId !== 'string')
      throw new CommsError('CONFIG', 'judging on your own subscription could not be prepared for its approval');
    await this.#approve(prepared, approver);
    return true;
  }

  async #enableKind(kind: SetupJudgeKind, approver: PersonSetupApprover): Promise<boolean> {
    const versions = new ImmutableVersions(this.#store.database);
    if (versions.activeVersion('judge-kind', kind) !== null) return false;
    const prepared = (await this.#b3.handle({ operation: 'enableJudgeKind', args: { kind } })) as PreparedActivation;
    if (typeof prepared?.approvalId !== 'string')
      throw new CommsError('CONFIG', 'the judge kind could not be prepared for its approval');
    await this.#approve(prepared, approver);
    return true;
  }

  /**
   * D2's own approval, on the channel the person was on: in the app, the owner issues the approval-view challenge and
   * answers it at once, so core records the disclosure approved via `app`; at a terminal, the terminal's own challenge,
   * recorded via `terminal`. Either way the activation completes as a typed approval does.
   */
  async #approve(prepared: PreparedActivation, approver: PersonSetupApprover): Promise<void> {
    const via = approver === 'terminal' ? ('terminal' as const) : ('app' as const);
    const challenge =
      via === 'terminal'
        ? await this.#activations.issueChallenge(prepared.approvalId)
        : await this.#activations.issueApprovalViewChallenge(prepared.approvalId, this.#now() + 5 * 60_000);
    if (challenge === null) throw new CommsError('APPROVAL_VOID', 'the setup approval could not be issued');
    await withEventWriterLease(this.#quiescer, () =>
      this.#activations.approve({
        approvalId: prepared.approvalId,
        answer: challenge,
        via,
        approvedBy: appOfApprover(approver),
      }),
    );
  }

  /**
   * Sends again a webhook delivery that gave up (screens rework §8; events design D7's note of 2026-11-16): the person's
   * own act, from the attested app or an interactive terminal, refused from every other origin and audited by the
   * delivery's id. What may be sent again, and how, is the operator's (`B3OperatorControl.resendDelivery`).
   */
  async resendDelivery(args: Readonly<Record<string, unknown>>, origin: string | undefined): Promise<unknown> {
    const deliveryId = args.deliveryId;
    if (typeof deliveryId !== 'string' || !DELIVERY_ID.test(deliveryId))
      throw new CommsError('USAGE', 'that is not a delivery id');
    const extra = Object.keys(args).filter((key) => key !== 'deliveryId');
    if (extra.length > 0) throw new CommsError('USAGE', 'delivery resend takes only the delivery id');
    return this.#audited('deliveryResend', origin, { deliveryId }, async () => {
      const resend = this.#b3.resendDelivery;
      if (resend === undefined) throw new CommsError('CONFIG', 'sending a delivery again is not available');
      return resend.call(this.#b3, deliveryId);
    });
  }

  /**
   * A Linear connection's change, or adoption's step that makes one (workspaces design §12): held to the same origins as
   * a provider's key, and audited the same way, by the connection's id or the workspace's word, and never a key.
   */
  linearChange<T>(
    operation: 'linearAdd' | 'linearKey' | 'linearTeams' | 'linearRemove' | 'linearApprove' | 'tenantAdopt',
    origin: string | undefined,
    ids: Record<string, string | string[]>,
    work: () => Promise<T>,
    /** What of a finished change didn't get done: its line says `failed`, with this, and the change's result still stands. */
    unfinished?: (result: T) => string | null,
  ): Promise<T> {
    return this.#audited(operation, origin, ids, work, unfinished);
  }

  /** The person's origins only, never Session Board's app: `personSetupApprover` names none for it. */
  async #audited<T>(
    operation: AuditedChange,
    origin: string | undefined,
    ids: Record<string, string | string[]>,
    work: () => Promise<T>,
    unfinished?: (result: T) => string | null,
  ): Promise<T> {
    return this.#auditedAs(personSetupApprover(origin), operation, ids, work, unfinished);
  }

  /**
   * An approver this act takes, and an audit line of its outcome: ids, the outcome, and where the person was — the
   * attested app, the app unattested (Windows, Linux), or a terminal — never a key. Its surface is `app` only for an
   * attested app and `cli` for a terminal; any other caller's line names none (`personSetupSurface`).
   */
  async #auditedAs<T>(
    approver: ApprovalAnswerApprover | null,
    operation: AuditedChange,
    ids: Record<string, string | string[]>,
    work: () => Promise<T>,
    unfinished?: (result: T) => string | null,
  ): Promise<T> {
    const surface = personSetupSurface(approver, this.#testProfile);
    const record = async (outcome: 'ok' | 'refused' | 'failed', reason?: string) =>
      this.#audit?.append({
        inboxId: '',
        operation: `events.${operation}`,
        outcome,
        ...(surface === undefined ? {} : { surface, origin: surface }),
        // `originCheck: claimed`: `approvedBy` is the caller's own word. This service has no way to check it: the CLI checks
        // before it sends, and any client holding the token can say the same (keys review, finding 4). The B3 results keep
        // their `approvedBy`, which says where the approval was given, and read the same.
        ids: { ...ids, ...(approver === null ? {} : { approvedBy: approver, originCheck: 'claimed' }) },
        ...(reason === undefined ? {} : { reason }),
      });
    if (approver === null) {
      await record('refused', 'PERSON_SETUP_ONLY');
      throw new CommsError('APPROVAL_REQUIRED', 'this is the person’s own, from the Agent Comms app or their terminal');
    }
    // Every one of these is a change the person makes — a standing disclosure approved, a judge set up, a key set or
    // removed — so an origin nothing attests (Windows, Linux) is sent to the terminal, should any client claim it; and
    // an `app` approval always means the attested app (second look of the 0.33.0 security review).
    if (approver === 'desktop-app (unattested)') {
      await record('refused', 'ORIGIN_UNATTESTED');
      throw unattestedChange(operation, ids);
    }
    // The local test build changes only its own test profile, whatever folders the CLI was given (security review of
    // 0.34.0, finding 1): this event service's own state folder must be one.
    if (approver === 'desktop-app (test build)' && !this.#testProfile()) {
      await record('refused', 'NOT_A_TEST_PROFILE');
      throw testBuildElsewhere();
    }
    try {
      const result = await work();
      const left = unfinished?.(result) ?? null;
      if (left === null) await record('ok');
      else await record('failed', left);
      return result;
    } catch (error) {
      // A refusal with its own reason is audited as one, with that reason — an approval this person-only path refuses
      // because it is not waiting or was not the one the person saw included (0.34.0 review, finding 4); anything else
      // as a failure.
      const given =
        error instanceof CommsError ? (error.details as { reason?: unknown } | undefined)?.reason : undefined;
      const reason =
        error instanceof CommsError &&
        (error.code === 'APPROVAL_REQUIRED' ||
          (error.code === 'APPROVAL_VOID' && (given === 'DIGEST_MISMATCH' || given === 'APPROVAL_NOT_WAITING')))
          ? given
          : undefined;
      if (typeof reason === 'string') await record('refused', reason);
      else await record('failed');
      throw error;
    }
  }
}

/** The terminal refusal of each person-only change, with the event service's words to type there. */
function unattestedChange(operation: AuditedChange, ids: Readonly<Record<string, string | string[]>>): CommsError {
  switch (operation) {
    case 'subscriberApprove':
      return subscriptionApprovalAtTerminal(ids.approvalId);
    case 'ruleApprove':
      return ruleApprovalAtTerminal(ids.approvalId);
    case 'enableAllApprove':
      return enableAllApprovalAtTerminal(ids.approvalId);
    case 'judgeSetup':
      return changeAtTerminal('set up a judge', `judge setup ${ids.kind ?? '<kind>'}, with the same options`);
    case 'providerKeySet':
      return changeAtTerminal(
        "set a provider's key",
        `provider key set ${ids.provider ?? '<provider>'}, which asks for the key, hidden`,
      );
    case 'providerKeyRemove':
      return changeAtTerminal("remove a provider's key", `provider key remove ${ids.provider ?? '<provider>'}`);
    case 'linearAdd':
      return changeAtTerminal(
        'connect a Linear workspace',
        `linear add --workspace ${ids.tenant ?? '<workspace>'}, with the same options, which asks for the key, hidden`,
      );
    case 'linearKey':
      return changeAtTerminal(
        "replace a Linear connection's key",
        `linear key ${ids.connection ?? '<connection>'}, which asks for the key, hidden`,
      );
    case 'linearTeams':
      return changeAtTerminal(
        "change a Linear connection's teams",
        `linear teams ${ids.connection ?? '<connection>'}, with the same teams`,
      );
    case 'linearRemove':
      return changeAtTerminal('disconnect a Linear workspace', `linear remove ${ids.connection ?? '<connection>'}`);
    case 'linearApprove':
      return changeAtTerminal(
        'approve a Linear connection again',
        `linear connect --again ${ids.connection ?? '<connection>'} --workspace <workspace>, which opens Linear in your browser`,
      );
    case 'tenantAdopt':
      return changeAtTerminal('move this Mac over to workspaces', 'workspace adopt, in your terminal');
    case 'deliveryResend':
      return changeAtTerminal('send a delivery again', `delivery resend ${ids.deliveryId ?? '<delivery-id>'}`);
  }
}
