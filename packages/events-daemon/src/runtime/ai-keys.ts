import type { DatabaseSync } from 'node:sqlite';
import { assertAiAccount, type Config, type ConfigStore, tenantOfAccountId, tenantOfAccounts } from '@agentcomms/core';
import { aiAccountOf } from '../domain/ai-accounts.ts';
import type { CanonicalJudgeDocument } from '../domain/judges.ts';
import type { EventSecretProvider } from '../domain/providers.ts';
import { type EventSecretStore, providerSecretOwner } from '../store/event-secrets.ts';
import type { EventRecordCipher } from '../store/records.ts';
import type { HostedJudgeCredential } from './judge-transport.ts';

/*
 * The AI accounts' two guards (design 2026-11-06-workspaces WS20.3, WS20.4, §5.2, §5.3).
 *
 * `assertJudgeAccount` is the one check before a judge is asked. It sits where a model is about to be asked, not where a
 * key is read and not behind the fence, because a local judge and a Laya judge have no key, and a test run has only a
 * no-op fence (`workflow/engine.ts`).
 *
 * `AiKeys` is the only reader of an AI key: `test/ai-keys-guard.test.ts` holds every `provider-key` and `judge-key` read
 * to this file, by the slot and not by a helper's name. Each read is asked with a workspace, and refuses before it reads.
 * The one exception, by name, is `copyForJudgeSetup`: judge setup is Mac-wide, and only copies a key from one sealed slot
 * to another, so nothing is asked and nothing leaves. Adoption's Linear step copies the old Linear slot the same way, as
 * `syncJudgeKeyFromProvider` copies one (workspaces design §13).
 */

/** Who the work is for: a run's own account, or the trigger accounts of the rule a judge test has as its authority. */
export type WorkAccounts = { readonly accountId: string | null } | { readonly accountIds: readonly string[] };

/**
 * The workspace of that work. An account this file no longer has names none, and so do accounts of two workspaces (WS18),
 * and none is refused wherever it is asked.
 */
function workspaceIn(config: Config, work: WorkAccounts): string | null {
  if ('accountIds' in work) return tenantOfAccounts(config, work.accountIds);
  return work.accountId === null ? null : tenantOfAccountId(config, work.accountId);
}

export async function workspaceOf(config: Pick<ConfigStore, 'load'>, work: WorkAccounts): Promise<string | null> {
  return workspaceIn(await config.load(), work);
}

/** Asked by each of the three places that ask a judge. Throwing means refused, and each says so in its own closed word. */
export type JudgeAccountCheck = (input: {
  readonly accountId: string | null;
  readonly judge: CanonicalJudgeDocument;
}) => Promise<void>;

/** Whether this judge's AI account is enabled in the workspace of the work it is asked for. */
export async function assertJudgeAccount(
  config: Pick<ConfigStore, 'load'>,
  input: WorkAccounts & { readonly judge: CanonicalJudgeDocument },
): Promise<void> {
  const snapshot = await config.load();
  assertAiAccount(snapshot, { tenant: workspaceIn(snapshot, input), account: aiAccountOf({ judge: input.judge }) });
}

/** The key a hosted judge is asked with, read at the request boundary and never kept: null when it has none. */
export type HostedJudgeKeyFor = (
  input: {
    readonly judgeId: string;
    readonly judgeVersion: number;
    readonly judge: CanonicalJudgeDocument;
  } & WorkAccounts,
) => Promise<HostedJudgeCredential | null>;

/** A judge document's AI account, or null when it is of no kind this release knows. */
function accountOfDocument(document: CanonicalJudgeDocument): string | null {
  try {
    return aiAccountOf({ judge: document });
  } catch {
    return null;
  }
}

/** A stored judge version's AI account, or null when it cannot be read: a reader that cannot read allows less. */
function accountOfStored(document: string): string | null {
  try {
    return accountOfDocument(JSON.parse(document) as CanonicalJudgeDocument);
  } catch {
    return null;
  }
}

