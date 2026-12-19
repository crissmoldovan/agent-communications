import { isJudgeRoute } from './grammar.ts';
import { AI_PROVIDERS, type AiProvider, FIRST_AI_PROVIDERS, type SubscriptionId } from './ipc.ts';

/*
 * The AI providers whose keys Jev uses (0.32.0), as the events service's `provider list` answers: TypeSafe and
 * OpenRouter, each with whether it has a key — never a key, nor any part of one. From 0.33.0 the list also names
 * providers that are not AI providers (Linear, whose key a Linear target uses); this reads past them.
 */

/** `provider list`, read as the event service gives it, or `null` when it is not exactly that. */
export function readProviders(value: unknown): Record<AiProvider, boolean> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const providers = (value as { providers?: unknown }).providers;
  if (!Array.isArray(providers)) return null;
  const found: Partial<Record<AiProvider, boolean>> = {};
  for (const entry of providers) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { id, hasKey } = entry as { id?: unknown; hasKey?: unknown };
    if (typeof id !== 'string' || typeof hasKey !== 'boolean') return null;
    // A provider this screen has no row for — Anthropic's key, which Analyse uses, or Linear's, a Linear target's
    // (0.33.0) — is passed over, so a newer event service still reads; the two Jev providers must each be there.
    if (!(AI_PROVIDERS as readonly string[]).includes(id)) continue;
    found[id as AiProvider] = hasKey;
  }
  if (FIRST_AI_PROVIDERS.some((provider) => found[provider] === undefined)) return null;
  return { vercel: false, openai: false, ...found } as Record<AiProvider, boolean>;
}

/** Whether `provider list` names `provider` at all: an event service too old for it does not. */
export function providerListed(value: unknown, provider: string): boolean {
  const providers = (value as { providers?: unknown } | null)?.providers;
  return Array.isArray(providers) && providers.some((entry) => (entry as { id?: unknown })?.id === provider);
}

/**
 * One route as `judge routes` lists it (0.37): what the person chooses between. A subscription's route (owner decision
 * 2026-11-18) runs on Claude or Codex, signed in on this Mac: it names no host, as its program chooses its own, and says
 * its one line, `notice`, when it is chosen.
 */
export interface JudgeRouteRow {
  readonly id: string;
  readonly family: string;
  readonly modelName: string;
  readonly kind: 'typesafe' | 'decision-model';
  readonly provider: AiProvider | SubscriptionId;
  /** The AI account the route runs on (workspaces design WS28): the wall checks this, and J10's dialog says so. */
  readonly aiAccount?: string;
  readonly routeName: string;
  readonly host: string | null;
  readonly model: string;
  readonly destination: string;
  readonly keeps: readonly string[];
  readonly notice?: string;
}

/** The subscriptions a judge may run on: their routes name no host. */
const SUBSCRIPTION_PROVIDERS: readonly unknown[] = ['claude', 'codex'];

/** The kinds `judge routes` lists hosted routes of; this Mac's route, a `local-endpoint`, is read apart. */
const HOSTED_ROUTE_KINDS: readonly unknown[] = ['typesafe', 'decision-model'];

/**
 * `judge routes`, or `null` when it is not that answer: the hosted routes. A row for a kind or provider this app has not
 * met is left out, and so is this Mac's, which names no host or model (`readLocalJudgeRoute` reads it).
 */
export function readJudgeRoutes(value: unknown): readonly JudgeRouteRow[] | null {
  const routes = (value as { routes?: unknown } | null)?.routes;
  if (!Array.isArray(routes)) return null;
  const rows: JudgeRouteRow[] = [];
  for (const entry of routes) {
    if (typeof entry !== 'object' || entry === null) return null;
    const row = entry as Record<string, unknown>;
    if (typeof row.kind === 'string' && !HOSTED_ROUTE_KINDS.includes(row.kind)) continue;
    const subscription = SUBSCRIPTION_PROVIDERS.includes(row.provider);
    const words = ['id', 'family', 'modelName', 'kind', 'provider', 'routeName', 'model', 'destination'];
    if (words.some((word) => typeof row[word] !== 'string')) return null;
    if (!Array.isArray(row.keeps) || row.keeps.some((line) => typeof line !== 'string')) return null;
    // A key's route names its host; a subscription's names none, and says its one line.
    if (!subscription && typeof row.host !== 'string') return null;
    if (subscription && (row.host !== null || typeof row.notice !== 'string')) continue;
    if (!subscription && !(AI_PROVIDERS as readonly string[]).includes(row.provider as string)) continue;
    if (!isJudgeRoute(row.id as string)) continue;
    rows.push(row as unknown as JudgeRouteRow);
  }
  return rows;
}

/**
 * This Mac's judge route (the judges design's J2), as `judge routes` lists it last: a model server on this Mac, whose model
 * is the person's. Its AI account is the local model server's, Ollama; it names no host and no model.
 */
export interface LocalJudgeRouteRow {
  readonly id: string;
  readonly aiAccount: 'ollama';
  readonly destination: string;
}

