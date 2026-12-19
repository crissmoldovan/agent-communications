import type { DatabaseSync } from 'node:sqlite';
import {
  AI_ACCOUNTS,
  CommsError,
  type Config,
  parseOrganisation,
  readAiAccounts,
  tenantOfAccountId,
  tenantOfAccounts,
} from '@agentcomms/core';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { type AiAccountsListedV1, type AiAccountUsesResultV1, aiAccountsUsedBy } from '../domain/ai-accounts.ts';
import type { EventSecretProvider } from '../domain/providers.ts';

/*
 * The event service's reads of AI accounts (design 2026-11-06-workspaces WS9, WS11, WS12, §12). It reads the configuration
 * and its own tables, and writes neither here: only the CLI's operations change `aiAccounts`, and the service runs no
 * program (W §10.3), so a subscription's sign-in is for the person's own CLI to ask.
 */

type KeyPresence = readonly { readonly provider: EventSecretProvider; readonly hasKey: boolean }[];

/** Every AI account but a hidden one, with whether its slot holds a key, and where it may be used. */
export function aiAccountsRead(config: Config, keys: KeyPresence): AiAccountsListedV1 {
  const reach = readAiAccounts(config);
  const accounts: AiAccountsListedV1['accounts'] = AI_ACCOUNTS.filter(({ hidden }) => hidden !== true).map(
    ({ id, kind }) => ({
      id,
      kind,
      hasCredential: kind === 'key' ? keys.some(({ provider, hasKey }) => provider === id && hasKey) : null,
      in: reach.get(id)?.in ?? [],
    }),
  );
  return { accounts };
}

/** Every active workflow version, each read as a document. One that cannot be read is left out, as it cannot run. */
export function activeRuleDocuments(database: DatabaseSync): readonly CanonicalFullRuleDocument[] {
  const rows = database
    .prepare(
      `SELECT rule.document
         FROM active_versions AS active
         JOIN rule_versions AS rule
           ON active.kind = 'rule' AND active.object_id = rule.rule_id AND active.version = rule.version
        ORDER BY rule.rule_id, rule.version`,
    )
    .all() as unknown as readonly { readonly document: string }[];
  return rows.flatMap((row) => {
    try {
      return [canonicalFullRuleDocument(JSON.parse(row.document))];
    } catch {
      return [];
    }
  });
}

/**
 * The active workflows that use this account, in this workspace when one is named. A workflow whose trigger accounts span
 * two workspaces counts in each it has an account in, since a run's own account decides whether its judge is asked.
 */
export function aiAccountUses(
  database: DatabaseSync,
  config: Config,
  args: Readonly<Record<string, unknown>>,
): AiAccountUsesResultV1 {
  for (const key of Object.keys(args))
    if (key !== 'account' && key !== 'tenant') throw new CommsError('USAGE', `ai uses takes no ${key.slice(0, 40)}`);
  const { account, tenant } = args;
  if (typeof account !== 'string' || !AI_ACCOUNTS.some(({ id }) => id === account))
    throw new CommsError('USAGE', 'that is not an AI account');
  if (tenant !== undefined && (typeof tenant !== 'string' || parseOrganisation(tenant) === null))
    throw new CommsError('USAGE', 'a workspace is named by its word');
  const workflows: AiAccountUsesResultV1['workflows'][number][] = [];
  for (const rule of activeRuleDocuments(database)) {
    const uses = aiAccountsUsedBy(rule).filter((use) => use.account === account);
    if (uses.length === 0) continue;
    if (tenant !== undefined && !rule.source.accountIds.some((id) => tenantOfAccountId(config, id) === tenant))
      continue;
    workflows.push({
      ruleId: rule.ruleId,
      version: rule.version,
      tenant: tenantOfAccounts(config, rule.source.accountIds),
      uses: uses.map(({ via, step }) => ({ via, step })),
    });
  }
  return { account, workflows };
}
