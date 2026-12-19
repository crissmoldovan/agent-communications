import { neutralise } from '@agentcomms/core';

/*
 * Who an account is signed in as (design 2026-11-10-account-names §3): an email, a name, an organisation or a plan that a
 * provider or a program on this Mac said, for the person's own screens. Whoever runs that account chose the text, so it is
 * kept only when it is a short, safe string: one line, nothing invisible, nothing that can pass for an envelope, a control
 * token or a role. Anything else is dropped, never shortened into something it did not say.
 */

/** An email as SMTP limits it, in the plain characters a provider writes one in. */
const EMAIL =
  /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)+$/u;
export const IDENTITY_EMAIL_MAX = 254;

// Control characters, line and paragraph separators, and the bidirectional formatting characters.
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters it refuses.
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

/** One word, as a plan's name is given: `max`, `pro`, `team`. */
const WORD = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/u;

/** The email, exactly as given, or null when it is not one. */
export function identityEmail(value: unknown): string | null {
  return typeof value === 'string' && value.length <= IDENTITY_EMAIL_MAX && EMAIL.test(value) ? value : null;
}

/**
 * A name or an organisation, exactly as given, or null: not text, empty, longer than `max`, more than one line, holding
 * an invisible or direction-changing character, or changed by core's `neutralise`.
 */
export function identityText(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.length > max || NOT_ONE_LINE.test(value)) return null;
  const text = value.trim();
  if (text.length === 0 || text !== value || neutralise(text).text !== text) return null;
  return text;
}

/** One word, exactly as given, or null. */
export function identityWord(value: unknown): string | null {
  return typeof value === 'string' && WORD.test(value) ? value : null;
}
