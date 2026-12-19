import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import {
  AI_ACCOUNTS,
  accountHome,
  CommsError,
  type Config,
  type Core,
  openCore,
  parseOrganisation,
  readAiAccounts,
  readTenants,
  resolvePaths,
  withAiAccount,
} from '@agentcomms/core';
import { EventControlClient } from '../control/client.ts';
import { identityEmail, identityText, identityWord } from '../domain/account-identity.ts';
import type {
  AiAccountIdentityV1,
  AiAccountsListedV1,
  AiAccountsListResultV1,
  AiAccountUsesResultV1,
  AiAccountV1,
} from '../domain/ai-accounts.ts';
import { findClaude } from '../domain/claude-cli.ts';
import { type PersonSetupOrigin, personSetupApprover, personSetupSurface } from '../domain/judge-setup.ts';
import { readLocalModelStatus } from '../runtime/local-model-status.ts';
import { isTestProfileState } from '../runtime/test-profile.ts';

/*
 * AI accounts (design 2026-11-06-workspaces WS8 to WS12, §9, §12), at the terminal and in the app. Only the person enables
 * one, or takes one out, or lists what would stop: the CLI refuses an MCP server's process, an agent's shell and, on macOS,
 * a process the app did not start before it reaches these, and no tool does. So an agent claims no approval under `chat`
 * (WS11), and a tick in the app is the approval, attested and audited as judge setup is.
 *
 * The configuration is written here, in the CLI, as the event service never writes it. The event service runs no program
 * (W §10.3), so a subscription's sign-in is asked here too, in the person's own process, and only its answer is read.
 */

interface Options {
  readonly stateDir?: string | undefined;
  readonly configDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

export interface AiChangeOptions extends Options {
  readonly origin: PersonSetupOrigin;
  /** For a test: what a local model server would say, with no connection made. */
  readonly localAnswers?: (() => Promise<boolean>) | undefined;
}

export interface AiAccountChangeResultV1 {
  readonly id: string;
  readonly in: 'all' | readonly string[];
}

/** How long a subscription's program may take to say whether it is signed in. */
const SIGN_IN_CHECK_MS = 15_000;
/** The longest organisation name a subscription's identity keeps; a longer one is dropped, never shortened. */
const ORGANISATION_MAX = 120;
/** Where a local model server answers, unless it has been moved. */
const OLLAMA_ADDRESS = 'http://127.0.0.1:11434';

export function coreFor(options: Options): Core {
  return openCore({
    env: options.env ?? process.env,
    pathOverrides: {
      ...(options.stateDir === undefined ? {} : { stateDir: options.stateDir }),
      ...(options.configDir === undefined ? {} : { configDir: options.configDir }),
    },
  });
}

/**
 * A program's own answer, with no shell and a bound. `answered` is false when nothing came back to read: it ran past its
 * time, was stopped, or could not start, which a launcher script says as 126 or 127, as when `env` can't find its Node.
 * Only an exit status is an answer, and these aren't one.
 */
function asked(
  program: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  limitMs: number,
): Promise<{ ok: boolean; answered: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(program, [...args], { env, timeout: limitMs, encoding: 'utf8' }, (error, stdout, stderr) => {
      const exited =
        error === null ||
        (typeof error.code === 'number' && error.killed !== true && error.code !== 126 && error.code !== 127);
      resolve({
        ok: error === null,
        answered: exited,
        out: typeof stdout === 'string' ? stdout : '',
        err: typeof stderr === 'string' ? stderr : '',
      });
    });
  });
}

