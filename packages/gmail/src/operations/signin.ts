import { type ChildProcess, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  askToStop,
  CommsError,
  childEnvironment,
  findById,
  type GatedChange,
  handoffSentence,
  handoffSentenceToFill,
  lookupName,
  readWholeNumber,
  requireInbox,
  wholeNumber,
} from '@agentcomms/core';
import type { OAuthFlow, RegistrationIntent } from '../auth/flows.ts';
import { aboutFlow, FLOW_TTL_MS, listenerStopFile } from '../auth/flows.ts';
import { startLoopback } from '../auth/loopback.ts';
import { buildAuthUrl, newPkce, newState, oauthError } from '../auth/oauth.ts';
import { capabilitiesOf, scopesFor, TIERS, type Tier, tierOf } from '../auth/scopes.ts';
import type { GmailContext } from '../context.ts';
import { orgUpdateHint } from '../handoffs.ts';
import { chooseClientForNewInbox, type GmailClientChoice } from './client-choice.ts';
import { type ConsentResult, completeConsent } from './consent.ts';
import { requireNewInboxName } from './inbox-names.ts';
import { setupClientChoiceNeedsMailbox } from './setup.ts';

/**
 * How long a detached sign-in waits for its listener to say it is ready. Thirty seconds, not ten: starting a process on
 * a busy machine, or a slow Windows one, took longer than ten, and a listener that was merely slow was killed and its
 * sign-in thrown away. It bounds only how long a listener that will never report is waited for. Slack's is the same.
 */
const LISTENER_START_MS = 30_000;

export interface StartOptions {
  mode: 'add' | 'reauth';
  alias: string;
  tier?: string | undefined;
  contacts?: boolean | undefined;
  client?: string | undefined;
  /** The address this sign-in must turn out to be. Refused afterwards if it is not. */
  email?: string | undefined;
  hostedDomain?: string | undefined;
  /**
   * A fixed loopback port, for a network where only some ports are free — as given, and checked here by
   * {@link checkedPort} for both surfaces. Any free one when left out, or 0.
   */
  port?: unknown;
  /** Command used to start the detached listener; tests point it at the source entry. */
  listenerCommand?: { command: string; args: string[] } | undefined;
  /** False keeps the listener in this process (the interactive flow, which waits). */
  detached?: boolean | undefined;
  /** Recorded in the flow for the finish to take up: see `OAuthFlow.registerWith`. Only `setup` passes it. */
  registerWith?: RegistrationIntent | undefined;
  /**
   * Preserve setup's pre-profile client rule when no active Gmail profile participates: an explicit client, or the
   * first registered client. Other callers always use the §D6 chooser.
   */
  setupWithoutGmailProfile?: boolean | undefined;
}

export interface StartedSignIn {
  flowId: string;
  authUrl: string;
  redirectUri: string;
  expiresAt: string;
  /**
   * The address this sign-in is bound to, when one was named.
   *
   * Absent means nothing checks which account consents, and the caller is told so — the link is a one-time
   * capability that has just been printed somewhere.
   */
  expectedEmail?: string | undefined;
  /** Present only for an in-process flow: resolves when the browser comes back. */
  listener?: { result: Promise<ConsentResult>; close(): Promise<void> } | undefined;
}

function parseTier(value: string | undefined, fallback: Tier = 'organize'): Tier {
  if (value === undefined) return fallback;
  if ((TIERS as readonly string[]).includes(value)) return value as Tier;
  throw new CommsError('USAGE', `"${value}" is not a permission tier`, {
    hint: `Use one of: ${TIERS.join(', ')}.`,
  });
}

const TIER_RANK: Readonly<Record<Tier, number>> = { read: 0, draft: 1, organize: 2 };

/** What each tier lets an agent do to a mailbox, in the words a person approving a wider one reads. */
const TIER_ABILITY: Readonly<Record<Tier, string>> = {
  read: 'read its mail',
  draft: 'read its mail and write drafts',
  organize: 'read its mail, write drafts, and label, archive and bin messages',
};

