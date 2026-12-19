import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type net from 'node:net';
import type tls from 'node:tls';
import {
  CommsError,
  type Config,
  isLinearAppSecret,
  type LinearApp,
  linearAppOf,
  tenantOfEntry,
} from '@agentcomms/core';
import { identityEmail } from '../domain/account-identity.ts';
import type { LinearConnectionOrganization, LinearConnectionTeam } from '../domain/linear-connections.ts';
import { isLinearConnectionId, isLinearId } from '../domain/linear-target.ts';
import {
  LINEAR_OAUTH_TOKEN_ENDPOINT,
  openPinnedConnection,
  type PinnedTcpOptions,
  type PinnedTlsOptions,
  preparePinnedConnection,
  requestBytesForPinnedConnection,
  streamPinnedResponseTo,
} from '../network/pinned-connection.ts';
import type { AddressResolver } from '../network/resolver.ts';
import { type LinearClient, parseHttpResponse } from './linear-client.ts';
import { failed, nodes, readLinearWorkspace, shown } from './linear-integration.ts';

/*
 * Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D2): OAuth 2.0 with PKCE (S256)
 * and a localhost callback, run by the event service, which holds Linear's secrets — and, when the organisation profile
 * carries it, the app's client secret, which Linear asks for at the exchange and every refresh of an app approved with
 * `actor=app`, PKCE or not (measured 2026-11-26). The person's `linear connect` reads it from their secret store and hands
 * it over as the flow starts; it is kept in the flow's memory, and then sealed with the connection's tokens.
 *
 * - **Start** makes a verifier and a 128-bit `state`, listens on `127.0.0.1:<redirectPort>/linear/callback` for at most
 *   ten minutes, and gives the address of Linear's approval page for the person's browser.
 * - **The callback.** A wrong or missing `state` gets a 400, and the flow keeps waiting: only the browser this flow sent
 *   knows it. `error=…` is a decline. A code is exchanged at once, through the pinned connection's `linear-oauth` purpose,
 *   which admits exactly `https://api.linear.app/oauth/token`, and the new token reads the Linear workspace, its teams and
 *   its active people. The listener closes there, freeing the port.
 * - **Wait** gives what was read (`LinearAppCheckV1`). The tokens stay in this process's memory, under the flow, until a
 *   connection is added or approved with it, the flow is cancelled, or it expires; nothing is stored before then.
 *
 * A token or the app's secret is never put in argv, a log, a URL of ours, the audit, an error or a result.
 */

/** Where the person's browser approves the app (linear.app/developers/oauth-2-0-authentication, read 2026-11-26). */
export const LINEAR_AUTHORIZE_ENDPOINT = 'https://linear.app/oauth/authorize';
export const LINEAR_CALLBACK_PATH = '/linear/callback';
/** How long a flow listens for its callback, and how long what it read is kept for a connection to be made with. */
export const LINEAR_CONNECT_FLOW_MS: number = 10 * 60_000;
/** How long the token endpoint has to answer. */
const TOKEN_DEADLINE_MS = 20_000;
const MAX_TOKEN_ANSWER_BYTES = 65_536;
/** The most people a flow reads, a page of 250 at a time: who "you" may be chosen from. */
const PEOPLE_PAGES = 4;
/** A Linear app's client id, as the profile holds it (core's `linear-app` extension). */
const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/u;
/** A token as Linear gives one: printable ASCII with no space, as a header value can carry it. */
const TOKEN = /^[\x21-\x7e]{1,4096}$/u;
/** What a callback's code may be before it is sent anywhere. */
const CODE = /^[\x21-\x7e]{1,2048}$/u;
/** An OAuth error word, as RFC 6749 spells them. */
const OAUTH_ERROR = /^[a-z_]{1,40}$/u;
/**
 * A flow's id: `lfl_` and 16 characters drawn from what RFC 4648's base32 and Crockford's share — `2`–`7` and the capital
 * letters but I, L, O and U — so it reads as either.
 */
const FLOW_ALPHABET = '234567ABCDEFGHJKMNPQRSTVWXYZ';
export const LINEAR_FLOW_ID: RegExp = /^lfl_[2-7A-HJKMNP-TV-Z]{16}$/u;

