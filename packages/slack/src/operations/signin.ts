import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  type AccountConfig,
  askToStop,
  type CliHandoffs,
  CommsError,
  type Config,
  childEnvironment,
  configCommittedBeforeAbort,
  findById,
  handoffSentence,
  hasNames,
  type LooseningConsent,
  learnProfileSlackAppId,
  newAccountId,
  type PendingRevocation,
  type ProfileSlackTarget,
  readWholeNumber,
  type SecretStore,
  type StopWatch,
  secretsStoreOf,
  watchForStop,
  withCredentialsLock,
  wrapUntrusted,
} from '@agentcomms/core';
import { buildAuthorizeUrl, displaySlackFailureText, readExchange, safeSlackFailureText } from '../auth/authorize.ts';
import { parseBundle, serialiseBundle } from '../auth/bundle.ts';
import {
  FLOW_TTL_MS,
  flowRecordFile,
  listenerStopFile,
  newFlowId,
  pendingClientSecretRefFor,
  type SlackFlow,
  stagedClientSecretRefOf,
} from '../auth/flow.ts';
import { startLoopback } from '../auth/listener.ts';
import { sameState } from '../auth/pkce.ts';
import type { SlackContext } from '../context.ts';
import type { InstallMode } from '../manifest.ts';
import { createPendingRevocation, pendingRevocationResult, revokePendingEntry } from './revocations.ts';
import {
  accountFrom,
  botBundleFrom,
  botSecretRefFor,
  bundleFrom,
  checkAliasFree,
  clientSecretRefFor,
  profileTargetFor,
  renewedSecretRefFor,
  requireWorkspace,
  type SlackAccount,
  secretRefFor,
  sendManifestWords,
  validateExchange,
  viewOf,
  type WorkspaceView,
} from './workspaces.ts';
import { SIGNED_IN_NAME_TIMEOUT_MS } from './you.ts';

/**
 * How long a detached sign-in waits for its listener to say it is ready. Thirty seconds, not ten: starting a process on
 * a busy machine, or a slow Windows one, took longer than ten, and a listener that was merely slow was killed and its
 * sign-in thrown away. It bounds only how long a listener that will never report is waited for. Gmail's is the same.
 */
const LISTENER_START_MS = 30_000;

/**
 * Signing in, in two halves, because the process that starts one usually cannot wait for it.
 *
 * An agent's shell call returns in seconds; finding the Slack tab, reading the consent screen and approving takes
 * minutes. So the loopback listener runs in a **detached** child that outlives the command, writes what the
 * browser returned into the flow's outcome file, and exits. `--finish` collects it.
 *
 * This is the shape the Gmail side arrived at, deliberately repeated. One difference, and it is Slack's: the port
 * is chosen in advance rather than by the OS, because Slack matches redirect URLs exactly and the app's manifest
 * has to name one before any sign-in exists.
 */

export interface StartOptions {
  readonly mode: InstallMode;
  readonly alias: string;
  readonly clientId: string;
  readonly profile?: ProfileSlackTarget | undefined;
  readonly transition?: SlackFlow['transition'];
  /** Matching the one in the manifest. Slack compares redirect URLs exactly, so this is not negotiable. */
  readonly port: number;
  /** False keeps the listener in this process: the interactive flow, which waits. */
  readonly detached?: boolean | undefined;
  /** The account this must turn out to be, on a reauth. */
  readonly expect?: SlackFlow['expect'];
  /**
   * The consent a claimed change approval gave, when this sign-in widens what the workspace can do. It travels on the
   * flow to the write at the end, which `ConfigStore.update` refuses without it.
   */
  readonly consent?: LooseningConsent | undefined;
  /** Command that can run the hidden listener; tests point it at the source entry. */
  readonly listenerCommand?: ListenerEntry | undefined;
  /** Injectable listener lifetime for embedded callers and loopback tests; never changes stored expiry. */
  readonly listenerTimeoutMs?: number | undefined;
  /**
   * The app's client secret, as a person typed it at a hidden prompt: sign in with it rather than PKCE (design
   * 2026-10-15 S1, revised). Kept in the secret store before the flow is saved, in a slot of this sign-in's own until
   * Slack has accepted it (`pendingClientSecretRefFor`) — on a renewal too, so a mistyped one never replaces the secret
   * the workspace signs in with — and the flow holds only where it is.
   */
  readonly clientSecret?: string | undefined;
  /** Where an account that already signs in with its app's client secret keeps it: a reauth that typed none reuses it. */
  readonly clientSecretRef?: string | undefined;
}

export interface StartedSignIn {
  readonly flowId: string;
  readonly alias: string;
  readonly mode: InstallMode;
  readonly authUrl: string;
  readonly redirectUrl: string;
  readonly expiresAt: string;
  /** Present only for an in-process flow: resolves once the browser has come back and the token is stored. */
  readonly listener?: { result: Promise<WorkspaceView>; close(): Promise<void> } | undefined;
}

export async function startSignIn(context: SlackContext, options: StartOptions): Promise<StartedSignIn> {
  const config = await context.config();
  if (options.expect) {
    requireWorkspace(config, options.alias, context.handoffs);
  } else {
    checkAliasFree(config, options.alias, context.handoffs);
    /*
     * Connecting a workspace in `send` mode is a widening, and this is the earliest place it is refused.
     *
     * Core classifies a new `send` account as loosening its mode and would refuse the config write in the end — but
     * only after Slack had issued a token that can post. Refusing here, before any flow exists, means the person is
     * never sent to a consent screen for a grant nobody will record, and a library caller meets the rule as the CLI
     * does. `workspace remove` then `workspace add --mode send` used to be an agent's way to a posting token.
     */
    const path = `accounts.${options.alias}.mode`;
    if (options.mode === 'send' && !options.consent?.paths.includes(path)) {
      throw new CommsError(
        'LOOSENING_REFUSED',
        `connecting "${options.alias}" able to post needs a person to confirm it`,
        {
          hint: handoffSentence(
            context.handoffs.own(['workspace', 'add', options.alias, '--mode', 'send']),
            (command) =>
              `Connect it with ${command}, or slack_workspace_add from a chat: both ask the person to approve it first. Or connect it in read mode.`,
            {
              instead:
                'Connect it with slack_workspace_add from a chat, which asks the person to approve it first. Or connect it in read mode.',
            },
          ),
        },
      );
    }
  }
  if (!options.clientId) {
    throw new CommsError('USAGE', 'the Slack app’s Client ID is needed', {
      hint: handoffSentence(
        context.handoffs.own(['manifest', '--mode', 'read', '--port', '51234']),
        (command) => `Create the app first, with ${command}.`,
        { instead: 'Create the app first, from the read manifest slack_manifest prints.' },
      ),
    });
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new CommsError('USAGE', 'a loopback port is needed, and must match the one in the manifest', {
      hint: 'Slack matches redirect URLs exactly. Use the same `--port` you built the manifest with.',
    });
  }

  if ((options.clientSecret !== undefined || options.clientSecretRef !== undefined) && options.profile) {
    throw new CommsError('USAGE', "an organisation's app signs in through its profile, not with its client secret", {
      hint: 'Leave --with-client-secret out: the organisation’s administrator holds the app’s secret, not its members.',
    });
  }
  const flowId = newFlowId();
  /*
   * Kept before anything else exists, so a flow never names a secret that is not there.
   *
   * A secret just typed waits in a slot of this sign-in's own, a renewal's as much as a first sign-in's, and is the app's
   * only once Slack has accepted it (`completeSignIn`). Written over the app's at once, as a renewal's once was, a
   * mistyped one replaced the secret that worked before Slack had seen it, and every later renewal failed with it.
   */
  const clientSecretRef =
    options.clientSecret === undefined ? options.clientSecretRef : pendingClientSecretRefFor(options.clientId, flowId);
  if (options.clientSecret !== undefined && clientSecretRef !== undefined) {
    if (options.clientSecret.trim() === '')
      throw new CommsError('USAGE', 'no client secret was typed, so nothing started');
    await (await context.secrets()).set(clientSecretRef, options.clientSecret.trim());
  }
  const auth = clientSecretRef === undefined ? 'pkce' : 'client-secret';
  let request = buildAuthorizeUrl({
    clientId: options.clientId,
    mode: options.mode,
    port: options.port,
    // The account a renewal must turn out to be, else the profile's workspace; an own app's first sign-in knows none.
    team: options.expect?.workspaceId ?? options.profile?.workspace,
    auth,
  });
  const startedAt = context.now();
  const flow: SlackFlow = {
    flowId,
    mode: options.mode,
    alias: options.alias,
    ...(options.expect ? { expect: options.expect } : {}),
    ...(options.consent ? { consent: options.consent } : {}),
    clientId: options.clientId,
    ...(options.profile ? { profile: options.profile } : {}),
    ...(options.transition ? { transition: options.transition } : {}),
    ...(clientSecretRef === undefined ? {} : { clientSecretRef }),
    verifier: request.pkce.verifier,
    state: request.state,
    redirectUrl: request.redirectUrl,
    port: options.port,
    createdAt: startedAt.toISOString(),
    expiresAt: new Date(startedAt.getTime() + FLOW_TTL_MS).toISOString(),
  };
  const foreground = options.detached === false ? context.foregroundSignIn : undefined;
  let foregroundSettled: ((error?: unknown) => void) | undefined;
  if (foreground) {
    const settled = new Promise<unknown>((resolve) => {
      foregroundSettled = resolve;
    });
    foreground.register(flow.flowId, settled);
  }

  /*
   * A flow that never gets a listener is discarded rather than left.
   *
   * The detached path already cleans up after itself; the interactive one did not, so a port already in use —
   * the commonest failure there is, since Slack forces a fixed one — left a PKCE verifier on disk with nothing
   * able to complete it and nothing that would ever remove it.
   */
  let listener: StartedSignIn['listener'];
  let listenerPort = options.port;
  try {
    foreground?.signal.throwIfAborted();
    await context.flows.save(flow);
    foreground?.signal.throwIfAborted();
    if (options.detached === false) {
      const started = await startInProcess(
        context,
        flow,
        options.listenerTimeoutMs,
        foreground?.signal,
        testLoopbackPort(context),
      );
      listener = started.listener;
      listenerPort = started.port;
    } else {
      listenerPort = await startDetached(context, flow, options);
    }
    if (foreground?.signal.aborted) {
      await listener?.close();
      foreground.signal.throwIfAborted();
    }
  } catch (error) {
    await context.flows.discard(flow.flowId);
    await discardPendingSecret(context, flow);
    if (foreground?.signal.aborted) throw error;
    if (error instanceof CommsError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new CommsError('UNEXPECTED', `port ${flow.port} is already in use, so the sign-in could not start`, {
        hint: busyPortHint(context, flow, true),
        cause: error,
      });
    }
    throw new CommsError('UNEXPECTED', `the sign-in could not start: ${(error as Error).message}`, {
      hint: `Port ${options.port} may already be in use.`,
      cause: error,
    });
  } finally {
    if (listener && foregroundSettled) void listener.result.then(() => foregroundSettled?.(), foregroundSettled);
    else foregroundSettled?.();
  }

  if (listenerPort !== options.port) {
    request = buildAuthorizeUrl({
      clientId: options.clientId,
      mode: options.mode,
      port: listenerPort,
      team: options.expect?.workspaceId ?? options.profile?.workspace,
      pkce: request.pkce,
      state: request.state,
      auth,
    });
  }

  return {
    flowId: flow.flowId,
    alias: flow.alias,
    mode: flow.mode,
    authUrl: request.url,
    redirectUrl: request.redirectUrl,
    expiresAt: flow.expiresAt,
    ...(listener ? { listener } : {}),
  };
}

