/**
 * The people a workflow names, by name rather than by Slack id (owner feedback 2026-10-30: Describe it's draft and the
 * test cases it suggested said "Who wrote it is U0EXAMPLE1" and "From U0EXAMPLE1 in D0EXAMPLE1"). The names are the ones
 * Search keeps for the People screen — each Slack user, `slack:<team>/<user>`, by the name the person gave them or the
 * latest one they wrote under — read once, where Search is on; with it off, an id stays an id.
 *
 * A name a sender gave is theirs, a suggestion and never proof of who they are: it is shown as plain text, with the
 * id it stands for beside it on hover, and never read as markup.
 *
 * A test case writes a Slack sender as `Name <user id>` and a place as `name <channel id>` (owner feedback 2026-11-04,
 * so its message carries the id the trigger looks for). Owner feedback 2026-11-06: the cases then read "From Mira
 * <U0EXAMPLE1>", the id where a name was. The id is said as the People list's name for it, else as the name the case
 * gave, the case's own words on hover: where the two differ, the People list's is the one Slack knows.
 *
 * Owner feedback 2026-11-06, approved: Search is off on many Macs, so the names come straight from Slack too, for the
 * ids a workflow uses and no others, and no message is kept to do it. Each component that shows an id registers it with
 * the provider; the provider waits for the People list, then asks each Slack workspace the app knows (`workspace list`)
 * about the ids it does not name, in one `people --ids` of at most 50 a short moment after they were registered. The
 * answers are kept in memory for the app's session, for the bridge that asked them, and an id no workspace knew is
 * never asked again; nothing is written anywhere. The People list's name wins, then Slack's display name, then its
 * real name.
 *
 * With a workspace shown (design 2026-11-06-workspaces §12) only that workspace's Slack accounts are asked, and with All
 * every one. Each is a book of its own, so an id one workspace's Slack didn't know is still asked of another's.
 */
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useBridge } from './bridge-context.tsx';
import { UntrustedText } from './components/UntrustedText.tsx';
import { useAppData } from './data.tsx';
import { splitEnvelopes } from './envelope.ts';
import { isAccountName, isSlackUser } from './grammar.ts';
import { useCall } from './hooks/use-call.ts';
import type { Bridge, Call, CliResult } from './ipc.ts';
import { keptContext } from './kept-context.ts';
import { useTenantView } from './screens/tenant/TenantProvider.tsx';
import { readPeople } from './search.ts';

/** Slack user ids, by the name each is shown with. */
export type PeopleNames = ReadonlyMap<string, string>;

/** The People list's names, for what is under its provider (a test gives its own). */
export const PeopleNamesContext = keptContext<PeopleNames>('PeopleNames', new Map());

/** A Slack user's id, as Slack writes one: `U` or `W`, then capitals and digits. */
const SLACK_USER = /^[UW][A-Z0-9]{6,}$/u;

/** A direct message's channel id, as Slack writes one. */
const SLACK_DM = /^D[A-Z0-9]{6,}$/u;

/** The People list's Slack users, by id: the person's own label first, then the handle's name, then the person's. */
export function peopleNames(value: unknown): PeopleNames {
  const people = readPeople(value) ?? [];
  const names = new Map<string, string>();
  for (const person of people)
    for (const { handle, name } of person.handles) {
      if (!handle.startsWith('slack:')) continue;
      const user = handle.slice('slack:'.length).split('/')[1] ?? '';
      const shown = person.label ?? name ?? person.name;
      if (SLACK_USER.test(user) && shown !== null && shown.trim() !== '' && !names.has(user))
        names.set(user, shown.trim());
    }
  return names;
}

// ── Names straight from Slack (owner feedback 2026-11-06) ──────────────────────────────────────────────────────────

/** The most ids one `people --ids` names: the Slack CLI's own most, and Rust's (`allowlist.rs`, `SlackUserIds`). */
export const SLACK_PEOPLE_MOST = 50;