/**
 * Re-authorising a mailbox, as one change both surfaces run through core's flow.
 *
 * Renewing a grant, or narrowing one, gives an agent nothing it did not have, and starts at once. Asking Google for
 * more than the mailbox holds now — a wider tier, or the address book it does not have — is a widening: the person
 * approves it before the sign-in link exists, because once Google's consent screen is clicked through the token
 * can do it, and nothing afterwards takes that back. The config store does not measure a tier, so the widening is
 * stated as the change's effect, and the preview says what the mailbox will be able to do.
 *
 * Measured against what the grant actually holds (`grantedScopes`), not the tier recorded beside it: somebody who
 * unticked a box on the consent screen has a narrower mailbox than its label, and asking for the box again asks for
 * something it does not have.
 */
export function inboxReauthChange(
  context: GmailContext,
  options: Omit<StartOptions, 'mode'>,
): GatedChange<StartedSignIn> {
  // Before anything is planned or approved: a port that is not one would only fail once the sign-in was started.
  checkedPort(options.port, context.surface);
  return {
    plan: (config) => {
      const inbox = requireInbox(config, options.alias);
      const recorded = (TIERS as readonly string[]).includes(inbox.tier) ? (inbox.tier as Tier) : undefined;
      const has = tierOf(inbox.grantedScopes) ?? recorded ?? 'read';
      // The same defaults `startSignIn` applies, so what is approved is what the link will ask for.
      const asks = parseTier(options.tier, recorded ?? 'organize');
      const hadContacts = capabilitiesOf(inbox.grantedScopes).has('contacts');
      const addsContacts = (options.contacts ?? inbox.contacts) && !hadContacts;
      const widens = TIER_RANK[asks] > TIER_RANK[has] || addsContacts;
      const client = options.client ?? inbox.client;
      return {
        inbox: options.alias,
        before: config,
        after: config,
        summary: widens
          ? `Let ${options.alias} do more: ${has}${hadContacts ? ' and contacts' : ''} → ${asks}${addsContacts || hadContacts ? ' and contacts' : ''}`
          : `Sign in to ${options.alias} again`,
        effects: widens
          ? [
              `signs in to Google again as ${inbox.email}, through the OAuth client "${client}", and asks for ${asks} access${addsContacts ? ' and the address book' : ''}: an agent will be able to ${TIER_ABILITY[asks]}${addsContacts || hadContacts ? ', and search the address book' : ''}`,
            ]
          : [],
      };
    },
    apply: () => startSignIn(context, { ...options, mode: 'reauth' }),
  };
}

/**
 * Starts a sign-in and returns the link to open. The listener that catches Google's redirect runs in a **detached**
 * child process, because the agent that runs this command usually cannot wait: its shell is killed long before a
 * person has read a consent screen. `--finish` then collects the result.
 */
