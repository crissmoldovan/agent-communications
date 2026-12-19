/**
 * What an AI account is called, and what using it means (design 2026-11-06-workspaces WS27, board `AiAccounts`): used by the
 * AI accounts page, a workspace's page, Judges' dialogs and what stops. A person reads "AI account"; a provider's word is
 * what the CLI takes.
 */
import type { AiAccountId } from '../../ipc.ts';
import type { StoppingWorkflow } from '../../tenants.ts';
import { TAKE_OUT_COPY } from './TakeOutSheet.tsx';

export const AI_ACCOUNT_WORDS: Readonly<
  Record<AiAccountId, { name: string; short: string; sub: string; tile: string }>
> = {
  claude: { name: 'Claude on this Mac', short: 'Claude', sub: 'Your subscription', tile: 'C' },
  codex: { name: 'Codex on this Mac', short: 'Codex', sub: 'Your subscription', tile: 'X' },
  openrouter: { name: 'OpenRouter', short: 'OpenRouter', sub: 'One account for many models', tile: 'O' },
  openai: { name: 'OpenAI', short: 'OpenAI', sub: 'Bills your OpenAI account', tile: 'A' },
  vercel: { name: 'Vercel AI Gateway', short: 'Vercel AI Gateway', sub: 'Bills your Vercel account', tile: 'V' },
  typesafe: { name: 'TypeSafe', short: 'TypeSafe', sub: 'The makers of Jev', tile: 'T' },
  anthropic: { name: 'Anthropic', short: 'Anthropic', sub: 'Bills your Anthropic account', tile: 'C' },
  ollama: { name: 'Ollama on this Mac', short: 'Ollama', sub: 'Runs here', tile: 'O' },
};

/**
 * A signed-in program, where it is picked to run a job: the person's own account on this Mac first, who it is signed in
 * as after it (owner, 2026-11-18).
 */
export const LOCAL_ACCOUNT_NAME: Readonly<Record<'claude' | 'codex', string>> = {
  claude: 'Local Claude account',
  codex: 'Local Codex account',
};

/** What a workflow that stops uses this account for, in a line. */
export function usesLine(flow: StoppingWorkflow, name: string): string {
  const said = [
    ...new Set(
      flow.uses.map((use) => {
        const words = TAKE_OUT_COPY.via[use.via as keyof typeof TAKE_OUT_COPY.via];
        return words === undefined ? TAKE_OUT_COPY.usesIt(name) : words(name);
      }),
    ),
  ];
  return said.length === 0 ? TAKE_OUT_COPY.usesIt(name) : said.join(' ');
}