async function startInProcess(
  context: SlackContext,
  flow: SlackFlow,
  timeoutMs?: number,
  signal?: AbortSignal,
  loopbackPort?: number,
): Promise<{ listener: NonNullable<StartedSignIn['listener']>; port: number }> {
  const loopback = await startLoopback({
    state: flow.state,
    port: loopbackPort ?? flow.port,
    timeoutMs: timeoutMs ?? Math.max(1000, Date.parse(flow.expiresAt) - context.now().getTime()),
    about: { alias: flow.alias, mode: flow.mode, reauth: Boolean(flow.expect) },
    failureMessage: flow.profile
      ? (error, description) => listenerFailure(context, flow, error, description)
      : undefined,
  });
  if (loopback.redirectUrl !== flow.redirectUrl) {
    try {
      await context.flows.patch(flow.flowId, { redirectUrl: loopback.redirectUrl });
    } catch (error) {
      await loopback.close();
      throw error;
    }
  }
  let cancel: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    if (!signal) return;
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
  const result = (async (): Promise<WorkspaceView> => {
    const outcome = await Promise.race([loopback.result, interrupted]);
    await loopback.close();
    if (outcome.kind === 'timeout') {
      await context.flows.discard(flow.flowId);
      if (flow.profile) throw await profileFailure(context, flow, 'TRANSIENT');
      throw new CommsError('TRANSIENT', 'nobody finished signing in within ten minutes', {
        hint: 'Start again when you are ready.',
      });
    }
    if (outcome.kind === 'denied') {
      await context.flows.discard(flow.flowId);
      throw flow.profile
        ? await profileFailure(context, flow, 'AUTH_REQUIRED', outcome.error, outcome.description)
        : slackDenied(outcome.error, outcome.description);
    }
    return completeSignIn(context, flow.flowId, outcome.code, undefined, signal);
  })().finally(async () => {
    if (cancel) signal?.removeEventListener('abort', cancel);
    await loopback.close();
  });
  // Abort can already be observable when listen resolves. Own rejection now, before startup can await cleanup;
  // callers still receive the original result (and its error), never a flattened success promise.
  void result.catch(() => undefined);
  return { listener: { result, close: () => loopback.close() }, port: loopback.port };
}

/**
 * The detached half: holds the port open while a person reads a consent screen, then exits.
 *
 * It is started by `startSignIn` and is not meant to be run by hand, so the command that runs it is hidden.
 *
 * It ends itself, and is never sent a signal (the owner's decision, 2026-11-28): once the browser has come back; at the
 * flow's end, ten minutes after it began; or when asked, through its flow's stop file, or by its flow being discarded.
 * A finish, a refusal and a discard ask, and the port is free within a look or two of that.
 */
export async function runSignInListener(
  context: SlackContext,
  flowId: string,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  // Read first, as it always was: an id that names no flow is refused as one not waiting, before anything is watched.
  const flow = await context.flows.get(flowId);
  // Watched before the port is taken: a stop asked for while this is still starting is not missed.
  const stop = watchForStop({
    stopFile: listenerStopFile(context.core.paths.stateDir, flowId),
    record: flowRecordFile(context.core.paths.stateDir, flowId),
  });
  try {
    await listenUntilDone(context, flow, options, stop);
  } finally {
    stop.close();
  }
}

async function listenUntilDone(
  context: SlackContext,
  flow: SlackFlow,
  options: { timeoutMs?: number },
  stop: StopWatch,
): Promise<void> {
  const { flowId } = flow;
  const loopback = await startLoopback({
    state: flow.state,
    port: testLoopbackPort(context) ?? flow.port,
    timeoutMs: options.timeoutMs ?? Math.max(1000, Date.parse(flow.expiresAt) - context.now().getTime()),
    about: { alias: flow.alias, mode: flow.mode, reauth: Boolean(flow.expect) },
    failureMessage: flow.profile
      ? (error, description) => listenerFailure(context, flow, error, description)
      : undefined,
  });
  try {
    if (stop.stopped()) return;
    await context.flows.patch(flowId, {
      listenerPid: process.pid,
      ...(loopback.redirectUrl === flow.redirectUrl ? {} : { redirectUrl: loopback.redirectUrl }),
    });

    // The parent is waiting for exactly this before it prints the link; afterwards the two share only files.
    process.send?.({ type: 'ready', port: loopback.port });
    process.disconnect?.();

    const outcome = await Promise.race([loopback.result, stop.asked.then(() => ({ kind: 'stopped' }) as const)]);
    // Asked to stop: whoever asked is finishing the flow, or has discarded it, so it is left to them.
    if (outcome.kind === 'stopped') return;
    if (outcome.kind === 'code') {
      await context.flows.recordOutcome(flowId, { code: outcome.code });
    } else if (outcome.kind === 'denied') {
      await context.flows.recordOutcome(flowId, {
        error: outcome.error,
        ...(outcome.description ? { description: outcome.description } : {}),
      });
    } else {
      /*
       * A timeout ends the flow here, rather than leaving it to "expire on its own" — which files do not do.
       *
       * Nobody is coming: this listener held the port for the flow's whole life and saw no redirect. Leaving the
       * record behind leaves a PKCE verifier on disk until something happens to call `peek` on that exact id, which
       * nothing ever will.
       */
      await context.flows.discard(flowId);
    }
  } finally {
    await loopback.close();
  }
}

export interface ListenerEntry {
  readonly command: string;
  readonly args: readonly string[];
}

async function startDetached(context: SlackContext, flow: SlackFlow, options: StartOptions): Promise<number> {
  const entry = options.listenerCommand ?? (await defaultListenerCommand());

  /*
   * The listener's stderr goes to a file, not to ours.
   *
   * Inheriting it would leave this detached child holding our stderr open for as long as it waits for the browser
   * — up to ten minutes — so anything that piped this command would hang on a command that had already printed
   * everything it was going to print. Dropping it entirely is the smaller change, but then a listener that fails
   * *after* reporting ready fails silently.
   */
  const logPath = join(context.core.paths.stateDir, 'slack', 'flows', `${flow.flowId}.log`);

  let child: ReturnType<typeof spawn>;
  let spawnFailure: Error | null = null;
  try {
    await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
    const log = await open(logPath, 'a');
    try {
      child = spawn(entry.command, [...entry.args, 'sign-in-listen', flow.flowId], {
        detached: true,
        // An IPC channel only for the "ready" message; nothing else passes between the two processes.
        stdio: ['ignore', 'ignore', log.fd, 'ipc'],
        // On Windows the listener is also told never to take a program from its current folder.
        env: childEnvironment({ ...process.env, ...listenerEnv(context) }),
      });
      // Attached before the next `await`, not after it: `spawn` reports a missing command on the following tick,
      // and an 'error' event with no listener is thrown by Node past every catch here.
      child.once('error', (error: Error) => {
        spawnFailure = error;
      });
    } finally {
      // The child holds its own duplicate; ours would otherwise keep the file open for this process's lifetime.
      await log.close();
    }
    if (spawnFailure) throw spawnFailure;
  } catch (error) {
    // The flow record, with its PKCE verifier, was written before any of this. Left behind it would be a sign-in
    // with no listener and no command that could finish it.
    await context.flows.discard(flow.flowId);
    throw new CommsError('UNEXPECTED', `the sign-in listener could not be started: ${(error as Error).message}`, {
      hint: 'Run the sign-in at a terminal instead, without `--start`.',
      cause: error,
    });
  }

  let listenerPort: number;
  // Ended before it said it was ready: by far most often because something else holds the port.
  let endedEarly = false;
  try {
    listenerPort = await new Promise<number>((settle, reject) => {
      const timer = setTimeout(
        () => reject(new Error('the sign-in listener did not start within thirty seconds')),
        LISTENER_START_MS,
      );
      child.once('message', (message: { type?: string; error?: string; port?: number }) => {
        clearTimeout(timer);
        if (message?.type === 'ready' && typeof message.port === 'number') settle(message.port);
        else reject(new Error(message?.error ?? 'the sign-in listener could not start'));
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        endedEarly = true;
        // The likeliest reason by far, and the one whose fix is not obvious from an exit code.
        reject(
          new Error(
            `the sign-in listener stopped before it was ready (exit ${code}). Port ${flow.port} may be in use.`,
          ),
        );
      });
    });
  } catch (error) {
    child.kill();
    await context.flows.discard(flow.flowId);
    throw new CommsError('UNEXPECTED', String((error as Error).message), {
      hint: endedEarly
        ? `${busyPortHint(context, flow, false)} If nothing holds it, run the sign-in at a terminal without \`--start\`, which says what stopped it.`
        : 'Run the sign-in at a terminal instead, without `--start`.',
      cause: error,
    });
  }

  releaseChannel(child);
  child.unref();
  return listenerPort;
}