export const LINEAR_PEOPLE_QUERY =
  'query AgentCommsLinearAppPeople($after: String) { users(first: 250, after: $after) { nodes { id name email active app } pageInfo { hasNextPage endCursor } } }';

// ── The workspace's side ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The Linear app a workspace's organisation profile names (core's `linear-app` extension, read through `linearAppOf`),
 * or null: a workspace's word is its organisation's.
 */
export function workspaceLinearApp(config: Config, tenant: string): LinearApp | null {
  const record = (config as { organisations?: Record<string, unknown> }).organisations?.[tenant];
  if (typeof record !== 'object' || record === null) return null;
  return linearAppOf(record as Parameters<typeof linearAppOf>[0]);
}

/** The emails of a workspace's own accounts, its mailboxes': what "You in Linear" is suggested by. */
export function workspaceIdentityEmails(config: Config, tenant: string): ReadonlySet<string> {
  const emails = new Set<string>();
  for (const [name, inbox] of Object.entries(config.inboxes ?? {})) {
    if (tenantOfEntry(name, inbox) !== tenant) continue;
    const email = identityEmail(inbox.email);
    if (email !== null) emails.add(email);
  }
  return emails;
}

/** The refusal of a workspace whose profile names no Linear app, or another one than the request says. */
export function linearNoApp(tenant: string, other = false): CommsError {
  return new CommsError(
    'CONFIG',
    other
      ? `${tenant}'s organisation profile names another Linear app`
      : `${tenant}'s organisation profile names no Linear app`,
    {
      details: { reason: 'LINEAR_NO_APP' },
      hint: other ? 'Start again: the profile changed.' : 'Connect it with a key instead.',
    },
  );
}

// ── PKCE (RFC 7636), as Slack's `pkce.ts` does it, kept in this package ─────────────────────────────────────────────

