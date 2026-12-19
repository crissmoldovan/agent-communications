/*
 * One routes table (J1 of docs/superpowers/specs/2026-11-06-system-one-judges-design.md): every model a hosted judge can
 * use, over every route that serves it. Judge validation, the network pinning, the transport, setup, the budget's
 * provider ids and the event service's `judge routes` read all derive from this table, and what cannot derive from it —
 * the control schema's enums, the Rust allow-list — is checked against it by a test. So the next route is one row here,
 * its dated provider record and its tests. This Mac's route (`JUDGE_LOCAL_ROUTE`) stands beside the table, not in it: it
 * fixes no endpoint, so nothing derived from the table may see it.
 *
 * A row ships only once its provider record confirms it:
 * docs/superpowers/plans/2026-11-06-system-one-judges-provider-record.md. No row may name an alias, a router model or a
 * fallback chain: an approval must not be able to start sending fields to a model or host the person did not approve.
 *
 * This module imports only the kinds, so the network layer can read it.
 */

import {
  type HostedJudgeKind,
  JUDGE_KIND_DECISION_MODEL,
  JUDGE_KIND_LOCAL_ENDPOINT,
  JUDGE_KIND_TYPESAFE,
} from './lifecycle.ts';

/**
 * J11, the lead's recommendation until the owner says otherwise, and the one place it is written: a route through a
 * gateway ships only if its fields reach the one company its preview names, so each such row carries the documented
 * request field that holds it there (`hold`); and what each provider keeps is shown at setup and in a rule's preview,
 * without being a reason by itself to leave a route out. Change this and the table, the requests and the previews change
 * with it.
 */
export const JUDGE_ROUTE_RULE: Readonly<{ oneCompanyPerRoute: boolean; showWhatEachKeeps: boolean }> = Object.freeze({
  oneCompanyPerRoute: true,
  showWhatEachKeeps: true,
});

/** How a route's request and answer are written. */
export type JudgeRouteWire = 'system-one' | 'decisions';

/** Who the person keeps a key with for a route, as `domain/providers.ts` lists them. */
export type JudgeRouteProvider = typeof JUDGE_KIND_TYPESAFE | 'openrouter' | 'vercel' | 'openai';

export interface JudgeRoute {
  /** This row, for `judge setup --route` and the app. */
  readonly id: string;
  /** The model family, which the app's first choice lists. */
  readonly family: 'jev' | 'decider' | 'decider-flash' | 'solar-decide' | 'gpt-6-luna';
  /** The model's name, as a person reads it. */
  readonly modelName: string;
  /** The judge kind a judge on this route is. */
  readonly kind: HostedJudgeKind;
  readonly provider: JudgeRouteProvider;
  /** Exactly this URL: scheme, host, port and path. The network pinning admits nothing else. */
  readonly endpoint: string;
  /** One concrete model id. */
  readonly model: string;
  readonly wire: JudgeRouteWire;
  /** The company a person pays or holds a key with, in words. */
  readonly routeName: string;
  /** The host a preview names. */
  readonly host: string;
  /** Whether this route passes the request on to another company, as a gateway does. */
  readonly gateway: boolean;
  /**
   * The request field that holds a gateway route to one company, fixed, and sent on every call, or null on a direct
   * route. Its name and shape are the gateway's own, as its provider record gives them.
   */
  readonly hold: Readonly<Record<string, unknown>> | null;
  /**
   * Who the answer must say served it, where the gateway says, compared without case: `routing` is Vercel's
   * `provider_metadata.gateway.routing.finalProvider`, which it always sends; `provider` is OpenRouter's top-level field,
   * which its schema does not require.
   */
  readonly answeredBy: { readonly company: string; readonly where: 'routing' | 'provider' } | null;
  /** The answer's fields beyond the wire's own that this route's record lists. Any other field is malformed. */
  readonly answerExtras: readonly string[];
  /** The same for `usage`. */
  readonly usageExtras: readonly string[];
  /** Whether the answer's model must be exactly the one asked for: on a gateway that names a fallback there. */
  readonly modelEchoed: boolean;
  /** What the provider keeps or trains on, in plain words, as its record gives it (J7). */
  readonly keeps: string;
  /** Where the fields go, as a whole sentence, for setup (J9). */
  readonly destination: string;
  /** The same, as the end of `… the fields it is given are <disclosure>` in a rule's preview (J9). */
  readonly disclosure: string;
}