export async function startSignIn(context: GmailContext, options: StartOptions): Promise<StartedSignIn> {
  const port = checkedPort(options.port, context.surface);
  const config = await context.config();
  // Resolved per mode, below, and deliberately not before: adding an inbox has no inbox to ask, but re-authorising
  // one does, and `Object.keys(config.clients)[0]` is insertion order rather than an answer to the question.
  let clientName = options.client ?? Object.keys(config.clients)[0] ?? 'default';
  let choice: GmailClientChoice | undefined;

  let tier = parseTier(options.tier);
  let contacts = options.contacts ?? true;
  // Without `--email` nothing binds the consent to an intended account, and the consent URL is printed — into an
  // agent's transcript, among other places. Anyone who reads it can open it, consent with **their own** Google
  // account, and the listener will accept the code: the `state` and the PKCE challenge are the ones we issued.
  // The result names the address that was actually connected, which is the only thing standing between that and a
  // silently wrong mailbox, so the caller is told to pass `--email` when it can.
  let expect: OAuthFlow['expect'] = { email: options.email };
  if (options.mode === 'reauth') {
    const inbox = requireInbox(config, options.alias);
    // **The inbox's own client, not the first one in the file.** A re-consent has to go through the OAuth client the
    // inbox was registered against, or the code is exchanged with the wrong client's secret and the refresh token
    // that comes back is issued to a client the registry row does not name. The tool prints the path into this
    // itself: `import-legacy` registers the legacy client as `imported` and then tells the user to run
    // `agent-gmail inbox reauth <alias> --start`, so anyone who already had a `default` client re-consented through
    // `default` — which is first by insertion order — while the inbox said `imported`.
    clientName = options.client ?? inbox.client;
    tier = parseTier(
      options.tier,
      (TIERS as readonly string[]).includes(inbox.tier) ? (inbox.tier as Tier) : 'organize',
    );
    contacts = options.contacts ?? inbox.contacts;
    expect = { email: options.email ?? inbox.email, sub: inbox.sub, inboxId: inbox.id };
    choice =
      chooseClientForNewInbox(config, {
        alias: options.alias,
        email: expect.email,
        client: clientName,
        handoffs: context.handoffs,
      }) ?? undefined;
  } else {
    // Before the browser opens, not only when it comes back: a name the file cannot take would otherwise be refused
    // after the person has already been through Google's consent screens.
    requireNewInboxName(config, options.alias, undefined, context.handoffs);
    // Setup's earlier snapshot says only that this is a setup flow. The freshly loaded configuration decides the
    // route in both directions: a newly active Gmail generation must enter §D6, and a deactivated last generation
    // must return to main's ordinary first-client rule. Inbox-add callers omit the flag and always use §D6.
    const ordinarySetupChoice =
      options.setupWithoutGmailProfile !== undefined && !setupClientChoiceNeedsMailbox(config);
    if (!ordinarySetupChoice) {
      choice =
        chooseClientForNewInbox(config, {
          alias: options.alias,
          email: options.email,
          client: options.client,
          handoffs: context.handoffs,
        }) ?? undefined;
      if (!choice) throw new CommsError('UNEXPECTED', 'inbox add did not choose a Google client');
      clientName = choice.name;
    }
  }

  const client = await context.client(clientName);
  if (choice && client.clientId !== choice.clientId) {
    throw new CommsError('CONFIG', `the OAuth client "${clientName}" changed after it was selected for this sign-in`, {
      hint: choice.organisation
        ? orgUpdateHint(context.handoffs, choice.organisation, ', then start the sign-in again.')
        : 'Choose the client again, then start the sign-in again.',
    });
  }
  expect = {
    ...expect,
    clientId: choice?.clientId ?? client.clientId,
    ...(choice?.organisation && choice.generation
      ? {
          generation: {
            organisation: choice.organisation,
            name: choice.generation.name,
            active: choice.activeGeneration === true,
            forOtherAddresses: choice.forOtherAddresses === true,
          },
        }
      : {}),
  };
  const pkce = newPkce();
  const scopes = scopesFor(tier, contacts);
  const flow = await context.flows.create({
    mode: options.mode,
    alias: options.alias,
    clientName,
    tier,
    contacts,
    scopes,
    state: newState(),
    codeVerifier: pkce.verifier,
    // Filled in once the listener has a port; a flow is never usable before that.
    redirectUri: '',
    port: 0,
    expect,
    // Only when asked for, so a flow started any other way is written exactly as it always was.
    ...(options.registerWith ? { registerWith: options.registerWith } : {}),
  });

  const started =
    options.detached === false
      ? await startInProcess(context, flow, port)
      : await startDetached(context, flow, options, port);

  const authUrl = buildAuthUrl({
    client: { clientId: client.clientId, clientSecret: '' },
    endpoints: context.endpoints,
    redirectUri: started.redirectUri,
    scopes,
    state: flow.state,
    codeChallenge: pkce.challenge,
    loginHint: expect.email,
    hostedDomain: options.hostedDomain,
  });

  return {
    flowId: flow.flowId,
    expectedEmail: expect.email,
    authUrl,
    redirectUri: started.redirectUri,
    expiresAt: flow.expiresAt,
    listener: started.listener,
  };
}