/** How long the provider waits after an id is registered before it asks, so one screen's ids go in one call. */
export const SLACK_NAMES_DEBOUNCE_MS = 40;

/** The longest name kept from Slack, in characters; a longer one is cut. A People list label is at most 80 too. */
const NAME_MOST = 80;

/** An id this asks Slack about: a Slack user's id as this file reads one, and as `people --ids` takes one. */
function askable(id: string): boolean {
  return SLACK_USER.test(id) && isSlackUser(id);
}

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;

/**
 * A name Slack gave, as text: a `SenderField`'s `text` (or, read defensively, a bare string), any untrusted-content
 * envelope around it unwrapped to its words, trimmed and cut. Null for nothing to show. It stays a sender's words: it is
 * only ever drawn by `UntrustedText`.
 */
function slackName(value: unknown): string | null {
  const raw = typeof value === 'string' ? value : record(value)?.text;
  if (typeof raw !== 'string') return null;
  const words = splitEnvelopes(raw)
    .map((part) => part.text)
    .join('')
    .trim();
  if (words === '') return null;
  const chars = [...words];
  return chars.length > NAME_MOST ? chars.slice(0, NAME_MOST).join('').trimEnd() : words;
}

/**
 * Slack's `people --ids --json` (`PeopleResult`, `packages/slack/src/operations/read.ts`): each person asked for, by
 * their display name, else their real name. A person not asked for, or with neither, names nobody.
 */
export function slackPeopleNames(value: unknown, asked: ReadonlySet<string>): Map<string, string> {
  const names = new Map<string, string>();
  const people = record(value)?.people;
  if (!Array.isArray(people)) return names;
  for (const raw of people) {
    const person = record(raw);
    const id = typeof person?.id === 'string' ? person.id : null;
    if (person === null || id === null || !asked.has(id) || names.has(id)) continue;
    const name = slackName(person.displayName) ?? slackName(person.realName);
    if (name !== null) names.set(id, name);
  }
  return names;
}

/** The Slack workspaces `workspace list --json` names, by the alias every Slack call takes. */
function workspacesOf(result: CliResult): string[] {
  if (result.status !== 'ok' || !Array.isArray(result.data)) return [];
  const aliases = result.data.flatMap((row) => {
    const alias = record(row)?.alias;
    return typeof alias === 'string' && isAccountName(alias) ? [alias] : [];
  });
  return [...new Set(aliases)];
}

/** A call that threw (a timeout, a refusal in Rust) answers as one that failed: nothing named. */
async function cliOrFailed(bridge: Bridge, call: Call): Promise<CliResult> {
  try {
    return await bridge.cli(call);
  } catch {
    return { status: 'failed', exit: 1, code: 'APP_IO', message: 'the call failed', hint: null };
  }
}

/**
 * What Slack named, for one bridge's session: kept in memory and nowhere else. Each id is asked once — answered or not,
 * by any workspace or none — and a call is never made for nothing.
 */
class SlackNameBook {
  readonly #bridge: Bridge;
  /** The Slack accounts this book may ask, by name; null for every one. */
  readonly #only: ReadonlySet<string> | null;
  #names: ReadonlyMap<string, string> = new Map();
  readonly #settled = new Set<string>();
  readonly #queued = new Set<string>();
  readonly #listeners = new Set<() => void>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #running: Promise<void> = Promise.resolve();