/**
 * Drops the IPC channel to the listener, whoever closed it first.
 *
 * The child disconnects itself the instant after it reports ready, so the parent races it and loses whenever it
 * is not already on the next tick. `disconnect()` on an already-disconnected channel throws
 * `ERR_IPC_DISCONNECTED` — measured, every time once the parent pauses at all in between.
 *
 * Unguarded, that throw escapes `startSignIn` **after** the listener is running and the flow is on disk, and past
 * the block that would have discarded it. The caller is told the sign-in failed, the listener holds the port for
 * ten minutes, and the flow is still finishable: a failure reported for something that worked, which is the worst
 * shape a failure can take. A channel that is already closed is the outcome this wants, so there is nothing to
 * handle.
 */
export function releaseChannel(child: { disconnect(): void }): void {
  try {
    child.disconnect();
  } catch {
    // already disconnected by the child, which is the normal case
  }
}

/**
 * What to do about a sign-in whose port something else holds (2026-10-15): free the port, or — connecting a person's
 * own app — make a new app, whose manifest chooses a free port that is then that app's. An existing app's port cannot
 * simply change, because Slack matches the redirect URL it stores exactly: so a reauth, which signs in through the app
 * the workspace already has, and an organisation's app, which keeps the profile's port, have only the first way.
 *
 * `certain` when the system said the port is in use; otherwise the listener only ended before it was ready, and this
 * says what to do if that is why, rather than that it is.
 */
function busyPortHint(context: SlackContext, flow: SlackFlow, certain: boolean): string {
  const held = certain
    ? `Port ${flow.port} is held by another program: close whatever uses it, then sign in again`
    : `If another program holds port ${flow.port}, close whatever uses it, then sign in again`;
  if (flow.profile) return `${held}. It is the organisation app's port, so it cannot change here.`;
  if (flow.expect) return `${held}. It is the port this workspace's app redirects to, so it cannot change here.`;
  const manifest = [
    'manifest',
    ...(flow.mode === 'send' ? ['--mode', 'send'] : []),
    ...(flow.clientSecretRef === undefined ? [] : ['--with-client-secret']),
  ];
  return handoffSentence(
    context.handoffs.own(manifest),
    (command) => `${held} — or, for a new app, run ${command} again: it chooses a free port, which the new app keeps.`,
    {
      instead: `${held} — or, for a new app, call slack_manifest again: it chooses a free port, which the new app keeps.`,
    },
  );
}

function testLoopbackPort(context: SlackContext): number | undefined {
  const raw = context.env.AGENT_COMMS_TEST_SLACK_LISTENER_PORT;
  if (raw === undefined) return undefined;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : undefined;
}

function listenerEnv(context: SlackContext): NodeJS.ProcessEnv {
  // Only the two paths in production. Tests may also carry the port-zero seam through to the child. It needs no
  // credential, because it never touches one: it receives a code and writes it down.
  return {
    AGENT_COMMS_CONFIG_DIR: context.core.paths.configDir,
    AGENT_COMMS_STATE_DIR: context.core.paths.stateDir,
    ...(context.env.AGENT_COMMS_TEST_SLACK_LISTENER_PORT === undefined
      ? {}
      : { AGENT_COMMS_TEST_SLACK_LISTENER_PORT: context.env.AGENT_COMMS_TEST_SLACK_LISTENER_PORT }),
  };
}

/**
 * The command that can run the hidden listener, resolved from this module rather than from `process.argv[1]`.
 *
 * `process.argv[1]` is whatever binary happens to be running, and only one of them understands the listener mode.
 * Started as `agent-slack` it is the CLI, which does; started as the packaged MCP server it is a different entry
 * with no such command, and the sign-in would fail before it returned a URL. The Gmail package learned this the
 * expensive way; the search is copied rather than re-derived.
 *
 * Separated from where it searches *from* so a test can point it at a layout that does not exist on this machine
 * — the packed one, `node_modules/@agentcomms/slack/dist/`, being the layout Gmail's version got wrong.
 */
export async function resolveListenerEntry(here: string): Promise<ListenerEntry | null> {
  const candidates = [
    join(here, '..', 'cli.ts'),
    join(here, '..', '..', 'cli.mjs'),
    join(here, 'cli.mjs'),
    join(here, '..', 'cli.mjs'),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.R_OK);
      const path = resolve(candidate);
      // Node 22.12–22.17 needs the flag to run the TypeScript source; the bundled `.mjs` needs nothing.
      const flags = path.endsWith('.ts') ? ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'] : [];
      return { command: process.execPath, args: [...flags, path] };
    } catch {
      // try the next layout
    }
  }
  return null;
}

async function defaultListenerCommand(): Promise<ListenerEntry> {
  const found = await resolveListenerEntry(dirname(fileURLToPath(import.meta.url)));
  if (found) return found;
  const entry = process.argv[1];
  if (!entry) throw new CommsError('UNEXPECTED', 'cannot work out how to start the sign-in listener');
  return { command: process.execPath, args: [entry] };
}