function base64Url(input: Buffer): string {
  return input.toString('base64').replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

export interface LinearPkce {
  /** Kept in this process only, and sent only to the token endpoint. */
  readonly verifier: string;
  readonly challenge: string;
  readonly method: 'S256';
}

/** 32 random bytes as base64url: 43 characters, inside RFC 7636's 43–128. */
export function newLinearPkce(): LinearPkce {
  const verifier = base64Url(randomBytes(32));
  return { verifier, challenge: base64Url(createHash('sha256').update(verifier).digest()), method: 'S256' };
}

/** 128 random bits: what proves a redirect came back from the browser this flow sent. */
export function newLinearState(): string {
  return base64Url(randomBytes(16));
}

/** Whether a returned `state` is this flow's, without saying where they differ. */
export function sameLinearState(given: string | null, expected: string): boolean {
  if (given === null) return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function newLinearFlowId(): string {
  let id = 'lfl_';
  for (let index = 0; index < 16; index += 1) id += FLOW_ALPHABET[randomInt(FLOW_ALPHABET.length)];
  return id;
}

/** The address the browser comes back to: `localhost`, as the app's callback URL in Linear names it. */
export function linearRedirectUri(port: number): string {
  return `http://localhost:${port}${LINEAR_CALLBACK_PATH}`;
}

/** Linear's approval page for this flow (D2): the app acts as itself (`actor=app`), and consent is asked every time. */
export function linearAuthorizeUrl(input: {
  readonly clientId: string;
  readonly redirectPort: number;
  readonly state: string;
  readonly challenge: string;
}): string {
  const url = new URL(LINEAR_AUTHORIZE_ENDPOINT);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', linearRedirectUri(input.redirectPort));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'read,write');
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('actor', 'app');
  url.searchParams.set('prompt', 'consent');
  return url.href;
}

// ── The token endpoint ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * An app connection's tokens, as its slot keeps them: JSON `{ access, refresh, expiresAt, clientSecret? }`, sealed. The
 * app's client secret is kept beside them when the approval had one, for each renewal to send.
 */
export interface LinearTokenBundle {
  readonly access: string;
  readonly refresh: string;
  /** When the access token stops working, in ms. */
  readonly expiresAt: number;
  /** The Linear app's client secret, from the organisation profile: absent for an app Linear asked none of. */
  readonly clientSecret?: string | undefined;
}

// Whether a value is a Linear app's client secret: core's `linear-app` rule, the one rule, for the owner's start too.
export { isLinearAppSecret };

export function encodeLinearBundle(bundle: LinearTokenBundle): string {
  return JSON.stringify({
    access: bundle.access,
    refresh: bundle.refresh,
    expiresAt: bundle.expiresAt,
    ...(bundle.clientSecret === undefined ? {} : { clientSecret: bundle.clientSecret }),
  });
}

/**
 * A bundle from its slot, or null when it is not one: an app connection with none reads as holding no key. Either shape:
 * one kept before the app's secret was, and one with it.
 */
export function decodeLinearBundle(material: string): LinearTokenBundle | null {
  let value: unknown;
  try {
    value = JSON.parse(material);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const { access, refresh, expiresAt } = record;
  if (typeof access !== 'string' || !TOKEN.test(access)) return null;
  if (typeof refresh !== 'string' || !TOKEN.test(refresh)) return null;
  if (!Number.isSafeInteger(expiresAt) || (expiresAt as number) < 0) return null;
  const bundle = { access, refresh, expiresAt: expiresAt as number };
  if (!Object.hasOwn(record, 'clientSecret')) return bundle;
  return isLinearAppSecret(record.clientSecret) ? { ...bundle, clientSecret: record.clientSecret } : null;
}

/** The header value an app connection's requests carry. */
export function linearBearer(bundle: LinearTokenBundle): string {
  return `Bearer ${bundle.access}`;
}

/**
 * One POST to Linear's token endpoint: the form's bytes go, and the answer's status and body come back, or null when
 * there was no usable answer. Tests give one of their own; production's is `pinnedLinearTokenTransport`.
 */
export type LinearTokenTransport = (input: {
  readonly body: string;
  readonly deadline: number;
}) => Promise<{ readonly status: number; readonly body: Buffer } | null>;

export interface LinearTokenTransportOptions {
  readonly resolver?: AddressResolver | undefined;
  readonly tcpConnect?: ((options: PinnedTcpOptions) => Promise<net.Socket>) | undefined;
  readonly tlsConnect?: ((options: PinnedTlsOptions) => Promise<tls.TLSSocket>) | undefined;
}

/**
 * The token endpoint through the pinned connection: global-only resolution of exactly
 * `https://api.linear.app/oauth/token` under the `linear-oauth` purpose, TLS verified as api.linear.app, and one raw
 * request. No redirect, proxy, agent or fetch path.
 */
export function pinnedLinearTokenTransport(options: LinearTokenTransportOptions = {}): LinearTokenTransport {
  return async ({ body, deadline }) => {
    let socket: net.Socket | tls.TLSSocket | undefined;
    let timer: NodeJS.Timeout | undefined;
    const work = (async () => {
      const connection = await preparePinnedConnection({
        url: LINEAR_OAUTH_TOKEN_ENDPOINT,
        addressMode: 'global-only',
        hostedPurpose: 'linear-oauth',
        ...(options.resolver === undefined ? {} : { resolver: options.resolver }),
      });
      const request = requestBytesForPinnedConnection(connection, 'POST', Buffer.from(body, 'utf8'), {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'agent-communications-events',
      });
      socket = await openPinnedConnection(connection, {
        ...(options.tcpConnect === undefined ? {} : { tcpConnect: options.tcpConnect }),
        ...(options.tlsConnect === undefined ? {} : { tlsConnect: options.tlsConnect }),
      });
      const chunks: Buffer[] = [];
      await streamPinnedResponseTo(socket, request, {
        maxBytes: MAX_TOKEN_ANSWER_BYTES,
        onChunk: (chunk) => {
          chunks.push(chunk);
        },
        totalTimeoutMs: Math.max(1, deadline - Date.now()),
      });
      return parseHttpResponse(Buffer.concat(chunks));
    })();
    try {
      return await Promise.race([
        work,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      work.catch(() => undefined);
      socket?.destroy();
    }
  };
}

/**
 * What one token request came to. Only `tokens` holds anything Linear gave, and never leaves this process but into a
 * flow's memory or a connection's sealed slot.
 */
export type LinearTokenOutcome =
  | { readonly kind: 'tokens'; readonly bundle: LinearTokenBundle }
  /** Linear refused it: a 400 or 401, with its OAuth error word (`invalid_grant`), or `HTTP_<status>`. */
  | { readonly kind: 'refused'; readonly status: number; readonly code: string }
  /** Try again later: no usable answer, a rate limit or Linear's own failure. */
  | { readonly kind: 'retry'; readonly status: number | null };

async function tokenRequest(
  transport: LinearTokenTransport,
  form: Readonly<Record<string, string>>,
  now: () => number,
): Promise<LinearTokenOutcome> {
  const answer = await transport({
    body: new URLSearchParams(form).toString(),
    deadline: Date.now() + TOKEN_DEADLINE_MS,
  }).catch(() => null);
  if (answer === null) return { kind: 'retry', status: null };
  let parsed: Record<string, unknown> = {};
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(answer.body)) as unknown;
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch {
    // Not JSON: read by its status alone.
  }
  if (answer.status === 429 || answer.status >= 500) return { kind: 'retry', status: answer.status };
  if (answer.status < 200 || answer.status > 299) {
    const word = typeof parsed.error === 'string' && OAUTH_ERROR.test(parsed.error) ? parsed.error : null;
    return { kind: 'refused', status: answer.status, code: word ?? `HTTP_${answer.status}` };
  }
  const { access_token: access, refresh_token: refresh, expires_in: expiresIn } = parsed;
  if (
    typeof access !== 'string' ||
    !TOKEN.test(access) ||
    typeof refresh !== 'string' ||
    !TOKEN.test(refresh) ||
    typeof expiresIn !== 'number' ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0
  )
    return { kind: 'retry', status: answer.status };
  return { kind: 'tokens', bundle: { access, refresh, expiresAt: now() + Math.floor(expiresIn * 1000) } };
}

/** The app's client secret in a token request's form, when there is one: none, as before, when there is not. */
const secretField = (clientSecret: string | undefined): Readonly<Record<string, string>> =>
  clientSecret === undefined ? {} : { client_secret: clientSecret };

/**
 * An approval's code for tokens (D2 step 3): the verifier proves the code is this flow's, and the app's client secret,
 * when the profile carries it, is what Linear asks of an app approved with `actor=app`. Both go, when there are both.
 */
export function exchangeLinearCode(
  transport: LinearTokenTransport,
  input: {
    readonly code: string;
    readonly redirectUri: string;
    readonly clientId: string;
    readonly verifier: string;
    readonly clientSecret?: string | undefined;
  },
  now: () => number = Date.now,
): Promise<LinearTokenOutcome> {
  return tokenRequest(
    transport,
    {
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.clientId,
      code_verifier: input.verifier,
      ...secretField(input.clientSecret),
    },
    now,
  );
}

/** New tokens for an app connection (D5): each renewal gives a new pair, and sends the app's secret when it has one. */
export function refreshLinearTokens(
  transport: LinearTokenTransport,
  input: { readonly refresh: string; readonly clientId: string; readonly clientSecret?: string | undefined },
  now: () => number = Date.now,
): Promise<LinearTokenOutcome> {
  return tokenRequest(
    transport,
    {
      grant_type: 'refresh_token',
      refresh_token: input.refresh,
      client_id: input.clientId,
      ...secretField(input.clientSecret),
    },
    now,
  );
}

// ── The flow ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A person of the Linear workspace, active and no app, for "You in Linear". Linear-controlled text, made safe. */
export interface LinearAppPerson {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

/** `linear connect --start`'s answer (plan's shared interfaces). */
export interface LinearConnectStartV1 {
  readonly flowId: string;
  readonly url: string;
  readonly expiresAt: number;
}

/** `linear connect --wait`'s answer (plan's shared interfaces): what the approval sees. Nothing is stored yet. */
export interface LinearAppCheckV1 {
  readonly flowId: string;
  readonly organization: LinearConnectionOrganization;
  readonly teams: readonly LinearConnectionTeam[];
  /** The workspace word where this Linear workspace is already connected, or null. */
  readonly connectedIn: string | null;
  readonly people: readonly LinearAppPerson[];
  readonly suggestedMeId: string | null;
}

/** What a finished flow hands the connection it makes or approves again, once. */
export interface LinearApprovedFlow {
  readonly flowId: string;
  readonly tenant: string;
  readonly clientId: string;
  readonly again: string | null;
  readonly bundle: LinearTokenBundle;
  readonly check: LinearAppCheckV1;
}

function flowError(
  code: 'AUTH_REQUIRED' | 'CONFLICT' | 'NOT_FOUND' | 'PROVIDER_UNAVAILABLE' | 'TRANSIENT' | 'USAGE',
  message: string,
  reason: string,
  hint?: string,
): CommsError {
  return new CommsError(code, message, { details: { reason }, ...(hint === undefined ? {} : { hint }) });
}

export const linearApprovalDeclined = (): CommsError =>
  flowError('AUTH_REQUIRED', 'The Linear app was not approved', 'LINEAR_APPROVAL_DECLINED');
/**
 * Linear answered with anything but a code or the person's own decline (\`access_denied\`), or refused the code itself at
 * the token endpoint: said with Linear's one OAuth word (\`invalid_grant\`), never its free text, which may echo the code.
 */
export const linearApprovalRefused = (word: string): CommsError =>
  new CommsError('AUTH_REQUIRED', `Linear refused the approval (${word})`, {
    details: { reason: 'LINEAR_APPROVAL_REFUSED', linearError: word },
    hint: 'Start again.',
  });
export const linearApprovalTimeout = (): CommsError =>
  flowError('AUTH_REQUIRED', 'Linear did not answer in time', 'LINEAR_APPROVAL_TIMEOUT', 'Start again.');
export const linearApprovalCancelled = (): CommsError =>
  flowError('AUTH_REQUIRED', 'The Linear approval was cancelled', 'LINEAR_APPROVAL_CANCELLED');
const portInUse = (port: number): CommsError =>
  flowError(
    'CONFLICT',
    `Port ${port} is in use, so Linear's answer has nowhere to come back to`,
    'LINEAR_PORT_IN_USE',
    'Finish or cancel the other approval, or close what uses that port, then start again.',
  );

type FlowOutcome =
  | { readonly kind: 'checked'; readonly bundle: LinearTokenBundle; readonly check: LinearAppCheckV1 }
  | { readonly kind: 'failed'; readonly error: CommsError };

interface Flow {
  readonly id: string;
  readonly tenant: string;
  readonly clientId: string;
  readonly redirectPort: number;
  readonly again: string | null;
  readonly verifier: string;
  /** The app's client secret, from the organisation profile: in this flow's memory only, until its tokens are kept. */
  readonly clientSecret: string | null;
  readonly state: string;
  readonly outcome: Promise<FlowOutcome>;
  settle(outcome: FlowOutcome): void;
  settled: FlowOutcome | null;
  /** Linear's answer came: a second arrival of it (a browser's retry) is told so and changes nothing. */
  answered: boolean;
  /** Closes the listener, once. */
  close(): Promise<void>;
  timer: NodeJS.Timeout | undefined;
}

export interface LinearConnectFlowsOptions {
  readonly transport: LinearTokenTransport;
  readonly client: Pick<LinearClient, 'request'>;
  /** The workspace word where this Linear workspace is connected already, or null. */
  readonly connectedIn: (organizationId: string) => string | null;
  /** The emails of the workspace's own accounts, for "You in Linear"'s suggestion. */
  readonly identityEmails: (tenant: string) => Promise<ReadonlySet<string>>;
  readonly now?: (() => number) | undefined;
  readonly flowMs?: number | undefined;
  readonly newFlowId?: (() => string) | undefined;
  /** Where the listener listens: 127.0.0.1 (D2). */
  readonly host?: string | undefined;
}

const PAGE_STYLE =
  '<style>:root{color-scheme:light dark}body{font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;padding:2rem}main{max-width:28rem}p{color:GrayText}</style>';

function page(title: string, line: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Agent Comms</title>${PAGE_STYLE}<main><h1>${title}</h1><p>${line}</p></main>`;
}

/**
 * The flows the event service runs, in memory only. One listener a port: a second start on a port in use, by another
 * flow or anything else, fails with `LINEAR_PORT_IN_USE`.
 */
export class LinearConnectFlows {
  readonly #options: LinearConnectFlowsOptions;
  readonly #now: () => number;
  readonly #flows = new Map<string, Flow>();
  /** Why each flow that ended is gone, for a wait that comes after: by its id, until its own time would have run out. */
  readonly #ended = new Map<string, { readonly error: CommsError; readonly until: number }>();

  constructor(options: LinearConnectFlowsOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  get #flowMs(): number {
    return this.#options.flowMs ?? LINEAR_CONNECT_FLOW_MS;
  }

  /** Starts a flow: the listener first, so a port in use refuses before anything else is made. */
  async start(input: {
    readonly tenant: string;
    readonly clientId: string;
    readonly redirectPort: number;
    readonly again?: string | undefined;
    /** The app's client secret, when the workspace's organisation profile carries it. Never said back. */
    readonly clientSecret?: string | undefined;
  }): Promise<LinearConnectStartV1> {
    if (!CLIENT_ID.test(input.clientId))
      throw flowError('USAGE', 'that is not a Linear app’s client id', 'LINEAR_NO_APP');
    if (!Number.isInteger(input.redirectPort) || input.redirectPort < 1024 || input.redirectPort > 65535)
      throw flowError('USAGE', 'a Linear app’s port is from 1024 to 65535', 'LINEAR_NO_APP');
    if (input.clientSecret !== undefined && !isLinearAppSecret(input.clientSecret))
      throw flowError('USAGE', 'that is not a Linear app’s client secret', 'LINEAR_NO_APP');
    if (input.again !== undefined && !isLinearConnectionId(input.again))
      throw new CommsError('USAGE', 'a Linear connection is named by its lnc_ id');
    this.#sweep();
    for (const flow of this.#flows.values())
      if (flow.redirectPort === input.redirectPort && flow.settled === null) throw portInUse(input.redirectPort);
    const id = (this.#options.newFlowId ?? newLinearFlowId)();
    const { verifier, challenge } = newLinearPkce();
    const state = newLinearState();
    let settle: (outcome: FlowOutcome) => void = () => undefined;
    const outcome = new Promise<FlowOutcome>((resolve) => {
      settle = resolve;
    });
    const expiresAt = this.#now() + this.#flowMs;
    const server = createServer((request, response) => {
      void this.#callback(flow, request, response);
    });
    let closing: Promise<void> | null = null;
    const flow: Flow = {
      id,
      tenant: input.tenant,
      clientId: input.clientId,
      redirectPort: input.redirectPort,
      again: input.again ?? null,
      verifier,
      clientSecret: input.clientSecret ?? null,
      state,
      outcome,
      settled: null,
      answered: false,
      settle: (value) => {
        if (flow.settled !== null) return;
        flow.settled = value;
        clearTimeout(flow.timer);
        settle(value);
        void flow.close();
      },
      close: () => {
        closing ??= new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
        return closing;
      },
      timer: undefined,
    };
    await new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        reject(error.code === 'EADDRINUSE' || error.code === 'EACCES' ? portInUse(input.redirectPort) : error);
      };
      server.once('error', onError);
      server.listen(input.redirectPort, this.#options.host ?? '127.0.0.1', () => {
        server.off('error', onError);
        resolve();
      });
    });
    this.#flows.set(id, flow);
    flow.timer = setTimeout(() => this.#expire(flow), Math.max(0, expiresAt - this.#now()));
    flow.timer.unref?.();
    return {
      flowId: id,
      url: linearAuthorizeUrl({ clientId: input.clientId, redirectPort: input.redirectPort, state, challenge }),
      expiresAt,
    };
  }

  /** What the approval sees, once Linear's answer came back and was read. A wait that is given up leaves the flow. */
  async wait(flowId: string, signal?: AbortSignal): Promise<LinearAppCheckV1> {
    const flow = this.#live(flowId);
    const aborted = new Promise<never>((_, reject) => {
      if (signal === undefined) return;
      const stop = () => reject(new CommsError('TRANSIENT', 'the wait for Linear’s answer was given up'));
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    });
    aborted.catch(() => undefined);
    const outcome = await Promise.race([flow.outcome, aborted]);
    if (outcome.kind === 'failed') throw outcome.error;
    return outcome.check;
  }

  /** Ends a flow: its listener closes, its port frees and its tokens go. Cancelling one that has ended is no error. */
  async cancel(flowId: string): Promise<{ readonly flowId: string; readonly cancelled: true }> {
    if (!LINEAR_FLOW_ID.test(flowId)) throw new CommsError('USAGE', 'a Linear approval is named by its lfl_ id');
    const flow = this.#flows.get(flowId);
    if (flow !== undefined) {
      this.#end(flow, linearApprovalCancelled());
      await flow.close();
    }
    return { flowId, cancelled: true };
  }

  /**
   * The approved flow a connection is made or approved again with, in this workspace. It stays until `drop`, so a
   * refusal — a name taken, another Linear workspace — can be tried again with the same approval.
   */
  approved(flowId: string, tenant: string): LinearApprovedFlow {
    const flow = this.#live(flowId);
    if (flow.tenant !== tenant)
      throw new CommsError('USAGE', 'that Linear approval was started for another workspace', {
        details: { reason: 'LINEAR_APPROVAL_OTHER_TENANT' },
      });
    const settled = flow.settled;
    if (settled === null)
      throw new CommsError('USAGE', 'Linear has not answered that approval yet: wait for it first', {
        details: { reason: 'LINEAR_APPROVAL_PENDING' },
      });
    if (settled.kind === 'failed') throw settled.error;
    return {
      flowId,
      tenant: flow.tenant,
      clientId: flow.clientId,
      again: flow.again,
      bundle: settled.bundle,
      check: settled.check,
    };
  }

  /** The flow's tokens are in a connection now, or are not wanted: it goes. */
  drop(flowId: string): void {
    const flow = this.#flows.get(flowId);
    if (flow === undefined) return;
    this.#end(flow, new CommsError('NOT_FOUND', 'that Linear approval was used already'));
  }

  /** Every flow ends, its listener closed: the event service stops. */
  async close(): Promise<void> {
    const flows = [...this.#flows.values()];
    for (const flow of flows) this.#end(flow, linearApprovalCancelled());
    await Promise.all(flows.map((flow) => flow.close()));
  }

  /** How many flows are live: a test's view. */
  get size(): number {
    return this.#flows.size;
  }

  #live(flowId: string): Flow {
    if (!LINEAR_FLOW_ID.test(flowId)) throw new CommsError('USAGE', 'a Linear approval is named by its lfl_ id');
    this.#sweep();
    const flow = this.#flows.get(flowId);
    if (flow !== undefined) return flow;
    const ended = this.#ended.get(flowId);
    if (ended !== undefined) throw ended.error;
    throw new CommsError('NOT_FOUND', 'there is no such Linear approval', {
      details: { reason: 'LINEAR_APPROVAL_TIMEOUT' },
      hint: 'Start again.',
    });
  }

  #end(flow: Flow, error: CommsError): void {
    flow.settle({ kind: 'failed', error });
    clearTimeout(flow.timer);
    this.#flows.delete(flow.id);
    this.#ended.set(flow.id, { error, until: this.#now() + this.#flowMs });
  }

  #expire(flow: Flow): void {
    if (this.#flows.get(flow.id) !== flow) return;
    this.#end(flow, linearApprovalTimeout());
  }

  /** Forgets why long-ended flows ended. */
  #sweep(): void {
    const now = this.#now();
    for (const [id, ended] of this.#ended) if (ended.until <= now) this.#ended.delete(id);
  }

  async #callback(flow: Flow, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== LINEAR_CALLBACK_PATH) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'GET') {
      response.writeHead(405).end();
      return;
    }
    const html = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    // Only the browser this flow sent knows its state: anything else is answered, told nothing, and changes nothing.
    if (flow.settled !== null || !sameLinearState(url.searchParams.get('state'), flow.state)) {
      response.writeHead(400, html).end(page('Not approved', 'This page is not one Agent Comms is waiting for.'));
      return;
    }
    if (flow.answered) {
      response.writeHead(409, html).end(page('Already answered', 'Go back to Agent Comms.'));
      return;
    }
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    if (error !== null) {
      flow.answered = true;
      response.writeHead(200, html).end(page('Not approved', 'Nothing was changed. Go back to Agent Comms.'));
      // Only the person's own Deny is a decline; anything else Linear answers is a refusal, by its one OAuth word.
      this.#end(
        flow,
        error === 'access_denied'
          ? linearApprovalDeclined()
          : linearApprovalRefused(OAUTH_ERROR.test(error) ? error : 'unreadable'),
      );
      return;
    }
    if (code === null || !CODE.test(code)) {
      response.writeHead(400, html).end(page('Not approved', 'Linear’s answer had no approval in it.'));
      return;
    }
    // One answer per flow: the code is spent at the token endpoint once, never twice.
    flow.answered = true;
    // The port frees once the page is sent: the one answer this flow takes has come.
    response
      .writeHead(200, html)
      .end(page('Approved in Linear', 'Nothing is stored yet. Go back to Agent Comms.'), () => void flow.close());
    try {
      const outcome = await exchangeLinearCode(
        this.#options.transport,
        {
          code,
          redirectUri: linearRedirectUri(flow.redirectPort),
          clientId: flow.clientId,
          verifier: flow.verifier,
          ...(flow.clientSecret === null ? {} : { clientSecret: flow.clientSecret }),
        },
        this.#now,
      );
      if (outcome.kind === 'refused') throw linearApprovalRefused(outcome.code);
      if (outcome.kind === 'retry')
        throw flowError('TRANSIENT', 'Linear could not be reached; try again shortly', 'LINEAR_UNAVAILABLE');
      const check = await this.#read(flow, outcome.bundle);
      if (this.#flows.get(flow.id) !== flow) return;
      // What was read is kept for a connection to be made with, for as long again.
      clearTimeout(flow.timer);
      flow.timer = setTimeout(() => this.#expire(flow), this.#flowMs);
      flow.timer.unref?.();
      // The app's secret goes with the tokens into the connection's sealed slot, for its renewals.
      const bundle =
        flow.clientSecret === null ? outcome.bundle : { ...outcome.bundle, clientSecret: flow.clientSecret };
      flow.settle({ kind: 'checked', bundle, check });
    } catch (caught) {
      if (this.#flows.get(flow.id) !== flow) return;
      this.#end(
        flow,
        caught instanceof CommsError
          ? caught
          : flowError('TRANSIENT', 'Linear could not be reached; try again shortly', 'LINEAR_UNAVAILABLE'),
      );
    }
  }

  /** What the new token sees: the workspace and teams, as a key's are read, and its active people. */
  async #read(flow: Flow, bundle: LinearTokenBundle): Promise<LinearAppCheckV1> {
    const header = linearBearer(bundle);
    const seen = await readLinearWorkspace(this.#options.client, header);
    if (seen.organization === null)
      throw new CommsError('PROVIDER_UNAVAILABLE', 'Linear did not say which Linear workspace was approved', {
        details: { reason: 'LINEAR_ANSWER_INVALID' },
      });
    const people = await this.#people(header);
    const emails = await this.#options.identityEmails(flow.tenant).catch(() => new Set<string>());
    const lowered = new Set([...emails].map((email) => email.toLowerCase()));
    const suggested = people.find((person) => lowered.has(person.email.toLowerCase()));
    return {
      flowId: flow.id,
      organization: seen.organization,
      teams: seen.teams.map(({ id, key, name }) => ({ id, key, name })),
      connectedIn: this.#options.connectedIn(seen.organization.id),
      people,
      suggestedMeId: suggested?.id ?? null,
    };
  }

  /** The workspace's active people, apps left out, by name. */
  async #people(header: string): Promise<readonly LinearAppPerson[]> {
    const found = new Map<string, LinearAppPerson>();
    let after: string | null = null;
    for (let page = 0; page < PEOPLE_PAGES; page += 1) {
      const outcome = await this.#options.client.request({
        key: header,
        query: LINEAR_PEOPLE_QUERY,
        variables: after === null ? {} : { after },
      });
      if (outcome.kind !== 'data') failed(outcome);
      const users = outcome.data.users;
      for (const node of nodes(users)) {
        if (node.active === false || node.app === true || !isLinearId(node.id)) continue;
        const email = identityEmail(node.email);
        const name = shown(node.name);
        if (email === null || name === null) continue;
        found.set(node.id, { id: node.id, name, email });
      }
      const info = (users as { pageInfo?: { hasNextPage?: unknown; endCursor?: unknown } } | null)?.pageInfo;
      if (info?.hasNextPage !== true || typeof info.endCursor !== 'string') break;
      after = info.endCursor;
    }
    return [...found.values()].sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : left.id < right.id ? -1 : 1,
    );
  }
}