const TYPESAFE_SYSTEM_ONE = 'https://api.typesafe.ai/v1/systemone';
const OPENROUTER_SYSTEM_ONE = 'https://openrouter.ai/api/v1/systemone';
const VERCEL_DECISIONS = 'https://ai-gateway.vercel.sh/v1/decisions';
const OPENAI_DECISIONS = 'https://api.openai.com/v1/decisions';

/** A direct route: nothing to hold, and an answer of exactly the wire's own fields. */
const DIRECT = {
  gateway: false,
  hold: null,
  answeredBy: null,
  answerExtras: [],
  usageExtras: [],
  modelEchoed: false,
} as const;

/** Vercel AI Gateway, on its documented `/v1/decisions`: `only` is a hard filter, and it says who served the answer. */
function throughVercel(slug: string): Pick<JudgeRoute, keyof typeof DIRECT> {
  return {
    gateway: true,
    hold: { providerOptions: { gateway: { only: [slug] } } },
    answeredBy: { company: slug, where: 'routing' },
    answerExtras: ['provider_metadata'],
    usageExtras: ['total_tokens', 'input_tokens_details', 'output_tokens_details'],
    modelEchoed: true,
  };
}

/** OpenRouter, on its documented System One endpoint: `only` with no fallback, and it may say who served the answer. */
function throughOpenRouter(company: string): Pick<JudgeRoute, keyof typeof DIRECT> {
  return {
    gateway: true,
    hold: { provider: { allow_fallbacks: false, only: [company] } },
    answeredBy: { company, where: 'provider' },
    answerExtras: ['annotations', 'id', 'provider'],
    usageExtras: ['cost', 'cost_details', 'input_tokens_details', 'is_byok'],
    modelEchoed: false,
  };
}

const VERCEL_PERPLEXITY_KEEPS =
  "Vercel deletes what it passes on once the request is done. Perplexity's own page does not say what it keeps.";

const TYPESAFE_KEEPS =
  'TypeSafe says Jev is not trained on what it is sent. How long it keeps it is in its legal terms.';

/** Everything in a row is fixed, the nested request field too: a row cannot change under an approval. */
function deepFrozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const nested of Object.values(value)) deepFrozen(nested);
    Object.freeze(value);
  }
  return value;
}

/** The rows the rule lets through. */
function offered(routes: readonly JudgeRoute[]): readonly JudgeRoute[] {
  return deepFrozen(routes.filter((route) => !JUDGE_ROUTE_RULE.oneCompanyPerRoute || !route.gateway || route.hold));
}