export interface FinishOptions {
  readonly flowId: string;
  /**
   * Refuse a flow that is not this kind.
   *
   * A flow id is all `--finish` needs, and the two kinds do very different things: `add` creates a workspace,
   * `reauth` replaces the credential an existing one uses. Whichever surface is allowed only the first must not
   * be able to finish a `reauth` the other started.
   */
  readonly only?: 'add' | 'reauth' | undefined;
  /**
   * Refuse a flow that is not for this workspace.
   *
   * `reauth <alias>` makes the caller name a workspace, and a flow id names a different one. Finishing the flow
   * and ignoring the name would re-authorise a workspace nobody asked about, and report it as the one they did.
   */
  readonly expectAlias?: string | undefined;
  /** The address-bar URL, pasted back on a machine whose browser is elsewhere. */
  readonly url?: string | undefined;
  /**
   * How long to wait for the browser, as given — checked here, by {@link checkedWait}, for both surfaces.
   * Left out, sixty seconds.
   */
  readonly waitSeconds?: unknown;
  readonly pollMs?: number | undefined;
  /** Cancels only this wait; a detached sign-in remains available to the next finisher. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * The longest one call waits for the browser, by surface.
 *
 * At a terminal, the sign-in's own life: nothing can arrive after it has expired. A tool call is held open by a client
 * that may give up on it well before that — a minute is common — and a call the client abandoned reports nothing, while
 * one that returns `APPROVAL_PENDING` can simply be made again: the wait leaves the sign-in alone. So a tool waits two
 * minutes at most, and says so, rather than promising a wait the client may not honour.
 */
export const MAX_WAIT_SECONDS = { cli: 600, mcp: 120 } as const;

/**
 * How long `--finish` or `slack_workspace_finish` waits for the browser, checked rather than coerced.
 *
 * `Number(flags.wait) || 60` turned `--wait 0` into sixty seconds, accepted a negative number, and accepted `Infinity`
 * — an unbounded deadline on a command whose whole job is to return. `0` means what it says: look once and report. One
 * check for both surfaces, so the tool refuses what the command refuses, with a code rather than a schema's message.
 *
 * Whole seconds, read as core's `readWholeNumber` reads them — as Gmail's wait is: `Number` still read `''` as 0 (look
 * once), `0x10` as 16 and `1e2` as 100.
 */
export function checkedWait(raw: unknown, surface: 'cli' | 'mcp'): number {
  const given = raw ?? 60;
  const seconds = readWholeNumber(given);
  const most = MAX_WAIT_SECONDS[surface];
  if (Number.isNaN(seconds) || seconds < 0 || seconds > most) {
    throw new CommsError('USAGE', `"${String(given)}" is not a wait`, {
      hint:
        surface === 'mcp'
          ? `A whole number of seconds from 0 to ${most}: a client may not hold a call open longer. The sign-in stays open for ten minutes, so call slack_workspace_finish again rather than waiting longer.`
          : `A whole number of seconds from 0 to ${most}. A sign-in lasts ten minutes, so there is nothing to wait for after that.`,
    });
  }
  return seconds;
}

/** The words that finish a sign-in at a terminal, after the program: `workspace reauth <name>|add --finish <id>`. */
function finishWords(kind: 'reauth' | 'add', alias: string, flowId: string): string[] {
  return ['workspace', ...(kind === 'reauth' ? ['reauth', alias] : ['add']), '--finish', flowId];
}

/**
 * The sentence `say` makes with how the caller finishes this sign-in, in the words of the surface it is using: the tool
 * from a chat, the command — located, with `more` words after it — at a terminal. With no command here, the tool, and
 * why there is no command.
 */
function finishStep(
  context: SlackContext,
  flow: SlackFlow,
  say: (step: string) => string,
  more: readonly string[] = [],
): string {
  const tool = `call \`slack_workspace_finish\` with flowId ${flow.flowId}`;
  if (context.surface === 'mcp') return say(tool);
  return handoffSentence(
    context.handoffs.own([...finishWords(flow.expect ? 'reauth' : 'add', flow.alias, flow.flowId), ...more]),
    (command) => say(`run ${command}`),
    { instead: say(`${tool} from a chat`) },
  );
}

function checkFinishCancellation(context: SlackContext, flow: SlackFlow, signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw new CommsError('APPROVAL_PENDING', 'the wait was cancelled; the sign-in is still open', {
    hint: finishStep(context, flow, (step) => `Finish signing in in the browser, then ${step}.`),
    details: { flowId: flow.flowId, expiresAt: flow.expiresAt },
  });
}

/**
 * The sentence `say` makes with how the caller lists what is connected, in the words of the surface it is using: the
 * tool, or the command, located. With no command here, the tool, and why there is no command.
 */
function listStep(context: SlackContext, say: (step: string) => string): string {
  const tool = '`slack_workspaces_list`';
  if (context.surface === 'mcp') return say(tool);
  return handoffSentence(context.handoffs.own(['workspace', 'list']), say, { instead: say(`${tool} from a chat`) });
}

/**
 * Completes a sign-in exactly once.
 *
 * A wait that times out leaves the flow alone, so `--finish` can be run again; only an answer from the browser
 * claims it.
 */
export async function finishSignIn(context: SlackContext, options: FinishOptions): Promise<WorkspaceView> {
  // Checked before anything is read, as the command always did: a wait that is not one is refused whatever the flow.
  const waitSeconds = checkedWait(options.waitSeconds, context.surface);
  let flow: SlackFlow;
  try {
    flow = await context.flows.get(options.flowId);
  } catch (error) {
    if (!(error instanceof CommsError) || error.code !== 'NOT_FOUND' || !options.expectAlias) throw error;
    const config = await context.config();
    const organisation = options.expectAlias.split('/')[0] ?? '';
    const record = hasNames(config) ? config.organisations?.[organisation] : undefined;
    if (!record?.slack) throw error;
    const identity = `${displaySlackFailureText(record.label)}; workspace ${displaySlackFailureText(record.slack.workspaceName)} (${displaySlackFailureText(record.slack.workspace)})`;
    throw new CommsError(error.code, error.message, {
      hint: `${error.hint ?? ''} If a sign-in through the organisation's app never came back, the workspace may require an administrator to approve the app. ${wrapUntrusted(identity, { field: 'slack-signin-profile' })}`,
    });
  }
  const kind = flow.expect ? 'reauth' : 'add';
  /*
   * The refusals name the caller's next step on the caller's surface. A tool told to run `agent-slack … --finish` is
   * sent looking for a shell it may not have, to take a step its own tool takes — the mistake the posting hints made
   * first (see `waitingHint` in send.ts).
   */
  if (options.expectAlias && !(await namesThisFlow(context, flow, options.expectAlias))) {
    throw new CommsError('USAGE', `that sign-in is for "${flow.alias}", not "${options.expectAlias}"`, {
      hint:
        context.surface === 'mcp'
          ? `Finish it with \`slack_workspace_finish\`, flowId ${options.flowId}, on a server that serves "${flow.alias}".`
          : handoffSentence(
              context.handoffs.own(finishWords(kind, flow.alias, options.flowId)),
              (command) => `Finish it as ${command}.`,
              { instead: `Finish it with \`slack_workspace_finish\`, flowId ${options.flowId}, from a chat.` },
            ),
    });
  }
  if (options.only && kind !== options.only) {
    throw new CommsError(
      'USAGE',
      `that sign-in is ${kind === 'reauth' ? 're-authorising an existing workspace' : 'a new workspace'}, and this can only finish ${
        options.only === 'add' ? 'a new workspace' : 're-authorising an existing workspace'
      }`,
      { hint: finishStep(context, flow, (step) => `Finish it where it was started: ${step}.`) },
    );
  }

  checkFinishCancellation(context, flow, options.signal);
  let code: string;
  if (options.url) {
    try {
      code = codeFromUrl(options.url, flow);
    } catch (error) {
      if (!flow.profile || !(error instanceof CommsError) || error.code !== 'AUTH_REQUIRED') throw error;
      await askListenerToStop(context, flow.flowId);
      await context.flows.discard(flow.flowId);
      throw await profileFailure(
        context,
        flow,
        'AUTH_REQUIRED',
        error.details?.slackError,
        error.details?.slackDescription,
      );
    }
  } else {
    const outcome = await waitForOutcome(context, flow, { ...options, waitSeconds });
    checkFinishCancellation(context, flow, options.signal);
    if ('error' in outcome) {
      await context.flows.discard(flow.flowId);
      throw flow.profile
        ? await profileFailure(context, flow, 'AUTH_REQUIRED', outcome.error, outcome.description)
        : slackDenied(outcome.error, outcome.description);
    }
    code = outcome.code;
  }

  try {
    return await completeSignIn(context, flow.flowId, code, options.signal);
  } catch (error) {
    // Only the unclaimed boundary throws the signal's reason. Once claimed, completion never checks it again.
    if (options.signal?.aborted && error === options.signal.reason) {
      checkFinishCancellation(context, flow, options.signal);
    }
    throw error;
  }
}

async function waitForOutcome(
  context: SlackContext,
  flow: SlackFlow,
  options: { waitSeconds: number; pollMs?: number | undefined; signal?: AbortSignal | undefined },
): Promise<{ code: string } | { error: string; description?: string | undefined }> {
  const deadline = context.now().getTime() + options.waitSeconds * 1000;
  const pollMs = options.pollMs ?? 500;
  for (;;) {
    checkFinishCancellation(context, flow, options.signal);
    if (flow.profile) {
      try {
        profileTargetFor(flow, await context.config(), context.handoffs);
      } catch (error) {
        await askListenerToStop(context, flow.flowId);
        await context.flows.discard(flow.flowId);
        throw error;
      }
    }
    const outcome = await context.flows.readOutcome(flow.flowId);
    // Reading is not ownership. Cancellation winning this read leaves even an already-arrived outcome alone.
    checkFinishCancellation(context, flow, options.signal);
    if (outcome) return outcome;
    if (flow.profile && context.now().getTime() >= Date.parse(flow.expiresAt)) {
      await context.flows.discard(flow.flowId);
      throw await profileFailure(context, flow, 'TRANSIENT');
    }
    if (context.now().getTime() >= deadline) {
      // Not a failure: the person is still reading the consent screen. The flow is left alone so the same
      // `--finish` works when they are done.
      throw new CommsError('APPROVAL_PENDING', 'nobody has finished signing in yet', {
        hint:
          context.surface === 'mcp'
            ? finishStep(
                context,
                flow,
                (step) =>
                  `Open the link, approve it in Slack, then ${step} again. The link is good until ${flow.expiresAt}.`,
              )
            : finishStep(context, flow, (step) => `Open the link, approve it in Slack, then ${step} again.`, [
                '--wait',
                '60',
              ]),
        details: { flowId: flow.flowId, expiresAt: flow.expiresAt },
      });
    }
    try {
      await sleep(pollMs, undefined, { signal: options.signal });
    } catch (error) {
      checkFinishCancellation(context, flow, options.signal);
      throw error;
    }
  }
}

/** The code out of a pasted redirect URL, with the same `state` check the listener would have made. */
/**
 * Whether the name given to `--finish` is the workspace this sign-in is for.
 *
 * A reauth is bound to the account it set out to renew, not to the words it was started with: after a migration
 * renames `live` to `cue/slack`, finishing with `cue/slack` is right, and finishing with `live` is refused with what it
 * is called now — the same answer as every other lookup of a former name. The name it was started with also still
 * binds it, even when that name now holds a newer account: whether this sign-in may still overwrite anything is the
 * in-lock check's question, and it answers "changed while this sign-in was being completed", which is the truth. A
 * new workspace has no account yet, so its name is compared as given.
 */
async function namesThisFlow(context: SlackContext, flow: SlackFlow, name: string): Promise<boolean> {
  if (!flow.expect) return name === flow.alias;
  let named: { alias: string; account: AccountConfig };
  try {
    named = requireWorkspace(await context.config(), name, context.handoffs);
  } catch (error) {
    // A former name is refused with what it is called now. A name that is nothing at all is not this flow's, and
    // the caller says so in the words it always used: "that sign-in is for X, not Y".
    if (error instanceof CommsError && (error.details as { currentName?: string } | undefined)?.currentName)
      throw error;
    return false;
  }
  if (named.account.id === flow.expect.accountId || name === flow.alias) return true;
  // Renamed *and* renewed since this started: the same person in the same workspace is still the workspace this was
  // for, and the in-lock check is the one that says whether it may still be overwritten.
  return named.account.workspace === flow.expect.workspaceId && named.account.userId === flow.expect.userId;
}

/**
 * The config write, carrying the person's consent — under the name the workspace has now.
 *
 * A reauth may narrow what a workspace can do freely; widening it is approved before this point, and the proof is carried
 * in so the config layer can tell the two apart. The proof names a path, and the path contains the workspace's name,
 * which a migration can change between the snapshot this was prepared from and the write itself. Consent is passed
 * before the write runs, so the name the write actually used is only known afterwards: if the write is refused as a
 * loosening under a name the snapshot did not have, it is tried once more with the consent offered under that name.
 * Only this account's paths move — it is bound to the account by id — and nothing is offered that was not approved.
 */
async function writeWithConsent(
  context: SlackContext,
  flow: SlackFlow,
  snapshotAlias: string | undefined,
  writtenKey: () => string,
  mutator: (config: Config) => Config,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!flow.consent) {
    return configCommittedBeforeAbort(await context.core.config.update(mutator, { signal }));
  }
  try {
    return configCommittedBeforeAbort(
      await context.core.config.update(mutator, {
        consent: consentUnder(flow.consent, flow, snapshotAlias),
        signal,
      }),
    );
  } catch (error) {
    const key = writtenKey();
    if (!(error instanceof CommsError) || error.code !== 'LOOSENING_REFUSED' || key === snapshotAlias) throw error;
    /*
     * The same mutator, run a second time.
     *
     * It sets `written`, `writtenAlias` and `replacedRef` in the enclosing scope, so running it twice is only safe
     * because the first run wrote nothing — a refused loosening is refused before the write — and the second runs on
     * the same configuration, so it recomputes exactly the same values.
     */
    return configCommittedBeforeAbort(
      await context.core.config.update(mutator, { consent: consentUnder(flow.consent, flow, key), signal }),
    );
  }
}