async function startInProcess(
  context: GmailContext,
  flow: OAuthFlow,
  port: number | undefined,
): Promise<{ redirectUri: string; listener: StartedSignIn['listener'] }> {
  const listener = await startLoopback({
    state: flow.state,
    port,
    timeoutMs: Date.parse(flow.expiresAt) - context.now().getTime(),
    about: aboutFlow(flow),
  });
  await context.flows.patch(flow.flowId, { redirectUri: listener.redirectUri, port: listener.port });
  const result = (async (): Promise<ConsentResult> => {
    const outcome = await listener.result;
    await listener.close();
    if ('timeout' in outcome) {
      await context.flows.discard(flow.flowId);
      throw new CommsError('AUTH_REQUIRED', 'nobody finished signing in within ten minutes');
    }
    if ('error' in outcome) {
      await context.flows.discard(flow.flowId);
      throw oauthError(outcome.error, outcome.description, context.handoffs);
    }
    const claimed = await context.flows.claim(flow.flowId);
    try {
      return await completeConsent(context, claimed, outcome.code);
    } finally {
      await context.flows.discard(flow.flowId);
    }
  })();
  return { redirectUri: listener.redirectUri, listener: { result, close: () => listener.close() } };
}

/** Starts the listener in a detached child and waits only for it to report the port it bound. */
async function startDetached(
  context: GmailContext,
  flow: OAuthFlow,
  options: StartOptions,
  port: number | undefined,
): Promise<{ redirectUri: string; listener: undefined }> {
  const entry = options.listenerCommand ?? (await defaultListenerCommand());

  /*
   * The listener's stderr goes to a file, not to ours.
   *
   * Inheriting it meant this detached child held our stderr open for as long as it waited for the browser — up to
   * ten minutes. A caller that piped the command anywhere (`inbox add --start | tee setup.log`, or any wrapper
   * that captures output) then hung on a command that had already printed everything it was going to print and
   * exited. The output was complete and the process was gone; only the inherited descriptor was still open.
   *
   * Dropping it entirely would be the smaller change, but a listener that fails after it reported ready — a port
   * taken, a redirect that never arrives — would then fail silently. So it is redirected rather than discarded,
   * and `doctor` can point at the file.
   */
  const logPath = join(context.core.paths.stateDir, 'flows', `${flow.flowId}.log`);

  let child: ReturnType<typeof spawn>;
  let spawnFailure: Error | null = null;
  try {
    await mkdir(dirname(logPath), { recursive: true });
    const log = await open(logPath, 'a');
    try {
      child = spawn(entry.command, [...entry.args, 'oauth-listen', flow.flowId], {
        detached: true,
        // An IPC channel only for the "ready" message: nothing else passes between the processes.
        stdio: ['ignore', 'ignore', log.fd, 'ipc'],
        // On Windows the listener is also told never to take a program from its current folder.
        env: childEnvironment({ ...process.env, ...listenerEnv(context, port) }),
      });
      // Attached before the next `await`, not after it. `spawn` reports a missing or unexecutable command on the
      // following tick, which lands in the middle of `log.close()` — and an 'error' event with no listener is
      // thrown by Node as an uncaught exception, past every catch here including the one that discards the flow.
      child.once('error', (error: Error) => {
        spawnFailure = error;
      });
    } finally {
      // The child holds its own duplicate of the descriptor; ours would otherwise keep the file open for this
      // process's lifetime, which is the same class of leak this whole change is about.
      await log.close();
    }
    if (spawnFailure) throw spawnFailure;
  } catch (error) {
    // The flow record, with its PKCE verifier, was written before any of this. A failure here — no permission to
    // create the log, no descriptors left, a spawn that throws outright — would otherwise leave it on disk with
    // no listener and no command that can finish it, and the next run would not know it was dead.
    await context.flows.discard(flow.flowId);
    throw new CommsError('UNEXPECTED', `the sign-in listener could not be started: ${(error as Error).message}`, {
      hint: onATerminal(context),
      cause: error,
    });
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('the sign-in listener did not start within thirty seconds')),
        LISTENER_START_MS,
      );
      child.once('message', (message: { type?: string; error?: string }) => {
        clearTimeout(timer);
        if (message?.type === 'ready') resolve();
        else reject(new Error(message?.error ?? 'the sign-in listener could not start'));
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`the sign-in listener stopped before it was ready (exit ${code})`));
      });
    });
  } catch (error) {
    child.kill();
    await context.flows.discard(flow.flowId);
    throw new CommsError('UNEXPECTED', String((error as Error).message), {
      hint: onATerminal(context),
      cause: error,
    });
  }

  detachListener(child);
  const updated = await context.flows.get(flow.flowId);
  return { redirectUri: updated.redirectUri, listener: undefined };
}

