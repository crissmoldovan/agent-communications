import { rm } from 'node:fs/promises';
import {
  agentMarker,
  CommsError,
  type Handoff,
  handoffSentence,
  lookupName,
  nameAvailable,
  nameShapeProblem,
  withFileLock,
} from '@agentcomms/core';
import {
  appOf,
  newWhatsAppAccount,
  PLATFORM,
  requireAccount,
  requireNamedConfig,
  storeIdentity,
  type WhatsAppAccount,
  type WhatsAppApp,
} from '../config.ts';
import type { WhatsAppContext } from '../context.ts';
import { checkStorePath, defaultStorePath, expandSource } from '../source/location.ts';
import { probeStore } from '../source/snapshot.ts';

/**
 * Adding and removing an account: which message store a name reads.
 *
 * Both are commands only, with no tool, and both refuse an agent. Choosing which file on this Mac an agent may read is
 * a person's decision, made at their own terminal — and the first read of WhatsApp's container is also the moment
 * macOS asks that person for permission, which a background server could not answer anyway. The refusal is core's
 * agent marker, a speed bump rather than a boundary; the boundary is that no tool offers either.
 *
 * The account itself is core's generic record in `config.json` (`config.ts`). Adding one loosens no setting core's
 * classifier judges — a new account in `read` on a platform whose only mode is `read` — so nothing is approved here:
 * the person typing the command is the one deciding.
 *
 * Every command they name — the one refused, the sync to run next, the remove that frees a name — is this
 * installation's own, located (`context.handoffs`): a bare `agent-whatsapp` is on nobody's PATH by default.
 */

/**
 * Refuses a command that is the person's to run, when an agent is running it — or when it is not at a terminal — and
 * hands the person that command: `words`, after the program, located here.
 */
export function refuseAnAgent(context: WhatsAppContext, words: readonly string[], what: string): void {
  const marker = agentMarker(context.env);
  if (marker !== null || context.surface !== 'cli') {
    throw new CommsError('LOOSENING_REFUSED', `only a person ${what}`, {
      hint: handoffSentence(
        context.handoffs.own(words),
        (command) => `Ask the person to run ${command} in their own terminal.`,
      ),
      ...(marker === null ? {} : { details: { marker } }),
    });
  }
}

export interface AddedAccount {
  account: string;
  id: string;
  store: { path: string; default: boolean; id: string };
  /** Which WhatsApp it reads (account names design §3); absent for a store anywhere else. */
  app?: WhatsAppApp;
  /** The sync that fills the index: this installation's own, located, or why there is none here. */
  next: Handoff;
}

export async function addAccount(
  context: WhatsAppContext,
  request: { name: string; source?: string | undefined },
): Promise<AddedAccount> {
  refuseAnAgent(
    context,
    ['add', request.name, ...(request.source === undefined ? [] : ['--source', request.source])],
    'chooses which WhatsApp store an agent may read',
  );
  const problem = nameShapeProblem(request.name, PLATFORM);
  if (problem) throw new CommsError('USAGE', problem);
  const isDefault = request.source === undefined;
  const path = isDefault
    ? defaultStorePath(context.env)
    : checkStorePath(expandSource(request.source as string, context.env));
  const store = { path, isDefault };
  const identity = storeIdentity(path, isDefault);

  /** The same checks, before the store is opened and again inside the write: anything can happen in between. */
  const refuseTaken = (config: Awaited<ReturnType<WhatsAppContext['config']>>): void => {
    requireNamedConfig(config, context.handoffs);
    const free = nameAvailable(config, 'account', request.name, PLATFORM);
    if (!free.ok) {
      throw lookupName(config, 'account', request.name)?.platform === PLATFORM
        ? new CommsError('USAGE', `"${request.name}" is already added`, {
            hint: handoffSentence(
              context.handoffs.own(['remove', request.name]),
              (command) => `Remove it first with ${command} to point it at another store.`,
            ),
          })
        : free.error;
    }
    for (const [name, other] of Object.entries(config.accounts)) {
      if (other.platform !== PLATFORM) continue;
      const theirs = context.storeOf(other as WhatsAppAccount);
      if (theirs.path === path || other.workspace === identity.workspace) {
        throw new CommsError('USAGE', `that store is already added, as "${name}"`, {
          hint: 'One name per message store.',
        });
      }
    }
  };
  refuseTaken(await context.config());
  // Before anything is written: a store this process cannot read is reported now, with what to grant.
  await probeStore(path, context.sourceOptions(isDefault));
  const account = newWhatsAppAccount({ now: context.now(), store });
  await context.core.config.update((config) => {
    refuseTaken(config);
    return { ...config, accounts: { ...config.accounts, [request.name]: account } };
  });
  const app = appOf(account);
  return {
    account: request.name,
    id: account.id,
    store: { path, default: isDefault, id: account.workspace },
    ...(app === undefined ? {} : { app }),
    next: context.handoffs.own(['sync', '--account', request.name]),
  };
}

export interface RemovedAccount {
  account: string;
  removed: true;
  /** The local index and anything else this package kept for the account. WhatsApp's own store is never touched. */
  indexDeleted: boolean;
  /** The person's lists for it are gone too: a new account under this name starts with none. */
  listsForgotten: true;
}

/**
 * How long a remove waits for a sync of the same account to finish. A sync copies the whole store, which on a large
 * one takes a while; after this the person is told to try again, and nothing is removed.
 */
const REMOVE_WAIT_MS = 60_000;

export async function removeAccount(context: WhatsAppContext, request: { name: string }): Promise<RemovedAccount> {
  refuseAnAgent(context, ['remove', request.name], 'removes a WhatsApp account');
  const { account } = requireAccount(await context.config(), request.name, context.handoffs);
  // The sync's lock: a sync running now finishes first, and its index is deleted with the rest; one that starts
  // after finds the account gone.
  await withFileLock(
    context.syncLock(account),
    async () => {
      await context.core.config.update((config) => {
        if (lookupName(config, 'account', request.name)?.id !== account.id) {
          throw new CommsError('TRANSIENT', `"${request.name}" changed while it was being removed`, {
            hint: 'Nothing was removed. Run it again.',
          });
        }
        const { [request.name]: _removed, ...rest } = config.accounts;
        return { ...config, accounts: rest };
      });
      // The account is gone before its index and lists, so nothing can read the index without the lists in between.
      await rm(context.accountDir(account), { recursive: true, force: true });
      await context.lists.forget(account.id);
    },
    { timeoutMs: REMOVE_WAIT_MS },
  );
  return { account: request.name, removed: true, indexDeleted: true, listsForgotten: true };
}