/** Every hosted route, in the order the app offers them. The first row of a provider is that provider's default. */
export const JUDGE_ROUTES: readonly JudgeRoute[] = offered([
  {
    id: 'jev-1.13-typesafe',
    family: 'jev',
    modelName: 'Jev 1.13',
    kind: JUDGE_KIND_TYPESAFE,
    provider: JUDGE_KIND_TYPESAFE,
    endpoint: TYPESAFE_SYSTEM_ONE,
    model: 'jev-1.13.0',
    wire: 'system-one',
    routeName: 'TypeSafe',
    host: 'api.typesafe.ai',
    ...DIRECT,
    keeps: TYPESAFE_KEEPS,
    destination: 'Messages your workflows choose are sent to TypeSafe (api.typesafe.ai) to be judged by Jev.',
    disclosure: "sent to TypeSafe's Jev (api.typesafe.ai).",
  },
  {
    id: 'jev-1.14-typesafe',
    family: 'jev',
    modelName: 'Jev 1.14',
    kind: JUDGE_KIND_TYPESAFE,
    provider: JUDGE_KIND_TYPESAFE,
    endpoint: TYPESAFE_SYSTEM_ONE,
    model: 'jev-1.14.0',
    wire: 'system-one',
    routeName: 'TypeSafe',
    host: 'api.typesafe.ai',
    ...DIRECT,
    keeps: TYPESAFE_KEEPS,
    destination: 'Messages your workflows choose are sent to TypeSafe (api.typesafe.ai) to be judged by Jev.',
    disclosure: "sent to TypeSafe's Jev (api.typesafe.ai).",
  },
  {
    id: 'jev-1.14-openrouter',
    family: 'jev',
    modelName: 'Jev 1.14',
    kind: JUDGE_KIND_TYPESAFE,
    provider: 'openrouter',
    endpoint: OPENROUTER_SYSTEM_ONE,
    model: 'typesafe/jev-1.14',
    wire: 'system-one',
    routeName: 'OpenRouter',
    host: 'openrouter.ai',
    ...throughOpenRouter('TypeSafe'),
    keeps: `OpenRouter's own record does not say what it keeps. ${TYPESAFE_KEEPS}`,
    destination:
      "Messages your workflows choose are sent to OpenRouter (openrouter.ai), which passes them to TypeSafe's Jev to be judged.",
    disclosure: "sent to OpenRouter (openrouter.ai), which passes them to TypeSafe's Jev.",
  },
  {
    id: 'jev-1.14-vercel',
    family: 'jev',
    modelName: 'Jev 1.14',
    kind: JUDGE_KIND_TYPESAFE,
    provider: 'vercel',
    endpoint: VERCEL_DECISIONS,
    model: 'typesafe-ai/jev-1.14.0',
    wire: 'decisions',
    routeName: 'Vercel AI Gateway',
    host: 'ai-gateway.vercel.sh',
    ...throughVercel('typesafe-ai'),
    keeps: `Vercel deletes what it passes on once the request is done. ${TYPESAFE_KEEPS}`,
    destination:
      "Messages your workflows choose are sent to Vercel AI Gateway (ai-gateway.vercel.sh), which passes them to TypeSafe's Jev to be judged.",
    disclosure: "sent to Vercel AI Gateway (ai-gateway.vercel.sh), which passes them to TypeSafe's Jev.",
  },
  {
    id: 'decider-1.2-vercel',
    family: 'decider',
    modelName: 'Decider V1.2 27B, by Perplexity',
    kind: JUDGE_KIND_DECISION_MODEL,
    provider: 'vercel',
    endpoint: VERCEL_DECISIONS,
    model: 'perplexity/pplx-decider-v1.2',
    wire: 'decisions',
    routeName: 'Vercel AI Gateway',
    host: 'ai-gateway.vercel.sh',
    ...throughVercel('perplexity'),
    keeps: VERCEL_PERPLEXITY_KEEPS,
    destination:
      "Messages your workflows choose are sent to Vercel AI Gateway (ai-gateway.vercel.sh), which passes them to Perplexity's Decider V1.2 to be judged.",
    disclosure: "sent to Vercel AI Gateway (ai-gateway.vercel.sh), which passes them to Perplexity's Decider V1.2.",
  },
  {
    id: 'decider-flash-1.2-vercel',
    family: 'decider-flash',
    modelName: 'Decider Flash V1.2 4B, by Perplexity',
    kind: JUDGE_KIND_DECISION_MODEL,
    provider: 'vercel',
    endpoint: VERCEL_DECISIONS,
    model: 'perplexity/pplx-decider-flash-v1.2',
    wire: 'decisions',
    routeName: 'Vercel AI Gateway',
    host: 'ai-gateway.vercel.sh',
    ...throughVercel('perplexity'),
    keeps: VERCEL_PERPLEXITY_KEEPS,
    destination:
      "Messages your workflows choose are sent to Vercel AI Gateway (ai-gateway.vercel.sh), which passes them to Perplexity's Decider Flash V1.2 to be judged.",
    disclosure:
      "sent to Vercel AI Gateway (ai-gateway.vercel.sh), which passes them to Perplexity's Decider Flash V1.2.",
  },
  {
    id: 'solar-decide-openrouter',
    family: 'solar-decide',
    modelName: 'Solar Decide, by Upstage',
    kind: JUDGE_KIND_DECISION_MODEL,
    provider: 'openrouter',
    endpoint: OPENROUTER_SYSTEM_ONE,
    model: 'upstage/solar-decide-20260928',
    wire: 'system-one',
    routeName: 'OpenRouter',
    host: 'openrouter.ai',
    ...throughOpenRouter('upstage'),
    keeps:
      'Neither OpenRouter nor Upstage says what is kept here. Where OpenRouter cannot tell, it assumes a provider keeps and trains on what it is sent. Solar Decide is in beta.',
    destination:
      "Messages your workflows choose are sent to OpenRouter (openrouter.ai), which passes them to Upstage's Solar Decide to be judged.",
    disclosure: "sent to OpenRouter (openrouter.ai), which passes them to Upstage's Solar Decide.",
  },
  {
    id: 'gpt-6-luna-openai',
    family: 'gpt-6-luna',
    modelName: 'GPT-6 Luna, by OpenAI',
    kind: JUDGE_KIND_DECISION_MODEL,
    provider: 'openai',
    endpoint: OPENAI_DECISIONS,
    model: 'gpt-6-luna',
    wire: 'decisions',
    routeName: 'OpenAI',
    host: 'api.openai.com',
    ...DIRECT,
    usageExtras: ['input_tokens_details', 'output_tokens_details', 'total_tokens'],
    keeps:
      'OpenAI says it does not train on what the API is sent unless you opt in, and keeps abuse-monitoring logs for up to 30 days.',
    destination: 'Messages your workflows choose are sent to OpenAI (api.openai.com) to be judged by GPT-6 Luna.',
    disclosure: 'sent to OpenAI (api.openai.com), to GPT-6 Luna.',
  },
  {
    // The owner, 2026-11-13: through their OpenRouter key, held to OpenAI's own servers (`only: ['openai']`, no fallback
    // to Azure). The dated id, as OpenRouter advises; that its System One path takes this model is inferred, and the
    // record lists it among what only a real call proves.
    id: 'gpt-6-luna-openrouter',
    family: 'gpt-6-luna',
    modelName: 'GPT-6 Luna, by OpenAI',
    kind: JUDGE_KIND_DECISION_MODEL,
    provider: 'openrouter',
    endpoint: OPENROUTER_SYSTEM_ONE,
    model: 'openai/gpt-6-luna-decisions-20261006',
    wire: 'system-one',
    routeName: 'OpenRouter',
    host: 'openrouter.ai',
    ...throughOpenRouter('openai'),
    keeps:
      'OpenRouter does not say what is kept on this route. Where it cannot tell, it assumes a provider keeps and trains on what it is sent.',
    destination:
      "Messages your workflows choose are sent to OpenRouter (openrouter.ai), which passes them to OpenAI's GPT-6 Luna to be judged.",
    disclosure: "sent to OpenRouter (openrouter.ai), which passes them to OpenAI's GPT-6 Luna.",
  },
]);