export class AiKeys {
  readonly #secrets: Pick<EventSecretStore, 'readLiveGenerations'>;
  readonly #cipher: EventRecordCipher;
  readonly #config: Pick<ConfigStore, 'load'>;
  readonly #database: DatabaseSync;

  constructor(input: {
    readonly secrets: Pick<EventSecretStore, 'readLiveGenerations'>;
    readonly cipher: EventRecordCipher;
    readonly config: Pick<ConfigStore, 'load'>;
    readonly database: DatabaseSync;
  }) {
    this.#secrets = input.secrets;
    this.#cipher = input.cipher;
    this.#config = input.config;
    this.#database = input.database;
  }

  /** A provider's key, or null when it has none. Refused, before anything is read, where its account is not enabled. */
  async provider(input: {
    readonly tenant: string | null;
    readonly account: EventSecretProvider;
  }): Promise<string | null> {
    assertAiAccount(await this.#config.load(), { tenant: input.tenant, account: input.account });
    const generations = await this.#secrets.readLiveGenerations({
      owner: providerSecretOwner(input.account),
      purpose: 'provider-key',
      cipher: this.#cipher,
    });
    return generations.find((generation) => generation.lifecycle === 'current')?.material ?? null;
  }

  /**
   * A judge version's own copy of its key, or null when it has none. Refused, before anything is read, where its account
   * is not enabled. A version that is not stored or was revoked has no key, and neither has a document that names another
   * account than the stored version does: a key is only ever sent where the person's approval said.
   */
  async judge(input: {
    readonly tenant: string | null;
    readonly judge: {
      readonly judgeId: string;
      readonly version: number;
      readonly document: CanonicalJudgeDocument;
    };
  }): Promise<HostedJudgeCredential | null> {
    // A document of no kind this release knows is no account, and is refused as one.
    const account = accountOfDocument(input.judge.document) ?? '';
    assertAiAccount(await this.#config.load(), { tenant: input.tenant, account });
    const row = this.#database
      .prepare('SELECT digest, document FROM judge_versions WHERE judge_id = ? AND version = ? AND revoked_at IS NULL')
      .get(input.judge.judgeId, input.judge.version) as { digest: string; document: string } | undefined;
    if (row === undefined) return null;
    if (accountOfStored(row.document) !== account) return null;
    const generations = await this.#secrets.readLiveGenerations({
      owner: { kind: 'judge', id: input.judge.judgeId, version: input.judge.version, digest: row.digest },
      purpose: 'judge-key',
      cipher: this.#cipher,
    });
    const current = generations.find((generation) => generation.lifecycle === 'current');
    return current === undefined ? null : { generation: current.generation, material: current.material };
  }

  /**
   * The guard's one named exception: a provider's key, for judge setup to seal again under the judge version it is setting
   * up. Mac-wide, so it has no workspace, and asks nothing. It goes from one sealed slot to another, and reaches no model:
   * every judge that later uses the copy is held by `judge` above. Adoption's Linear step copies through here too, until
   * the old slot goes: it asks Linear which workspace the key sees, and every later read is held by `linearKey`.
   */
  async copyForJudgeSetup(input: {
    readonly provider: EventSecretProvider;
  }): Promise<{ generation: number; secretDigest: string; material: string } | null> {
    const generations = await this.#secrets.readLiveGenerations({
      owner: providerSecretOwner(input.provider),
      purpose: 'provider-key',
      cipher: this.#cipher,
    });
    const current = generations.find((generation) => generation.lifecycle === 'current');
    return current === undefined
      ? null
      : { generation: current.generation, secretDigest: current.secretDigest, material: current.material };
  }
}

/** The key reader for the three places that ask a judge: the work's workspace, then `AiKeys.judge`. */
export function judgeKeyReader(keys: Pick<AiKeys, 'judge'>, config: Pick<ConfigStore, 'load'>): HostedJudgeKeyFor {
  return async ({ judgeId, judgeVersion, judge, ...work }) =>
    keys.judge({
      tenant: await workspaceOf(config, work),
      judge: { judgeId, version: judgeVersion, document: judge },
    });
}
