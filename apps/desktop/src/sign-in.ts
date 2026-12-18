/**
 * Gmail and Slack sign-in from the app (screens rework §9, `src-tauri/src/sign_in.rs`): the channel's own two-step
 * sign-in, run by the app itself, so Add an account and Sign in again need no terminal.
 *
 * 1. The start (`signInStart`) leaves the channel's listener waiting on this Mac and returns the sign-in's link. A start
 *    that widens what the account may do — more Gmail access, a Slack workspace that sends — comes back with its preview
 *    instead: that is an approval for the screen to show, and once the person approves it there, the same start goes
 *    again with `appApproval`.
 * 2. The app opens the link in the browser (Rust opens only Google's or Slack's own sign-in page, returning to this Mac).
 * 3. The finish (`signInFinish`) waits a minute for the browser at a time, and is asked again while the channel says
 *    nobody has finished yet (`APPROVAL_PENDING`), until the sign-in ends or the screen stops it.
 *
 * Nothing here sees a token: Google or Slack hands the code to the channel's listener, which keeps the grant.
 */
import type { Bridge, Call, CliResult, SignInChannel, SlackSignInMode } from './ipc.ts';

/** What a sign-in is for: an account, new or signed in again, and for Slack how much it may do. */
export interface SignInRequest {
  channel: SignInChannel;
  account: string;
  again: boolean;
  mode?: SlackSignInMode;
  /** The approval the person gave in the app for this very start, after the first start came back with it. */
  appApproval?: string;
  /**
   * `mode`: a Slack workspace moved to `send` with `workspace mode` (`slackModeSet`), whose sign-in is finished as a
   * sign-in again. Left out, the channel's own sign-in (`signInStart`).
   */
  via?: 'sign-in' | 'mode';
}

/** The call that starts `request`'s sign-in. */
function startCall(request: SignInRequest): Call {
  const approval = request.appApproval === undefined ? {} : { appApproval: request.appApproval };
  if (request.via === 'mode') {
    return { kind: 'slackModeSet', account: request.account, mode: request.mode ?? 'send', ...approval };
  }
  return {
    kind: 'signInStart',
    channel: request.channel,
    account: request.account,
    again: request.again,
    ...(request.mode === undefined ? {} : { mode: request.mode }),
    ...approval,
  };
}

/** What a sign-in came to. */
export type SignInOutcome =
  /** Signed in: the channel's own account view, as `--finish` prints it. */
  | { state: 'signed-in'; account: unknown }
  /** The start widens: show the preview, and run again with `appApproval` once the person approves it in the app. */
  | { state: 'approval'; approvalId: string; preview: string; expiresAt: string | null }
  /** The link was not used before the sign-in ended, or the screen stopped waiting. */
  | { state: 'ended'; why: 'expired' | 'stopped' }
  /** The channel, or the app, refused: its words, to show as they are. */
  | { state: 'failed'; code: string; message: string; hint: string | null };

/** What a start gives back, as both channels print it under `--json`. */
interface Started {
  flowId: string;
  authUrl: string;
  expiresAt: string;
}

function started(data: unknown): Started | null {
  if (typeof data !== 'object' || data === null) return null;
  const { flowId, authUrl, expiresAt } = data as Record<string, unknown>;
  return typeof flowId === 'string' && typeof authUrl === 'string' && typeof expiresAt === 'string'
    ? { flowId, authUrl, expiresAt }
    : null;
}

function failure(result: CliResult): SignInOutcome {
  if (result.status === 'failed') {
    return { state: 'failed', code: result.code, message: result.message, hint: result.hint };
  }
  return { state: 'failed', code: 'APP_UNREADABLE_OUTPUT', message: 'the sign-in answered something else', hint: null };
}

/** A failure the app's own command threw (`AppError`), as an outcome. */
function thrown(error: unknown): SignInOutcome {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return {
    state: 'failed',
    code: typeof code === 'string' ? code : 'APP_IO',
    message: typeof message === 'string' ? message : String(error),
    hint: null,
  };
}

/**
 * Runs one sign-in to its end: start, open the link, finish. `signal` stops the waiting (leaving the screen, Cancel):
 * the channel's listener then lets the sign-in end by itself. `onLink` is told once the browser has been sent to sign
 * in, so the screen can say "Finish signing in in your browser". `now` is for tests.
 */
export async function runSignIn(
  bridge: Bridge,
  request: SignInRequest,
  options: { signal?: AbortSignal; onLink?: (link: { expiresAt: string }) => void; now?: () => number } = {},
): Promise<SignInOutcome> {
  const now = options.now ?? Date.now;
  // A mode change's sign-in is finished as signing in again, whatever `again` said.
  const again = request.via === 'mode' ? true : request.again;
  let result: CliResult;
  try {
    result = await bridge.cli(startCall(request));
  } catch (error) {
    return thrown(error);
  }
  if (result.status === 'approvalPending') {
    return {
      state: 'approval',
      approvalId: result.approvalId,
      preview: result.preview,
      expiresAt: result.expiresAt,
    };
  }
  const flow = result.status === 'ok' ? started(result.data) : null;
  if (flow === null) return failure(result);
  try {
    await bridge.openLink(flow.authUrl);
  } catch (error) {
    return thrown(error);
  }
  options.onLink?.({ expiresAt: flow.expiresAt });
  const ends = Date.parse(flow.expiresAt);
  for (;;) {
    if (options.signal?.aborted) return { state: 'ended', why: 'stopped' };
    let finish: CliResult;
    try {
      finish = await bridge.cli({
        kind: 'signInFinish',
        channel: request.channel,
        account: request.account,
        again,
        flowId: flow.flowId,
      });
    } catch (error) {
      return thrown(error);
    }
    if (finish.status === 'ok') return { state: 'signed-in', account: finish.data };
    // Nobody has finished yet: ask again while the sign-in lasts.
    if (finish.status === 'failed' && finish.code === 'APPROVAL_PENDING') {
      if (Number.isFinite(ends) && now() >= ends) return { state: 'ended', why: 'expired' };
      continue;
    }
    return failure(finish);
  }
}
