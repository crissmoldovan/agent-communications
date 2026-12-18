import {
  type CliHandoffs,
  CommsError,
  handoffSentence,
  handoffSentenceToFill,
  neutralise,
  sanitizeHtmlToText,
} from '@agentcomms/core';
import { SLACK_ORIGIN } from '../api/methods.ts';
import type { InstallMode } from '../manifest.ts';
import { BOT_SCOPES, botScopesForMode, OPTIONAL_SCOPES, scopesForMode } from '../manifest.ts';
import { newPkcePair, newState, type PkcePair } from './pkce.ts';

/**
 * Building the authorisation request, and reading what comes back.
 *
 * Separate from the listener and the exchange on purpose: this part is pure, so the URL a person is sent to and
 * the validation of what returns can both be tested without a socket or a fake Slack.
 */

/**
 * `localhost`, not `127.0.0.1`.
 *
 * The Gmail side deliberately uses the literal address, because `localhost` resolves to whatever a name service
 * says and that is one more thing between the browser and this process. Slack makes the opposite choice for us:
 * its PKCE guide promises desktop handling for one spelling — "Redirects to `localhost` (e.g.
 * `http://localhost:8080/auth`) are treated as desktop redirects" — and says nothing about the literal address.
 *
 * So the two packages differ, and the reason is written down rather than left to look like an inconsistency.
 * Confirming that `127.0.0.1` is *not* accepted is on the list of things to check against a real workspace.
 */
export const REDIRECT_HOST = 'localhost';

export function redirectUrlFor(port: number): string {
  return `http://${REDIRECT_HOST}:${port}/slack/callback`;
}

export interface AuthorizeRequest {
  readonly url: string;
  readonly state: string;
  readonly pkce: PkcePair;
  readonly redirectUrl: string;
  readonly scopes: readonly string[];
}

/**
 * The URL the person opens.
 *
 * Only `user_scope` is set, never `scope`, in either mode. Two independent reasons, either sufficient: a user token is
 * the only one that reaches the person's DMs and unjoined public channels (research §1.3), and Slack states "desktop
 * redirects are not allowed to request bot scopes" — and this is a desktop redirect. So the send app's bot token, which
 * lets an agent's post appear as the app (design 2026-10-15 S1), comes another way: pasted once from the app's own page
 * (`workspace bot`), or from the sign-in with the app's client secret. Until a workspace has one, its agent's posts go
 * out as the person, labelled (S3).
 *
 * `team` is set whenever the workspace is known before Slack answers: a profile names it, and a renewal must come back
 * as the account's own. An app that is not distributed is authorised only in the workspace that created it, and with
 * no `team` Slack uses whichever workspace the browser was last signed in to — so a person also signed in to another
 * one meets `invalid_team_for_non_distributed_app` on Slack's own page, and nothing comes back to the listener. Slack
 * documents that `team` "ensures the user will auth against that workspace" when they are signed in to it. An own app's
 * first sign-in names none, because which workspace it belongs to is only learnt from the exchange.
 */
/**
 * How a sign-in proves itself to Slack: PKCE, as every app this package's manifest makes — or, for an app that has never
 * enabled PKCE, the app's client secret, sent only to `oauth.v2.access` (design 2026-10-15 S1, revised).
 */
export type SignInAuth = 'pkce' | 'client-secret';

export function buildAuthorizeUrl(options: {
  clientId: string;
  mode: InstallMode;
  port: number;
  team?: string | undefined;
  pkce?: PkcePair;
  state?: string;
  /**
   * `client-secret` for an app that never enabled PKCE, whose `localhost` redirect Slack then treats "like a server
   * redirect": it may ask for the send app's bot scopes, and carries no PKCE parameter. Slack's OAuth page also says
   * "The `redirect_uri` must use HTTPS" — whether `http://localhost` passes for such an app is a live check (§10).
   */
  auth?: SignInAuth | undefined;
}): AuthorizeRequest {
  const pkce = options.pkce ?? newPkcePair();
  const state = options.state ?? newState();
  const redirectUrl = redirectUrlFor(options.port);
  const scopes = scopesForMode(options.mode);

  const url = new URL('/oauth/v2/authorize', SLACK_ORIGIN);
  url.searchParams.set('client_id', options.clientId);
  const secret = options.auth === 'client-secret';
  // The bot scopes only where Slack allows them: a server redirect, which the client-secret sign-in's is.
  const botScopes = secret ? botScopesForMode(options.mode) : [];
  if (botScopes.length > 0) url.searchParams.set('scope', botScopes.join(','));
  url.searchParams.set('user_scope', scopes.join(','));
  url.searchParams.set('redirect_uri', redirectUrl);
  url.searchParams.set('state', state);
  if (!secret) {
    url.searchParams.set('code_challenge', pkce.challenge);
    url.searchParams.set('code_challenge_method', pkce.method);
  }
  if (options.team) url.searchParams.set('team', options.team);

  return { url: url.href, state, pkce, redirectUrl, scopes };
}

