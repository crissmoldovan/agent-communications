import {
  type ClientInfo,
  type CliHandoffs,
  CommsError,
  type Config,
  type Core,
  makeNotifier,
  type NoticeRunner,
  type Notifier,
  openCore,
  type PathOverrides,
  requireHandoffs,
  type SecretStore,
  type SendPacing,
  type StandingPause,
  secretsStoreOf,
  sendPacing,
  standingPause,
} from '@agentcomms/core';
import { closedPermit, type FetchLike, guardSlackRequests } from './api/guard.ts';
import { SLACK_ORIGIN } from './api/methods.ts';
import { type FlowStore, openFlowStore } from './auth/flow.ts';
import type { PersistPolicy } from './auth/refresh.ts';
import { SLACK_CALLER } from './caller.ts';
import { readSignedInName, type SignedInNameReader } from './operations/you.ts';

/**
 * What every Slack operation needs, assembled once.
 *
 * The same shape as `GmailContext`, deliberately. Two packages in one repository that assemble their world
 * differently are two packages nobody can move between, and everything here — config, secrets, a flow store, a
 * clock — is the same list for the same reasons.
 */

export interface SlackContextOptions {
  core?: Core;
  env?: NodeJS.ProcessEnv;
  /** Explicit suite directories, resolved before any store is constructed. */
  pathOverrides?: PathOverrides;
  now?: () => Date;
  /** The shell syntax used for commands an operation returns or prints. */
  platform?: NodeJS.Platform | undefined;
  surface?: 'cli' | 'mcp';
  /**
   * The folder the process was started in: what a download offers as "the current folder". The process's own when
   * left out; a test names a temporary one, since a test process cannot change its own without changing every test's.
   */
  cwd?: string | undefined;
  /** Exchanges an authorisation code. Injected so a test never reaches Slack. */
  exchange?: (params: Record<string, string>) => Promise<unknown>;
  /** The guarded Web API's inner fetch. Tests point it at loopback; production leaves it as global fetch. */
  fetch?: FetchLike | undefined;
  /** The Slack Web API origin. Tests normally keep the real origin and rewrite only after the guard. */
  slackBaseUrl?: string | undefined;
  /**
   * How patiently a renewed credential's write is retried, on every surface. Tests shorten the minute it takes in
   * production, so a store that never recovers can be driven through a whole command.
   */
  persist?: PersistPolicy | undefined;
  /** The CLI owns only in-process sign-ins, registered before their first persistent write. */
  foregroundSignIn?:
    | {
        signal: AbortSignal;
        /** Resolves to the completion error, if any; ownership errors must survive cancellation. */
        register(flowId: string, settled: Promise<unknown>): void;
      }
    | undefined;
  /** How a throttled post, reaction, edit or deletion waits (design 2026-10-08 §R2): core's; a test injects one. */
  sendPacing?: (() => SendPacing) | undefined;
  /**
   * What raises a notification on the person's screen for each standing act (design 2026-10-19-standing-approvals,
   * S10). Best effort, never through the agent: a notice that could not be raised never fails the act, and the audit
   * says so. Left out, it is core's notifier for this platform (`makeNotifier`); `null` raises none at all. A test
   * injects one, or `noticeRunner`, so no test ever shows a real notification.
   */
  notify?: Notifier | null | undefined;
  /** How the default notifier starts its program: `execFile`, with no shell, unless a test injects one. */
  noticeRunner?: NoticeRunner | undefined;
  /**
   * The pause between deciding a standing act and making it (design 2026-10-19-standing-approvals, S9, the lead's call
   * after review): core's — 5 to 30 seconds from the CSPRNG — unless a test injects one, so no test waits.
   */
  standingPause?: StandingPause | undefined;
  /**
   * What the MCP client said it is (`clientInfo`), for the activity log's session (design 2026-10-25-activity, §4.3):
   * a function, since the server learns it only once a client has connected. The command line has none.
   */
  clientInfo?: (() => ClientInfo | undefined) | undefined;
  /**
   * Reads the signed-in person's Slack name with their token (`users.info`, account names design §3), at connect and at
   * `doctor`; `null` reads none. Left out, it is Slack's own, through the guard — unless the token exchange or the Web
   * API's fetch was injected: a context with a stand-in Slack reads no name unless it is given this too, so nothing a
   * test runs reaches Slack for it, and no test that counts what Slack is asked is asked one more thing.
   */
  signedInName?: SignedInNameReader | null | undefined;
}

/**
 * The token exchange, through the same guard as everything else.
 *
 * It would have been easy to call `fetch` here: the URL is built from `SLACK_ORIGIN`, so it cannot go anywhere
 * else, and `oauth.v2.access` is classified `auth`, so a closed permit lets it through untouched. But the guard's
 * own comment says it is *the one door every Slack request goes through*, and a request that skips it makes that
 * false — which is how the next one gets written the same way, by somebody reading this as the precedent.
 *
 * It carries no credential, which is what PKCE is for. Slack's guide is explicit that a PKCE client "should call
 * the `oauth.v2.access` API method, but should not include `client_secret`", so what proves this request is the
 * verifier, which never left the machine that generated it.
 */
