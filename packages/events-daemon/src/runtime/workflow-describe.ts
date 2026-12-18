import type { DatabaseSync } from 'node:sqlite';
import {
  aiAccountEnabledIn,
  assertAiAccount,
  CommsError,
  type ConfigStore,
  newBoundary,
  parseOrganisation,
  TENANT_PERSONAL,
  tenantJobsEnabled,
  tenantOfAccountId,
  tenantOfAccounts,
} from '@agentcomms/core';
import { aiAccountOf } from '../domain/ai-accounts.ts';
import {
  ANALYSE_MAX_REQUEST_BYTES,
  ANALYSE_PROVIDERS,
  ANALYSE_ROUTES,
  type AnalyseProvider,
  isAnalyseProvider,
  isHeaderSafeKey,
} from '../domain/analyse-model.ts';
import {
  buildDescribeRequest,
  DESCRIBE_LIMITS,
  DESCRIBE_LINEAR_LIMITS,
  type DescribeNamesV1,
  DescribePlaceholderMemory,
  type DescribeProblemV1,
  type DescribePrompt,
  type DescribeProvider,
  type DescribeRequestV2,
  describePrompt,
  describePromptV2,
  describeResult,
  describeResultV2,
  isDescribeProvider,
  isDescribeRequestV2,
  parseDescribeProblems,
  parseDescribeRequest,
  parseDescribeRequestV2,
  readDescribeAnswer,
  readDescribeAnswerV2,
  trimLinearParts,
  type WorkflowDescribeResultV1,
  type WorkflowDescribeResultV2,
} from '../domain/describe-brief.ts';
import type { EventSecretProvider } from '../domain/providers.ts';
import { AnalyseTransport } from './analyse-transport.ts';
import { readLinearConnections } from './linear-connections.ts';
import { shown } from './linear-integration.ts';
import { checkDocumentShape } from './workflow/flow-test.ts';

/**
 * `workflow describe` in the event service (workflows design §11.4, W21): the names a draft may use, the prompt, and —
 * with a key kept for Analyse — the model's draft on Analyse's pinned transport and bounds (a 64 KB request, a 256 KB
 * response, a 4,096-token answer, 60 seconds). For the person's own Claude subscription the CLI runs `claude` in its
 * own process and hands the answer back here to be read and checked: the event service runs no program for it.
 *
 * Every draft is read strictly and checked in-process, with `parseRuleText` and then `workflow check`'s own
 * `checkDocumentShape` (B7) against this database. Nothing is written: no version, target, approval or run. It is the
 * person's alone: the owner takes it only from the person's origin, and no tool reaches it.
 *
 * A conversation's turn (0.37.0 round 3, design 2026-10-29-describe-test-bench §1.2, §1.4) is a request of version 2,
 * answered version 2. Its brief is `whole` for a Claude session's first turn and `resume` for each later one, which
 * sends only what is new; a repair — the problems the read and the check found, which the CLI hands back — is one more
 * turn of the same session, or, with a key, the whole prompt again with the problems added and the draft they are in,
 * through the same placeholders. The event service keeps nothing of a conversation between turns — the session is
 * Claude's, and the turn loop is the CLI's — but the placeholders it has handed out, in its memory only (L3).
 */

/** The internal wire the CLI asks for the prompt on, before it runs `claude` itself: the person's, never a tool's. */
export const WORKFLOW_DESCRIBE_BRIEF_WIRE = 'workflow-describe-brief';

