/**
 * Who may draft for Describe it in a workspace (design 2026-11-06-workspaces WS13, WS27, WS28): only what is enabled there
 * and has what it needs, and first what the workspace chose. The CLI asks `assertAiAccount` again before any model runs:
 * these only say what to offer.
 */
import { DESCRIBE_PROVIDERS, type DescribeProvider } from '../../ipc.ts';
import { type AiAccountView, aiEnabledIn } from '../../tenants.ts';

const ACCOUNT_OF: Readonly<Record<DescribeProvider, string>> = {
  'claude-cli': 'claude',
  openrouter: 'openrouter',
  anthropic: 'anthropic',
};

/** The providers enabled in `word`; null when the accounts can't be read, and all are offered, for the CLI to hold. */
export function describeOffered(
  accounts: readonly AiAccountView[] | null,
  word: string,
): readonly DescribeProvider[] | null {
  if (accounts === null) return null;
  return DESCRIBE_PROVIDERS.filter((provider) => {
    const account = accounts.find((each) => each.id === ACCOUNT_OF[provider]);
    return aiEnabledIn(account, word) && account?.hasCredential !== false;
  });
}

/** What a workspace's Describe it job says, as the provider it names. */
export function describeJob(job: string | undefined): DescribeProvider | null {
  if (job === 'claude') return 'claude-cli';
  return job === 'openrouter' || job === 'anthropic' ? job : null;
}
