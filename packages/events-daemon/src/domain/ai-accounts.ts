import type { CanonicalFullRuleDocument } from './activation-documents.ts';
import type { AnalyseChoice } from './analyse-model.ts';
import type { DescribeProvider } from './describe-brief.ts';
import type { CanonicalJudgeDocument } from './judges.ts';
import {
  JUDGE_KIND_DECISION_MODEL,
  JUDGE_KIND_LAYA,
  JUDGE_KIND_LOCAL_ENDPOINT,
  JUDGE_KIND_TYPESAFE,
} from './lifecycle.ts';
import type { SessionProvider } from './session-target.ts';
import { wallRefs } from './wall-refs.ts';

/**
 * One mapping from a job to the AI account it runs on (design 2026-11-06-workspaces WS27). A workspace's wall is on an
 * account id, never a provider word, so a second key or subscription later only changes this function (WS29).
 *
 * The switches end in `never`: a judge kind or a job added later fails to compile here rather than quietly using no
 * account. What a stored document holds at run time can still surprise a switch, so the judge's throws, and its callers
 * read that as refused.
 */
export type AiAccountSource =
  | { readonly judge: CanonicalJudgeDocument }
  | { readonly session: SessionProvider }
  | { readonly generate: 'openrouter' | 'anthropic' }
  | { readonly describe: DescribeProvider }
  | { readonly analyse: AnalyseChoice };

function judgeAccount(judge: CanonicalJudgeDocument): string {
  switch (judge.kind) {
    case JUDGE_KIND_TYPESAFE:
    case JUDGE_KIND_DECISION_MODEL:
      return judge.provider;
    case JUDGE_KIND_LOCAL_ENDPOINT:
      return 'ollama';
    case JUDGE_KIND_LAYA:
      return JUDGE_KIND_LAYA;
    default: {
      const unknown: never = judge;
      throw new Error(`a judge of an unknown kind has no AI account: ${String(unknown)}`);
    }
  }
}

function describeAccount(provider: DescribeProvider): string {
  switch (provider) {
    case 'claude-cli':
      return 'claude';
    case 'openrouter':
    case 'anthropic':
      return provider;
    default: {
      const unknown: never = provider;
      throw new Error(`a Describe it provider of an unknown name has no AI account: ${String(unknown)}`);
    }
  }
}

/** The AI account this job runs on. */
export function aiAccountOf(source: AiAccountSource): string {
  if ('judge' in source) return judgeAccount(source.judge);
  if ('session' in source) return source.session;
  if ('generate' in source) return source.generate;
  if ('describe' in source) return describeAccount(source.describe);
  return source.analyse;
}

export interface AiAccountUse {
  readonly account: string;
  readonly via: 'judge' | 'session' | 'generate';
  /** The flow's step that uses it, or null for the workflow's gate or a target no step delivers to. */
  readonly step: string | null;
}

/**
 * Every AI account a workflow's document uses, each place once: its gate's judge, each flow step's judge, each session a
 * step or a target runs, and each generate part. It is `wallRefs` filtered, so it cannot disagree with what the wall checks.
 */
export function aiAccountsUsedBy(rule: CanonicalFullRuleDocument): readonly AiAccountUse[] {
  return wallRefs(rule).flatMap((ref) =>
    ref.kind === 'ai-account' ? [{ account: ref.account, via: ref.via, step: ref.step }] : [],
  );
}

/**
 * Who a subscription is signed in as (design 2026-11-10-account-names §3), as its own program says: Claude's email, with
 * its organisation and plan when each is a short, safe string; or how Codex is signed in, as Codex names no account.
 */
export type AiAccountIdentityV1 =
  | { readonly email: string; readonly organisation?: string; readonly plan?: string }
  | { readonly via: 'chatgpt' | 'api-key' | 'other' };

/** One AI account as `ai list` shows it: content-free, for the person and an agent alike, but for `identity`. */
export interface AiAccountV1 {
  readonly id: string;
  readonly kind: 'subscription' | 'key' | 'local';
  /** A key's slot presence; null for a subscription or a local model, unless the person's own CLI asked (`--check`). */
  readonly hasCredential: boolean | null;
  /** Where it may be used: nowhere is an empty list. */
  readonly in: 'all' | readonly string[];
  /**
   * Who a signed-in subscription is signed in as: only on the person's own `ai list --check`, asked in their own process.
   * It is never kept, logged or audited, never in an error, and never in an agent's answer.
   */
  readonly identity?: AiAccountIdentityV1;
}

export interface AiAccountsListResultV1 {
  readonly accounts: readonly AiAccountV1[];
}

/** What the event service lists, to anyone: no account there has an identity, which only the person's CLI adds. */
export interface AiAccountsListedV1 {
  readonly accounts: readonly Omit<AiAccountV1, 'identity'>[];
}

/** What would stop if an AI account were taken out: the active workflows that use it, for the person's confirmation. */
export interface AiAccountUsesResultV1 {
  readonly account: string;
  readonly workflows: readonly {
    readonly ruleId: string;
    readonly version: number;
    /** The one workspace its trigger accounts belong to; null when they span two, or one is gone. */
    readonly tenant: string | null;
    readonly uses: readonly Omit<AiAccountUse, 'account'>[];
  }[];
}
