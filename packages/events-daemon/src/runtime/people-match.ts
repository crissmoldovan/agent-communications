import {
  assertAiAccount,
  CommsError,
  type Config,
  type ConfigStore,
  newBoundary,
  readTenants,
  tenantJobsEnabled,
} from '@agentcomms/core';
import { aiAccountOf } from '../domain/ai-accounts.ts';
import {
  ANALYSE_ROUTES,
  type AnalyseChoice,
  type AnalyseProvider,
  buildAnalyseRequest,
  isAnalyseChoice,
  isAnalyseSubscription,
  isHeaderSafeKey,
} from '../domain/analyse-model.ts';
import {
  PEOPLE_MATCH_ANSWER_NAME,
  PEOPLE_MATCH_ANSWER_SCHEMA,
  PEOPLE_MATCH_BRIEF,
  type PeopleMatchRequest,
  type PeopleMatchResult,
  parsePeopleMatchRequest,
  peopleMatchFailureOf,
  peopleMatchFits,
  peopleMatchInput,
  readPeopleMatchAnswer,
  subscriptionPeopleMatchPrompt,
} from '../domain/people-match.ts';
import { ANALYSE_SUBSCRIPTION_ROUTES, readSubscriptionAnalyseRun } from '../domain/subscription-analyse.ts';
import { AnalyseTransport } from './analyse-transport.ts';
import { SUBSCRIPTION_JUDGE_RUNNER, type SubscriptionRunner } from './subscription-judge.ts';

/*
 * `people match -` in the event service (discover people design 2026-11-20 §6; plan Track D): which rows Discover people
 * found are probably one person, asked once of the AI account the workspace uses for Analyse — or the one the person
 * picked under Run on — among those enabled there (WS4). It runs as Analyse runs: a key's OpenRouter or Anthropic over
 * Analyse's own pinned transport, or the person's signed-in Claude or Codex through the owner's one subscription runner,
 * with Analyse's pinned flags (no tools, no MCP servers) in its own folder, emptied before and after. It reads no
 * message, writes nothing and keeps nothing; the answer is validated as a judge's is and only its ids, closed reasons
 * and numbers leave here.
 *
 * With no account to run on it answers `no-account`, and the app's exact joins, rows and Add work as before. A run that
 * gives nothing usable answers `failed` with a closed code, never the provider's or the program's words.
 */

export interface PeopleMatchServiceOptions {
  /** What says which workspaces there are, what is enabled in each, and what each uses for Analyse. */
  readonly config: Pick<ConfigStore, 'load'>;
  /** The provider's key for this workspace, read at the call and never kept, or null when it has none. */
  readonly keyFor: (input: { readonly tenant: string; readonly provider: AnalyseProvider }) => Promise<string | null>;
  /** The event service's own folder (`EventPaths.root`), which holds the subscription's run folder. */
  readonly root: string;
  readonly transport?: Pick<AnalyseTransport, 'call'> | undefined;
  /** What runs the signed-in `claude` or `codex`: the owner process's one runner, which judging and Analyse use too. */
  readonly subscriptions?: Pick<SubscriptionRunner, 'run'> | undefined;
}

const NO_ACCOUNT: PeopleMatchResult = Object.freeze({ kind: 'no-account' });

/** The AI account a workspace's Analyse job names, held to what is enabled there when it is read. */
function analyseJob(config: Config, workspace: string): AnalyseChoice | undefined {
  const job = tenantJobsEnabled(config, workspace).analyse;
  return isAnalyseChoice(job) ? job : undefined;
}

export class PeopleMatchService {
  readonly #config: PeopleMatchServiceOptions['config'];
  readonly #keyFor: PeopleMatchServiceOptions['keyFor'];
  readonly #root: string;
  readonly #transport: Pick<AnalyseTransport, 'call'>;
  readonly #subscriptions: Pick<SubscriptionRunner, 'run'>;

  constructor(options: PeopleMatchServiceOptions) {
    this.#config = options.config;
    this.#keyFor = options.keyFor;
    this.#root = options.root;
    this.#transport = options.transport ?? new AnalyseTransport();
    this.#subscriptions = options.subscriptions ?? SUBSCRIPTION_JUDGE_RUNNER;
  }

