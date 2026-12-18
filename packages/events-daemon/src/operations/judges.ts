import { EventControlClient } from '../control/client.ts';
import { aiAccountOf } from '../domain/ai-accounts.ts';
import { JUDGE_LOCAL_ROUTE, JUDGE_ROUTES, JUDGE_SUBSCRIPTION_ROUTES, judgeRouteKeeps } from '../domain/judge-routes.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { CanonicalJudgeDocument } from '../domain/judges.ts';
import { JUDGE_KIND_LAYA } from '../domain/lifecycle.ts';
import type { LayaModelStatus } from '../runtime/laya/contracts.ts';
import { type LocalModelPullProgressV1, type LocalModelPullV1, pullLocalModel } from '../runtime/local-model-pull.ts';
import { type LocalModelStatusV1, readLocalModelStatus } from '../runtime/local-model-status.ts';
import type { B3JudgeUnavailableV1 } from './b3-contract.ts';

type Options = { readonly stateDir?: string | undefined };

function request(operation: string, args: Record<string, unknown>, options: Options): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request(operation, args);
}

export function judgesList(options: Options = {}): Promise<unknown> {
  return request('judgesList', {}, options);
}
/**
 * One judge version's exact canonical document, its digest and its state (0.33.0): the newest live version, or the
 * one named. Configuration only — kind, provider, model, endpoint, prompt template, protocol — and never a key.
 */
export function judgeShow(
  judgeId: string,
  options: Options & { readonly version?: number | undefined } = {},
): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('judge-show', {
    judgeId,
    ...(options.version === undefined ? {} : { version: options.version }),
  });
}
export function addJudge(document: unknown, options: Options = {}): Promise<unknown> {
  return request('addJudge', { document }, options);
}
export function updateJudge(document: unknown, options: Options = {}): Promise<unknown> {
  return request('updateJudge', { document }, options);
}
export function removeJudge(judgeId: string, options: Options = {}): Promise<unknown> {
  return request('removeJudge', { judgeId }, options);
}
export function judgeTest(judgeId: string, version: number, options: Options = {}): Promise<unknown> {
  return request('judgeTest', { judgeId, version }, options);
}
export function budgetShow(options: Options = {}): Promise<unknown> {
  return request('budgetShow', {}, options);
}
export function updateBudget(document: unknown, options: Options = {}): Promise<unknown> {
  return request('updateBudget', { document }, options);
}
export function judgeKindsList(options: Options = {}): Promise<unknown> {
  return request('judgeKindsList', {}, options);
}
export function enableJudgeKind(kind: string, options: Options = {}): Promise<unknown> {
  return request('enableJudgeKind', { kind }, options);
}
export function disableJudgeKind(kind: string, options: Options = {}): Promise<unknown> {
  return request('disableJudgeKind', { kind }, options);
}
export function judgeModelStatus(options: Options = {}): Promise<unknown> {
  return request('judgeModelStatus', {}, options) as Promise<LayaModelStatus | B3JudgeUnavailableV1>;
}
export function removeJudgeModel(options: Options = {}): Promise<LayaModelStatus | B3JudgeUnavailableV1> {
  return request('removeJudgeModel', {}, options) as Promise<LayaModelStatus | B3JudgeUnavailableV1>;
}

/** One route as `judge routes` lists it: what a person chooses between, and never a key or whether one is set. */
export interface JudgeRouteListing {
  readonly id: string;
  readonly family: string;
  readonly modelName: string;
  readonly kind: string;
  readonly provider: string;
  /** The AI account this route runs on, which a workspace must have enabled (workspaces design WS28). */
  readonly aiAccount: string;
  readonly routeName: string;
  /**
   * The host a hosted route sends to; null on this Mac's, which sends nowhere, and on a subscription's, whose program
   * chooses its own.
   */
  readonly host: string | null;
  /**
   * A hosted route's one model id; null on this Mac's, whose model is the person's; `default` on a subscription's, the
   * one its program picks on the person's plan.
   */
  readonly model: string | null;
  readonly destination: string;
  readonly keeps: readonly string[];
  /** A subscription's one line, shown when it is chosen: whose plan each judgement uses. */
  readonly notice?: string;
}

/**
 * The models and routes a judge can use (J10), from the one table, then the person's own subscriptions' (owner decision
 * 2026-11-18), and last this Mac's (J2), which a workspace's Judging job may name too: the app lists these rather than keeping its own copy. It reads no state, so it answers with the
 * event service off.
 */