/**
 * The person's consent, carried to the name the workspace has now.
 *
 * Consent is given for a path — `accounts.live.mode` — and a migration between starting and finishing renames the
 * account under it, so the widening it approved would be refused as `accounts.cue/slack.mode`. It is the same
 * account (the reauth is bound to it by id), so the paths are offered under both names; any other path is not.
 *
 * A consent from a change approval also says what each path was approved to move between, and on which account by
 * id, and `ConfigStore.update` holds the write to exactly those. They move with their paths and nothing else moves:
 * the values and the id stay what the person approved, so the renamed account is still the only one they can widen.
 * Moving the paths alone left an approved widening refused as "not the change that was approved" by a rename.
 */
function consentUnder(consent: LooseningConsent, flow: SlackFlow, current: string | undefined): LooseningConsent {
  if (!current || current === flow.alias) return consent;
  const before = `accounts.${flow.alias}.`;
  const renamed = (path: string): string => `accounts.${current}.${path.slice(before.length)}`;
  const moved = consent.paths.filter((path) => path.startsWith(before)).map(renamed);
  const changes = consent.changes?.filter((change) => change.path.startsWith(before));
  return {
    ...consent,
    paths: [...consent.paths, ...moved],
    ...(consent.changes === undefined
      ? {}
      : {
          changes: [
            ...consent.changes,
            ...(changes ?? []).map((change) => ({ ...change, path: renamed(change.path) })),
          ],
        }),
  };
}

/**
 * A write refused because the workspace is not what the person approved, said in the terms of this sign-in.
 *
 * An approval is claimed when the sign-in starts, and the write it permits comes minutes later, after Slack has
 * already issued the token. If the configuration moved in between — the account renewed, replaced, or its mode
 * changed underneath — `ConfigStore.update` refuses the write as "not the change that was approved", which is right
 * but says nothing about the sign-in the person has just finished in Slack. So this says that nothing was saved, and
 * what to do: ask for the change again. Whether the token could be taken back is the caller's to add, since only it
 * knows.
 */
function explainRefusedConsent(error: unknown, flow: SlackFlow, handoffs: CliHandoffs): unknown {
  if (!(error instanceof CommsError) || error.code !== 'LOOSENING_REFUSED' || flow.consent?.changes === undefined) {
    return error;
  }
  return new CommsError(
    'LOOSENING_REFUSED',
    `"${flow.alias}" changed after this was approved, so the sign-in was not saved`,
    {
      hint: `Nothing was saved for it. ${handoffSentence(
        handoffs.own([
          'workspace',
          ...(flow.expect ? ['reauth', flow.alias] : ['add', flow.alias]),
          '--mode',
          flow.mode,
        ]),
        (command) =>
          `Ask for the change again — ${command}, or the same tool from a chat — and approve what it shows now.`,
        { instead: 'Ask for the change again with the same tool from a chat, and approve what it shows now.' },
      )}`,
      details: { ...(error.details ?? {}), refused: error.message },
      cause: error,
    },
  );
}

function codeFromUrl(raw: string, flow: SlackFlow): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CommsError('USAGE', 'that is not the URL from the address bar', {
      hint: 'Paste the whole thing, starting `http://localhost:`.',
    });
  }
  // The same comparison the listener makes, rather than `!==`: one code path deciding `state` two different ways
  // is one of them being wrong later.
  if (!sameState(url.searchParams.get('state'), flow.state)) {
    throw new CommsError('USAGE', 'that URL is from a different sign-in', {
      hint: 'Paste the URL the browser landed on for this one.',
    });
  }
  const error = url.searchParams.get('error');
  if (error) throw slackDenied(error, url.searchParams.get('error_description') ?? undefined);
  const code = url.searchParams.get('code');
  if (!code) {
    throw new CommsError('USAGE', 'that URL carries neither a code nor an error', {
      hint: 'Paste the URL the browser landed on after approving.',
    });
  }
  return code;
}

function slackDenied(error: string, description?: string | undefined): CommsError {
  const slackError = safeSlackFailureText(error);
  const slackDescription = safeSlackFailureText(description);
  return new CommsError('AUTH_REQUIRED', `Slack did not grant access: ${displaySlackFailureText(slackError)}`, {
    hint: displaySlackFailureText(slackDescription) || 'Approve the app in Slack, leaving every permission ticked.',
    details: { slackError, ...(slackDescription ? { slackDescription } : {}) },
  });
}

/** Every profile refusal uses the original display snapshot; only validity comes from the live profile. */
async function profileFailure(
  context: SlackContext,
  flow: SlackFlow,
  code: 'AUTH_REQUIRED' | 'TRANSIENT',
  error?: unknown,
  description?: unknown,
): Promise<CommsError> {
  profileTargetFor(flow, await context.config(), context.handoffs);
  const profile = flow.profile as ProfileSlackTarget;
  const identity = `${displaySlackFailureText(profile.label)}; workspace ${displaySlackFailureText(profile.workspaceName)} (${profile.workspace}); ${profile.role} app, client id ${profile.clientId}.`;
  const slackError = displaySlackFailureText(error);
  const slackDescription = displaySlackFailureText(description);
  /*
   * Only when nothing came back. Slack refuses an organisation's undistributed app in the wrong workspace on its own
   * page and never redirects, so a browser signed in to another workspace ends here, not in a refusal — and the
   * administrator is the wrong person to send them to.
   */
  const otherWorkspace =
    code === 'TRANSIENT'
      ? " If Slack's page said invalid_team_for_non_distributed_app, the browser was signed in to another Slack workspace: sign in to the workspace named here in that browser, then start the sign-in again."
      : '';
  return new CommsError(
    code,
    `The sign-in did not complete. The person may have declined or the workspace may require an administrator to approve the app. ${wrapUntrusted(identity, { field: 'slack-signin-profile' })}`,
    {
      hint: `Ask the workspace administrator about this app, then start the sign-in again.${otherWorkspace}${slackError || slackDescription ? ` Slack reported: ${wrapUntrusted([slackError, slackDescription].filter(Boolean).join(': '), { field: 'slack-signin-error' })}` : ''}`,
    },
  );
}

async function listenerFailure(
  context: SlackContext,
  flow: SlackFlow,
  error: string,
  description?: string,
): Promise<string> {
  // A delayed callback cannot prove that this still is a profile sign-in after expiry or invalidation.
  if (!(await context.flows.peek(flow.flowId))?.profile) return 'The sign-in did not complete.';
  try {
    const failure = await profileFailure(context, flow, 'AUTH_REQUIRED', error, description);
    return `${failure.message} ${failure.hint ?? ''}`;
  } catch (failure) {
    return failure instanceof CommsError ? failure.message : 'The sign-in did not complete.';
  }
}

/**
 * The detached listener has done its job and nothing else will read from it, so it is asked to stop holding the port:
 * through its flow's stop file, which it watches, and it ends itself within a look or two. Never a signal (the owner's
 * decision, 2026-11-28): the pid the flow file holds may be another process's by now. One already gone reads nothing,
 * and the discard that follows takes the file. Asked before the discard, so the file never outlives its flow.
 */
async function askListenerToStop(context: SlackContext, flowId: string): Promise<void> {
  await askToStop(listenerStopFile(context.core.paths.stateDir, flowId));
}

/**
 * Exchange, check everything, and only then write anything down.
 *
 * The order matters and is the whole point of the function: `--mode read` is a guarantee about a token, and the
 * only moment it can be established is before the token is stored. Afterwards the label is a claim about
 * something nobody re-examined.
 */
/**
 * Whether the account or a later app move's ledger owns `ref`, read under the credentials lock after an uncertain
 * write. `unknown` when the configuration cannot be read at all, which must never be treated as `absent`.
 */
