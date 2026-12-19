/**
 * A workspace's AI jobs and their set-up journeys (screens rework design 2026-11-16, S2, J1; board `ai-journeys.html`):
 * what each job may run on, and which of a journey's questions are still to ask. Every question a journey can ask is
 * one step here; a step whose answer is already true on this Mac (a key added, Ollama answering, one model to choose
 * from) is never asked, and what was chosen is ticked above the open one.
 *
 * Nothing here reads or writes: the journeys (`AiPart.tsx`) hand in what the reads said, and ask which step is open.
 */
import type { AiAccountId, KeyProvider, SubscriptionId, TenantJobName } from '../../ipc.ts';
import {
  type JudgeRouteRow,
  type ListedJudge,
  type LocalJudgeRouteRow,
  type LocalModelStatus,
  latestJudge,
} from '../../providers.ts';
import type { AiAccountView } from '../../tenants.ts';

/** The AI accounts that are a key the person pastes: the key goes to this Mac's keychain, through `providerKeySet`. */
export const KEY_ACCOUNTS = ['openrouter', 'openai', 'vercel', 'typesafe', 'anthropic'] as const;
export type KeyAccount = (typeof KEY_ACCOUNTS)[number];

export function isKeyAccount(id: string): id is KeyAccount & KeyProvider {
  return (KEY_ACCOUNTS as readonly string[]).includes(id);
}

export function isSubscription(id: string): id is SubscriptionId {
  return id === 'claude' || id === 'codex';
}

/**
 * What Describe it and Analyse may run on, in the order a journey offers them (core's `JOB_CHOICES`). Analyse runs on
 * the person's signed-in Claude or Codex too, as judging does (owner decision 2026-11-18).
 */
export const JOB_CAN: Readonly<Record<Exclude<TenantJobName, 'judging'>, readonly AiAccountId[]>> = {
  describe: ['claude', 'openrouter', 'anthropic'],
  analyse: ['claude', 'codex', 'openrouter', 'anthropic'],
};

/** Where an AI account's state is known: signed in, or its key added. Unknown (not asked yet) counts as not. */
export function isReady(accounts: readonly AiAccountView[], id: string): boolean {
  return accounts.some((account) => account.id === id && account.hasCredential === true);
}

/** The AI account a hosted route runs on. */
export function routeAccount(route: JudgeRouteRow): string {
  return route.aiAccount ?? route.provider;
}

/**
 * The AI accounts some hosted judging route runs on, in the app's order of AI accounts, the ready ones first (board
 * `ai-journeys` Which account?).
 */
export function judgingAccounts(
  routes: readonly JudgeRouteRow[],
  accounts: readonly AiAccountView[],
  order: readonly string[],
): string[] {
  const reached = new Set(routes.map(routeAccount));
  const listed = order.filter((id) => reached.has(id));
  return [...listed.filter((id) => isReady(accounts, id)), ...listed.filter((id) => !isReady(accounts, id))];
}

/** The hosted routes one AI account reaches: the models judging may pick through it. */
export function routesThrough(routes: readonly JudgeRouteRow[], account: string | null): JudgeRouteRow[] {
  return account === null ? [] : routes.filter((route) => routeAccount(route) === account);
}

/** Judging's two ways (board `ai-journeys` Where should judging run?). */
export type JudgingWay = 'mac' | 'account';

/** What the reads said, for judging's journey. */
export interface JudgingFacts {
  readonly accounts: readonly AiAccountView[];
  readonly routes: readonly JudgeRouteRow[];
  readonly local: LocalJudgeRouteRow | null;
  /** How Ollama stands on this Mac; null while it is read, or where it could not be. */
  readonly ollama: LocalModelStatus | null;
}

/** What the person has answered so far. */
export interface JudgingAnswers {
  readonly way: JudgingWay | null;
  readonly account: string | null;
  /** The key was saved in this journey. */
  readonly keySaved: boolean;
  /** A subscription chosen here was not signed in then: its sign-in is a step of this journey. */
  readonly signingIn: boolean;
  readonly route: string | null;
}

export const NO_JUDGING_ANSWERS: JudgingAnswers = {
  way: null,
  account: null,
  keySaved: false,
  signingIn: false,
  route: null,
};

export type JudgingStep = 'way' | 'ollama' | 'account' | 'key' | 'signIn' | 'model';

/**
 * Judging's steps, in order, for what is answered and what is true on this Mac: where it runs; on this Mac, Ollama while
 * it is not ready; through an account, which, its key or its sign-in while it has neither, and its model where it
 * reaches more than one. Claude and Codex are accounts like any other (owner decision 2026-11-18), signed in to rather
 * than given a key.
 */