/** This Mac's route: what `judge routes` says of it. No endpoint, host or model: the person's server and model. */
export interface LocalJudgeRoute {
  readonly id: 'this-mac-ollama';
  readonly family: 'local';
  readonly modelName: string;
  readonly kind: typeof JUDGE_KIND_LOCAL_ENDPOINT;
  /** A local-endpoint judge's own provider word, and the AI account `aiAccountOf` gives it. */
  readonly provider: 'ollama';
  readonly routeName: string;
  readonly destination: string;
  readonly keeps: string;
}

/**
 * J2's last row, "this Mac": a System One server at a literal loopback address, with the person's own model. It is no
 * hosted route and fixes no endpoint, host or model, so it is kept apart from `JUDGE_ROUTES`: nothing derived from that
 * table — the network pinning, the transport, the providers and their keys, the hosts a kind discloses, the control
 * schema's hosted branches, `judge setup --route` — sees it. A judge on it is of the local endpoint kind
 * (JUDGE_KIND_LOCAL_ENDPOINT), set up by judge setup for that kind under every guard it has: a literal loopback address,
 * the server's `/api/tags` asked at setup, approval and use, a model it runs elsewhere refused, a cloud name refused
 * without asking. It is here so a workspace's Judging job can name it (workspaces design WS28), and `judge routes` lists
 * it.
 */
export const JUDGE_LOCAL_ROUTE: LocalJudgeRoute = deepFrozen({
  id: 'this-mac-ollama',
  family: 'local',
  modelName: 'Your model on this Mac',
  kind: JUDGE_KIND_LOCAL_ENDPOINT,
  provider: 'ollama',
  routeName: 'this Mac',
  destination:
    'Messages your workflows choose are judged by a model server on this Mac, at a loopback address, and never leave it.',
  keeps: 'Nothing leaves this Mac.',
});

