import { TEAM_OUTCOME, TEAM_RESERVED_OUTCOMES } from './types.ts';

/**
 * A Which team? candidate's outcome word, from its Linear team key (design 2026-11-22-describe-linear §6.1): lowercase,
 * `_` as `-`, anything else left out; one that does not start with a letter gets `t-` before it; at most 32 characters.
 * One already `taken` in the step, or a reserved word, gets `-2`, `-3`, … until it is free. Describe and the app both
 * derive it this way; the document then holds the word itself, so a later rename of the team moves no arrow.
 */
export function teamOutcome(key: string, taken: ReadonlySet<string>): string {
  // ASCII letters lower-cased with no host locale (as flow-of's `folded`); `_` as `-`; anything else left out.
  let base = '';
  for (const character of key) {
    const code = character.charCodeAt(0);
    if (character.length === 1 && code >= 65 && code <= 90) base += String.fromCharCode(code + 32);
    else if (character.length === 1 && ((code >= 97 && code <= 122) || (code >= 48 && code <= 57))) base += character;
    else if (character === '_' || character === '-') base += '-';
  }
  if (base === '') base = 'team';
  if (!/^[a-z]/u.test(base)) base = `t-${base}`;
  base = base.slice(0, 32);
  const free = (word: string) => !taken.has(word) && !TEAM_RESERVED_OUTCOMES.includes(word) && TEAM_OUTCOME.test(word);
  if (free(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const word = `${base.slice(0, 32 - suffix.length)}${suffix}`;
    if (free(word)) return word;
  }
}