/**
 * What Slack put on the redirect, or why it is not usable.
 *
 * Slack reports a refusal by redirecting with `error` rather than by not redirecting, so "the person said no" and
 * "something went wrong" arrive the same way and both have to be read off the query.
 */
export type CallbackOutcome =
  | { readonly kind: 'code'; readonly code: string }
  | { readonly kind: 'denied'; readonly error: string; readonly description?: string | undefined }
  | { readonly kind: 'ignored'; readonly why: string };

/**
 * Reads one redirect.
 *
 * A request whose `state` does not match is **ignored**, not failed: a stray browser tab or another process
 * probing the port must not be able to cancel a sign-in the person is in the middle of. That distinction is why
 * this returns a third outcome rather than throwing.
 */
export function readCallback(
  url: URL,
  expectedState: string,
  matches: (a: string | null, b: string) => boolean,
): CallbackOutcome {
  const state = url.searchParams.get('state');
  if (!matches(state, expectedState)) return { kind: 'ignored', why: 'the state did not match' };

  const error = url.searchParams.get('error');
  if (error) {
    return {
      kind: 'denied',
      error,
      ...(url.searchParams.get('error_description')
        ? { description: url.searchParams.get('error_description') as string }
        : {}),
    };
  }

  const code = url.searchParams.get('code');
  if (!code) return { kind: 'ignored', why: 'there was neither a code nor an error' };
  return { kind: 'code', code };
}

/**
 * What the exchange must return before anything is written down.
 *
 * Slack's user-token response nests the token under `authed_user`, and an app that requests only user scopes
 * gets an empty bot half — so a response carrying a bot token is a sign the manifest asked for something it
 * should not have, and is refused rather than quietly ignored.
 */
export interface ExchangedToken {
  readonly accessToken: string;
  /**
   * Required, not optional.
   *
   * The manifest sets `token_rotation_enabled: true`, so a grant from this app has a refresh token and an
   * expiry. A response carrying neither is not a rotating grant, and storing it anyway would mean a credential
   * that stops working in twelve hours with nothing able to renew it — a silent death a fortnight later, whose
   * cause is a setting nobody looked at on the day it was made.
   */
  readonly refreshToken: string;
  readonly expiresInSeconds: number;
  readonly scopes: readonly string[];
  readonly userId: string;
  readonly workspaceId: string;
  readonly workspaceName?: string | undefined;
  readonly appId?: string | undefined;
  readonly tokenType?: string | undefined;
  /** The send app's bot token, with exactly the four posting scopes (S1). Never on a read sign-in. */
  readonly bot?: ExchangedBot | undefined;
}

/**
 * The send app's bot token, as the exchange returned it (design 2026-10-15 S1): the workspace's, not the person's — every
 * member who installed the same organisation app holds it too — so it is kept, used only to post through the gate, and
 * never revoked from here. Rotating, as the user token is, because the manifest turns rotation on for the whole app.
 */
export interface ExchangedBot {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresInSeconds: number;
  readonly scopes: readonly string[];
  /** The bot user the app posts as: who an app post is from, and whose membership a private channel is checked for. */
  readonly userId: string;
}

/**
 * Canonical escaped plain text for storage and comparison, bounded without splitting an entity.
 *
 * Sanitisation can expose literal markup from an entity (e.g. &lt;b&gt;). Escaping the result makes the
 * representation stable: a later save sanitises the same literal text instead of interpreting it as a tag.
 */
export function safeSlackFailureText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const visible = neutralise(sanitizeHtmlToText(neutralise(value).text).text).text;
  const redacted = visible
    .replace(
      /["']?\b(?:client_secret|access_token|refresh_token)["']?\s*[=:]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/gi,
      '[redacted]',
    )
    .replace(/\bBearer\s+\S+|\bxox[a-z]-[\w-]+/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  let canonical = '';
  for (const char of redacted) {
    const escaped = ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as Record<string, string>)[char] ?? char;
    if (canonical.length + escaped.length > 512) break;
    canonical += escaped;
  }
  // Bounding can end on whitespace that the next normalisation would otherwise remove.
  return canonical.trimEnd();
}