async function committed(
  context: SlackContext,
  accountId: string,
  ref: string,
): Promise<'present' | 'absent' | 'unknown'> {
  try {
    // By the new account's id, not by name: a rename in the same write — or since — must not read as absent.
    const config = await context.config();
    return findById(config, 'account', accountId)?.account.secretRef === ref ||
      config.pendingRevocations?.some((entry) => entry.ref === ref)
      ? 'present'
      : 'absent';
  } catch {
    return 'unknown';
  }
}

/** The original error, with the credential it may have left behind named — and deliberately not deleted. */
function keepAndReport(
  original: unknown,
  ref: string,
  handoffs: CliHandoffs,
  recovery?: { code: string; message: string },
): CommsError {
  const base = original instanceof CommsError ? original : new CommsError('UNEXPECTED', String(original));
  const ifGone = `if the workspace is not there, delete \`${ref}\` from your secret store.`;
  return new CommsError(base.code, base.message, {
    hint:
      `${base.hint ? `${base.hint} ` : ''}` +
      `${recovery ? 'Credential ownership could not be checked because the credentials lock could not be acquired. ' : ''}` +
      'Whether the sign-in was saved could not be confirmed, so the credential ' +
      `stored for it was kept rather than risk deleting a live one. ${handoffSentence(
        handoffs.own(['workspace', 'list']),
        (command) => `Run ${command}: ${ifGone}`,
        { instead: `Call slack_workspaces_list from a chat: ${ifGone}` },
      )}`,
    details: { possiblyStrandedSecretRef: ref, ...(recovery ? { recoveryError: recovery } : {}) },
    cause: original,
  });
}

/**
 * Takes back a credential that was stored for an attempt that then failed, and says so if it cannot.
 *
 * This used to be `delete().catch(() => undefined)`, and the commit that introduced it claimed the credential
 * "is deleted". It was deleted when the delete worked. When it did not — a keychain whose prompt is refused is
 * the realistic case — a live Slack token was left in the secret store under a reference nothing names, and
 * the only error anyone saw was the original one, which said nothing about it.
 *
 * So: one retry, because a keychain prompt dismissed by accident is common and a second chance is cheap; and
 * if that fails too, the original error comes back **with the stranded reference attached**, so the leak is
 * something a person is told about rather than something they would have to already know to look for.
 *
 * A `false` from `delete` is not a failure here. It means nothing was stored under that reference, and for a
 * rollback there is then nothing to take back.
 */
async function withdrawStaged(secrets: SecretStore, ref: string, original: unknown): Promise<unknown> {
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await secrets.delete(ref);
      return original;
    } catch (error) {
      last = error;
    }
  }
  const base = original instanceof CommsError ? original : new CommsError('UNEXPECTED', String(original));
  return new CommsError(base.code, base.message, {
    hint: `${base.hint ? `${base.hint} ` : ''}A credential stored for this attempt could not be removed: delete \`${ref}\` from your secret store.`,
    details: { strandedSecretRef: ref, cleanupError: (last as Error)?.message },
    cause: original,
  });
}

/**
 * Whether an account is still the one a reauth set out to renew: the same id, holding the credential it saw.
 *
 * A renewal keeps the account's id, so the id alone cannot tell this sign-in that another one landed first; the
 * credential can. A flow started by an earlier version recorded none, and is bound to the id alone.
 */
function stillRenewing(account: AccountConfig | undefined, flow: SlackFlow): account is AccountConfig {
  if (account?.platform !== 'slack') return false;
  const expected = flow.expect?.secretRef;
  return expected === undefined || account.secretRef === expected;
}

/** The workspace a reauth set out to renew, found by its id wherever it now lives — or a refusal. */
function renewing(context: SlackContext, config: Config, flow: SlackFlow): { alias: string; account: AccountConfig } {
  const found = flow.expect ? findById(config, 'account', flow.expect.accountId) : null;
  if (!found || !stillRenewing(found.account, flow)) {
    // The same refusal as the check inside the lock: the account this set out to renew is not the one there now —
    // renewed by another sign-in, or removed.
    throw new CommsError('CONFIG', `"${flow.alias}" changed while this sign-in was being completed`, {
      hint: listStep(context, (step) => `Check it with ${step}, then re-authorise if it is still yours.`),
    });
  }
  return found;
}