/** A subscription the person signs in to with its own program (workspaces design WS27): Claude's, or ChatGPT's Codex. */
export type JudgeSubscriptionProvider = 'claude' | 'codex';

/**
 * A route through the person's own signed-in subscription (owner decision 2026-11-18, "Allow subscriptions for judging,
 * no caps"): the unmodified `claude` or `codex` on this Mac, run headless by the event service for one judgement, with
 * no tools, no MCP servers and none of the person's hooks (`subscription-judge.ts`). It stands beside the table, as this
 * Mac's route does: it fixes no URL, so nothing derived from the table — the network pinning, the transport, the
 * providers and their keys, the hosts a kind discloses — sees it, and the sealed transport refuses it.
 *
 * A judge on it is of the decision-model kind, its document `provider`, `model` and `endpoint` exactly this row's. The
 * `endpoint` is no address: a word naming the program, which no URL check admits. Its model is `default`, the one the
 * program picks on the person's plan, and no model flag is passed (the CLIs take names this release cannot check).
 */
export interface JudgeSubscriptionRoute {
  readonly id: 'subscription-claude' | 'subscription-codex';
  readonly family: 'subscription';
  readonly modelName: string;
  readonly kind: typeof JUDGE_KIND_DECISION_MODEL;
  /** The AI account it runs on, which `aiAccountOf` gives as the judge's provider. */
  readonly provider: JudgeSubscriptionProvider;
  readonly model: 'default';
  readonly endpoint: 'cli:claude' | 'cli:codex';
  /** The program run, as the person installed it. */
  readonly program: 'claude' | 'codex';
  readonly routeName: string;
  readonly destination: string;
  readonly disclosure: string;
  readonly keeps: string;
  /** The one line the app shows when it is chosen. */
  readonly notice: string;
}

/** The two subscription routes, Claude's first. */
export const JUDGE_SUBSCRIPTION_ROUTES: readonly JudgeSubscriptionRoute[] = deepFrozen([
  {
    id: 'subscription-claude',
    family: 'subscription',
    modelName: 'Claude, on your plan',
    kind: JUDGE_KIND_DECISION_MODEL,
    provider: 'claude',
    model: 'default',
    endpoint: 'cli:claude',
    program: 'claude',
    routeName: 'Claude Code',
    destination:
      'Messages your workflows choose are judged by Claude on your Claude plan: Claude Code on this Mac sends them to Anthropic.',
    disclosure: 'sent to Anthropic by Claude Code on this Mac, on your Claude plan.',
    keeps:
      "What Anthropic keeps follows your Claude plan's privacy settings. Claude Code is run so it saves no session on this Mac.",
    notice: 'Every message judged uses your Claude plan.',
  },
  {
    id: 'subscription-codex',
    family: 'subscription',
    modelName: 'Codex, on your ChatGPT plan',
    kind: JUDGE_KIND_DECISION_MODEL,
    provider: 'codex',
    model: 'default',
    endpoint: 'cli:codex',
    program: 'codex',
    routeName: 'Codex',
    destination:
      'Messages your workflows choose are judged by Codex on your ChatGPT plan: Codex on this Mac sends them to OpenAI.',
    disclosure: 'sent to OpenAI by Codex on this Mac, on your ChatGPT plan.',
    keeps:
      "What OpenAI keeps follows your ChatGPT plan's data controls. Codex is run so it saves no session on this Mac.",
    notice: 'Every message judged uses your ChatGPT plan.',
  },
]);

/** The subscription route a judge's own provider, model and endpoint name, or none. */
export function judgeSubscriptionRouteFor(
  provider: unknown,
  model: unknown,
  endpoint: unknown,
): JudgeSubscriptionRoute | undefined {
  return JUDGE_SUBSCRIPTION_ROUTES.find(
    (route) => route.provider === provider && route.model === model && route.endpoint === endpoint,
  );
}

