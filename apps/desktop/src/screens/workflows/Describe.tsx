/**
 * Describe it (workflows design §11.4, W21; 0.37 round 3 §1): in the designer, the person says what should happen in
 * their own words, and picks who drafts it — their own Claude subscription (`claude` on this Mac, signed in), the
 * default, or OpenRouter or Anthropic with the key kept for Analyse. What is sent is said before anything is sent.
 *
 * Since 0.37 it is a conversation (`conversation/`): the panel beside a split canvas, the agent's work shown as it
 * goes, one question at a time. What stays here is what every part of it says the same way: who drafts, what is sent,
 * where each step came from, and whose words a step may say it quotes (`quotesPerson`).
 *
 * Nothing is saved: the draft becomes a version only when the person saves it, and runs only once they approve it.
 * Everything the model wrote — the draft, its notes, its replies, its questions and their choices — is outside text.
 */
import type { DescribeProvider } from '../../ipc.ts';

export const DESCRIBE_COPY = {
  open: 'Describe it…',
  title: 'Describe it',
  lead: 'Say what should happen, in your words.',
  who: 'Who drafts it',
  /** Each provider in a word or two, on the choice; the line under it says the chosen one whole (`providers`). */
  providerNames: {
    'claude-cli': 'Your Claude',
    openrouter: 'OpenRouter',
    anthropic: 'Anthropic',
  } satisfies Record<DescribeProvider, string>,
  providers: {
    'claude-cli': 'Your Claude subscription: Claude Code on this Mac, signed in',
    openrouter: 'OpenRouter, with the key kept for Analyse',
    anthropic: 'Anthropic, with the key kept for Analyse',
  } satisfies Record<DescribeProvider, string>,
  sent: 'What is sent',
  sentLine:
    'Your words and your answers; a fixed brief and the workflow text’s words; the names a draft may use — your accounts, lanes, judges, targets, projects and namespaces, the step event words, and the Linear teams, labels and states your workflows name; and, when you change the draft, the draft, its folders, addresses and templates — in your answers too — replaced by placeholders that are put back in what comes back, the model’s questions and choices included. A draft that does not read as a workflow goes as you wrote it, for the model to fix.',
  neverLine:
    'Never a message of yours, unless you let it read the examples you pick, and then marked as someone else’s words. Never a project’s profile or folders, a count, an address, a template, a subscriber or a key.',
  drafted: (provider: string) =>
    `Drafted by ${provider}. It is in the canvas, the text and the JSON; nothing is saved until you save it.`,
  byProvider: {
    'claude-cli': 'your Claude subscription',
    openrouter: 'OpenRouter',
    anthropic: 'Anthropic',
  } satisfies Record<DescribeProvider, string>,
  steps: 'Where each step came from',
  fromWords: 'From your words:',
  added: 'Added by the model, not from your words.',
  mistakes: 'The draft does not read as a workflow yet',
  mistake: (line: number) => `Line ${line}:`,
  problems: 'To fix before it can run',
  raw: 'The model’s text',
  close: 'Close',
  unreadable: 'The draft could not be read.',
} as const;

const WORD_END = /[\p{L}\p{N}\p{M}]$/u;
const WORD_START = /^[\p{L}\p{N}\p{M}]/u;

/**
 * Whether a note's words are the person's own (security review of 0.36.0, L7), as the event service reads them: at
 * least 12 characters and three words, found at word boundaries in `sources` — the person's description, their
 * messages and the answers they typed. A choice the model offered is never among them, so a step quoting one is "Added
 * by the model".
 */
export function quotesPerson(words: string, sources: readonly string[]): boolean {
  const quote = words.trim();
  if ([...quote].length < 12 || quote.split(/\s+/u).length < 3) return false;
  return sources.some((source) => {
    for (let at = source.indexOf(quote); at !== -1; at = source.indexOf(quote, at + 1))
      if (!WORD_END.test(source.slice(0, at)) && !WORD_START.test(source.slice(at + quote.length))) return true;
    return false;
  });
}