export function judgingSteps(facts: JudgingFacts, answers: JudgingAnswers): JudgingStep[] {
  const steps: JudgingStep[] = ['way'];
  if (answers.way === 'mac') {
    if (facts.ollama?.state !== 'ready') steps.push('ollama');
    return steps;
  }
  if (answers.way !== 'account') return steps;
  steps.push('account');
  if (answers.account === null) return steps;
  if (isSubscription(answers.account)) {
    // A sign-in begun in this journey stays its step, ticked, once the list says the account is signed in.
    if (answers.signingIn || !isReady(facts.accounts, answers.account)) steps.push('signIn');
  } else if (answers.keySaved || !isReady(facts.accounts, answers.account)) {
    // A key saved in this journey stays its step, ticked, once the list says the account is ready.
    steps.push('key');
  }
  if (routesThrough(facts.routes, answers.account).length > 1) steps.push('model');
  return steps;
}

/** The step still open, or `end` once every step is answered and judging can be used. */
export function judgingAt(facts: JudgingFacts, answers: JudgingAnswers): JudgingStep | 'end' {
  for (const step of judgingSteps(facts, answers)) {
    if (step === 'way' && answers.way === null) return step;
    if (step === 'ollama') return step;
    if (step === 'account' && answers.account === null) return step;
    if (step === 'key' && !answers.keySaved) return step;
    if (step === 'signIn' && !isReady(facts.accounts, answers.account ?? '')) return step;
    if (step === 'model' && answers.route === null) return step;
  }
  return 'end';
}

/** The one line a subscription's route says once it is chosen (`Every message judged uses your Claude plan.`), or none. */
export function judgingNotice(routes: readonly JudgeRouteRow[], account: string | null): string | null {
  if (account === null || !isSubscription(account)) return null;
  return routesThrough(routes, account).find((route) => typeof route.notice === 'string')?.notice ?? null;
}

/**
 * The route judging is set to once the journey ends: this Mac's, or the one model the account reaches, or the one
 * picked. Null while a question is open.
 */
export function judgingRoute(facts: JudgingFacts, answers: JudgingAnswers): string | null {
  if (judgingAt(facts, answers) !== 'end') return null;
  if (answers.way === 'mac') return facts.local?.id ?? null;
  const through = routesThrough(facts.routes, answers.account);
  if (through.length === 1) return through[0]?.id ?? null;
  return through.some((route) => route.id === answers.route) ? answers.route : null;
}

/** What a step goes back to: its answer and every later one forgotten. */
export function judgingBackTo(step: JudgingStep, answers: JudgingAnswers): JudgingAnswers {
  switch (step) {
    case 'way':
    case 'ollama':
      return NO_JUDGING_ANSWERS;
    case 'account':
      return { ...answers, account: null, keySaved: false, signingIn: false, route: null };
    case 'key':
      return { ...answers, keySaved: false, route: null };
    case 'signIn':
      return { ...answers, route: null };
    case 'model':
      return { ...answers, route: null };
  }
}

/** A judge kind's state, as `judge kinds list` says it: on, off, or not said. */
export function kindsOn(value: unknown): ReadonlySet<string> | null {
  if (!Array.isArray(value)) return null;
  const on = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { kind, state } = entry as Record<string, unknown>;
    if (typeof kind === 'string' && state === 'enabled') on.add(kind);
  }
  return on;
}

/**
 * Whether a hosted route is already set up on this Mac (judge setup is Mac-wide; the workspace only picks): its kind is
 * on, and that kind's judge is this route's provider and model. Then the journey only picks it here.
 */
export function routeSetUp(
  route: JudgeRouteRow,
  kinds: ReadonlySet<string> | null,
  judges: readonly ListedJudge[] | null,
): boolean {
  // A subscription's route is always set up again: the kind on is not enough, as only an enablement that names the
  // person's own plans covers it, and judge setup turns that on or leaves it as it is (security review of 2026-11-18).
  if (route.family === 'subscription') return false;
  if (kinds === null || !kinds.has(route.kind)) return false;
  const judge = latestJudge(judges, route.kind);
  return judge !== null && judge.provider === route.provider && judge.model === route.model;
}

/** Whether this Mac's model server is set up as a judge already. */
export function localSetUp(kinds: ReadonlySet<string> | null, judges: readonly ListedJudge[] | null): boolean {
  return kinds?.has('local-endpoint') === true && latestJudge(judges, 'local-endpoint') !== null;
}

/** Describe it's and Analyse's steps: which account, then its sign-in or its key while it has neither. */
export type PickStep = 'who' | 'signIn' | 'key';

export interface PickAnswers {
  readonly who: AiAccountId | null;
  /** Its key was saved, or it signed in, in this journey. */
  readonly ready: boolean;
}

export const NO_PICK_ANSWERS: PickAnswers = { who: null, ready: false };

export function pickSteps(accounts: readonly AiAccountView[], answers: PickAnswers): PickStep[] {
  const steps: PickStep[] = ['who'];
  if (answers.who === null) return steps;
  if (isReady(accounts, answers.who) && !answers.ready) return steps;
  if (isSubscription(answers.who)) steps.push('signIn');
  else if (isKeyAccount(answers.who)) steps.push('key');
  return steps;
}

export function pickAt(accounts: readonly AiAccountView[], answers: PickAnswers): PickStep | 'end' {
  if (answers.who === null) return 'who';
  if (answers.ready || isReady(accounts, answers.who)) return 'end';
  return pickSteps(accounts, answers)[1] ?? 'end';
}
