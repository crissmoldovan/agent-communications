/**
 * What People's list shows, and in what order (sub-navigation design 2026-11-11, board `People`), pure: where each
 * person wrote — a channel, an account — their being from outside, the person's words to find them, and the sorts.
 *
 * **From outside** is the board's: someone outside the person's own organisations. An address is inside when its domain
 * is the domain of one of the person's own Gmail accounts — never `gmail.com` or `googlemail.com`, where anyone may
 * have an address — and a Slack user when their workspace is one of the person's own Slack accounts'. Everyone else who
 * has an address or a Slack user is from outside. It is said from the person's own accounts and the handles Search
 * keeps; no name decides it, and nothing is asked for it.
 */
import { splitEnvelopes } from '../../envelope.ts';
import type { AccountsInfo } from '../../messages/accounts.ts';
import type { PlaceAccount } from '../../messages/list.ts';
import type { PersonView } from '../../search.ts';

/** The channels Search keeps people from, in the rail's order. */
export const PEOPLE_CHANNELS: readonly string[] = ['gmail', 'slack'];

/** A handle's channel and its own part: an address, or a Slack user in a workspace. */
function handleOf(handle: string): { channel: 'gmail'; domain: string } | { channel: 'slack'; team: string } | null {
  if (handle.startsWith('email:')) {
    const address = handle.slice('email:'.length);
    const at = address.lastIndexOf('@');
    return at < 0 ? null : { channel: 'gmail', domain: address.slice(at + 1).toLowerCase() };
  }
  if (handle.startsWith('slack:')) {
    const [team = ''] = handle.slice('slack:'.length).split('/');
    return team === '' ? null : { channel: 'slack', team };
  }
  return null;
}

/**
 * The channels `person` wrote in, in view: those of their accounts the view shows, by each account's channel; with none
 * of those, their handles'.
 */
export function personChannels(
  person: PersonView,
  channelOf: (accountId: string) => string | null,
  showsAccount: (accountId: string) => boolean,
): Set<string> {
  // Their messages' accounts, and the accounts they were seen in (discover people design §8).
  const byAccount = [...new Set([...person.accounts, ...person.places])]
    .filter(showsAccount)
    .flatMap((id) => channelOf(id) ?? [])
    .filter((channel) => PEOPLE_CHANNELS.includes(channel));
  if (byAccount.length > 0) return new Set(byAccount);
  return new Set(person.handles.flatMap(({ handle }) => handleOf(handle)?.channel ?? []));
}

/** Where the person's own organisations are: their Gmail accounts' domains, and their Slack accounts' workspaces. */
export interface OwnPlaces {
  domains: ReadonlySet<string>;
  teams: ReadonlySet<string>;
}

/** Addresses anyone may have: a domain here says nothing about an organisation. */
const CONSUMER_DOMAINS: ReadonlySet<string> = new Set(['gmail.com', 'googlemail.com']);

export function ownPlaces(accounts: AccountsInfo): OwnPlaces {
  const domains = new Set<string>();
  for (const address of accounts.gmailAddresses.values()) {
    const at = address.lastIndexOf('@');
    const domain = at < 0 ? '' : address.slice(at + 1).toLowerCase();
    if (domain !== '' && !CONSUMER_DOMAINS.has(domain)) domains.add(domain);
  }
  return { domains, teams: new Set(accounts.slackTeams.values()) };
}

/** Whether `person` is from outside (above): any address or Slack user of theirs is outside the person's own. */
export function isFromOutside(person: PersonView, own: OwnPlaces): boolean {
  return person.handles.some(({ handle }) => {
    const parts = handleOf(handle);
    if (parts === null) return false;
    return parts.channel === 'gmail' ? !own.domains.has(parts.domain) : !own.teams.has(parts.team);
  });
}

/** A string folded for comparing: lower case, no accents. */
function folded(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
}

/** What an enveloped name says, as plain text, for comparing — never for showing. */
function plain(value: string): string {
  return splitEnvelopes(value)
    .map((part) => part.text)
    .join('');
}

/** The handle as a person reads it: an address, or a Slack user and workspace. */
function shownHandle(handle: string): string {
  if (handle.startsWith('email:')) return handle.slice('email:'.length);
  if (handle.startsWith('slack:')) return handle.slice('slack:'.length);
  return handle;
}

/**
 * Whether `person` holds the person's `words` (board: "a name, an address or a Slack name"): in the name the person gave
 * them, the name they gave, any handle's name, an address or a Slack user. No words match everyone.
 */
export function matchesPerson(person: PersonView, words: string): boolean {
  const wanted = folded(words.trim());
  if (wanted === '') return true;
  const fields = [
    person.label,
    person.name,
    ...person.handles.flatMap(({ handle, name }) => [shownHandle(handle), name]),
  ];
  return fields.some((field) => field !== null && folded(plain(field)).includes(wanted));
}

export const PEOPLE_SORTS = ['last', 'most', 'name'] as const;
export type PeopleSort = (typeof PEOPLE_SORTS)[number];

/** What a person is called, for sorting by name: the person's own name for them, else theirs, else their first handle. */
function sortName(person: PersonView): string {
  const name = person.label ?? (person.name === null ? null : plain(person.name).trim());
  return folded(name === null || name === '' ? shownHandle(person.handles[0]?.handle ?? '') : name);
}

/** The list in the order chosen: who wrote last, who wrote most, or by name; ties keep the list's order. */
export function sortPeople(people: readonly PersonView[], sort: PeopleSort): PersonView[] {
  const order = new Map(people.map((person, index) => [person.id, index]));
  const tie = (a: PersonView, b: PersonView) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  return [...people].sort((a, b) => {
    if (sort === 'last') return (b.lastAt ?? -1) - (a.lastAt ?? -1) || tie(a, b);
    if (sort === 'most') return b.count - a.count || tie(a, b);
    return sortName(a).localeCompare(sortName(b)) || tie(a, b);
  });
}

/** A person's initials for their tile: letters and digits only, from what they are called; null with none. */
export function initialsOf(person: PersonView): string | null {
  const name = person.label ?? (person.name === null ? null : plain(person.name));
  const words = (name ?? shownHandle(person.handles[0]?.handle ?? '')).match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters = words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('');
  return letters === '' ? null : letters.toLocaleUpperCase();
}

/** The accounts a person wrote to that the view shows, each by its name where one is known. */
export function personAccounts(
  person: PersonView,
  named: (accountId: string) => string,
  showsAccount: (accountId: string) => boolean,
): string[] {
  return [...new Set(person.accounts.filter(showsAccount).map(named))];
}

/** One account's channel and name, by its id, among those the rail offers and those Search keeps. */
export function accountLookup(
  offered: readonly PlaceAccount[],
  kept: readonly { id: string; alias: string; channel: string }[],
  accounts: AccountsInfo,
): { channelOf: (id: string) => string | null; nameOf: (id: string) => string } {
  const byId = new Map<string, { name: string; channel: string | null }>();
  for (const account of kept) byId.set(account.id, { name: account.alias, channel: account.channel });
  for (const account of offered) byId.set(account.id, { name: account.name, channel: account.channel });
  const channelOf = (id: string) =>
    byId.get(id)?.channel ?? (accounts.gmailAddresses.has(id) ? 'gmail' : accounts.slackTeams.has(id) ? 'slack' : null);
  const nameOf = (id: string) => byId.get(id)?.name ?? accounts.aliases.get(id) ?? id;
  return { channelOf, nameOf };
}