/** A program on the PATH by its absolute path, or null. */
async function onPath(name: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  for (const folder of (env.PATH ?? '').split(delimiter)) {
    if (folder === '' || !isAbsolute(folder)) continue;
    const candidate = join(folder, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

/** A subscription's sign-in, as its program says it, and with `identity` asked for, who it is signed in as. */
interface SubscriptionSignIn {
  readonly signedIn: boolean | null;
  readonly identity?: AiAccountIdentityV1 | undefined;
}

/** Claude's account, from `claude auth status --json`: its email, and its organisation and plan when each is safe. */
function claudeIdentity(said: { email?: unknown; orgName?: unknown; subscriptionType?: unknown }) {
  const email = identityEmail(said.email);
  if (email === null) return undefined;
  const organisation = identityText(said.orgName, ORGANISATION_MAX);
  const plan = identityWord(said.subscriptionType);
  return { email, ...(organisation === null ? {} : { organisation }), ...(plan === null ? {} : { plan }) };
}

/**
 * How Codex is signed in, from the start of `codex login status`'s first line, whichever stream it is on: nothing after
 * "API key" is read, as Codex prints a masked key there, and only the word chosen here is kept.
 */
function codexIdentity(out: string, err: string): AiAccountIdentityV1 {
  const said = (out.trim() === '' ? err : out).trimStart();
  if (said.startsWith('Logged in using ChatGPT')) return { via: 'chatgpt' };
  if (said.startsWith('Logged in using an API key')) return { via: 'api-key' };
  return { via: 'other' };
}

/**
 * Whether a subscription is signed in, by its program's own check: `claude auth status --json`'s `loggedIn`, and `codex
 * login status`'s exit status. A program that isn't on this Mac is not signed in. Null is "couldn't ask": it ran past its
 * time, was stopped, could not start, or said nothing this can read. That says neither yes nor no, and nothing is enabled
 * on it.
 *
 * Its output names the person's account, so until 0.37 nothing else it said was read. The owner asked on 2026-11-10 to be
 * shown which account each one is (design 2026-11-10-account-names §3), so with `identity`, which only the person's own
 * `ai list --check` asks for, a signed-in one also says who: Claude's `email`, `orgName` and `subscriptionType`, and how
 * Codex is signed in, from its first line. It goes to that result and nowhere else: never to disk, a log, the activity
 * log, an audit record, an error or an agent's answer. Without `identity`, nothing but the yes or no is read.
 */
async function subscriptionSignIn(
  account: string,
  env: NodeJS.ProcessEnv,
  options: { readonly limitMs?: number | undefined; readonly identity: boolean },
): Promise<SubscriptionSignIn> {
  const limitMs = options.limitMs ?? SIGN_IN_CHECK_MS;
  if (account === 'claude') {
    const claude = await findClaude(env);
    if (claude === null) return { signedIn: false };
    const { answered, out } = await asked(claude, ['auth', 'status', '--json'], env, limitMs);
    if (!answered) return { signedIn: null };
    let said: unknown;
    try {
      said = JSON.parse(out);
    } catch {
      return { signedIn: null };
    }
    if (typeof said !== 'object' || said === null) return { signedIn: null };
    const { loggedIn } = said as { loggedIn?: unknown };
    if (typeof loggedIn !== 'boolean') return { signedIn: null };
    const identity = options.identity && loggedIn ? claudeIdentity(said) : undefined;
    return { signedIn: loggedIn, ...(identity === undefined ? {} : { identity }) };
  }
  if (account === 'codex') {
    const codex = await onPath('codex', env);
    if (codex === null) return { signedIn: false };
    const { answered, ok, out, err } = await asked(codex, ['login', 'status'], env, limitMs);
    if (!answered) return { signedIn: null };
    return { signedIn: ok, ...(options.identity && ok ? { identity: codexIdentity(out, err) } : {}) };
  }
  return { signedIn: false };
}

/** Whether a subscription is signed in, and nothing more: see `subscriptionSignIn`. */
export async function subscriptionSignedIn(
  account: string,
  env: NodeJS.ProcessEnv,
  options: { readonly limitMs?: number | undefined } = {},
): Promise<boolean | null> {
  return (await subscriptionSignIn(account, env, { limitMs: options.limitMs, identity: false })).signedIn;
}

/** Whether a local model server answers here. Which models it has is the judge's own question. */
export async function localAnswers(): Promise<boolean> {
  try {
    const { state } = await readLocalModelStatus({ url: OLLAMA_ADDRESS });
    return state !== 'nothing-answering' && state !== 'unrecognised';
  } catch {
    return false;
  }
}

/**
 * `ai list`: content-free, and it runs nothing. With `check`, the CLI asks each program, in its own process. With
 * `identity` as well, which the CLI passes only once it has found the person's own origin, and no tool ever passes, a
 * signed-in subscription also says who it is signed in as.
 */
export async function aiAccountsList(
  options: Options & {
    readonly check?: boolean | undefined;
    /** The person's own call: a signed-in subscription says who it is signed in as. Only with `check`. */
    readonly identity?: boolean | undefined;
    /** For a test: what a local model server would say, with no connection made. */
    readonly localAnswers?: (() => Promise<boolean>) | undefined;
  } = {},
): Promise<AiAccountsListResultV1> {
  const listed = (await new EventControlClient({ stateDir: options.stateDir }).request(
    'ai-accounts-list',
    {},
  )) as AiAccountsListedV1;
  if (options.check !== true) return listed;
  const env = options.env ?? process.env;
  const accounts: AiAccountV1[] = [];
  for (const account of listed.accounts) {
    if (account.kind === 'subscription') {
      const { signedIn, identity } = await subscriptionSignIn(account.id, env, { identity: options.identity === true });
      accounts.push({ ...account, hasCredential: signedIn, ...(identity === undefined ? {} : { identity }) });
      continue;
    }
    const hasCredential =
      account.kind === 'local' ? await (options.localAnswers ?? localAnswers)() : account.hasCredential;
    accounts.push({ ...account, hasCredential });
  }
  return { accounts };
}

function knownAccount(id: string): { readonly id: string; readonly kind: 'subscription' | 'key' | 'local' } {
  const account = AI_ACCOUNTS.find((candidate) => candidate.id === id && candidate.hidden !== true);
  if (account === undefined)
    throw new CommsError('USAGE', 'that is not an AI account', {
      hint: `The AI accounts are ${AI_ACCOUNTS.filter(({ hidden }) => hidden !== true)
        .map((each) => each.id)
        .join(', ')}.`,
    });
  return account;
}

/** The workspaces a change names, each an existing one: a word nobody has made is not enabled ahead of its making. */
function namedWorkspaces(config: Config, words: readonly string[]): readonly string[] {
  const tenants = readTenants(config);
  for (const word of words) {
    if (parseOrganisation(word) === null) throw new CommsError('USAGE', 'a workspace is named by its word');
    if (!tenants.has(word)) throw new CommsError('NOT_FOUND', `no workspace called "${word}"`);
  }
  return [...new Set(words)];
}

/** Who is making this change, for its audit line. An origin nothing attests changes nothing (0.33.0, the second look). */
export function changeSurface(options: AiChangeOptions): { approvedBy: string; surface: 'app' | 'cli' | undefined } {
  const approver = personSetupApprover(options.origin);
  if (approver === null || approver === 'desktop-app (unattested)')
    throw new CommsError('APPROVAL_REQUIRED', 'this is the person’s own setup, from the app or their terminal');
  const stateDir = options.stateDir ?? resolvePaths({ env: options.env ?? process.env }).stateDir;
  return {
    approvedBy: approver,
    surface: personSetupSurface(approver, () => isTestProfileState(stateDir, accountHome())),
  };
}

/** WS9: whether this account has what it needs to run, or null when its program couldn't be asked. A key is its slot's. */
async function hasCredential(
  account: { readonly id: string; readonly kind: 'subscription' | 'key' | 'local' },
  options: AiChangeOptions,
): Promise<boolean | null> {
  if (account.kind === 'subscription') return subscriptionSignedIn(account.id, options.env ?? process.env);
  if (account.kind === 'local') return (options.localAnswers ?? localAnswers)();
  const { accounts } = await aiAccountsList({ stateDir: options.stateDir });
  return accounts.find(({ id }) => id === account.id)?.hasCredential === true;
}

/**
 * Enables an AI account in all workspaces, those added later too, or in more of them: the person's act, with no approval
 * record, since the tick is its approval (§12). It adds to what is enabled, so it never narrows `all`. One with no key or
 * sign-in is refused (WS9).
 */
export async function aiEnable(
  request: { readonly account: string; readonly in: 'all' | readonly string[] },
  options: AiChangeOptions,
): Promise<AiAccountChangeResultV1> {
  const { approvedBy, surface } = changeSurface(options);
  const account = knownAccount(request.account);
  const core = coreFor(options);
  if (request.in !== 'all' && request.in.length === 0)
    throw new CommsError('USAGE', 'say where: all workspaces, or the ones named');
  const held = await hasCredential(account, options);
  if (held === null)
    throw new CommsError('TRANSIENT', 'couldn’t check whether that AI account is signed in, so it was not enabled', {
      details: { reason: 'SIGN_IN_NOT_ASKED', account: account.id },
      hint: 'Check its program works here, then try again.',
    });
  if (!held)
    throw new CommsError('AUTH_REQUIRED', 'that AI account has no key or sign-in yet, so it cannot be enabled', {
      details: { reason: 'NO_CREDENTIAL', account: account.id },
      hint: 'Set it up first: add its key, or sign in to its program, then enable it.',
    });
  let enabled: AiAccountChangeResultV1['in'] = [];
  await core.config.update(
    (current) => {
      const had = readAiAccounts(current).get(account.id)?.in ?? [];
      enabled =
        request.in === 'all' || had === 'all' ? 'all' : [...new Set([...had, ...namedWorkspaces(current, request.in)])];
      return withAiAccount(current, account.id, { in: enabled });
    },
    { consent: { kind: 'loosening-consent', paths: [`aiAccounts.${account.id}`] } },
  );
  await core.audit.append({
    inboxId: '',
    operation: 'events.aiEnable',
    outcome: 'ok',
    ...(surface === undefined ? {} : { surface, origin: surface }),
    ids: { account: account.id, approvedBy },
  });
  return { id: account.id, in: enabled };
}

/**
 * Takes an AI account out, of all workspaces or of the ones named. It tightens, so it applies at once with no consent, but
 * it stops workflows, so it is the person's too (0.35.0's M1). Out of one of `all`, it is every other workspace there is
 * now, and no longer covers later ones.
 */
export async function aiDisable(
  request: { readonly account: string; readonly in: 'all' | readonly string[] },
  options: AiChangeOptions,
): Promise<AiAccountChangeResultV1> {
  const { approvedBy, surface } = changeSurface(options);
  const account = knownAccount(request.account);
  const core = coreFor(options);
  let enabled: AiAccountChangeResultV1['in'] = [];
  await core.config.update((current) => {
    if (request.in === 'all') {
      enabled = [];
      return withAiAccount(current, account.id, null);
    }
    const words = namedWorkspaces(current, request.in);
    const had = readAiAccounts(current).get(account.id)?.in ?? [];
    enabled = (had === 'all' ? [...readTenants(current).keys()] : had).filter((word) => !words.includes(word));
    return withAiAccount(current, account.id, { in: enabled });
  });
  await core.audit.append({
    inboxId: '',
    operation: 'events.aiDisable',
    outcome: 'ok',
    ...(surface === undefined ? {} : { surface, origin: surface }),
    ids: { account: account.id, approvedBy },
  });
  return { id: account.id, in: enabled };
}

/** The active workflows that stop if this account is taken out, for the person's confirmation. It changes nothing. */
export function aiUses(
  request: { readonly account: string; readonly tenant?: string | undefined },
  options: AiChangeOptions,
): Promise<AiAccountUsesResultV1> {
  return new EventControlClient({ stateDir: options.stateDir, clientName: options.origin }).request(
    'ai-accounts-uses',
    { account: request.account, ...(request.tenant === undefined ? {} : { tenant: request.tenant }) },
  ) as Promise<AiAccountUsesResultV1>;
}

/**
 * A key removed is an account gone, so what it was enabled in goes with it: a key added later starts enabled nowhere
 * (WS8). Before the key itself: if the removal then fails, it allows less, and never the other way round.
 */
export async function clearAiEnablement(provider: string, options: Options): Promise<void> {
  if (!AI_ACCOUNTS.some(({ id }) => id === provider)) return;
  const core = coreFor(options);
  const config = await core.config.load();
  const stored = config.aiAccounts;
  if (typeof stored !== 'object' || stored === null || !Object.hasOwn(stored, provider)) return;
  await core.config.update((current) => withAiAccount(current, provider, null));
}