async function postExchange(params: Record<string, string>): Promise<unknown> {
  const send = guardSlackRequests(fetch, closedPermit());
  /*
   * Bounded, because a refresh makes this call while holding the credentials lock and the account's own lock.
   * Without a deadline a Slack endpoint that accepts the connection and then says nothing would hold both for as
   * long as the socket stayed open — blocking every credential operation on the machine, not just this one. The
   * refresh contract asks the caller to bound the exchange; this is the caller.
   */
  const response = await send(new URL('/api/oauth.v2.access', SLACK_ORIGIN), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  /*
   * Slack answers 200 with `ok:false` for a refusal, so the status is not the thing to read — but a 5xx has no
   * JSON body at all, and letting `json()` throw would report a parse error for an outage.
   *
   * Every failure here says which step it was and what status came back, in `details`. A refresh decides from
   * that whether the token it sent may have been used: a 429 is the rate limiter turning the request away
   * (Slack's `ratelimited`, often with no body), while a 5xx or an unreadable reply may have followed a request
   * Slack acted on. Fetch's own rejection is left to propagate untouched, because its `cause` code is the evidence
   * of whether anything was sent at all.
   */
  if (response.status === 429) {
    throw new CommsError('TRANSIENT', 'Slack is rate-limiting the token exchange', {
      hint: 'Try again shortly.',
      details: { stage: 'http', httpStatus: 429, slackError: 'ratelimited' },
    });
  }
  if (!response.ok && response.status >= 500) {
    throw new CommsError('TRANSIENT', `Slack returned ${response.status} for the token exchange`, {
      hint: 'Try again in a moment.',
      details: { stage: 'http', httpStatus: response.status },
    });
  }
  try {
    return await response.json();
  } catch {
    throw new CommsError('PROVIDER_UNAVAILABLE', 'Slack’s reply to the token exchange was not readable', {
      hint: 'Try again; if it persists, check https://status.slack.com.',
      details: { stage: 'unreadable', httpStatus: response.status },
    });
  }
}

export class SlackContext {
  readonly core: Core;
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => Date;
  /** A fresh pacing for each act: how a throttled one waits before it tries again. */
  readonly sendPacing: () => SendPacing;
  readonly platform: NodeJS.Platform;
  readonly surface: 'cli' | 'mcp';
  readonly cwd: string;
  readonly flows: FlowStore;
  readonly exchange: (params: Record<string, string>) => Promise<unknown>;
  readonly fetch: FetchLike | undefined;
  readonly slackBaseUrl: string | undefined;
  readonly persist: PersistPolicy | undefined;
  readonly foregroundSignIn: SlackContextOptions['foregroundSignIn'];
  /** What raises each standing act's notification on the person's screen (S10): none only when `null` was given. */
  readonly notify: Notifier | undefined;
  /** The pause between deciding a standing act and making it: core's unless a test injects one. */
  readonly standingPause: StandingPause;
  /** What the MCP client said it is, for the activity log; undefined at the command line. */
  readonly clientInfo: (() => ClientInfo | undefined) | undefined;
  /** Reads the signed-in person's Slack name, or undefined when this context reads none (`signedInName` above). */
  readonly signedInName: SignedInNameReader | undefined;

  constructor(options: SlackContextOptions = {}) {
    this.env = options.env ?? process.env;
    this.core =
      options.core ??
      openCore({
        env: this.env,
        platform: options.platform ?? process.platform,
        ...(options.pathOverrides ? { pathOverrides: options.pathOverrides } : {}),
        caller: SLACK_CALLER,
      });
    this.now = options.now ?? (() => new Date());
    this.sendPacing = options.sendPacing ?? (() => sendPacing());
    this.foregroundSignIn = options.foregroundSignIn;
    this.platform = options.platform ?? process.platform;
    this.surface = options.surface ?? 'cli';
    this.cwd = options.cwd ?? process.cwd();
    // Made now, so a core without this package's caller is refused where the context is made, not at a refusal. A flow
    // discarded takes with it the client secret a person typed for it, from the store this configuration chose.
    this.flows = openFlowStore(this.core.paths.stateDir, this.now, this.handoffs, {
      forget: async (ref) => {
        await (await this.secrets()).delete(ref);
      },
    });
    this.exchange = options.exchange ?? postExchange;
    this.fetch = options.fetch;
    this.slackBaseUrl = options.slackBaseUrl;
    this.persist = options.persist;
    this.standingPause = options.standingPause ?? standingPause();
    this.clientInfo = options.clientInfo;
    this.signedInName =
      options.signedInName !== undefined
        ? (options.signedInName ?? undefined)
        : options.exchange === undefined && options.fetch === undefined
          ? ({ token, userId, scopes, signal }) =>
              readSignedInName({ token, signal, baseUrl: options.slackBaseUrl }, userId, scopes)
          : undefined;
    // The platform's own notifier unless one is given, as `sendPacing` is core's unless a test injects one (S10).
    this.notify =
      options.notify === null
        ? undefined
        : (options.notify ??
          makeNotifier({
            platform: this.platform,
            env: this.env,
            ...(options.noticeRunner === undefined ? {} : { run: options.noticeRunner }),
          }));
  }

  /**
   * The commands this process tells a person to run, quoted for its shell: Slack's own, core's, another product's, each
   * located from this installation with its folders pinned, or why there is none here (CONTRIBUTING.md, "Telling a
   * person what to run"). A core given without Slack's caller is a programming error, refused here rather than printing
   * a bare `agent-slack` nobody's PATH has.
   */
  get handoffs(): CliHandoffs {
    return requireHandoffs(this.core).on(this.platform);
  }

  config(): Promise<Config> {
    return this.core.config.load();
  }

  /** The secret store this configuration chose, or the default before anything has been stored. */
  async secrets(): Promise<SecretStore> {
    return this.core.secrets(secretsStoreOf(await this.config()));
  }
}