/** Decode the canonical representation for an untrusted envelope or escaped browser display. */
export function displaySlackFailureText(value: unknown): string {
  return neutralise(sanitizeHtmlToText(safeSlackFailureText(value)).text).text;
}

/** Slack's `oauth.v2.access` shape, as far as this needs it. */
interface OAuthResponse {
  ok?: boolean;
  error?: string;
  error_description?: string;
  app_id?: string;
  team?: { id?: string; name?: string };
  access_token?: string;
  token_type?: string;
  scope?: string;
  bot_user_id?: string;
  refresh_token?: string;
  expires_in?: number;
  authed_user?: {
    id?: string;
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
  };
}

/**
 * Turns Slack's reply into something worth storing, or refuses it.
 *
 * Every refusal here happens **before** anything reaches the config or the secret store. `--mode read` is only
 * trustworthy if the token physically cannot post, and the only moment to establish that is now: afterwards the
 * label is a claim about a token nobody re-examined. `handoffs` make the commands a refusal names, located from the
 * installation printing them, or say why there is none here.
 */
/** Slack's refusals of a redirect URL, which a client-secret sign-in over `http://localhost` may meet (§10). */
const REFUSED_REDIRECT = new Set(['bad_redirect_uri', 'invalid_redirect']);

export function readExchange(
  body: unknown,
  handoffs: CliHandoffs,
  mode: InstallMode = 'read',
  /**
   * For a client-secret sign-in: what to say when Slack refuses its `localhost` redirect — paste the bot token once
   * instead, after a PKCE sign-in.
   */
  options: {
    refusedRedirect?: string | undefined;
    /**
     * The words, after the program, of the command that prints the send manifest this sign-in's app needs, for a refusal
     * of its bot token to name (`sendManifestWords`): the workspace's own on a renewal, PKCE off for a client-secret
     * sign-in. Left out, `manifest --mode send`.
     */
    manifest?: readonly string[] | undefined;
    /** How the sign-in proved itself, so a refusal speaks of that: `pkce` when left out. */
    auth?: SignInAuth | undefined;
    /**
     * For a client-secret sign-in: the words, after the program, of the command that signs in again with the secret
     * typed afresh, for a refusal to name. Left out, the refusal says to start the sign-in again with the flag.
     */
    again?: readonly string[] | undefined;
  } = {},
): ExchangedToken {
  const response = body as OAuthResponse;
  if (response?.ok !== true) {
    const shown = safeSlackFailureText;
    const slackError = shown(response?.error);
    const slackDescription = shown(response?.error_description);
    if (options.refusedRedirect !== undefined && REFUSED_REDIRECT.has(slackError)) {
      throw new CommsError('AUTH_REQUIRED', `Slack refused the sign-in: ${displaySlackFailureText(slackError)}`, {
        hint: options.refusedRedirect,
        details: { slackError, ...(slackDescription ? { slackDescription } : {}) },
      });
    }
    /*
     * The hint names the app, not the command.
     *
     * "Start again" is the wrong advice for the likeliest cause: a refusal at this point is usually the app
     * rather than the attempt. Two things about it can be wrong in ways that produce a refusal and no useful
     * message — the redirect URL, which Slack matches exactly, and whether the app is allowed to sign in without
     * a client secret at all. Retrying fixes neither, and somebody retrying is somebody not looking at the app.
     *
     * A sign-in with the app's client secret is the exception: its app never allows PKCE, and the likeliest cause is
     * the secret itself — mistyped, or regenerated on the app's page since — so its hint says so, and how to type it.
     */
    throw new CommsError(
      'AUTH_REQUIRED',
      `Slack refused the sign-in: ${displaySlackFailureText(slackError) || 'no reason given'}`,
      {
        hint: refusedHint(handoffs, options.auth ?? 'pkce', options.again),
        details: {
          ...(slackError ? { slackError } : {}),
          ...(slackDescription ? { slackDescription } : {}),
        },
      },
    );
  }

  const user = response.authed_user;
  if (!user?.access_token || !user.id) {
    throw new CommsError('AUTH_REQUIRED', 'Slack returned no user token', {
      hint: 'The app must request user scopes, not bot scopes. Re-create it from the manifest this prints.',
    });
  }

  /*
   * A bot token in a read app's reply means the app asked for bot scopes.
   *
   * It is not merely surplus: a bot token for this workspace would sit in the same app, outside everything this
   * package guards, and the whole read-mode guarantee is that no token exists which can post. Refused rather
   * than dropped, because dropping it would leave that token in existence and unmentioned.
   *
   * A send app's reply should carry none either — the sign-in asks for no bot scope — but one that does is kept, held
   * to exactly its four posting scopes, and anything else is refused (design 2026-10-15 S1). Kept rather than refused
   * for the same reason a read reply's is refused rather than dropped: the token exists at Slack either way, and kept it
   * is accounted for — under the one reference narrowing and removal delete — and passes the check a pasted token or
   * the client-secret sign-in's must pass. Refusing it would fail a sign-in that is otherwise good, and leave it unnamed.
   */
  if (response.access_token && mode !== 'send') {
    throw new CommsError('AUTH_REQUIRED', 'Slack also issued a bot token, which this app must not request', {
      hint: 'Re-create the app from the manifest this prints; it requests user scopes only.',
    });
  }
  const bot = mode === 'send' && response.access_token ? readBot(response, handoffs, options.manifest) : undefined;

  const tokenType = user.token_type;
  if (tokenType && tokenType !== 'user') {
    throw new CommsError('AUTH_REQUIRED', `Slack issued a ${tokenType} token, not a user token`, {
      hint: 'Re-create the app from the manifest this prints.',
    });
  }

  if (!response.team?.id) {
    throw new CommsError('AUTH_REQUIRED', 'Slack did not say which workspace this token is for', {
      hint: handoffSentenceToFill(
        handoffs.own(['workspace', 'add']),
        ['<name>'],
        (command) => `Start again with ${command}.`,
        { instead: 'Start again with slack_workspace_add from a chat.' },
      ),
    });
  }

  /*
   * A grant with no refresh half is refused rather than stored.
   *
   * The manifest asks for token rotation, so this app's grants come with a refresh token and an expiry. One that
   * does not is a rotation setting that did not take effect — and the alternative to refusing is storing a
   * credential that stops working in twelve hours with nothing able to renew it. That failure arrives days
   * later, in a command that has nothing to do with signing in, and points at nothing.
   *
   * It is also the first thing a real workspace will settle: whether the manifest's `token_rotation_enabled`
   * does what it says, or whether rotation has to be switched on somewhere else.
   */
  if (!user.refresh_token || typeof user.expires_in !== 'number' || user.expires_in <= 0) {
    throw new CommsError('AUTH_REQUIRED', 'Slack issued a token that cannot be renewed', {
      hint: handoffSentence(
        handoffs.own(['manifest']),
        (command) =>
          `The app must have token rotation enabled — check it at https://api.slack.com/apps, or re-create it from ${command}, which asks for it.`,
        {
          instead:
            'The app must have token rotation enabled — check it at https://api.slack.com/apps, or re-create it from the manifest slack_manifest prints, which asks for it.',
        },
      ),
    });
  }

  return {
    accessToken: user.access_token,
    refreshToken: user.refresh_token,
    expiresInSeconds: user.expires_in,
    scopes: (user.scope ?? '').split(',').filter(Boolean).sort(),
    userId: user.id,
    workspaceId: response.team.id,
    ...(response.team.name ? { workspaceName: response.team.name } : {}),
    ...(typeof response.app_id === 'string' ? { appId: response.app_id } : {}),
    ...(tokenType ? { tokenType } : {}),
    ...(bot ? { bot } : {}),
  };
}