/**
 * Lets the listener outlive this process, whoever closed the channel first.
 *
 * The listener disconnects itself straight after saying it is ready, so by the time this runs the channel may
 * already be closed from the other end — and `disconnect()` on a closed channel throws. It did, on a busy machine:
 * a pause of a few tens of milliseconds between "ready" and here was enough, every time, and a sign-in whose
 * listener was alive and waiting for the browser was reported as an unexpected failure.
 */
export function detachListener(child: Pick<ChildProcess, 'connected' | 'disconnect' | 'unref'>): void {
  if (child.connected) child.disconnect();
  child.unref();
}

function listenerEnv(context: GmailContext, port: number | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    AGENT_COMMS_CONFIG_DIR: context.core.paths.configDir,
    AGENT_COMMS_STATE_DIR: context.core.paths.stateDir,
  };
  if (context.env.AGENT_COMMS_GOOGLE_ROOT_URL) {
    env.AGENT_COMMS_GOOGLE_ROOT_URL = context.env.AGENT_COMMS_GOOGLE_ROOT_URL;
  }
  if (port !== undefined) env.AGENT_COMMS_LOOPBACK_PORT = String(port);
  return env;
}

export interface ListenerEntry {
  command: string;
  args: string[];
}

/**
 * The command that can run `oauth-listen`, resolved from this module rather than from `process.argv[1]`.
 *
 * `process.argv[1]` is whatever binary happens to be running, and only one of them understands the hidden
 * listener mode. Started as `agent-gmail` it is the CLI, which does. Started as `agent-gmail-mcp` — the packaged
 * standalone server, and how most people run it — it is a different entry with no `oauth-listen` command at all,
 * so the sign-in failed before it could return a URL. Under a test runner it is the test file.
 *
 * This package's own CLI is the thing that answers, wherever it is. The same reasoning, and nearly the same code,
 * is in `mcp/install.ts`; the lesson had been learned once already and not carried here.
 *
 * The search is separated from where it searches *from* so a test can put it in a layout that does not exist on
 * this machine — the packed one, `node_modules/@agentcomms/gmail/dist/`, being the layout this got wrong.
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
  // A last resort rather than a failure: in a layout none of the above matches, the running entry is the best
  // guess there is, and it is what this always used.
  const entry = process.argv[1];
  if (!entry) throw new CommsError('UNEXPECTED', 'cannot work out how to start the sign-in listener');
  return { command: process.execPath, args: [entry] };
}

export interface FinishOptions {
  flowId: string;
  /**
   * Refuse a flow that is not this kind.
   *
   * A flow id is the only thing `finish` needs, and the two kinds do very different things: an `add` creates a
   * mailbox, a `reauth` re-points an existing one at a possibly different client and tier. The MCP surface is
   * allowed the first and not the second, and without this it could finish a `reauth` the CLI had started —
   * changing a mailbox somebody else was in the middle of re-authorising, through a tool whose whole permission
   * to exist is that it only ever adds.
   *
   * The CLI sets it to its own subcommand, so `inbox add --finish` cannot quietly complete a reauth. Every finish
   * command this package prints names the flow's own mode, so nothing it tells anybody to type is refused.
   */
  onlyMode?: 'add' | 'reauth' | undefined;
  /**
   * Refuse a flow for a different mailbox.
   *
   * `--finish` takes a flow id and used to ignore a name given beside it, so `inbox reauth acme/gmail --finish …`
   * finished whatever that flow was — possibly connecting a different mailbox — while the person who typed it
   * believed they had re-authorised the one they named. A name is optional, and the printed commands omit it; one
   * that is given has to be the flow's.
   */
  onlyAlias?: string | undefined;
  /** The address bar URL, pasted back on a machine with no browser of its own. */
  url?: string | undefined;
  /**
   * How long to wait for the detached listener, in seconds, as given — `--wait`'s text or the tool's number — and
   * checked here, by {@link checkedWait}, for both surfaces. Sixty when left out.
   */
  waitSeconds?: unknown;
  pollMs?: number;
  /**
   * Stops the wait when whoever asked has gone — an MCP client that gave up on the call.
   *
   * A wait nobody is listening for must not go on to claim the grant when it arrives: the result would reach nobody,
   * and the next finish would find the sign-in already gone. Stopping leaves the flow exactly as a timed-out wait
   * does, ready to be finished again.
   */
  signal?: AbortSignal | undefined;
}

