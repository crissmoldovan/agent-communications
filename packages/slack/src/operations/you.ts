import { stripInvisible } from '@agentcomms/core';
import { callSlack, type SlackCall } from '../api/call.ts';

/**
 * Who signed in to a workspace, by the name Slack shows them (design 2026-11-10-account-names §3, A6): the person's own
 * `users.info`, read at connect and again by `doctor`, so a workspace can be shown as "Northwind · as Mira Lane". The
 * scope it needs, `users:read`, is one every workspace already granted; an email would need `users:read.email`, which
 * none did, so no email is read.
 *
 * It is text anyone in the workspace can edit about themselves, so it is kept short and on one line, with nothing a
 * terminal acts on, and every view neutralises it again, as it does the workspace's name. A name Slack would not give —
 * a scope missing, a refusal, a network that is down — is no name: connecting never fails for it.
 */

/** The longest name kept, in characters. Slack's own display names are at most 80. */
const NAME_MAX = 80;

/** How long the read at connect may take. A sign-in waits for it, once. */
export const SIGNED_IN_NAME_TIMEOUT_MS = 10_000;

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const line = stripInvisible(value).text.replace(/\s+/gu, ' ').trim();
  if (line === '') return undefined;
  const chars = [...line];
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX - 1).join('')}…` : line;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The name a `users.info` user goes by: their display name, else their real name, else their username. */
export function slackNameOf(user: unknown): string | undefined {
  if (!isRecord(user)) return undefined;
  const profile = isRecord(user.profile) ? user.profile : {};
  return text(profile.display_name) ?? text(profile.real_name) ?? text(user.real_name) ?? text(user.name);
}

/**
 * The signed-in person's Slack name, read with their own token, or undefined when it cannot be: never a refusal. Asked
 * only of a token granted `users:read`, so a grant without it asks Slack nothing.
 */
export async function readSignedInName(
  call: SlackCall,
  userId: string,
  grantedScopes: readonly string[],
): Promise<string | undefined> {
  if (!grantedScopes.includes('users:read')) return undefined;
  try {
    const response = await callSlack(call, 'users.info', { user: userId });
    const user = response.user;
    // Only the person asked about: a reply naming anyone else names no one here.
    if (!isRecord(user) || user.id !== userId) return undefined;
    return slackNameOf(user);
  } catch {
    return undefined;
  }
}

/**
 * What reads the name for a sign-in or a `doctor` (`SlackContext.signedInName`): the token, whose person it is, what it
 * was granted, and when to stop waiting. Never throws: a name it cannot read is undefined.
 */
export type SignedInNameReader = (request: {
  readonly token: string;
  readonly userId: string;
  readonly scopes: readonly string[];
  readonly signal: AbortSignal;
}) => Promise<string | undefined>;

/** The name a workspace's record keeps for who signed in, when it holds one that can be read. */
export function signedInNameOf(account: object): string | undefined {
  return text((account as { you?: unknown }).you);
}
