/*
 * What a likely secret looks like, in one place (native sessions design 2026-11-21 §5.3): `scripts/verify-skills.mjs`
 * refuses a file of this repository that holds one, and the event service holds a started session's summary that holds
 * one (`SUMMARY_HELD`) before any step passes it outside. Patterns, never a list of secrets: nothing here is one.
 */

/** Values that are obviously placeholders, so fixtures and docs can show the shape of a credential. */
const PLACEHOLDER = String.raw`(?:not-a-real-secret|example(?:[-_][a-z0-9]+)*|test(?:[-_][a-z0-9]+)*|fake(?:[-_][a-z0-9]+)*|your[-_](?:token|secret|key)[-_]here|changeme|<[^>'"]+>|\$\{[^}'"]+\})`;

/** The patterns `verify:skills` has always used. */
export const SECRET_PATTERNS: readonly RegExp[] = Object.freeze([
  // PEM private keys.
  /-----BEGIN(?: [A-Z]+)? PRIVATE KEY-----/,
  // `token = "…"`, `secret: '…'` and similar unquoted-key assignments.
  new RegExp(String.raw`(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"](?!${PLACEHOLDER}['"])[^'"\s]{8,}['"]`, 'i'),
  // JSON-shaped credentials: the quote between key and colon defeats the pattern above.
  new RegExp(
    String.raw`"(?:client_secret|refresh_token|access_token|id_token|api[_-]?key|secret|token|password)"\s*:\s*"(?!${PLACEHOLDER}")[^"\s]{8,}"`,
    'i',
  ),
  // Google: OAuth client secrets, access tokens, refresh tokens, API keys.
  /GOCSPX-[A-Za-z0-9_-]{20,}/,
  /ya29\.[A-Za-z0-9_-]{20,}/,
  /1\/\/0[A-Za-z0-9_-]{30,}/,
  /AIza[0-9A-Za-z_-]{35}/,
  // GitHub and OpenAI-style tokens.
  /gh[pousr]_[A-Za-z0-9_]{20,}/,
  /sk-[A-Za-z0-9]{20,}/,
  // Anthropic keys, whose dashes the pattern above stops at (security review of the native sessions, low).
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  // Slack bot, user and refresh tokens (a run of digits, then the rest), and app-level tokens.
  /xox[abposre]-\d{6,}-[A-Za-z0-9-]{10,}/,
  /xapp-\d-[A-Za-z0-9-]{20,}/,
  // AWS access key ids.
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  // Stripe live secret and restricted keys.
  /\b[rs]k_live_[A-Za-z0-9]{16,}/,
  // `API_KEY=…` as an environment file writes it: an upper-case name that says what it is, `=`, and a long value with
  // no quote, no `$` and no space, so no reference to a variable is taken for one.
  new RegExp(
    String.raw`(?:^|[^A-Za-z0-9_])[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|ACCESS_?KEY|PRIVATE_?KEY)[A-Z0-9_]*=(?!${PLACEHOLDER}(?:\s|$))[A-Za-z0-9_+/.=-]{16,}`,
    'm',
  ),
]);

/**
 * Every private-key block, whatever its kind: PEM's, OpenSSH's, PGP's (its header ends in "PRIVATE KEY BLOCK") and an
 * encrypted one's, which the first pattern above does not all reach.
 */
export const PRIVATE_KEY_BLOCK: RegExp = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/u;

/** Whether `text` holds a likely secret: any of the patterns, or a private-key block. */
export function holdsLikelySecret(text: string): boolean {
  return PRIVATE_KEY_BLOCK.test(text) || SECRET_PATTERNS.some((pattern) => pattern.test(text));
}