export interface WorkflowDescribeServiceOptions {
  readonly database: DatabaseSync;
  /** The accounts set up on this Mac: their stable ids, names and channels, read afresh at each call. */
  readonly accounts: () => Promise<
    readonly { readonly source: string; readonly accountId: string; readonly account: string }[]
  >;
  /** Whether each AI provider has a key: presence only. */
  readonly keyPresence: () => readonly { readonly provider: EventSecretProvider; readonly hasKey: boolean }[];
  /** The provider's key for this workspace, read at the call and never kept, or null when it has none. */
  readonly keyFor: (input: {
    readonly tenant: string | null;
    readonly provider: AnalyseProvider;
  }) => Promise<string | null>;
  /** What says which workspace a draft is for, and what is enabled there (workspaces design WS20.3). */
  readonly config: Pick<ConfigStore, 'load'>;
  readonly transport?: Pick<AnalyseTransport, 'call'> | undefined;
  /**
   * Claude Stream's switch (no Claude Stream for now, design 2026-11-19 §4): off, the grammar Describe it is given
   * leaves out what needs it and says to hand work to a lane. `on` when left out; the owner says `off` in production.
   */
  readonly claudeStream?: (() => 'off' | 'on') | undefined;
}

type Row = Record<string, unknown>;

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

function documentOf(text: unknown): Row | null {
  if (typeof text !== 'string') return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function usage(message: string): never {
  throw new CommsError('USAGE', message);
}

/** The newest live version of each object a versioned table holds. */
function newestLive(database: DatabaseSync, table: 'target_versions' | 'judge_versions', idColumn: string): Row[] {
  const rows = database
    .prepare(
      `SELECT ${idColumn} AS id, version, document FROM ${table} AS outer_row
        WHERE revoked_at IS NULL
          AND version = (SELECT MAX(version) FROM ${table} AS inner_row
                          WHERE inner_row.${idColumn} = outer_row.${idColumn} AND inner_row.revoked_at IS NULL)
        ORDER BY ${idColumn}`,
    )
    .all() as unknown as { id: string; version: number; document: string }[];
  return rows.flatMap((row) => {
    const document = documentOf(row.document);
    return document === null ? [] : [{ ...document, __id: row.id, __version: row.version }];
  });
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/**
 * The names a draft may use (§11.4), and nothing else of what they name: ids, aliases, kinds and the names the person
 * gave — never a profile, a folder, a URL, a template, a count, a subscriber or a secret. The Linear connections are
 * `tenant`'s alone, read from this database with no call to Linear, and never their teams (design
 * 2026-11-22-describe-linear §5.1).
 */
export async function describeNames(
  database: DatabaseSync,
  accounts: WorkflowDescribeServiceOptions['accounts'],
  tenant: string,
): Promise<DescribeNamesV1> {
  const targets = newestLive(database, 'target_versions', 'target_id');
  const judges = newestLive(database, 'judge_versions', 'judge_id');
  const lanes = targets.flatMap((target) =>
    target.kind === 'queue' && isRecord(target.lane) && text(target.lane.name) !== null
      ? [target.lane.name as string]
      : [],
  );
  const linear = targets.filter((target) => target.kind === 'linear' || target.kind === 'linear-change');
  const teams = linear.flatMap((target) =>
    isRecord(target.team) && text(target.team.key) !== null ? [target.team.key as string] : [],
  );
  const labelNames = linear.flatMap((target) => {
    const lists = Array.isArray(target.labels)
      ? [target.labels]
      : isRecord(target.labels)
        ? [target.labels.add, target.labels.remove]
        : [];
    return lists.flatMap((list) =>
      Array.isArray(list)
        ? list.flatMap((label) => (isRecord(label) && text(label.name) !== null ? [label.name as string] : []))
        : [],
    );
  });
  const states = linear.flatMap((target) =>
    isRecord(target.state) && text(target.state.name) !== null ? [target.state.name as string] : [],
  );
  const projects = database.prepare('SELECT id, name FROM projects ORDER BY id').all() as unknown as {
    id: string;
    name: string;
  }[];
  // The person's namespaces: those their workflows name their events in.
  const namespaces = (
    database.prepare("SELECT document FROM rule_versions WHERE state = 'active' ORDER BY rule_id").all() as unknown as {
      document: string;
    }[]
  ).flatMap((row) => {
    const flow = documentOf(row.document)?.flow;
    const events = isRecord(flow) ? flow.events : null;
    return isRecord(events) && text(events.namespace) !== null ? [events.namespace as string] : [];
  });
  const sorted = (values: readonly string[]) => [...new Set(values)].sort();
  return {
    accounts: (await accounts()).map((account) => ({
      accountId: account.accountId,
      channel: account.source,
      alias: account.account,
    })),
    lanes: sorted(lanes),
    judges: judges.flatMap((judge) =>
      text(judge.kind) === null
        ? []
        : [{ judgeId: judge.__id as string, version: judge.__version as number, kind: judge.kind as string }],
    ),
    targets: targets.flatMap((target) =>
      text(target.kind) === null
        ? []
        : [{ targetId: target.__id as string, version: target.__version as number, kind: target.kind as string }],
    ),
    projects: projects.map((project) => ({ projectId: project.id, name: project.name })),
    namespaces: sorted(namespaces),
    linear: {
      teams: sorted(teams),
      labels: sorted(labelNames),
      states: sorted(states),
      connections: readLinearConnections(database)
        .filter((connection) => connection.tenant === tenant)
        .slice(0, DESCRIBE_LINEAR_LIMITS.connections)
        .map((connection) => ({
          id: connection.id,
          label: connection.name,
          // The Linear workspace's name is Linear's admins' words: one line, neutralised, as every Linear name is.
          organization: { id: connection.organization.id, name: shown(connection.organization.name) ?? '' },
        })),
    },
  };
}

/**
 * An answer that is not a draft (the owner, 2026-10-30: "the model’s answer was not a draft Describe it can read" read
 * as garbled, and a blind retry). `answer: 'unreadable'` tells it from a provider's own unreadable reply, so the CLI
 * asks the same conversation for the object again before it gives up (`refusalProblems`).
 */
const UNREADABLE_ANSWER = 'the answer was not a draft this app can read';

/** Room in a model's request for its request line and headers, beside the body (`ANALYSE_MAX_REQUEST_BYTES`). */
const DESCRIBE_REQUEST_HEADROOM = 4096;
const UNREADABLE_HINT = 'What it wrote is above. Send it again to ask once more.';

export class WorkflowDescribeService {
  readonly #database: DatabaseSync;
  readonly #accounts: WorkflowDescribeServiceOptions['accounts'];
  readonly #keyPresence: WorkflowDescribeServiceOptions['keyPresence'];
  readonly #keyFor: WorkflowDescribeServiceOptions['keyFor'];
  readonly #config: WorkflowDescribeServiceOptions['config'];
  readonly #transport: Pick<AnalyseTransport, 'call'>;
  readonly #claudeStream: () => 'off' | 'on';
  /** The placeholders handed out since the event service started, and the values they stand for (L3). */
  readonly #placeholders = new DescribePlaceholderMemory();

  constructor(options: WorkflowDescribeServiceOptions) {
    this.#database = options.database;
    this.#accounts = options.accounts;
    this.#keyPresence = options.keyPresence;
    this.#keyFor = options.keyFor;
    this.#config = options.config;
    this.#transport = options.transport ?? new AnalyseTransport();
    this.#claudeStream = options.claudeStream ?? (() => 'on');
  }

  /**
   * The prompt for the person's own `claude`: the CLI sends it, in its own process. A conversation's names its `mode`,
   * `whole` or `resume`, and a repair its `repair` problems.
   */
  async brief(args: Readonly<Record<string, unknown>>): Promise<DescribePrompt> {
    if (isDescribeRequestV2(args.request)) {
      for (const key of Object.keys(args))
        if (!['request', 'mode', 'repair', 'tenant'].includes(key)) usage(`the brief takes no ${key.slice(0, 40)}`);
      if (args.mode !== 'whole' && args.mode !== 'resume') usage('a conversation’s brief is whole or resume');
      const request = parseDescribeRequestV2(args.request);
      return describePromptV2({
        request,
        names: await this.#names(args.tenant),
        boundary: newBoundary(),
        mode: args.mode,
        repair: args.repair === undefined ? undefined : parseDescribeProblems(args.repair),
        memory: this.#placeholders,
        claudeStream: this.#claudeStream(),
        // The brief is the person's own Claude's alone, which looks things up in the accounts they chose (round 4 §3.1).
        lookups: request.lookups?.accounts,
      });
    }
    for (const key of Object.keys(args))
      if (key !== 'request' && key !== 'tenant') usage(`the brief takes no ${key.slice(0, 40)}`);
    const request = parseDescribeRequest(args.request);
    return describePrompt({
      request,
      names: await this.#names(args.tenant),
      boundary: newBoundary(),
      memory: this.#placeholders,
      claudeStream: this.#claudeStream(),
    });
  }

  /**
   * `workflow-describe`: `{ request, provider?, answer?, model?, repair?, repairDraft? }`. With `answer` — the text
   * `claude` gave the CLI — it is read and checked; otherwise the draft comes from the key's provider, the one named or
   * the first with a key. A conversation's request (version 2) is answered version 2; with a key, `repair` asks the
   * model to fix the problems the CLI hands back, in `repairDraft` — the draft they are in, as this service read it back
   * — or, without one, in the request's draft. The request's draft stays the person's, so `repairDraft` goes to the
   * model through the placeholders it was read back with, never with the person's values (M1).
   */
  async describe(
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<WorkflowDescribeResultV1 | WorkflowDescribeResultV2> {
    for (const key of Object.keys(args))
      if (!['request', 'provider', 'answer', 'model', 'repair', 'repairDraft', 'tenant'].includes(key))
        usage(`workflow describe takes no ${key.slice(0, 40)}`);
    if (isDescribeRequestV2(args.request)) return this.#describeV2(args, signal);
    if (args.repair !== undefined || args.repairDraft !== undefined) usage('a repair is a conversation’s, version 2');
    const request = parseDescribeRequest(args.request);
    const named = args.provider;
    if (named !== undefined && !isDescribeProvider(named))
      usage('Describe it’s provider is claude-cli, openrouter or anthropic');
    const check = (document: Readonly<Record<string, unknown>>) => checkDocumentShape(this.#database, document);
    if (args.answer !== undefined) {
      if (named !== 'claude-cli') usage('an answer is handed back only from the person’s own claude');
      if (typeof args.answer !== 'string') usage('an answer is text');
      return this.#read(request, args.answer, { provider: 'claude-cli', model: this.#model(args.model) }, check);
    }
    if (named === 'claude-cli') usage('the person’s own claude runs in the CLI, which hands its answer back');
    const tenant = await this.#tenant(args.tenant);
    const provider = await this.#provider(named as DescribeProvider | undefined, tenant);
    const key = await this.#key(provider, tenant);
    const prompt = describePrompt({
      request,
      names: await this.#names(args.tenant),
      boundary: newBoundary(),
      memory: this.#placeholders,
      claudeStream: this.#claudeStream(),
    });
    const text = await this.#ask(provider, key, prompt, 1, signal);
    return this.#read(request, text, { provider, model: ANALYSE_ROUTES[provider].model }, check);
  }

  /** A conversation's turn (§1.2, §1.4): the answer `claude` gave the CLI read and checked, or the key's model asked. */
  async #describeV2(
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal | undefined,
  ): Promise<WorkflowDescribeResultV2> {
    const request = parseDescribeRequestV2(args.request);
    const named = args.provider;
    if (named !== undefined && !isDescribeProvider(named))
      usage('Describe it’s provider is claude-cli, openrouter or anthropic');
    const repair: readonly DescribeProblemV1[] | undefined =
      args.repair === undefined ? undefined : parseDescribeProblems(args.repair);
    const repairDraft = args.repairDraft;
    if (repairDraft !== undefined) {
      if (repair === undefined) usage('the draft a repair is for comes with its problems');
      if (typeof repairDraft !== 'string' || Buffer.byteLength(repairDraft) > DESCRIBE_LIMITS.textBytes)
        usage(`the draft a repair is for is its text, at most ${DESCRIBE_LIMITS.textBytes} bytes`);
    }
    const check = (document: Readonly<Record<string, unknown>>) => checkDocumentShape(this.#database, document);
    if (args.answer !== undefined) {
      if (named !== 'claude-cli') usage('an answer is handed back only from the person’s own claude');
      if (repair !== undefined) usage('a repair of the person’s own claude is a turn of its session');
      if (typeof args.answer !== 'string') usage('an answer is text');
      return this.#readV2(request, args.answer, { provider: 'claude-cli', model: this.#model(args.model) }, check);
    }
    if (named === 'claude-cli') usage('the person’s own claude runs in the CLI, which hands its answer back');
    const tenant = await this.#tenant(args.tenant);
    const provider = await this.#provider(named as DescribeProvider | undefined, tenant);
    const key = await this.#key(provider, tenant);
    // A key's turn is stateless (§1.2): the whole conversation every time, and a repair added to it, with the draft its
    // problems are in. It looks nothing up, whatever its request names (round 4 §3.5): no look-ups are offered to it.
    const names = await this.#names(args.tenant);
    const boundary = newBoundary();
    const promptFor = (fitted: DescribeRequestV2) =>
      describePromptV2({
        request: fitted,
        names,
        boundary,
        mode: 'whole',
        repair,
        repairDraft: repairDraft as string | undefined,
        memory: this.#placeholders,
        claudeStream: this.#claudeStream(),
      });
    // Within the model's request, as within a control frame (design 2026-11-22-describe-linear §5.2): what the person
    // picked in Linear is trimmed, the oldest first, rather than the turn refused for it.
    let fitted = request;
    let prompt = promptFor(fitted);
    for (;;) {
      const sent = buildDescribeRequest({ provider, key, prompt, answer: 2 }).body.byteLength;
      const next = trimLinearParts(fitted, sent + DESCRIBE_REQUEST_HEADROOM - ANALYSE_MAX_REQUEST_BYTES);
      if (next === fitted) break;
      fitted = next;
      prompt = promptFor(fitted);
    }
    const text = await this.#ask(provider, key, prompt, 2, signal);
    return this.#readV2(request, text, { provider, model: ANALYSE_ROUTES[provider].model }, check);
  }

  /** A model's name the CLI handed back, or null. */
  #model(value: unknown): string | null {
    const model = value === undefined || value === null ? null : value;
    if (model !== null && (typeof model !== 'string' || !/^[A-Za-z0-9._:@/-]{1,128}$/u.test(model)))
      usage('a model is a name');
    return model as string | null;
  }

  /** The names a draft for this workspace may use: its accounts and its Linear connections (WS13). */
  async #names(named: unknown): Promise<DescribeNamesV1> {
    const tenant = await this.#tenant(named);
    return describeNames(this.#database, this.#accountsIn(tenant), tenant);
  }

  /** The connected accounts of this workspace: all the names a draft may use (WS13). */
  #accountsIn(tenant: string): WorkflowDescribeServiceOptions['accounts'] {
    return async () => {
      const config = await this.#config.load();
      return (await this.#accounts()).filter(({ accountId }) => tenantOfAccountId(config, accountId) === tenant);
    };
  }

  /**
   * The workspace a turn is for: the one named; else, for an older app, the one all the connected accounts belong to,
   * `personal` on a Mac with none, or a refusal asking which.
   */
  async #tenant(named: unknown): Promise<string> {
    if (named !== undefined) {
      if (typeof named !== 'string' || parseOrganisation(named) === null) usage('a workspace is named by its word');
      return named as string;
    }
    const accounts = await this.#accounts();
    if (accounts.length === 0) return TENANT_PERSONAL;
    const tenant = tenantOfAccounts(
      await this.#config.load(),
      accounts.map(({ accountId }) => accountId),
    );
    return tenant ?? usage('say which workspace this is for');
  }

  /**
   * The provider's key, read at the call and never kept. Refused where its AI account is not enabled in this workspace,
   * before anything is read (WS20.3), when it has none, or when it has one that is not a header.
   */
  async #key(provider: AnalyseProvider, tenant: string): Promise<string> {
    assertAiAccount(await this.#config.load(), { tenant, account: aiAccountOf({ describe: provider }) });
    const key = await this.#keyFor({ tenant, provider });
    if (key === null || !isHeaderSafeKey(key))
      throw new CommsError(
        'AUTH_REQUIRED',
        `there is no usable ${ANALYSE_ROUTES[provider].name} key kept for Analyse`,
        {
          details: { reason: key === null ? 'NO_KEY' : 'KEY_MALFORMED', provider },
          hint: `Set one in AI accounts, or: provider key set ${provider}.`,
        },
      );
    return key;
  }

  /** One call to the key's model, on Analyse's transport and bounds: its answer's text. */
  async #ask(
    provider: AnalyseProvider,
    key: string,
    prompt: DescribePrompt,
    answer: 1 | 2,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const route = ANALYSE_ROUTES[provider];
    const result = await this.#transport.call(route, buildDescribeRequest({ provider, key, prompt, answer }), signal);
    if (result.kind === 'refused')
      throw new CommsError('PROVIDER_UNAVAILABLE', `${route.name} gave no draft`, {
        details: { reason: result.code, provider },
        hint: 'Try again, or pick another provider.',
      });
    return result.text;
  }

  /** The provider a key path runs on: the one named, else the first with a key, OpenRouter first. */
  async #provider(named: DescribeProvider | undefined, tenant: string): Promise<AnalyseProvider> {
    if (named !== undefined) return named as AnalyseProvider;
    const config = await this.#config.load();
    // The workspace's job first (WS28); `claude` runs in the CLI, which would have named it.
    const job = tenantJobsEnabled(config, tenant).describe;
    if (isAnalyseProvider(job)) return job;
    const presence = new Map(this.#keyPresence().map((entry) => [entry.provider, entry.hasKey]));
    const found = ANALYSE_PROVIDERS.find(
      (provider) => presence.get(provider) === true && aiAccountEnabledIn(config, provider, tenant),
    );
    // A key kept, and none of them enabled here: it is that, and not that there is no key.
    if (found === undefined && ANALYSE_PROVIDERS.some((provider) => presence.get(provider) === true))
      assertAiAccount(config, { tenant: null, account: ANALYSE_PROVIDERS[0] });
    if (found === undefined)
      throw new CommsError(
        'AUTH_REQUIRED',
        'no Claude on this Mac, and no OpenRouter or Anthropic key kept for Analyse',
        {
          details: { reason: 'NO_PROVIDER' },
          hint: 'Sign in to Claude Code on this Mac, or set a key in AI accounts.',
        },
      );
    return found;
  }

  #read(
    request: ReturnType<typeof parseDescribeRequest>,
    text: string,
    model: WorkflowDescribeResultV1['model'],
    check: (document: Readonly<Record<string, unknown>>) => NonNullable<WorkflowDescribeResultV1['check']>,
  ): WorkflowDescribeResultV1 {
    const answer = readDescribeAnswer(text);
    if (answer === null)
      throw new CommsError('PROVIDER_UNAVAILABLE', UNREADABLE_ANSWER, {
        details: { reason: 'RESPONSE_MALFORMED', provider: model.provider, answer: 'unreadable' },
        hint: UNREADABLE_HINT,
      });
    return describeResult({ request, answer, model, check, memory: this.#placeholders });
  }

  #readV2(
    request: DescribeRequestV2,
    text: string,
    model: WorkflowDescribeResultV2['model'],
    check: (document: Readonly<Record<string, unknown>>) => NonNullable<WorkflowDescribeResultV2['check']>,
  ): WorkflowDescribeResultV2 {
    const answer = readDescribeAnswerV2(text);
    if (answer === null)
      throw new CommsError('PROVIDER_UNAVAILABLE', UNREADABLE_ANSWER, {
        details: { reason: 'RESPONSE_MALFORMED', provider: model.provider, answer: 'unreadable' },
        hint: UNREADABLE_HINT,
      });
    return describeResultV2({ request, answer, model, check, memory: this.#placeholders });
  }
}