/**
 * The loopback port a sign-in listens on, checked rather than coerced: a whole number from 0 to 65535, where 0 — as
 * leaving it out — is any free port.
 *
 * `--port` was `Number.parseInt`, so `--port abc` was NaN: the detached listener read that as no port and took any
 * free one, and a person who had opened one port in a firewall got a link to another. `--port 70000` reached the
 * listener and failed there as an unexpected error. The tool's schema took any whole number. One check for both
 * surfaces now, naming the option as each spells it.
 */
export function checkedPort(raw: unknown, surface: 'cli' | 'mcp'): number | undefined {
  return wholeNumber(raw, {
    name: surface === 'mcp' ? 'port' : '--port',
    min: 0,
    max: 65535,
    hint: 'A loopback port, from 1 to 65535; 0, or leaving it out, lets the system pick a free one.',
  });
}

/** The longest a finish waits for the browser: the sign-in's own life, since nothing can arrive after it ends. */
export const MAX_WAIT_SECONDS: number = FLOW_TTL_MS / 1000;

/**
 * How long a finish waits when nothing says otherwise, and the `--wait` every finish command printed here carries.
 *
 * One number, because there were two: `setup` handed off `--wait 120` while `inbox add --start` and the "nobody has
 * finished yet" hint said 60, for the same command finishing the same kind of sign-in. Sixty, because many agent
 * shells stop a command at 120 seconds, and a finish that is stopped says nothing at all.
 */
export const FINISH_WAIT_SECONDS = 60;

/**
 * How long `--finish` or `gmail_inbox_finish` waits for the browser, checked rather than coerced.
 *
 * `--wait` was `Number.parseInt`, so `--wait abc` was NaN — a deadline no clock reaches, and a finish that waited for
 * ever on a sign-in that lasts ten minutes — and `--wait 12abc` was twelve. The tool's schema held its wait to 0–600
 * and the command held nothing. One check for both surfaces now: whole seconds, from 0 (look once and report) to the
 * sign-in's own life, and anything else refused as USAGE with the range named, before anything is read.
 */
export function checkedWait(raw: unknown, surface: 'cli' | 'mcp'): number {
  const given = raw ?? FINISH_WAIT_SECONDS;
  // Digits, or a whole number: read as every number option is (core's `readWholeNumber`).
  const seconds = readWholeNumber(given);
  if (Number.isNaN(seconds) || seconds < 0 || seconds > MAX_WAIT_SECONDS) {
    throw new CommsError('USAGE', `"${String(given)}" is not a wait`, {
      hint:
        surface === 'mcp'
          ? `A whole number of seconds from 0 to ${MAX_WAIT_SECONDS}: a sign-in lasts ten minutes, so there is nothing to wait for after that. A client that gives up on a call sooner can call gmail_inbox_finish again.`
          : `A whole number of seconds from 0 to ${MAX_WAIT_SECONDS}. A sign-in lasts ten minutes, so there is nothing to wait for after that.`,
    });
  }
  return seconds;
}