/** This Mac's route in `judge routes`, or `null` when the answer has none this app can read as one. */
export function readLocalJudgeRoute(value: unknown): LocalJudgeRouteRow | null {
  const routes = (value as { routes?: unknown } | null)?.routes;
  if (!Array.isArray(routes)) return null;
  for (const entry of routes) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { id, kind, aiAccount, host, model, destination } = entry as Record<string, unknown>;
    if (kind !== 'local-endpoint' || aiAccount !== 'ollama' || host !== null || model !== null) continue;
    if (typeof id !== 'string' || !isJudgeRoute(id) || typeof destination !== 'string') continue;
    return { id, aiAccount, destination };
  }
  return null;
}

/** `judges list`, read leniently: only to say whether Jev uses a key, and which judges a rule may ask. */
export function readListedJudges(value: unknown): ListedJudge[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (entry): entry is ListedJudge =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as ListedJudge).kind === 'string' &&
      typeof (entry as ListedJudge).provider === 'string',
  );
}

/** Whether `provider list` says `provider` has a key: false when it does not name it. */
export function keyOf(value: unknown, provider: string): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const providers = (value as { providers?: unknown }).providers;
  return (
    Array.isArray(providers) &&
    providers.some(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        (entry as { id?: unknown }).id === provider &&
        (entry as { hasKey?: unknown }).hasKey === true,
    )
  );
}

/** A judge as `judges list` gives it: content-free, the fields the Judges rows read. */
/** What `judge local-status` says of a local model server (0.37): a closed state, and a version of a closed form. */
export interface LocalModelStatus {
  readonly state: 'nothing-answering' | 'unrecognised' | 'too-old' | 'model-missing' | 'model-remote' | 'ready';
  readonly address: string;
  readonly model: string;
  readonly version: string | null;
  readonly minimumVersion: string;
}

const LOCAL_MODEL_STATES: readonly string[] = [
  'nothing-answering',
  'unrecognised',
  'too-old',
  'model-missing',
  'model-remote',
  'ready',
];

/** `judge local-status`'s answer, or `null` when it is not one: a state the app does not know is shown as no status. */
export function readLocalModelStatus(value: unknown): LocalModelStatus | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { state, address, model, version, minimumVersion } = value as Record<string, unknown>;
  if (typeof state !== 'string' || !LOCAL_MODEL_STATES.includes(state)) return null;
  if (typeof address !== 'string' || typeof model !== 'string' || typeof minimumVersion !== 'string') return null;
  if (version !== null && typeof version !== 'string') return null;
  return { state: state as LocalModelStatus['state'], address, model, version, minimumVersion };
}

/** The server's own address, from a local judge's System One URL: what `judge local-status` is asked about. */
export function localJudgeAddress(endpoint: unknown): string | null {
  if (typeof endpoint !== 'string') return null;
  return /^(http:\/\/(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5})\/v1\/systemone$/u.exec(endpoint)?.[1] ?? null;
}

export interface ListedJudge {
  readonly judgeId: string;
  readonly version: number;
  readonly kind: string;
  readonly provider: string;
  readonly model: string;
  readonly revokedAt: number | null;
}

/** The latest live version of a kind's judges: the one its row describes. */
export function latestJudge(judges: readonly ListedJudge[] | null, kind: string): ListedJudge | null {
  const live = (judges ?? []).filter((judge) => judge.kind === kind && judge.revokedAt === null);
  return live.reduce<ListedJudge | null>(
    (latest, judge) => (latest === null || judge.version > latest.version ? judge : latest),
    null,
  );
}

/** Whether a live Jev judge is served by `provider`: its key is then in use. */
export function providerInUse(judges: readonly ListedJudge[] | null, provider: AiProvider): boolean {
  return (judges ?? []).some(
    (judge) =>
      (judge.kind === 'typesafe' || judge.kind === 'decision-model') &&
      judge.revokedAt === null &&
      judge.provider === provider,
  );
}

/** A Jev model as a person reads it: `typesafe/jev-1.14` and `jev-1.13.0` are Jev 1.14 and Jev 1.13. */
export function jevModelName(model: string): string {
  const version = /jev-(\d+\.\d+)/u.exec(model)?.[1];
  return version === undefined ? model : `Jev ${version}`;
}

/**
 * `judge show <judgeId> --version <n>` (0.33.0), read for the rule editor: the judge version's exact canonical
 * document, which a rule embeds as the event service will approve it — or `null` when the answer is not exactly the
 * live version asked for, with a document of its own id and version and a digest. Its fields are configuration only (a
 * judge's key is a separate secret, never in it); the editor shows none of them as markup.
 */
export function readJudgeShow(
  value: unknown,
  asked: { readonly judgeId: string; readonly version: number },
): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { judgeId, version, document, digest, state } = value as Record<string, unknown>;
  if (judgeId !== asked.judgeId || version !== asked.version || state !== 'live') return null;
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/u.test(digest)) return null;
  if (typeof document !== 'object' || document === null || Array.isArray(document)) return null;
  const shown = document as Record<string, unknown>;
  if (shown.judgeId !== asked.judgeId || shown.version !== asked.version) return null;
  if (typeof shown.kind !== 'string' || typeof shown.provider !== 'string') return null;
  return shown;
}