export function judgeRoutes(): Promise<{ readonly routes: readonly JudgeRouteListing[] }> {
  const local = JUDGE_LOCAL_ROUTE;
  return Promise.resolve({
    routes: [
      ...JUDGE_ROUTES.map((route) => ({
        id: route.id,
        family: route.family,
        modelName: route.modelName,
        kind: route.kind,
        provider: route.provider,
        aiAccount: aiAccountOf({ judge: { kind: route.kind, provider: route.provider } as CanonicalJudgeDocument }),
        routeName: route.routeName,
        host: route.host,
        model: route.model,
        destination: route.destination,
        keeps: judgeRouteKeeps(route),
      })),
      ...JUDGE_SUBSCRIPTION_ROUTES.map((route) => ({
        id: route.id,
        family: route.family,
        modelName: route.modelName,
        kind: route.kind,
        provider: route.provider,
        aiAccount: aiAccountOf({
          judge: { kind: route.kind, provider: route.provider } as CanonicalJudgeDocument,
        }),
        routeName: route.routeName,
        host: null,
        model: route.model,
        destination: route.destination,
        keeps: [route.keeps],
        notice: route.notice,
      })),
      {
        id: local.id,
        family: local.family,
        modelName: local.modelName,
        kind: local.kind,
        provider: local.provider,
        aiAccount: aiAccountOf({ judge: { kind: local.kind } as CanonicalJudgeDocument }),
        routeName: local.routeName,
        host: null,
        model: null,
        destination: local.destination,
        keeps: [local.keeps],
      },
    ],
  });
}

/**
 * Whether a local model server answers at an address, how new it is, and whether it has the model (0.37). It runs here
 * rather than in the event service, so it says the same with the service off: it reads only the person's own loopback
 * address, sends no message, and returns a closed state and a release's three numbers. It needs no state folder. The
 * command and the app call it, and no MCP tool does: a tool would let an agent map this machine's loopback ports.
 */
export function judgeLocalStatus(input: {
  readonly url: string;
  readonly model?: string | undefined;
}): Promise<LocalModelStatusV1> {
  return readLocalModelStatus(input);
}

/**
 * Getting a local model onto this Mac (screens rework §9): `ollama pull <model>`, asked of the person's own Ollama at
 * its loopback address, each step reported to `onProgress` as it goes, and how it ended (`pullLocalModel`). It runs here
 * rather than in the event service, as `judgeLocalStatus` does, so it works with the service off; Ollama does the
 * download. It sends the model's name and nothing else, and no text the server sends reaches the result. The command and
 * the app call it, and no MCP tool does: an agent would map loopback ports with it, and fill the disk.
 */
export function judgeLocalPull(
  input: { readonly url: string; readonly model?: string | undefined },
  options: {
    readonly onProgress?: ((progress: LocalModelPullProgressV1) => void) | undefined;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<LocalModelPullV1> {
  return pullLocalModel(input, options);
}

/**
 * `judge setup laya` (screens rework §8): Laya, the local judge, turned on as the person's own act, through judge
 * setup's path. The CLI finds where the person is — the attested app or an interactive terminal — and names it as the
 * control client; the owner refuses any other origin. No MCP tool reaches it.
 */
export function layaSetup(options: Options & { readonly origin: PersonSetupOrigin }): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir, clientName: options.origin }).request('laya-setup', {
    kind: JUDGE_KIND_LAYA,
  });
}

/**
 * `judge setup <kind>` (owner decision 2026-10-26): Jev, or a model server on this machine, set up and turned on in one
 * step — the judge, its key from the provider's stored key, the daemon-wide budget when there is none for its provider,
 * and the kind's enablement, which this command approves as the person's own act. The CLI refuses an agent and the MCP
 * server before it calls this; no MCP tool reaches it.
 */
export function judgeSetup(
  kind: string,
  input: {
    readonly provider?: string | undefined;
    readonly route?: string | undefined;
    readonly url?: string | undefined;
    readonly model?: string | undefined;
  } = {},
  options: Options & { readonly origin: PersonSetupOrigin },
): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir, clientName: options.origin }).request('judge-setup', {
    kind,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    ...(input.route === undefined ? {} : { route: input.route }),
    ...(input.url === undefined ? {} : { url: input.url }),
    ...(input.model === undefined ? {} : { model: input.model }),
  });
}