  constructor(bridge: Bridge, only: ReadonlySet<string> | null) {
    this.#bridge = bridge;
    this.#only = only;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Every name Slack gave so far: the same map until another arrives. */
  readonly names = (): ReadonlyMap<string, string> => this.#names;

  /** Asks about `ids` soon, those not asked before; nothing when there are none. */
  want(ids: Iterable<string>): void {
    for (const id of ids) if (askable(id) && !this.#settled.has(id)) this.#queued.add(id);
    if (this.#queued.size === 0 || this.#timer !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      const batch = [...this.#queued];
      this.#queued.clear();
      for (const id of batch) this.#settled.add(id);
      // One look-up at a time; one that went wrong leaves its ids unnamed, and the next still runs.
      this.#running = this.#running.then(() => this.#ask(batch)).catch(() => undefined);
    }, SLACK_NAMES_DEBOUNCE_MS);
  }

  /** Each workspace in turn, for the ids none before it named, at most `SLACK_PEOPLE_MOST` a call. */
  async #ask(ids: readonly string[]): Promise<void> {
    const only = this.#only;
    const workspaces = workspacesOf(await cliOrFailed(this.#bridge, { kind: 'accounts', product: 'slack' })).filter(
      (workspace) => only === null || only.has(workspace),
    );
    let unnamed = [...ids];
    const found = new Map<string, string>();
    for (const workspace of workspaces) {
      for (let start = 0; start < unnamed.length; start += SLACK_PEOPLE_MOST) {
        const chunk = unnamed.slice(start, start + SLACK_PEOPLE_MOST);
        const result = await cliOrFailed(this.#bridge, { kind: 'slackPeople', workspace, ids: chunk });
        if (result.status !== 'ok') continue;
        for (const [id, name] of slackPeopleNames(result.data, new Set(chunk))) found.set(id, name);
      }
      unnamed = unnamed.filter((id) => !found.has(id));
      if (unnamed.length === 0) break;
    }
    if (found.size === 0) return;
    this.#names = new Map([...this.#names, ...found]);
    for (const listener of this.#listeners) listener();
  }
}

/**
 * One book per bridge and per set of accounts it may ask: the app has one bridge for its session, each test its own, and
 * a workspace shown is its own set.
 */
const BOOKS = new WeakMap<Bridge, Map<string, SlackNameBook>>();

function bookOf(bridge: Bridge, only: readonly string[] | null): SlackNameBook {
  let books = BOOKS.get(bridge);
  if (books === undefined) {
    books = new Map();
    BOOKS.set(bridge, books);
  }
  const key = only === null ? '*' : JSON.stringify(only);
  let book = books.get(key);
  if (book === undefined) {
    book = new SlackNameBook(bridge, only === null ? null : new Set(only));
    books.set(key, book);
  }
  return book;
}

/** Registers an id a component shows, with the provider above it; none outside one. */
const WantNameContext = keptContext<((id: string) => void) | null>('WantName', null);

/** The id this component shows, registered so the provider can ask Slack its name. */
function useWantName(id: string | null): void {
  const want = useContext(WantNameContext);
  useEffect(() => {
    if (want !== null && id !== null && askable(id)) want(id);
  }, [want, id]);
}

/** The ids a component shows, registered as `useWantName` registers one: each asked of Slack once, when unnamed. */
export function useWantNames(ids: readonly string[]): void {
  const want = useContext(WantNameContext);
  const key = JSON.stringify([...new Set(ids.filter(askable))].sort());
  useEffect(() => {
    if (want === null) return;
    for (const id of JSON.parse(key) as string[]) want(id);
  }, [want, key]);
}

/** The People list's names, with Slack's for the ids it does not name: the People list's wins. */
export function withSlackNames(people: PeopleNames, slack: ReadonlyMap<string, string>): PeopleNames {
  if (slack.size === 0) return people;
  const names = new Map(slack);
  for (const [id, name] of people) names.set(id, name);
  return names;
}

/**
 * Reads the People list once for what is under it, and asks Slack for the names of the ids registered under it that the
 * People list does not name, once that list has answered (or could not), where Slack is here.
 */
export function PeopleNamesProvider({ children }: { children: ReactNode }) {
  const { result } = useCall<unknown>({ kind: 'searchPeople' });
  const people = useMemo(() => (result.state === 'ready' ? peopleNames(result.value) : new Map()), [result]);
  const listRead = result.state !== 'loading';
  const { installation } = useAppData();
  const slackHere = installation.state === 'ready' && installation.value.present.includes('slack');
  const { accountsInView } = useTenantView();
  const onlyKey = accountsInView === null ? null : JSON.stringify(accountsInView.map((account) => account.name));
  const bridge = useBridge();
  const book = useMemo(
    () => bookOf(bridge, onlyKey === null ? null : (JSON.parse(onlyKey) as string[])),
    [bridge, onlyKey],
  );
  const fromSlack = useSyncExternalStore(book.subscribe, book.names);
  const [wanted, setWanted] = useState<ReadonlySet<string>>(() => new Set());
  const want = useCallback(
    (id: string) => setWanted((previous) => (previous.has(id) ? previous : new Set([...previous, id]))),
    [],
  );
  useEffect(() => {
    if (!listRead || !slackHere) return;
    book.want([...wanted].filter((id) => !people.has(id)));
  }, [book, listRead, slackHere, wanted, people]);
  const names = useMemo(() => withSlackNames(people, fromSlack), [people, fromSlack]);
  return (
    <WantNameContext.Provider value={want}>
      <PeopleNamesContext.Provider value={names}>{children}</PeopleNamesContext.Provider>
    </WantNameContext.Provider>
  );
}

export function usePeopleNames(): PeopleNames {
  return useContext(PeopleNamesContext);
}

/** The name a Slack user id stands for, when the People list knows it; null for anything else. */
export function personName(names: PeopleNames, text: string): string | null {
  return SLACK_USER.test(text) ? (names.get(text) ?? null) : null;
}

/** Where a message was, in words: a direct message's id is "a direct message"; anything else as it is. */
export function placeWords(where: string): string {
  return SLACK_DM.test(where) ? 'a direct message' : where;
}

/** A case's `Name <id>` (a Slack user or channel id, capitals and digits): the name, null when none, and the id. */
export function namedId(text: string): { readonly name: string | null; readonly id: string } | null {
  const match = /^(.*?)\s*<([A-Z0-9]+)>$/u.exec(text.trim());
  if (match === null) return null;
  const name = (match[1] ?? '').trim();
  return { name: name === '' ? null : name, id: match[2] ?? '' };
}

/**
 * Who sent a case's message, or a step's Slack user, in words: the People list's name for the id, else the name the
 * case gave beside it, with the text as written on hover; `render` draws whatever comes from the case. An address, or
 * an id with no name anyone gave, is drawn as it is.
 */
export function SenderOr({ text, render }: { text: string; render: (text: string) => ReactNode }) {
  const names = usePeopleNames();
  const named = namedId(text);
  useWantName(named?.id ?? text);
  const known = personName(names, named?.id ?? text);
  if (known !== null)
    return (
      <span data-part="person" title={text}>
        <UntrustedText text={known} />
      </span>
    );
  if (named !== null && named.name !== null && SLACK_USER.test(named.id))
    return (
      <span data-part="person" title={text}>
        {render(named.name)}
      </span>
    );
  return <>{render(text)}</>;
}

/** Where a case's message was, in words: a direct message as such, a channel by its name, the text on hover. */
export function PlaceOr({ text, render }: { text: string; render: (text: string) => ReactNode }) {
  const named = namedId(text);
  const id = named?.id ?? text;
  if (SLACK_DM.test(id)) return <span title={text}>{placeWords(id)}</span>;
  if (named !== null) return <span title={text}>{render(named.name ?? id)}</span>;
  return <>{render(text)}</>;
}

/** A Slack user id as its person's name, the id on hover; anything else as `fallback` draws it. */
export function PersonOr({ text, fallback }: { text: string; fallback: ReactNode }) {
  useWantName(text);
  const name = personName(usePeopleNames(), text);
  if (name === null) return <>{fallback}</>;
  return (
    <span data-part="person" title={text}>
      <UntrustedText text={name} />
    </span>
  );
}