  async match(args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<PeopleMatchResult> {
    const request = parsePeopleMatchRequest(args);
    let config: Config;
    try {
      config = await this.#config.load();
    } catch {
      // What cannot be read enables nothing: no account is asked.
      return NO_ACCOUNT;
    }
    // Only the workspace in view, and one that exists: another workspace's account is never reached from here.
    if (!readTenants(config).has(request.workspace))
      throw new CommsError('NOT_FOUND', 'there is no workspace by that word', {
        hint: 'workspaces list gives every workspace.',
      });
    // Run on, as the person picked it, must be enabled here (WS4): refused, naming nothing of any workspace. With none
    // picked, the workspace's Analyse job, which is read as enabled or not at all.
    if (request.provider !== undefined)
      assertAiAccount(config, { tenant: request.workspace, account: aiAccountOf({ analyse: request.provider }) });
    const chosen = request.provider ?? analyseJob(config, request.workspace);
    if (chosen === undefined) return NO_ACCOUNT;
    const user = peopleMatchInput(request, newBoundary());
    if (!peopleMatchFits(user)) return { kind: 'failed', code: 'LIMIT' };
    return isAnalyseSubscription(chosen)
      ? this.#onSubscription(chosen, request, user, signal)
      : this.#onKey(chosen, request, user, signal);
  }

  /** On a key: Analyse's transport, Analyse's request with people match's brief and closed answer schema. */
  async #onKey(
    provider: AnalyseProvider,
    request: PeopleMatchRequest,
    user: string,
    signal: AbortSignal | undefined,
  ): Promise<PeopleMatchResult> {
    const key = await this.#keyFor({ tenant: request.workspace, provider });
    if (key === null) return NO_ACCOUNT;
    if (!isHeaderSafeKey(key)) return { kind: 'failed', code: 'PROVIDER' };
    const wire = buildAnalyseRequest({
      provider,
      key,
      system: PEOPLE_MATCH_BRIEF,
      user,
      answer: { name: PEOPLE_MATCH_ANSWER_NAME, schema: PEOPLE_MATCH_ANSWER_SCHEMA },
    });
    const result = await this.#transport.call(ANALYSE_ROUTES[provider], wire, signal);
    if (result.kind === 'refused') return { kind: 'failed', code: peopleMatchFailureOf(result.code) };
    const groups = readPeopleMatchAnswer(result.text, request);
    return groups === null ? { kind: 'failed', code: 'ANSWER_REFUSED' } : { kind: 'groups', provider, groups };
  }

  /**
   * On the person's signed-in Claude or Codex: one run of the `people` job, which the runner fixes — its folder, flags,
   * output cap and deadline. Each gate reads the account's reach again, as Analyse's do: taken out of the workspace
   * before the program starts or is sent anything, nothing is sent, and there is no account to run on.
   */
  async #onSubscription(
    subscription: 'claude' | 'codex',
    request: PeopleMatchRequest,
    user: string,
    signal: AbortSignal | undefined,
  ): Promise<PeopleMatchResult> {
    const { program } = ANALYSE_SUBSCRIPTION_ROUTES[subscription];
    let takenOut = false;
    const stillAllowed = async () => {
      if (signal?.aborted === true) throw new Error('the person who asked has gone');
      try {
        assertAiAccount(await this.#config.load(), {
          tenant: request.workspace,
          account: aiAccountOf({ analyse: subscription }),
        });
      } catch (error) {
        takenOut = true;
        throw error;
      }
    };
    const run = await this.#subscriptions.run(
      {
        job: 'people',
        program,
        request: Buffer.from(subscriptionPeopleMatchPrompt(user), 'utf8'),
        signal,
      },
      { beforeStart: stillAllowed, beforeWrite: stillAllowed },
      { root: this.#root },
    );
    if (takenOut && run.kind === 'refused' && run.code === 'JUDGE_FENCE_REFUSED') return NO_ACCOUNT;
    const read = readSubscriptionAnalyseRun(run);
    if (read.kind === 'refused') return { kind: 'failed', code: peopleMatchFailureOf(read.code) };
    const groups = readPeopleMatchAnswer(read.text, request);
    return groups === null
      ? { kind: 'failed', code: 'ANSWER_REFUSED' }
      : { kind: 'groups', provider: subscription, groups };
  }
}