/** A finished sign-in: the mailbox as it was saved, and the registration its flow carried, when it carried one. */
export interface FinishedSignIn extends ConsentResult {
  /**
   * What `setup --mcp-client` asked for when it handed this sign-in off: see `OAuthFlow.registerWith`.
   *
   * Only data. Registering is a change of its own, approved on its own, and each surface takes it up its own way:
   * `inbox add --finish` through the change `mcp install` runs, and `gmail_inbox_finish` by naming the core server's
   * `comms_server_install`, since this server has no tool that registers. Absent when the flow carried none, which
   * leaves the result exactly as it was.
   */
  registerWith?: RegistrationIntent | undefined;
}

/**
 * Completes a sign-in exactly once. A wait that times out leaves the flow alone, so the user can run `--finish`
 * again; only an answer from the browser claims it.
 */
export async function finishSignIn(context: GmailContext, options: FinishOptions): Promise<FinishedSignIn> {
  // Checked before anything is read: a wait that is not one is refused whatever the flow, and leaves it as it was.
  const waitSeconds = checkedWait(options.waitSeconds, context.surface);
  const flow = await context.flows.get(options.flowId);
  if (options.onlyMode && flow.mode !== options.onlyMode) {
    const wanted = options.onlyMode === 'add' ? 'a new mailbox' : 're-authorising an existing mailbox';
    throw new CommsError(
      'USAGE',
      `that sign-in is ${flow.mode === 'reauth' ? 're-authorising an existing mailbox' : 'a new mailbox'}, and this can only finish ${wanted}`,
      {
        hint: handoffSentence(
          context.handoffs.own(['inbox', flow.mode, '--finish', options.flowId]),
          (command) => `Finish it where it was started: ${command}.`,
        ),
      },
    );
  }

  if (options.onlyAlias !== undefined) {
    /*
     * The same mailbox, not the same spelling.
     *
     * A reauth is bound to an inbox id and writes by it, so the name given is resolved to the mailbox it names now
     * and compared by id. Comparing strings refused the current name of a mailbox renamed since the sign-in began,
     * and — worse, under version 1, where a name can be given to another mailbox — accepted the old name while the
     * write went to the original. An add has no id yet: its name is the one it will create, so that is compared as
     * written.
     */
    const expected = flow.mode === 'reauth' ? flow.expect.inboxId : undefined;
    const config = expected === undefined ? null : await context.config();
    const named = config ? lookupName(config, 'inbox', options.onlyAlias) : undefined;
    const same = expected === undefined ? flow.alias === options.onlyAlias : named?.id === expected;
    if (!same) {
      const current = config && expected ? (findById(config, 'inbox', expected)?.alias ?? flow.alias) : flow.alias;
      throw new CommsError('USAGE', `that sign-in is for "${current}", not "${options.onlyAlias}"`, {
        hint: handoffSentence(
          context.handoffs.own(['inbox', flow.mode, '--finish', options.flowId]),
          (command) => `Finish it without a name — ${command} — or start a sign-in for "${options.onlyAlias}".`,
        ),
      });
    }
  }

  let code: string;
  if (options.url) {
    code = codeFromUrl(options.url, flow, context);
  } else {
    const outcome = await waitForOutcome(context, { ...options, waitSeconds }, flow);
    if ('error' in outcome) {
      await context.flows.discard(flow.flowId);
      throw oauthError(outcome.error, outcome.description, context.handoffs);
    }
    code = outcome.code;
  }

  const claimed = await context.flows.claim(flow.flowId);
  try {
    const connected = await completeConsent(context, claimed, code);
    // Read off the flow before it is discarded below: nothing else remembers what `setup` was asked for.
    return claimed.registerWith ? { ...connected, registerWith: claimed.registerWith } : connected;
  } finally {
    await askListenerToStop(context, flow.flowId);
    await context.flows.discard(flow.flowId);
  }
}