/** A subscription route by its id, or none. */
export function judgeSubscriptionRouteById(id: unknown): JudgeSubscriptionRoute | undefined {
  return JUDGE_SUBSCRIPTION_ROUTES.find((route) => route.id === id);
}

/**
 * The subscription route a judge runs on, or none: only a decision-model judge whose provider, model and endpoint are
 * exactly one row's. Every other judge, a hosted one on a key included, is not one.
 */
export function subscriptionRouteOfJudge(judge: {
  readonly kind?: unknown;
  readonly provider?: unknown;
  readonly model?: unknown;
  readonly endpoint?: unknown;
}): JudgeSubscriptionRoute | undefined {
  if (judge.kind !== JUDGE_KIND_DECISION_MODEL) return undefined;
  return judgeSubscriptionRouteFor(judge.provider, judge.model, judge.endpoint);
}

/**
 * Every route a workspace's Judging job may name (WS28): the hosted rows, the subscriptions', then this Mac. Core keeps
 * the same ids, as it cannot read this table, and `ai-accounts-domain.test.ts` holds the two together.
 */
export const JUDGE_JOB_ROUTE_IDS: readonly string[] = Object.freeze([
  ...JUDGE_ROUTES.map((route) => route.id),
  ...JUDGE_SUBSCRIPTION_ROUTES.map((route) => route.id),
  JUDGE_LOCAL_ROUTE.id,
]);

/** The hosted endpoints, each once: all a judge may reach, and all global-only address mode admits for one. */
export const JUDGE_ROUTE_ENDPOINTS: readonly string[] = Object.freeze([
  ...new Set(JUDGE_ROUTES.map((route) => route.endpoint)),
]);

/** The hosts a kind's judges may send to, each once: what enabling a kind discloses (D11's note). */
export function judgeRouteHosts(kind: HostedJudgeKind): readonly string[] {
  return [...new Set(JUDGE_ROUTES.filter((route) => route.kind === kind).map((route) => route.host))];
}

/** The providers a route uses, each once, in table order. */
export const JUDGE_ROUTE_PROVIDERS: readonly JudgeRouteProvider[] = Object.freeze([
  ...new Set(JUDGE_ROUTES.map((route) => route.provider)),
]);

/** The one row of a provider, a model and an endpoint, or none. All three are the judge document's own. */
export function judgeRouteFor(provider: unknown, model: unknown, endpoint: unknown): JudgeRoute | undefined {
  return JUDGE_ROUTES.find(
    (route) => route.provider === provider && route.model === model && route.endpoint === endpoint,
  );
}

/** The one row of an id, or none. */
export function judgeRouteById(id: unknown): JudgeRoute | undefined {
  return JUDGE_ROUTES.find((route) => route.id === id);
}

/** What a route's fixed request adds to the wire's fields: the field that holds it to one company, under the rule. */
export function judgeRouteHold(route: JudgeRoute): Readonly<Record<string, unknown>> {
  return JUDGE_ROUTE_RULE.oneCompanyPerRoute && route.hold !== null ? route.hold : {};
}

/** The lines a preview adds about a route: what its provider keeps, under the rule. */
export function judgeRouteKeeps(route: JudgeRoute): readonly string[] {
  return JUDGE_ROUTE_RULE.showWhatEachKeeps ? [route.keeps] : [];
}

/** A provider's first row: the route `judge setup --provider` means when it names no route. */
export function defaultJudgeRoute(provider: JudgeRouteProvider): JudgeRoute {
  const route = JUDGE_ROUTES.find((candidate) => candidate.provider === provider);
  if (route === undefined) throw new Error(`no judge route for ${provider}`);
  return route;
}

/**
 * A model a local server only passes on: Ollama names its cloud models `…:cloud` or `…-cloud`, and a request for one
 * leaves this machine through the server on it (https://docs.ollama.com/capabilities/decision, read 2026-11-06). A tag
 * after the name changes nothing, so `x-cloud:latest` is one too. The same test as Search's
 * (`packages/core/src/search/models.ts`). A plain name can be remote as well; only asking the server shows that, and a
 * server that does not answer cannot be asked (`JudgeSetupService.setup`, and a workflow's approval).
 */
export function isCloudModelName(name: string): boolean {
  return /cloud(?::[^:/]*)?$/iu.test(name.trim());
}