export async function completeSignIn(
  context: SlackContext,
  flowId: string,
  code: string,
  signal?: AbortSignal,
  /** Foreground interruption also cancels an already claimed callback; detached wait cancellation does not. */
  completionSignal?: AbortSignal,
): Promise<WorkspaceView> {
  // Claimed first, so two `--finish` calls cannot both spend one code. The claim is a file, so it is cleaned up
  // however this ends — the interactive path has no `--finish` above it to do that.
  const flow = await context.flows.claim(flowId, signal);
  try {
    /*
     * A new workspace that can post, finished without a person's consent — a flow started before this was gated, or
     * by something other than the CLI. Refused before the code is exchanged, so Slack never issues the token: the
     * configuration would refuse to record it anyway, but only after it existed.
     */
    if (!flow.expect && flow.mode === 'send' && !flow.consent?.paths.includes(`accounts.${flow.alias}.mode`)) {
      throw new CommsError(
        'LOOSENING_REFUSED',
        `connecting "${flow.alias}" able to post needs a person to confirm it`,
        {
          hint: handoffSentence(
            context.handoffs.own(['workspace', 'add', flow.alias, '--mode', 'send']),
            (command) =>
              `Start again with ${command}, or slack_workspace_add from a chat: both ask the person to approve it first.`,
            { instead: 'Start again with slack_workspace_add from a chat, which asks the person to approve it first.' },
          ),
        },
      );
    }
    if (flow.profile) profileTargetFor(flow, await context.config(), context.handoffs);
    // A client-secret sign-in sends the app's secret and no verifier; a PKCE one the verifier and no secret.
    const clientSecret = await clientSecretOf(context, flow);
    const exchanged = await context.exchange({
      client_id: flow.clientId,
      code,
      redirect_uri: flow.redirectUrl,
      ...(clientSecret === undefined ? { code_verifier: flow.verifier } : { client_secret: clientSecret }),
    });
    if (flow.profile) profileTargetFor(flow, await context.config(), context.handoffs);
    let token: ReturnType<typeof readExchange>;
    try {
      token = readExchange(exchanged, context.handoffs, flow.mode, {
        // A refusal says what fits the way this signed in: the secret typed again, or the app's PKCE setting.
        ...(clientSecret === undefined
          ? { auth: 'pkce' as const }
          : { auth: 'client-secret' as const, again: secretAgain(flow), refusedRedirect: pasteInstead(context, flow) }),
        // A refusal of the bot token names this app's own send manifest: PKCE off for a client-secret sign-in.
        manifest: sendManifestWords(flow),
      });
    } catch (error) {
      if (flow.profile && error instanceof CommsError && error.details) {
        throw await profileFailure(
          context,
          flow,
          'AUTH_REQUIRED',
          error.details.slackError,
          error.details.slackDescription,
        );
      }
      throw error;
    }

    const config = await context.config();
    /*
     * The alias is checked again here, not only when the sign-in started.
     *
     * Up to ten minutes pass in between, and `--finish` may run in a different process. Something else can
     * connect that name in the gap, and writing over it would not merely rename a workspace: the entry being
     * replaced carries the only reference to its credential, so the previous one would be stranded in the secret
     * store with nothing able to list, refresh or remove it.
     *
     * This is the cheap check on a snapshot. The one that actually holds is inside the config lock below —
     * everything read here can be stale by the time the write happens.
     */
    /*
     * A reauth is found by the account it set out to renew, not by the name it was started with: a migration between
     * starting and finishing renames every workspace, and the reauth should follow its workspace to the new name
     * rather than be refused for using the old one.
     */
    const existing = flow.expect ? renewing(context, config, flow) : undefined;
    if (!existing) checkAliasFree(config, flow.alias, context.handoffs);
    validateExchange({ token, mode: flow.mode, flow, config, existing, handoffs: context.handoffs });

    const at = context.now();
    /*
     * A new secret reference on a reauth, rather than overwriting the old one.
     *
     * Overwriting first would open a window where the configuration says `read` while the credential behind it
     * is whatever the new grant turned out to be. Staging the new one under its own reference, moving the
     * pointer in a single config write, and only then deleting the old, means the old credential is
     * authoritative until the exact moment the new one is.
     *
     * **The account keeps its id.** A renewal is the same person in the same workspace. `validateExchange` permits
     * an app change only for the exact profile target; the reference is what has to be new, not the account.
     * Minting an id for it, as this once did, moved everything filed under the old one out from under it: an MCP
     * server pinned to the workspace refused every call as "no longer connected" until it was restarted, and the
     * workspace's drafts and pending approvals belonged to nobody. Gmail's reauth keeps its inbox id for the same
     * reason. Connecting a workspace, even one removed a moment ago, is a new account with a new id.
     */
    const accountId = existing ? existing.account.id : newAccountId();
    const secretRef = existing ? renewedSecretRefFor(accountId) : secretRefFor(accountId);
    const secrets = await context.secrets();
    /*
     * The app's client secret, kept by the app's id once Slack has said which app this is (S1, revised) — or, on a
     * renewal, by the one the account records, which the exchange was just checked against. A secret typed for this
     * sign-in moves there below, now that Slack has accepted it; until now the app's slot held what it held before.
     */
    const appId = token.appId !== undefined && /^A[A-Z0-9]{2,20}$/.test(token.appId) ? token.appId : flow.expect?.appId;
    const keptSecretRef =
      flow.clientSecretRef === undefined
        ? undefined
        : appId !== undefined
          ? clientSecretRefFor(appId)
          : flow.clientSecretRef;
    // With no app to keep it by, the account would name this sign-in's own slot, which goes with its flow.
    if (keptSecretRef !== undefined && keptSecretRef === stagedClientSecretRefOf(flow)) {
      throw new CommsError(
        'AUTH_REQUIRED',
        "Slack did not say which app signed in, so its client secret can't be kept",
        {
          hint: 'Nothing was saved. Start the sign-in again.',
        },
      );
    }
    // A refresh token of an app that never enabled PKCE does not expire after 30 days.
    const refreshExpires = flow.clientSecretRef === undefined;
    /*
     * Who signed in, by their Slack name (account names design §3), asked once with the token just issued, before the one
     * write that saves it. Slack not saying is no name, never a failed sign-in; on a renewal the name kept stays.
     */
    const you = await context
      .signedInName?.({
        token: token.accessToken,
        userId: token.userId,
        scopes: token.scopes,
        signal:
          completionSignal === undefined
            ? AbortSignal.timeout(SIGNED_IN_NAME_TIMEOUT_MS)
            : AbortSignal.any([completionSignal, AbortSignal.timeout(SIGNED_IN_NAME_TIMEOUT_MS)]),
      })
      .catch(() => undefined);
    const account = accountFrom({
      token,
      mode: flow.mode,
      flow,
      accountId,
      now: at,
      secretRef,
      ...(flow.profile
        ? { provenance: { organisation: flow.profile.organisation, profileApp: flow.profile.role } }
        : {}),
      ...(keptSecretRef === undefined ? {} : { clientSecretRef: keptSecretRef }),
      you,
    });
    let written: AccountConfig = account;
    let writtenAlias = flow.alias;
    let replacedRef: string | undefined;
    let pendingRevocation: PendingRevocation | undefined;
    let configCommitted = false;
    let committedBeforeAbort = false;
    /*
     * Whether the person's interrupt came after the sign-in was saved: at the config write itself, or later, while the
     * old credential was being cleaned up or revoked. Asked when the result is built, so an interrupt during that
     * cleanup still reports the account as saved rather than as an ordinary success.
     */
    const savedBeforeInterrupt = (): boolean =>
      committedBeforeAbort || (configCommitted && completionSignal?.aborted === true);
    try {
      /*
       * The write is inside the boundary that takes it back, not before it.
       *
       * It used to sit one line above the `try`, on the reasoning that a write which failed had written nothing.
       * A keychain write is not like that: it cannot be cancelled, and it can finish *after* the store has
       * reported it timed out. Outside the boundary, that left a live token with no config entry and no error
       * naming it. Inside, the same withdrawal runs — and the keychain store refuses every call while such a
       * write is still in flight, so the withdrawal either fails loudly and names the reference, or runs after
       * the write has settled and is authoritative about it.
       */
      const stage = async () => {
        completionSignal?.throwIfAborted();
        await secrets.set(secretRef, serialiseBundle(bundleFrom(token, at, { refreshExpires })));
        // The secret Slack has just accepted, under the app's id before anything names it there: a first sign-in's, or
        // one a renewal typed again, which replaces the app's only now.
        if (clientSecret !== undefined && keptSecretRef !== undefined && keptSecretRef !== flow.clientSecretRef) {
          await secrets.set(keptSecretRef, clientSecret);
        }
      };
      // Detached finishers retain their existing staging/claim semantics. Foreground interruption fences both
      // writes under the credentials lock, including callbacks that already own their flow.
      if (!completionSignal) await stage();
      const switchAccount = async () => {
        if (completionSignal) await stage();
        /*
         * A sign-in that leaves the account unable to post deletes the app's bot token first, before anything says
         * `read` (design 2026-10-15 S1): on this machine, no stored token of a read workspace may post. Deleted, never
         * revoked — the token is the workspace's. If the delete fails nothing is saved, and the account is as it was.
         */
        if (existing && flow.mode !== 'send') await secrets.delete(botSecretRefFor(accountId));
        if (
          flow.transition === 'profile-app' &&
          existing &&
          (existing.account.oauthClientId !== account.oauthClientId ||
            existing.account.appId !== account.appId ||
            existing.account.profileApp !== account.profileApp)
        ) {
          const source = renewing(context, await context.config(), flow);
          secrets.invalidate(source.account.secretRef);
          const bundle = parseBundle(await secrets.get(source.account.secretRef), context.handoffs);
          if (!bundle)
            throw new CommsError('CONFIG', 'the source credential is missing; the profile sign-in was not saved');
          // An unresolved refresh can have issued replacement tokens that another process still holds because
          // persistence failed. Retiring only this stored marker would orphan those tokens and block settlement.
          // Keep the source account authoritative until its complete credential is durable again.
          if (bundle.state !== 'ready') {
            throw new CommsError(
              'TRANSIENT',
              'the source credential has an unresolved refresh; the app switch was not saved',
              {
                hint: 'Let the refresh finish, or restore secret-store access and retry from the session holding its result.',
              },
            );
          }
          pendingRevocation = createPendingRevocation({
            ref: source.account.secretRef,
            store: secrets.kind,
            workspace: source.account.workspace,
            createdAt: at.toISOString(),
            bundle,
          });
        }
        committedBeforeAbort = await writeWithConsent(
          context,
          flow,
          existing?.alias,
          () => writtenAlias,
          (current) => {
            completionSignal?.throwIfAborted();
            /*
             * The check that counts, because this one runs under the lock.
             *
             * Everything above was validated against a snapshot read before the network call. Two sign-ins
             * completing at once both pass those checks, both store a credential, and the second config write
             * simply overwrites the first — leaving a live Slack token that nothing names. So the assumption each
             * one made is re-stated here, where the file cannot move underneath it.
             */
            /*
             * The backend this credential went into must still be the one in force.
             *
             * `agentcomms secrets migrate` copies every credential to a new backend outside the lock and then
             * switches. A sign-in that picked its store before the switch and writes after it would put the token
             * in a backend nothing reads any more, and the config would name a credential the runtime cannot find.
             * The migration checks the same thing from its side; this is the half that belongs here.
             */
            if (secretsStoreOf(current) !== secrets.kind) {
              throw new CommsError('TRANSIENT', 'the secret store was changed while this sign-in was completing', {
                hint: 'Nothing was saved. Sign in again.',
              });
            }
            // Validate the bound target again under the lock. A concurrent first sign-in may have learned an app id.
            if (flow.profile) {
              validateExchange({
                token,
                mode: flow.mode,
                flow,
                config: current,
                existing: flow.expect ? renewing(context, current, flow) : undefined,
                handoffs: context.handoffs,
              });
            }
            const held = flow.expect ? findById(current, 'account', flow.expect.accountId)?.account : undefined;
            if (flow.expect) {
              /*
               * Compared against the flow, not against the snapshot read a moment ago.
               *
               * `existing` was read *after* the exchange and is as stale as everything else here. Comparing
               * against it only asks "has the alias changed since I looked", which two reauths of the same
               * account both answer yes to — so the second, started first and finishing second, would overwrite
               * a credential minted in between and strand it. `flow.expect` is what this sign-in set out to renew —
               * the account, and the credential it held — written before the browser opened and unchangeable since.
               * The credential is the half that answers now: a renewal keeps the id, so only the credential says
               * another one landed first.
               */
              if (!stillRenewing(held, flow)) {
                throw new CommsError('CONFIG', `"${flow.alias}" changed while this sign-in was being completed`, {
                  // `list`, not `show <the name it started with>`: after a migration that name is refused, so the
                  // command in the hint would answer with a second refusal rather than with the workspace.
                  hint: listStep(context, (step) => `Check it with ${step}, then re-authorise if it is still yours.`),
                });
              }
            } else {
              /*
               * The same checks `add` made before the network call, re-run where they hold.
               *
               * `held` alone is not the question. `checkAliasFree` also covers the `inboxes` map, which shares
               * one namespace with `accounts`, and `validateExchange` refuses the same workspace-and-person
               * under a second name — both of which a concurrent command can make true in the gap.
               */
              checkAliasFree(current, flow.alias, context.handoffs);
              validateExchange({ token, mode: flow.mode, flow, config: current, handoffs: context.handoffs });
            }
            /*
             * The grant owns what it sets; everything else carries over.
             *
             * `accountFrom` builds a record from the token alone, so writing it whole on a reauth threw away every
             * setting the person had made since — most importantly `sendPolicy`. An explicit `never` became the
             * default `chat`, and because reauth then rotated the account id, the loosening check read the result as
             * a brand-new account and asked nobody. Spreading the held record first keeps any field the grant does
             * not speak to, including fields a later version adds that this one has never heard of.
             */
            written = held && flow.expect ? { ...held, ...account, createdAt: held.createdAt } : account;
            // A read account names no bot user: its app's token was deleted above (S1).
            if (flow.mode !== 'send') {
              const { botUserId: _bot, ...unbotted } = written as SlackAccount;
              written = unbotted;
            }
            // Renewals use the secret only for the grant made with it: a PKCE sign-in's tokens renew without one.
            if (keptSecretRef === undefined) {
              const { clientSecretRef: _secret, ...pkce } = written as SlackAccount;
              written = pkce;
            }
            const next = flow.profile
              ? learnProfileSlackAppId(
                  current,
                  profileTargetFor(flow, current, context.handoffs),
                  token.appId as string,
                  context.handoffs,
                )
              : current;
            if (held && flow.expect) {
              /*
               * Under the key it has now, by the id it keeps.
               *
               * An own-app renewal follows a rename. A profile transition also binds the original alias, checked
               * above, so a rename invalidates that transition before anything is committed.
               */
              const renewed = findById(current, 'account', held.id);
              const key = renewed?.alias ?? flow.alias;
              writtenAlias = key;
              replacedRef = held.secretRef;
              return {
                ...next,
                accounts: { ...next.accounts, [key]: written },
                ...(pendingRevocation
                  ? { pendingRevocations: [...(next.pendingRevocations ?? []), pendingRevocation] }
                  : {}),
              };
            }
            writtenAlias = flow.alias;
            return { ...next, accounts: { ...next.accounts, [flow.alias]: written } };
          },
          completionSignal,
        );
        // The rename is the interruption boundary. After it, old-token revocation may already have effects:
        // finish/report that cleanup, never roll the committed transition back.
        configCommitted = true;
      };
      if (completionSignal || flow.transition === 'profile-app') {
        await withCredentialsLock(context.core.paths.configDir, switchAccount);
      } else await switchAccount();
    } catch (error) {
      /*
       * Look before undoing. A rejection does not mean the configuration was not written.
       *
       * `ConfigStore.update` commits its write atomically and *then* releases the lock in a `finally`; if that
       * release throws — a file Windows will not let go of — the call rejects with the write already in. Taking
       * the credential back then deletes the one the configuration now names, and turns a sign-in that worked
       * into a workspace with no token. So the configuration is read again first, and only a credential it does
       * not name in either the account or the pending ledger is withdrawn. The read and withdrawal share the
       * credentials lock, so another app move or migration cannot change ownership between them.
       * If it cannot even be read, nothing is deleted: a possible leftover is reported,
       * because the alternative risks deleting a live one.
       */
      let recoveryEntered = false;
      try {
        await withCredentialsLock(context.core.paths.configDir, async () => {
          recoveryEntered = true;
          const landed = await committed(context, accountId, secretRef);
          if (landed === 'unknown' || (landed === 'present' && completionSignal?.aborted && !configCommitted)) {
            throw keepAndReport(error, secretRef, context.handoffs);
          }
          if (landed === 'absent') {
            throw await withdrawStaged(secrets, secretRef, explainRefusedConsent(error, flow, context.handoffs));
          }
          if (landed === 'present') configCommitted = true;
        });
      } catch (recoveryError) {
        if (!recoveryEntered) {
          throw keepAndReport(error, secretRef, context.handoffs, {
            code: recoveryError instanceof CommsError ? recoveryError.code : 'UNEXPECTED',
            message: recoveryError instanceof Error ? recoveryError.message : String(recoveryError),
          });
        }
        throw recoveryError;
      }
      // 'present': the write is in and only the lock's cleanup failed. The sign-in worked; carry on as it did.
    }

    /*
     * Ordinary same-app renewals remove the superseded credential last. Profile app switches instead retain it
     * in the durable ledger until both revokes finish, and return cleanup state without failing the saved sign-in.
     *
     * The swallow is deliberate and bounded. By this point the configuration already points at the new
     * credential, so the workspace works; throwing here would report a failure for a sign-in that worked and
     * send somebody to do it again. What is left behind if the delete fails — a keychain that prompts and is
     * refused is the only realistic way — is one Slack user token whose access half expires in twelve hours and
     * whose refresh half Slack expires thirty days after issue. It cannot be renewed, because nothing knows its
     * reference any more.
     *
     * That bound is the whole justification. A credential that did *not* expire on its own would have to be
     * reported rather than dropped.
     */
    /*
     * The send app's bot token, kept once the sign-in that issued it is saved (design 2026-10-15 S1) — after, so a
     * sign-in refused at its write leaves no bot token behind, named by nothing. If this one write fails, the sign-in
     * still stands, and its posts go out as the person, labelled, until it signs in again; the result says so.
     */
    let appTokenUnsaved: string | undefined;
    if (flow.mode === 'send' && token.bot) {
      try {
        const current = await context.secrets();
        await current.set(
          botSecretRefFor(accountId),
          serialiseBundle(botBundleFrom(token.bot, at, { refreshExpires })),
        );
      } catch (error) {
        appTokenUnsaved = `the app's token could not be stored (${safeSlackFailureText((error as Error).message)}), so posts go out as you, labelled, until this workspace signs in again`;
      }
    }
    const withApp = (view: WorkspaceView): WorkspaceView =>
      appTokenUnsaved === undefined ? view : { ...view, appTokenUnsaved };
    // The credential of the row this write actually replaced, read under the lock — not the snapshot's.
    const previousRef = replacedRef ?? existing?.account.secretRef;
    if (pendingRevocation) {
      let cleanup: WorkspaceView['cleanup'];
      try {
        cleanup = await revokePendingEntry(context, pendingRevocation.ref);
      } catch (error) {
        // One token may already have reached a durable final state before its pair's cleanup failed.
        const saved = await context.config().then(
          (config) => config.pendingRevocations?.find((entry) => entry.ref === pendingRevocation?.ref),
          () => undefined,
        );
        cleanup = pendingRevocationResult(saved ?? pendingRevocation, false, {
          code: error instanceof CommsError ? error.code : 'UNEXPECTED',
          message: 'the app switch was saved; its old credential remains pending cleanup',
        });
      }
      return withApp({
        ...finishedViewOf(writtenAlias, written, flow.profile?.label),
        ...(savedBeforeInterrupt() ? { committedBeforeAbort: true as const } : {}),
        cleanup,
      });
    }
    if (previousRef && previousRef !== secretRef) {
      await secrets.delete(previousRef).catch(() => undefined);
    }

    const view = withApp(finishedViewOf(writtenAlias, written, flow.profile?.label));
    return savedBeforeInterrupt() ? { ...view, committedBeforeAbort: true } : view;
  } finally {
    // Only the owner may stop the listener or discard the flow; a cancelled or losing finisher does neither.
    await askListenerToStop(context, flowId);
    // The result was built before this deletion; an interrupt here leaves the saved sign-in and its result accurate.
    await context.flows.discard(flowId);
    // A secret typed for this sign-in, kept apart until Slack accepted it: moved by now, or not needed. The discard just
    // above takes it too; this is for a record it could not read.
    await discardPendingSecret(context, flow);
  }
}