/**
 * What to check when Slack refuses the exchange, by the way the sign-in proved itself: a PKCE sign-in's app must allow
 * one without a client secret; a client-secret sign-in's secret must be the one its app has now, typed again (S1,
 * revised) — at a person's own terminal, the only place it is asked for.
 */
function refusedHint(handoffs: CliHandoffs, auth: SignInAuth, again?: readonly string[]): string {
  if (auth !== 'client-secret') {
    return (
      'Check the app at https://api.slack.com/apps: its redirect URL must match the one this used exactly, ' +
      'and it must be allowed to sign in without a client secret (PKCE).'
    );
  }
  const check =
    'Nothing was saved. Check the app at https://api.slack.com/apps: its client secret must be the one on its Basic ' +
    'Information page, and its redirect URL must match the one this used exactly.';
  const retype = 'start the sign-in again with --with-client-secret, and type the secret when asked';
  if (again === undefined) return `${check} Then ${retype}.`;
  return `${check} ${handoffSentence(
    handoffs.own([...again]),
    (command) => `Then run ${command} at your own terminal, and type the secret when asked.`,
    { instead: `Then, at your own terminal, ${retype}.` },
  )}`;
}

/**
 * "…update the app from the send manifest, then sign in again." — the manifest located, or slack_manifest from a chat.
 * `manifest` is the command's words (`sendManifestWords`): a bot token comes only to a sign-in with the app's client
 * secret, whose app has PKCE off and must keep it off, so a bare `manifest --mode send` — a new app's, PKCE on — is only
 * the fallback for a caller that names none.
 */
