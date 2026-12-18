/**
 * The accounts Messages names (spec 2026-10-26-owner-feedback-0320 §3.6): each account's name by its id, a Gmail
 * account's address and a Slack account's workspace, from `accounts` for each channel that is here. Since 0.35.0 a
 * Resend account's name too, which a take's message is joined to its account's taking settings by (design
 * 2026-10-26-taking-messages §9). A read that fails names none: the screens then show an account by its id.
 *
 * Each list goes through the readings the screens keep (`readKept`), the very call the preloading makes, so a screen
 * opened again names its accounts at once (`keptAccounts`) while they are read again.
 */
import type { Loadable } from '../data.tsx';
import { keptReading, readKept } from '../hooks/use-call.ts';
import type { Bridge, Product } from '../ipc.ts';
import { accountsRead } from '../screen-reads.ts';

/** The accounts the app read: each one's name by its id, and what a link to it needs. */
export interface AccountsInfo {
  aliases: ReadonlyMap<string, string>;
  /** A Gmail account's address, by its id. */
  gmailAddresses: ReadonlyMap<string, string>;
  /** A Slack account's workspace id, by its id. */
  slackTeams: ReadonlyMap<string, string>;
  /** A Slack workspace's name, by its workspace id, where Slack gave one: the workspace's own words. */
  slackWorkspaces: ReadonlyMap<string, string>;
}

export const NO_ACCOUNTS: AccountsInfo = {
  aliases: new Map(),
  gmailAddresses: new Map(),
  slackTeams: new Map(),
  slackWorkspaces: new Map(),
};

type Listed = 'gmail' | 'slack' | 'resend';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const word = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A list's entries: the answer itself when it is a list, or its `accounts` (Resend's). */
function entriesOf(data: unknown): Record<string, unknown>[] {
  const list = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.accounts) ? data.accounts : [];
  return list.filter(isRecord);
}

/** The channels whose lists are read: Gmail's and Slack's where they are here, and Resend's with `resend`. */
function listedOf(present: readonly Product[], resend: boolean): Listed[] {
  return (['gmail', 'slack', 'resend'] as const).filter(
    (product) => present.includes(product) && (product !== 'resend' || resend),
  );
}

/** What the lists name, each list's entries by its channel. */
function accountsInfoOf(lists: Partial<Record<Listed, Record<string, unknown>[]>>): AccountsInfo {
  const aliases = new Map<string, string>();
  const gmailAddresses = new Map<string, string>();
  const slackTeams = new Map<string, string>();
  const slackWorkspaces = new Map<string, string>();
  for (const inbox of lists.gmail ?? []) {
    const id = word(inbox.id);
    const alias = word(inbox.alias);
    if (id === null) continue;
    if (alias !== null) aliases.set(id, alias);
    const address = word(inbox.email);
    if (address !== null) gmailAddresses.set(id, address);
  }
  for (const workspace of lists.slack ?? []) {
    const id = word(workspace.accountId);
    const alias = word(workspace.alias);
    if (id === null) continue;
    if (alias !== null) aliases.set(id, alias);
    const team = word(workspace.workspaceId);
    if (team !== null) slackTeams.set(id, team);
    const name = word(workspace.workspaceName);
    if (team !== null && name !== null && !slackWorkspaces.has(team)) slackWorkspaces.set(team, name);
  }
  for (const account of lists.resend ?? []) {
    const id = word(account.id);
    const name = word(account.name) ?? word(account.alias);
    if (id !== null && name !== null) aliases.set(id, name);
  }
  return { aliases, gmailAddresses, slackTeams, slackWorkspaces };
}

/**
 * The accounts `accounts` lists for Gmail and Slack — and for Resend, with `resend` — read for their names; a read that
 * fails names none, and one that only ran out of time names what was kept of it. With `join`, a read already out for a
 * list (a preload, another screen's) is joined; without, each list is read anew.
 */
export async function readAccounts(
  bridge: Bridge,
  present: readonly Product[],
  options: { resend?: boolean; join?: boolean } = {},
): Promise<AccountsInfo> {
  const list = async (product: Listed): Promise<[Listed, Record<string, unknown>[]]> => {
    const call = accountsRead(product);
    const read: Loadable<unknown> = await readKept<unknown>(bridge, call, { join: options.join === true });
    const value =
      read.state === 'ready'
        ? read
        : read.state === 'error' && read.code === 'APP_TIMEOUT'
          ? (keptReading<unknown>(bridge, call)?.result ?? read)
          : read;
    return [product, value.state === 'ready' ? entriesOf(value.value) : []];
  };
  const lists = await Promise.all(listedOf(present, options.resend === true).map(list));
  return accountsInfoOf(Object.fromEntries(lists));
}

/** What the kept readings name, as `readAccounts` would read it; null unless every list it reads is kept. */
export function keptAccounts(
  bridge: Bridge,
  present: readonly Product[],
  options: { resend?: boolean } = {},
): AccountsInfo | null {
  const lists: Partial<Record<Listed, Record<string, unknown>[]>> = {};
  for (const product of listedOf(present, options.resend === true)) {
    const kept = keptReading<unknown>(bridge, accountsRead(product));
    if (kept === null || kept.result.state !== 'ready') return null;
    lists[product] = entriesOf(kept.result.value);
  }
  return accountsInfoOf(lists);
}