/**
 * What a finished sign-in returns: the workspace as `workspace show` gives it, and — when Slack granted no
 * `users:read.email` — why, by the account's kind (Discover people design §4). Not a refusal: the sign-in is saved and
 * the workspace reads and posts as before; only people's emails are missing. A person's own app asks for the scope
 * once its manifest is saved with it (`APP_NOT_UPDATED`); an organisation profile's app once its administrator has
 * updated it, for everyone (`ORGANISATION_APP`).
 */
function finishedViewOf(alias: string, account: AccountConfig, profileLabel: string | undefined): WorkspaceView {
  const view = viewOf(alias, account, profileLabel);
  if (view.emails) return view;
  return { ...view, emailsReason: account.organisation ? 'ORGANISATION_APP' : 'APP_NOT_UPDATED' };
}

/**
 * The app's client secret, for a client-secret sign-in — or undefined for a PKCE one. Read from the secret store, where
 * the start put it; one that is gone is a refusal, never a sign-in attempted without it.
 */
async function clientSecretOf(context: SlackContext, flow: SlackFlow): Promise<string | undefined> {
  if (flow.clientSecretRef === undefined) return undefined;
  const secrets = await context.secrets();
  secrets.invalidate(flow.clientSecretRef);
  const secret = await secrets.get(flow.clientSecretRef);
  if (secret === null || secret === '') {
    throw new CommsError('AUTH_REQUIRED', "the app's client secret is not stored on this machine any more", {
      hint: 'Nothing was saved. Start the sign-in again with --with-client-secret, and type the secret when asked.',
    });
  }
  return secret;
}

/**
 * Deletes the secret a person typed for this sign-in, kept in its own slot, once its flow is over — also when the flow
 * was never saved, which the flow store's own discard cannot see. One kept by the app's id stays.
 */
async function discardPendingSecret(context: SlackContext, flow: SlackFlow): Promise<void> {
  const staged = stagedClientSecretRefOf(flow);
  if (staged === undefined) return;
  await (await context.secrets()).delete(staged).catch(() => undefined);
}

/**
 * The words, after the program, of the command that signs in again with the app's client secret typed afresh: the
 * workspace's own renewal, or the connection this sign-in started — for a refusal of the secret to name (`readExchange`).
 */
function secretAgain(flow: SlackFlow): string[] {
  if (flow.expect) return ['workspace', 'reauth', flow.alias, '--mode', flow.mode, '--with-client-secret'];
  return [
    'workspace',
    'add',
    flow.alias,
    '--mode',
    flow.mode,
    '--client-id',
    flow.clientId,
    '--port',
    String(flow.port),
    '--with-client-secret',
  ];
}

/**
 * What to do when Slack refuses a client-secret sign-in's `localhost` redirect: sign in with PKCE, which Slack takes on
 * `localhost`, and paste the app's bot token once — the plain way round a redirect Slack wants on HTTPS (§10).
 */
function pasteInstead(context: SlackContext, flow: SlackFlow): string {
  const bot = handoffSentence(
    context.handoffs.own(['workspace', 'bot', flow.alias]),
    (command) => `then give it its bot token once with ${command}`,
    { instead: "then give it its bot token once with the Slack CLI's workspace bot, at a terminal" },
  );
  return `Slack would not take the localhost redirect for an app signing in with its client secret. Sign in the usual way — the same command without --with-client-secret, through an app with PKCE on — and ${bot}.`;
}