function updateFromManifest(
  handoffs: CliHandoffs,
  manifest: readonly string[] = ['manifest', '--mode', 'send'],
): string {
  return handoffSentence(
    handoffs.own([...manifest]),
    (command) =>
      `Update the app at https://api.slack.com/apps from the send manifest ${command} prints, so it has the bot user with exactly these scopes, then sign in again.`,
    {
      instead:
        'Update the app at https://api.slack.com/apps from the send manifest slack_manifest prints, so it has the bot user with exactly these scopes, then sign in again.',
    },
  );
}

/**
 * The send app's bot token, or a refusal (S1): a bot token, for a named bot user, rotating, and with exactly the four
 * posting scopes — more could read, fewer could not name its posts. Nothing of the token goes into a refusal.
 */
function readBot(response: OAuthResponse, handoffs: CliHandoffs, manifest?: readonly string[]): ExchangedBot {
  const refuse = (why: string): never => {
    throw new CommsError('AUTH_REQUIRED', `Slack issued a bot token this app cannot use: ${why}`, {
      hint: updateFromManifest(handoffs, manifest),
    });
  };
  if (response.token_type !== 'bot') refuse(`its type is ${safeSlackFailureText(response.token_type) || 'not given'}`);
  if (typeof response.bot_user_id !== 'string' || !/^[UW][A-Z0-9]{2,39}$/.test(response.bot_user_id))
    refuse('it names no bot user');
  if (!response.refresh_token || typeof response.expires_in !== 'number' || response.expires_in <= 0)
    refuse('it cannot be renewed');
  const scopes = (response.scope ?? '').split(',').filter(Boolean).sort();
  const wanted = [...BOT_SCOPES].sort();
  if (scopes.join(',') !== wanted.join(',')) {
    refuse(
      `it holds ${scopes.map((scope) => safeSlackFailureText(scope)).join(', ') || 'no scope'}, not exactly ${wanted.join(', ')}`,
    );
  }
  return {
    accessToken: response.access_token as string,
    refreshToken: response.refresh_token as string,
    expiresInSeconds: response.expires_in as number,
    scopes,
    userId: response.bot_user_id as string,
  };
}

/**
 * Refuses a send sign-in that asked Slack for the bot scopes and came back with no bot token (S1): the client-secret
 * sign-in of an app whose manifest has no bot user. The PKCE sign-in asks for none, so it never comes here. Checked
 * after the user scopes, so an app never moved to send is told that first.
 */
export function requireBotForSend(
  token: ExchangedToken,
  mode: InstallMode,
  handoffs: CliHandoffs,
  /** The command that prints this app's send manifest, PKCE off (`sendManifestWords`). */
  manifest?: readonly string[],
): void {
  if (mode !== 'send' || token.bot !== undefined) return;
  throw new CommsError('AUTH_REQUIRED', 'Slack issued no bot token, so this app cannot post as itself', {
    hint: updateFromManifest(handoffs, manifest),
  });
}

/**
 * Whether the scopes Slack granted are exactly the ones the mode asks for.
 *
 * Exact, in both directions. Missing scopes mean the install is broken; **extra** ones mean the label is a lie —
 * a token copied from an app that once had `chat:write` would otherwise be stored as `read` and reported as
 * unable to post, which is the one thing D1 promises.
 *
 * Except the optional ones (`OPTIONAL_SCOPES`), left out of both sides: a grant without `users:read.email` is a
 * workspace that signed in before the manifest asked for it, or through an app not yet updated, and it reads and posts
 * exactly as before. `doctor` reports it on its own line, and a sign-in says whether it came.
 */
export function scopeMismatch(mode: InstallMode, granted: readonly string[]): { missing: string[]; extra: string[] } {
  const optional = new Set(OPTIONAL_SCOPES);
  const wanted = new Set(scopesForMode(mode).filter((scope) => !optional.has(scope)));
  const has = new Set(granted.filter((scope) => !optional.has(scope)));
  return {
    missing: [...wanted].filter((scope) => !has.has(scope)).sort(),
    extra: [...has].filter((scope) => !wanted.has(scope)).sort(),
  };
}
