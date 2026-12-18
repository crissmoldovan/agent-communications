/**
 * A simpler version, in words (0.37 round 3 §4.1, §4.2): what Describe it is asked for one, and what is said when the
 * event service's answer can't be read. Its changes are shown in Suggestions (`suggest/`), in that pane's words.
 */
export const SIMPLIFY_COPY = {
  agentAsk: 'Can this be simpler? Keep what it does exactly the same, with fewer steps.',
  unreadable: 'The answer could not be read.',
} as const;