async function waitForOutcome(
  context: GmailContext,
  options: FinishOptions & { waitSeconds: number },
  flow: OAuthFlow,
): Promise<{ code: string } | { error: string; description?: string | undefined }> {
  const deadline = context.now().getTime() + options.waitSeconds * 1000;
  const expiresAt = Date.parse(flow.expiresAt);
  const pollMs = options.pollMs ?? 500;
  for (;;) {
    // Before the outcome is read: a caller that has gone never takes the grant, even one already waiting.
    const abandoned = options.signal?.aborted === true;
    const outcome = abandoned ? null : await context.flows.readOutcome(flow.flowId);
    if (outcome) return outcome;
    /*
     * The sign-in ended while this waited. The wait used to run on to its own deadline and then say nobody had
     * finished yet — open the link, run the finish again — about a link that no longer worked. Reading the flow now
     * answers exactly as a finish started after the end does: expired, how to start again, and the flow discarded.
     */
    if (!abandoned && context.now().getTime() >= expiresAt) await context.flows.get(flow.flowId);
    if (abandoned || context.now().getTime() >= deadline) {
      throw new CommsError('APPROVAL_PENDING', 'nobody has finished signing in yet', {
        // Named for the surface asking: over MCP the next step is the tool, not a command it may not have.
        hint:
          context.surface === 'mcp'
            ? `Open the link, choose the account, then call gmail_inbox_finish with flowId ${flow.flowId} again.`
            : handoffSentence(
                context.handoffs.own([
                  'inbox',
                  flow.mode === 'reauth' ? 'reauth' : 'add',
                  '--finish',
                  flow.flowId,
                  '--wait',
                  String(FINISH_WAIT_SECONDS),
                ]),
                (command) => `Open the link, choose the account, then run ${command} again.`,
              ),
        details: { flowId: flow.flowId, expiresAt: flow.expiresAt },
      });
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** "Sign in at a terminal instead": this installation's own `inbox add`, the name for the agent to fill in. */
function onATerminal(context: GmailContext): string {
  return handoffSentenceToFill(
    context.handoffs.own(['inbox', 'add']),
    ['<alias>'],
    (command) => `Run the sign-in on a terminal instead: ${command}.`,
  );
}

function codeFromUrl(pasted: string, flow: OAuthFlow, context: GmailContext): string {
  let url: URL;
  try {
    url = new URL(pasted.trim());
  } catch {
    throw new CommsError('USAGE', 'that does not look like the address the browser ended up at', {
      hint: 'Copy the whole address, including everything after the question mark.',
    });
  }
  const error = url.searchParams.get('error');
  if (error) throw oauthError(error, url.searchParams.get('error_description') ?? undefined, context.handoffs);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (!code) {
    throw new CommsError('USAGE', 'that address carries no sign-in code', {
      hint: 'It should contain `code=` — copy the address the browser ended up at after the consent screen.',
    });
  }
  if (state !== flow.state) {
    throw new CommsError('AUTH_REQUIRED', 'that address belongs to a different sign-in', {
      hint: 'Use the address from the link this flow printed, or start again.',
    });
  }
  return code;
}

/**
 * The detached listener has done its job and would otherwise hold its port until the flow expires: asked to end through
 * its flow's stop file, which it watches, and it ends itself within a look or two. Never a signal (the owner's decision,
 * 2026-11-28): the pid the flow file holds may be another process's by now. One already gone reads nothing, and the
 * discard that follows takes the file.
 */
async function askListenerToStop(context: GmailContext, flowId: string): Promise<void> {
  await askToStop(listenerStopFile(context.core.paths.stateDir, flowId));
}
