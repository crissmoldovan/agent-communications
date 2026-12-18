/**
 * Discover people's model (design 2026-11-20-discover-people §3, §5, §6; board `people-discover.html`), pure: what each
 * source's read found, joined into rows where it is certainly one person, the rows the agent is asked about, and what
 * Add sends. Nothing here reads or writes; the pane (`DiscoverPeople.tsx`) calls the CLIs and keeps the person's choices.
 *
 * - **A person is a set of exact handles** (S5). Two finds join by themselves only when they are the same handle, when a
 *   Slack member's or a Linear user's address is an address another source gave, or when they are one person already
 *   in People. Names never join anyone.
 * - **Kept apart** (§5.4): a pair the person answered Not them or Separate to is never joined or proposed.
 * - **Already in People**: a row that meets someone kept adds what is new to them ("Adds 2 to Dana Reyes"); a row with
 *   nothing new drops. Most seen first.
 * - **Untrusted text**: names come enveloped, and stay so until the screen shows them through `SenderWords`. The agent is
 *   sent their text, cleaned, which the event service puts in its own envelope; never a Slack or Linear id (§6).
 */
import { isSearchHandle, refusedInSearchText } from '../../grammar.ts';
import type {
  ActivityPeopleV1,
  ActivityPersonV1,
  AnalyseProvider,
  Call,
  ConversationPeopleV1,
  ConversationPersonV1,
  LinearPeopleV1,
  LinearPersonV1,
  MailPeopleV1,
  MailPersonV1,
  PeopleMatchGroupV1,
  PeopleMatchReason,
  PeopleMatchRequestV1,
  PeopleMatchRowV1,
  PeopleMatchV1,
  PeopleSpan,
  SearchAddIdentityV1,
  SearchAddRequestV1,
} from '../../ipc.ts';
import { PEOPLE_MATCH_REASONS } from '../../ipc.ts';
import { envelopedText, folded, type PersonView, type ProfileView } from '../../search.ts';

// ── Sources ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a source is: a mailbox, a Slack workspace, a Linear connection, or the workspace's past sessions. */
export type SourceKind = 'mail' | 'slack' | 'linear' | 'sessions';

/** One source Discover may read, only ever the workspace in view's (§3; workspaces WS1, WS3). */
export interface DiscoverSource {
  /** `mail:<account id>`, `slack:<account id>`, `linear:<connection id>`, or `sessions`. */
  readonly id: string;
  readonly kind: SourceKind;
  /** What its read names: the account's name, the connection's id, or the workspace's word. */
  readonly ask: string;
  /** Where its people were seen: the account's id or the connection's; null for sessions, whose lines name their own. */
  readonly place: string | null;
  /** Its name in words: a mailbox's address, a Slack or Linear workspace's name, or Past sessions. */
  readonly name: string;
  /** A Slack workspace: whether it gives people's emails; null where it does not say, and for every other source. */
  readonly emails: boolean | null;
}

/** The read of one batch of a source, from where the last batch left it. */
export function sourceCall(source: DiscoverSource, since: PeopleSpan, cursor: string | null): Call {
  const more = cursor === null ? {} : { cursor };
  switch (source.kind) {
    case 'mail':
      return { kind: 'mailPeople', inbox: source.ask, since, ...more };
    case 'slack':
      return { kind: 'slackConversationPeople', workspace: source.ask, since, ...more };
    case 'linear':
      return { kind: 'linearPeople', connection: source.ask, since, ...more };
    case 'sessions':
      return { kind: 'activityPeople', workspace: source.ask, since };
  }
}

/** The days a span covers. */
export const SPAN_DAYS: Readonly<Record<PeopleSpan, number>> = { '7d': 7, '30d': 30, '90d': 90 };

/** Where an identity may be said to be seen: an account's id, or a Linear connection's (core's `PLACE`). */
const PLACE = /^(?:(?:ibx|acc)_[A-Za-z0-9]{1,64}|lnc_[A-Za-z0-9_-]{16})$/;
const SLACK_TEAM = /^[A-Z0-9]{1,40}$/;
const SLACK_USER = /^[UW][A-Z0-9]{2,31}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isPlace = (value: string): boolean => PLACE.test(value);

// ── What a read found ──────────────────────────────────────────────────────────────────────────────────────────

/** One identity a source found: a handle, the names it came with, the address it gives, where and how much. */
export interface Find {
  readonly handle: string;
  readonly kind: 'mail' | 'slack' | 'linear';
  /** The provider's names for it, enveloped, the one an identity is kept under first. */
  readonly names: readonly string[];
  /** A Slack member's or a Linear user's address, canonical: it joins that address (§5.1). */
  readonly email: string | null;
  readonly source: string;
  readonly sourceKind: SourceKind;
  /** An account's id or a Linear connection's. */
  readonly place: string;
  /** Messages, conversations, issues, or messages read in sessions. */
  readonly count: number;
  /** Made from another find's address: counted there, not again. */
  readonly derived: boolean;
  /** A Linear member on no issue in the span: kept only where it joins someone (`buildRows`). */
  readonly quiet: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const num = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const names = (...values: unknown[]): string[] => [
  ...new Set(values.flatMap((value) => (typeof value === 'string' && value.trim() !== '' ? [value] : []))),
];

/** An address as a handle, where it fits one; null otherwise. */
export function emailHandle(address: string | null): string | null {
  if (address === null) return null;
  const handle = `email:${address.trim().toLowerCase()}`;
  return isSearchHandle(handle) ? handle : null;
}

/** `people --inbox` read; null when it is not that answer. */
export function readMailPeople(value: unknown): MailPeopleV1 | null {
  if (!isRecord(value) || !Array.isArray(value.people)) return null;
  return {
    inbox: str(value.inbox) ?? '',
    since: str(value.since) ?? '',
    threads: num(value.threads),
    estimate: num(value.estimate),
    cursor: str(value.cursor),
    people: value.people.flatMap((each): MailPersonV1[] => {
      if (!isRecord(each)) return [];
      const address = str(each.address);
      return address === null
        ? []
        : [{ address, name: str(each.name), messages: num(each.messages), lastAt: str(each.lastAt) ?? '' }];
    }),
    leftOut: isRecord(value.leftOut)
      ? { own: num(value.leftOut.own), lists: num(value.leftOut.lists), odd: num(value.leftOut.odd) }
      : { own: 0, lists: 0, odd: 0 },
  };
}

/** `conversation-people` read; null when it is not that answer. */
export function readConversationPeople(value: unknown): ConversationPeopleV1 | null {
  if (!isRecord(value) || !Array.isArray(value.people)) return null;
  return {
    workspace: str(value.workspace) ?? '',
    teamId: str(value.teamId) ?? '',
    emails: value.emails === true,
    conversations: num(value.conversations),
    of: num(value.of),
    cursor: str(value.cursor),
    people: value.people.flatMap((each): ConversationPersonV1[] => {
      if (!isRecord(each)) return [];
      const userId = str(each.userId);
      const teamId = str(each.teamId) ?? str(value.teamId);
      return userId === null || teamId === null
        ? []
        : [
            {
              userId,
              teamId,
              displayName: str(each.displayName),
              realName: str(each.realName),
              email: str(each.email),
              conversations: num(each.conversations),
              lastAt: str(each.lastAt),
            },
          ];
    }),
  };
}

/** `linear people` read; null when it is not that answer. */
export function readLinearPeople(value: unknown): LinearPeopleV1 | null {
  if (!isRecord(value) || !Array.isArray(value.people) || !isRecord(value.organization)) return null;
  const id = str(value.organization.id);
  if (id === null) return null;
  return {
    connection: str(value.connection) ?? '',
    organization: { id, name: str(value.organization.name) ?? '' },
    issuesRead: num(value.issuesRead),
    cursor: str(value.cursor),
    people: value.people.flatMap((each): LinearPersonV1[] => {
      if (!isRecord(each)) return [];
      const userId = str(each.userId);
      return userId === null
        ? []
        : [
            {
              userId,
              name: str(each.name),
              displayName: str(each.displayName),
              email: str(each.email),
              member: each.member === true,
              issues: num(each.issues),
              lastAt: str(each.lastAt),
            },
          ];
    }),
  };
}

/** `activity people` read; null when it is not that answer. */
export function readActivityPeople(value: unknown): ActivityPeopleV1 | null {
  if (!isRecord(value) || !Array.isArray(value.people)) return null;
  return {
    since: str(value.since) ?? '',
    until: str(value.until) ?? '',
    recording: value.recording === true,
    keptDays: num(value.keptDays),
    people: value.people.flatMap((each): ActivityPersonV1[] => {
      if (!isRecord(each)) return [];
      const handle = str(each.handle);
      const channel = each.channel === 'gmail' || each.channel === 'slack' ? each.channel : null;
      return handle === null || channel === null
        ? []
        : [
            {
              handle,
              channel,
              name: str(each.name),
              address: str(each.address),
              messages: num(each.messages),
              sessions: num(each.sessions),
              lastSeen: str(each.lastSeen) ?? '',
              accounts: Array.isArray(each.accounts)
                ? each.accounts.flatMap((account) => {
                    if (!isRecord(account)) return [];
                    const id = str(account.id);
                    return id === null ? [] : [{ id, messages: num(account.messages) }];
                  })
                : [],
            },
          ];
    }),
  };
}

/** What one batch of a source found, as finds; for Slack and Linear, each address they give as a find of its own too. */
export function findsOf(source: DiscoverSource, data: unknown): { finds: Find[]; read: Batch } | null {
  const base = { source: source.id, sourceKind: source.kind, derived: false, quiet: false } as const;
  const withAddress = (find: Find): Find[] => {
    const handle = emailHandle(find.email);
    return handle === null || handle === find.handle
      ? [find]
      : [find, { ...find, handle, kind: 'mail', names: [], email: null, derived: true }];
  };
  switch (source.kind) {
    case 'mail': {
      const read = readMailPeople(data);
      if (read === null || source.place === null) return null;
      const place = source.place;
      return {
        finds: read.people.flatMap((person): Find[] => {
          const handle = emailHandle(person.address);
          return handle === null
            ? []
            : [
                {
                  ...base,
                  handle,
                  kind: 'mail',
                  names: names(person.name),
                  email: null,
                  place,
                  count: person.messages,
                },
              ];
        }),
        read: { cursor: read.cursor, done: read.threads, of: read.estimate, emails: null },
      };
    }
    case 'slack': {
      const read = readConversationPeople(data);
      if (read === null || source.place === null) return null;
      const place = source.place;
      return {
        finds: read.people.flatMap((person): Find[] => {
          if (!SLACK_TEAM.test(person.teamId) || !SLACK_USER.test(person.userId)) return [];
          const handle = `slack:${person.teamId}/${person.userId}`;
          if (!isSearchHandle(handle)) return [];
          return withAddress({
            ...base,
            handle,
            kind: 'slack',
            // Slack's display name first, as an identity is named; its real name after, which names a row well.
            names: names(person.displayName, person.realName),
            email: read.emails ? person.email : null,
            place,
            count: person.conversations,
          });
        }),
        read: { cursor: read.cursor, done: read.conversations, of: read.of, emails: read.emails },
      };
    }
    case 'linear': {
      const read = readLinearPeople(data);
      if (read === null || source.place === null || !UUID.test(read.organization.id)) return null;
      const place = source.place;
      const org = read.organization.id;
      return {
        finds: read.people.flatMap((person): Find[] => {
          if (!UUID.test(person.userId)) return [];
          const handle = `linear:${org}/${person.userId}`;
          if (!isSearchHandle(handle)) return [];
          return withAddress({
            ...base,
            handle,
            kind: 'linear',
            names: names(person.name, person.displayName),
            email: person.email,
            place,
            count: person.issues,
            quiet: person.issues === 0,
          });
        }),
        read: { cursor: read.cursor, done: read.issuesRead, of: null, emails: null },
      };
    }
    case 'sessions': {
      const read = readActivityPeople(data);
      if (read === null) return null;
      return {
        finds: read.people.flatMap((person): Find[] => {
          if (!isSearchHandle(person.handle)) return [];
          const kind = person.handle.startsWith('email:')
            ? 'mail'
            : person.handle.startsWith('slack:')
              ? 'slack'
              : null;
          if (kind === null) return [];
          // One find for each account the lines name: that is where they were seen, and how much.
          return person.accounts
            .filter((account) => isPlace(account.id))
            .map((account) => ({
              ...base,
              handle: person.handle,
              kind,
              names: names(person.name),
              email: null,
              place: account.id,
              count: account.messages,
            }));
        }),
        read: { cursor: null, done: 0, of: null, emails: null },
      };
    }
  }
}

/** How far one batch got: where the next starts (null when done), and how much it read of how much. */
export interface Batch {
  readonly cursor: string | null;
  readonly done: number;
  /** How much there is in all, where the read says: Gmail's estimate, the conversations you're in. */
  readonly of: number | null;
  /** Slack: whether its people came with their emails. */
  readonly emails: boolean | null;
}

// ── Rows ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Two handles, in their stored order: the key a kept-apart pair is held by. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

/** Someone already in People, as Discover reads them: their id, their name in words, and their handles. */
export interface KeptPerson {
  readonly id: string;
  readonly label: string | null;
  /** The latest name a provider gave, enveloped. */
  readonly name: string | null;
  /** Their handles as `search people` shows them, the plain ones. */
  readonly handles: readonly string[];
  /**
   * Every handle of theirs as core stores it, for matching pairs kept apart: their profile's identity keys once it is
   * read (`search person`), their plain handles until then. Never shown.
   */
  readonly keys: readonly string[];
  /** Also known as: providers' enveloped, the person's own plain. */
  readonly aka: readonly string[];
  /**
   * Their handles seen in the workspace in view, as Same person? may be sent them: an address, a Slack or Linear name.
   * Null until their profile is read, and then none from another workspace (§6, the owner's decision of 2026-11-20).
   */
  readonly here: readonly { readonly kind: 'mail' | 'slack' | 'linear'; readonly words: string }[] | null;
}

/** The people kept, as Discover reads them: each with only the handles a read could give, until their profile is read. */
export function keptPeople(people: readonly PersonView[]): KeptPerson[] {
  return people.map((person) => {
    const handles = person.handles.map((each) => each.handle).filter(isSearchHandle);
    return {
      id: person.id,
      label: person.label,
      name: person.name,
      handles,
      keys: handles,
      aka: person.aka,
      here: null,
    };
  });
}

/**
 * Someone kept, with their profile read (`search person`): every handle's stored key, and the handles seen in `places`
 * (the workspace's accounts and Linear connections) in the words Same person? may send — never another workspace's.
 */
export function withProfile(person: KeptPerson, profile: ProfileView, places: ReadonlySet<string>): KeptPerson {
  const keys = [
    ...new Set([...person.keys, ...profile.identities.flatMap((each) => (each.key === null ? [] : [each.key]))]),
  ];
  const here = profile.identities.flatMap((identity) => {
    if (identity.key === null || !identity.seenIn.some((seen) => places.has(seen.place))) return [];
    const words =
      identity.provider === 'mail'
        ? addressOf(identity.key)
        : identity.name === null
          ? null
          : envelopedText(identity.name).trim();
    return words === null || words === '' ? [] : [{ kind: identity.provider, words }];
  });
  return { ...person, keys, here };
}

/** One handle of a row, as its chips show it. */
export interface RowHandle {
  readonly handle: string;
  readonly kind: 'mail' | 'slack' | 'linear';
  /** Its provider's name, enveloped: the first a read gave. */
  readonly name: string | null;
  /** Someone kept has it already: its chip is dashed. */
  readonly known: boolean;
  /** The sources that gave it. */
  readonly sources: readonly string[];
}

/** How often a row was seen, by kind of source. */
export interface Seen {
  readonly mail: number;
  readonly slack: number;
  readonly linear: number;
  readonly sessions: number;
}

/** One row of Found: one person, as certain as the reads make them. */
export interface FoundRow {
  /** Its first handle, for the screen to key it by: rows are told apart by the handles they hold. */
  readonly key: string;
  readonly handles: readonly RowHandle[];
  /** Each name a provider gave, enveloped, best first: the row's name, and Also known as. */
  readonly names: readonly string[];
  /** The people kept that it meets: one, it adds to them; two or more, it joins them. */
  readonly kept: readonly KeptPerson[];
  /** How many of its handles are new to People. */
  readonly adds: number;
  readonly seen: Seen;
  /** By source: how much each saw them. */
  readonly bySource: ReadonlyMap<string, number>;
  readonly total: number;
  /** What Add keeps: each handle, where it was seen and how much. */
  readonly identities: readonly SearchAddIdentityV1[];
  /** Joined by an address another provider gave (§5.1), as the details say. */
  readonly joinedBy: readonly ('slack' | 'linear')[];
  /** A join the reads would have made was not made, because a pair is kept apart: the row says so. */
  readonly keptApart: boolean;
}

/** What the rows are built from: what was found, who is kept, the pairs kept apart, and the person's own joins. */
export interface RowsInput {
  readonly finds: readonly Find[];
  readonly kept: readonly KeptPerson[];
  /** Pair keys (`pairKey`). */
  readonly apart: ReadonlySet<string>;
  /** Handles the person joined in this run (Join them, Join with…), in order. */
  readonly joins: readonly (readonly [string, string])[];
  /** A row's handle joined to someone kept (Join them on a kept person): by the handle, their id. */
  readonly joinsToKept?: ReadonlyMap<string, string> | undefined;
}

/** How many words a name has: a full name names a row better than a first name alone. */
const wordsIn = (name: string): number => (folded(name).match(/[\p{L}\p{N}]+/gu) ?? []).length;

/**
 * The rows (§5): every find's handle, joined where it is the same, where an address another provider gave is the same,
 * where someone kept holds both, and where the person joined them — never across a pair kept apart. A row whose handles
 * are all someone's already drops; so does one a Linear member on no issue makes alone. Most seen first.
 */
export function buildRows(input: RowsInput): FoundRow[] {
  const { finds, kept, apart } = input;
  const parent = new Map<string, string>();
  const members = new Map<string, string[]>();
  const node = (handle: string) => {
    if (!parent.has(handle)) {
      parent.set(handle, handle);
      members.set(handle, [handle]);
    }
  };
  const root = (handle: string): string => {
    let at = handle;
    for (let up = parent.get(at); up !== undefined && up !== at; up = parent.get(at)) at = up;
    // Shortened as it goes up, so the next look is one step.
    let walk = handle;
    for (let up = parent.get(walk); up !== undefined && up !== walk; up = parent.get(walk)) {
      parent.set(walk, at);
      walk = up;
    }
    return at;
  };
  const keptApart = (left: string, right: string): boolean => {
    for (const a of members.get(left) ?? [])
      for (const b of members.get(right) ?? []) if (apart.has(pairKey(a, b))) return true;
    return false;
  };
  // The joins the reads would have made and a pair kept apart stopped: the rows they would have joined say so.
  const stopped: string[] = [];
  const join = (a: string, b: string, exact = true) => {
    if (!parent.has(a) || !parent.has(b)) return;
    const left = root(a);
    const right = root(b);
    if (left === right) return;
    if (keptApart(left, right)) {
      if (exact) stopped.push(a, b);
      return;
    }
    const [big, small] =
      (members.get(left)?.length ?? 0) >= (members.get(right)?.length ?? 0) ? [left, right] : [right, left];
    parent.set(small, big);
    members.set(big, [...(members.get(big) ?? []), ...(members.get(small) ?? [])]);
    members.delete(small);
  };
  for (const find of finds) node(find.handle);
  // 1. One person kept: every handle of theirs, found or not, so a pair kept apart with any of them is seen first.
  const keptOf = new Map<string, KeptPerson>();
  for (const person of kept) {
    for (const handle of person.keys) {
      keptOf.set(handle, person);
      node(handle);
    }
    for (const handle of person.keys.slice(1)) join(person.keys[0] as string, handle);
  }
  // 2. The same address from another provider: a derived find shares a source and a place with the find it came from.
  for (const find of finds) {
    if (!find.derived) continue;
    const from = finds.find(
      (each) =>
        !each.derived &&
        each.source === find.source &&
        each.place === find.place &&
        emailHandle(each.email) === find.handle,
    );
    if (from !== undefined) join(from.handle, find.handle);
  }
  // 3. The person's own joins, in the order made.
  for (const [a, b] of input.joins) join(a, b, false);

  const findsOf = new Map<string, Find[]>();
  for (const find of finds) {
    const at = root(find.handle);
    findsOf.set(at, [...(findsOf.get(at) ?? []), find]);
  }
  const rows: FoundRow[] = [];
  for (const [at, held] of findsOf) {
    const handles = members.get(at) ?? [at];
    const byHandle = new Map<string, Find[]>();
    for (const find of held) byHandle.set(find.handle, [...(byHandle.get(find.handle) ?? []), find]);
    const met = new Map<string, KeptPerson>();
    for (const handle of handles) {
      const person = keptOf.get(handle);
      if (person !== undefined) met.set(person.id, person);
      const asked = input.joinsToKept?.get(handle);
      const joined = asked === undefined ? undefined : kept.find((each) => each.id === asked);
      if (joined !== undefined) met.set(joined.id, joined);
    }
    const rowHandles: RowHandle[] = [...byHandle.entries()].map(([handle, list]) => ({
      handle,
      kind: (list[0] as Find).kind,
      name: list.flatMap((each) => each.names)[0] ?? null,
      known: keptOf.has(handle),
      sources: [...new Set(list.map((each) => each.source))],
    }));
    const adds = rowHandles.filter((handle) => !handle.known).length;
    // Nothing new, or only Linear members on no issue: nothing to add.
    if (adds === 0) continue;
    if (held.filter((find) => !find.derived).every((find) => find.quiet)) continue;
    const bySource = new Map<string, number>();
    const seen = { mail: 0, slack: 0, linear: 0, sessions: 0 };
    for (const find of held) {
      if (find.derived) continue;
      bySource.set(find.source, (bySource.get(find.source) ?? 0) + find.count);
      seen[find.sourceKind] += find.count;
    }
    // Each handle once a place, the larger count, as core keeps it.
    const places = new Map<string, SearchAddIdentityV1>();
    for (const find of held) {
      const id = `${find.handle}\u0000${find.place}`;
      const before = places.get(id);
      const name = find.names[0] ?? null;
      if (before === undefined || before.count < find.count)
        places.set(id, {
          handle: find.handle,
          place: find.place,
          count: Math.min(find.count, 1_000_000),
          ...(name === null ? (before?.name == null ? {} : { name: before.name }) : { name }),
        });
    }
    const allNames = [...new Set(held.flatMap((each) => each.names))].sort(
      (a, b) => wordsIn(envelopedText(b)) - wordsIn(envelopedText(a)),
    );
    const joinedBy = [
      ...new Set(
        held.flatMap((find) =>
          find.derived && (find.sourceKind === 'slack' || find.sourceKind === 'linear') && handles.length > 1
            ? [find.sourceKind]
            : [],
        ),
      ),
    ];
    rows.push({
      // By the handles it found: its kept people's other handles are theirs.
      key: [...byHandle.keys()].sort()[0] as string,
      handles: rowHandles.sort((a, b) => kindRank(a.kind) - kindRank(b.kind)),
      names: allNames,
      kept: [...met.values()],
      adds,
      seen,
      bySource,
      total: seen.mail + seen.slack + seen.linear + seen.sessions,
      identities: [...places.values()],
      joinedBy,
      keptApart: [...byHandle.keys()].some((handle) => stopped.includes(handle)),
    });
  }
  return rows.sort((a, b) => b.total - a.total || (a.key < b.key ? -1 : 1));
}

const kindRank = (kind: 'mail' | 'slack' | 'linear') => (kind === 'mail' ? 0 : kind === 'slack' ? 1 : 2);

/** The row that holds `handle`, if any. */
export function rowOf(rows: readonly FoundRow[], handle: string): FoundRow | undefined {
  return rows.find((row) => row.handles.some((each) => each.handle === handle));
}

/** Every pair between two rows' handles, each once: what Not them keeps apart. */
export function pairsBetween(a: readonly string[], b: readonly string[]): [string, string][] {
  const pairs = new Map<string, [string, string]>();
  for (const x of a) for (const y of b) if (x !== y) pairs.set(pairKey(x, y), x < y ? [x, y] : [y, x]);
  return [...pairs.values()];
}

/** Whether any pair between two sets of handles is kept apart. */
export function apartBetween(apart: ReadonlySet<string>, a: readonly string[], b: readonly string[]): boolean {
  return a.some((x) => b.some((y) => apart.has(pairKey(x, y))));
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Text as the event service and core take it: nothing they refuse, spaces as one, at most `most` characters. */
export function cleanName(text: string, most: number): string | null {
  const clean = [...text]
    .filter((char) => !refusedInSearchText(char))
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
  if (clean === '') return null;
  return [...clean].slice(0, most).join('').trim();
}

/** A name as the person may keep it as theirs: what `search label` takes, 1 to 80 characters. */
export function labelOf(text: string): string | null {
  return cleanName(text, 80);
}

/** A handle's address, for mail; null for any other. */
export function addressOf(handle: string): string | null {
  return handle.startsWith('email:') ? handle.slice('email:'.length) : null;
}

// ── The agent (§6) ─────────────────────────────────────────────────────────────────────────────────────────────

/** The reasons, in the app's own words: the agent's are never shown as text. */
export const REASON_WORDS: Readonly<Record<PeopleMatchReason, string>> = {
  'same-name': 'Same name',
  'first-name-only': 'Short name',
  initial: 'Initial',
  nickname: 'Nickname',
  'name-in-address': 'Name in address',
  'same-name-other-address': 'Same name, other address',
};

/** The words two rows may share to be asked about: their names' words, and an address's local part's. */
function tokensOf(namesOf: readonly string[], handles: readonly string[]): Set<string> {
  const tokens = new Set<string>();
  for (const name of namesOf)
    for (const word of folded(envelopedText(name)).match(/[\p{L}\p{N}]+/gu) ?? []) {
      if (word.length >= 2) tokens.add(word);
    }
  for (const handle of handles) {
    const address = addressOf(handle);
    if (address === null) continue;
    for (const word of folded(address.slice(0, address.indexOf('@'))).match(/[\p{L}\p{N}]+/gu) ?? []) {
      if (word.length >= 3) tokens.add(word);
    }
  }
  return tokens;
}

/** A row's handles as the agent reads them: an address, a Slack name, a Linear name; never an id. */
function handleWords(row: FoundRow): PeopleMatchRowV1['handles'] {
  return row.handles
    .flatMap((each) => {
      const words =
        each.kind === 'mail' ? addressOf(each.handle) : each.name === null ? null : envelopedText(each.name);
      const clean = words === null ? null : cleanName(words, 254);
      return clean === null ? [] : [{ kind: each.kind, words: clean }];
    })
    .slice(0, 10);
}

/** What one request asks, and which row or person each of its ids is. */
export interface MatchAsk {
  readonly request: PeopleMatchRequestV1;
  /** By request id: a row's key (`r…`) or a kept person's id (`k…`). */
  readonly ids: ReadonlyMap<string, { readonly row: string } | { readonly person: string }>;
  /** How many rows it asks about, of how many could have been: fewer where the request had to fit (`Asked about N of M`). */
  readonly asked: number;
  readonly of: number;
}

/** The most rows one request sends (§6), the most pairs kept apart it names, and the largest count of one source. */
export const MATCH_MOST_ROWS = 200;
export const MATCH_MOST_APART = 1_000;
/**
 * How large one request may be, as JSON: well inside the 64 KiB the event service fits its prompt to, which answers
 * LIMIT past it (and would on every Try again). The rows take at most `MATCH_ROWS_BYTES` of it, the pairs the rest.
 */
export const MATCH_MOST_BYTES = 48 * 1024;
export const MATCH_ROWS_BYTES = 40 * 1024;
const MOST_SEEN = 1_000_000;

/**
 * The rows that could be someone else, chosen here (§6): rows, and people kept, that share a name word or a word of an
 * address's local part with another row — a first name with an initial shares its first name. Most seen first, at most
 * 200, with the pairs kept apart among them. Null when there is nothing to ask: fewer than two, or no row found.
 */
export function matchAsk(input: {
  readonly workspace: string;
  readonly provider: AnalyseProvider | null;
  readonly rows: readonly FoundRow[];
  readonly kept: readonly KeptPerson[];
  readonly apart: ReadonlySet<string>;
}): MatchAsk | null {
  type Entry = {
    id: string;
    ref: { row: string } | { person: string };
    tokens: Set<string>;
    handles: string[];
    row: PeopleMatchRowV1;
  };
  const found: Entry[] = input.rows.map((row) => {
    const plain = row.names.flatMap((name) => cleanName(envelopedText(name), 120) ?? []);
    const handles = row.handles.map((each) => each.handle);
    const fallback = handles.map(addressOf).find((each) => each !== null) ?? null;
    return {
      id: '',
      ref: { row: row.key },
      tokens: tokensOf(row.names, handles),
      handles,
      row: {
        id: '',
        names: [...new Set(plain.length > 0 ? plain : fallback === null ? [] : [fallback])].slice(0, 8),
        handles: handleWords(row),
        seen: {
          mail: Math.min(row.seen.mail, MOST_SEEN),
          slack: Math.min(row.seen.slack, MOST_SEEN),
          linear: Math.min(row.seen.linear, MOST_SEEN),
          sessions: Math.min(row.seen.sessions, MOST_SEEN),
        },
      },
    };
  });
  const met = new Set(input.rows.flatMap((row) => row.kept.map((person) => person.id)));
  const keptEntries: Entry[] = input.kept
    .filter((person) => !met.has(person.id))
    .map((person) => {
      const plain = [
        person.label,
        person.name === null ? null : envelopedText(person.name),
        ...person.aka.map(envelopedText),
      ].flatMap((name) => (name === null ? [] : (cleanName(name, 120) ?? [])));
      return {
        id: '',
        ref: { person: person.id },
        // Only their handles seen in this workspace are sent, or read for a word; their names and Also known as are.
        tokens: tokensOf(
          [person.label ?? '', person.name ?? '', ...person.aka],
          (person.here ?? []).flatMap((each) => (each.kind === 'mail' ? [`email:${each.words}`] : [])),
        ),
        handles: [...person.keys],
        row: {
          id: '',
          names: [...new Set(plain)].slice(0, 8),
          handles: (person.here ?? [])
            .flatMap((each) => {
              const words = cleanName(each.words, 254);
              return words === null ? [] : [{ kind: each.kind, words }];
            })
            .slice(0, 10),
          seen: { mail: 0, slack: 0, linear: 0, sessions: 0 },
        },
      };
    });
  // Which words more than one of them has: found rows by how many share each, people kept by whether any has it.
  const people = keptEntries.filter((person) => person.row.names.length > 0);
  const named = found.filter((entry) => entry.row.names.length > 0);
  const inRows = new Map<string, number>();
  for (const entry of named) for (const token of entry.tokens) inRows.set(token, (inRows.get(token) ?? 0) + 1);
  const inKept = new Set(people.flatMap((person) => [...person.tokens]));
  const chosen = named.filter((entry) =>
    [...entry.tokens].some((token) => (inRows.get(token) ?? 0) > 1 || inKept.has(token)),
  );
  const words = new Set(chosen.flatMap((entry) => [...entry.tokens]));
  const asked = people.filter((person) => [...person.tokens].some((token) => words.has(token)));
  // The rows with the most evidence first — found rows most seen first, then people kept — as many as fit.
  const candidates = [...chosen, ...asked];
  const all = candidates.slice(0, MATCH_MOST_ROWS);
  const sizeOf = (value: unknown) => ENCODER.encode(JSON.stringify(value)).length;
  let room = MATCH_ROWS_BYTES;
  let fits = 0;
  for (const entry of all) {
    room -= sizeOf(entry.row) + 1;
    if (room < 0) break;
    fits += 1;
  }
  const build = (count: number): { request: PeopleMatchRequestV1; numbered: Entry[]; rows: number } => {
    // Numbered as they are sent, so an id is never more than four digits: r for a row found, k for someone kept.
    let rows = 0;
    let persons = 0;
    const numbered = all.slice(0, count).map((entry) => {
      const id = 'row' in entry.ref ? `r${++rows}` : `k${++persons}`;
      return { ...entry, id, row: { ...entry.row, id } };
    });
    const apart: [string, string][] = [];
    for (let i = 0; i < numbered.length; i += 1)
      for (let j = i + 1; j < numbered.length; j += 1) {
        const a = numbered[i] as Entry;
        const b = numbered[j] as Entry;
        if (apartBetween(input.apart, a.handles, b.handles)) apart.push([a.id, b.id]);
      }
    return {
      request: {
        workspace: input.workspace,
        ...(input.provider === null ? {} : { provider: input.provider }),
        rows: numbered.map((entry) => entry.row),
        apart: apart.slice(0, MATCH_MOST_APART),
      },
      numbered,
      rows,
    };
  };
  let built = build(fits);
  // The pairs kept apart count too: fewer rows until the whole request is well inside what the event service takes.
  while (built.request.rows.length > 2 && sizeOf(built.request) > MATCH_MOST_BYTES)
    built = build(built.request.rows.length - 1);
  if (built.request.rows.length < 2 || built.rows === 0 || sizeOf(built.request) > MATCH_MOST_BYTES) return null;
  return {
    request: built.request,
    ids: new Map(built.numbered.map((entry) => [entry.id, entry.ref])),
    asked: built.request.rows.length,
    of: candidates.length,
  };
}

const ENCODER = new TextEncoder();

/** `people match -` read; null when it is not that answer. */
export function readPeopleMatch(value: unknown): PeopleMatchV1 | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'no-account') return { kind: 'no-account' };
  if (value.kind === 'failed') {
    const code = ['ANSWER_REFUSED', 'TIMEOUT', 'PROVIDER', 'LIMIT'].find((each) => each === value.code);
    return { kind: 'failed', code: (code ?? 'ANSWER_REFUSED') as 'ANSWER_REFUSED' };
  }
  if (value.kind !== 'groups' || !Array.isArray(value.groups)) return null;
  const provider = str(value.provider);
  return {
    kind: 'groups',
    provider: (provider ?? 'claude') as AnalyseProvider,
    groups: value.groups.flatMap((each): PeopleMatchGroupV1[] => {
      if (!isRecord(each) || !Array.isArray(each.rows)) return [];
      const reason = PEOPLE_MATCH_REASONS.find((word) => word === each.reason);
      const confidence = typeof each.confidence === 'number' ? each.confidence : 0;
      const rows = each.rows.filter((id): id is string => typeof id === 'string');
      return reason === undefined || rows.length < 2 ? [] : [{ rows, reason, confidence }];
    }),
  };
}

/** One Same person? card: a row, and the row or person kept it may be, with the reason in the app's words. */
export interface Proposal {
  readonly id: string;
  /** A handle of the first row, which finds it however rows join. */
  readonly a: string;
  readonly b: { readonly handle: string } | { readonly person: string };
  readonly reason: PeopleMatchReason;
  readonly confidence: number;
}

/**
 * The agent's groups as cards (§6): each group's other rows against its first — a person kept first, else the most seen —
 * by a handle of each, so a card follows its rows as they join. Ordered by confidence, which is never shown.
 */
export function proposalsOf(
  groups: readonly PeopleMatchGroupV1[],
  ask: MatchAsk,
  rows: readonly FoundRow[],
): Proposal[] {
  const handleOf = (key: string) => rows.find((row) => row.key === key)?.handles[0]?.handle ?? null;
  const out: Proposal[] = [];
  for (const group of [...groups].sort((a, b) => b.confidence - a.confidence)) {
    const refs = group.rows.flatMap((id) => {
      const ref = ask.ids.get(id);
      return ref === undefined ? [] : [ref];
    });
    const anchor = refs.find((ref) => 'person' in ref) ?? refs[0];
    if (anchor === undefined) continue;
    const anchorSide =
      'person' in anchor
        ? { person: anchor.person }
        : (() => {
            const handle = handleOf(anchor.row);
            return handle === null ? null : { handle };
          })();
    if (anchorSide === null) continue;
    for (const ref of refs) {
      if (ref === anchor || 'person' in ref) continue;
      const handle = handleOf(ref.row);
      if (handle === null) continue;
      out.push({
        id: `${handle}\u0000${'person' in anchorSide ? anchorSide.person : anchorSide.handle}`,
        a: handle,
        b: anchorSide,
        reason: group.reason,
        confidence: group.confidence,
      });
    }
  }
  return out;
}

/** A card as the rows stand now: its two sides, or null when it no longer asks anything (joined, gone, kept apart). */
export function liveProposal(
  proposal: Proposal,
  rows: readonly FoundRow[],
  kept: readonly KeptPerson[],
  apart: ReadonlySet<string>,
): { row: FoundRow; other: { row: FoundRow } | { person: KeptPerson } } | null {
  const row = rowOf(rows, proposal.a);
  if (row === undefined) return null;
  const handles = row.handles.map((each) => each.handle);
  if ('person' in proposal.b) {
    const personId = proposal.b.person;
    const person = kept.find((each) => each.id === personId);
    if (person === undefined || row.kept.some((each) => each.id === person.id)) return null;
    if (apartBetween(apart, handles, person.keys)) return null;
    return { row, other: { person } };
  }
  const other = rowOf(rows, proposal.b.handle);
  if (other === undefined || other.key === row.key) return null;
  if (
    apartBetween(
      apart,
      handles,
      other.handles.map((each) => each.handle),
    )
  )
    return null;
  return { row, other: { row: other } };
}

// ── Add ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where `search add` takes an identity, as far as a place's id says (core's place rule): an address anywhere; a Slack
 * handle only under a Slack account (the pane checks its team too); a Linear handle only under a Linear connection.
 */
export function placeFitsHandle(handle: string, place: string): boolean {
  if (handle.startsWith('slack:')) return place.startsWith('acc_');
  if (handle.startsWith('linear:')) return place.startsWith('lnc_');
  return true;
}

/** The most identities one `search add` keeps. */
export const ADD_MOST_IDENTITIES = 20;

/**
 * What Add does for one row, in its order: link the other people kept it meets into the first — core refuses two kept
 * apart, so nothing is joined across a pair, and nothing is added then — and only then add, to that person or to a new
 * one, the identities no one kept holds yet, with those the people kept hold already and were seen here, which the links
 * have made the first person's. A handle someone other than that person holds is never sent: core would refuse it.
 */
export interface AddPlan {
  readonly key: string;
  readonly name: string;
  /** People kept to link into the first, before anything is added (`search link`, never `--forget-apart`). */
  readonly link: readonly [string, string][];
  /** Each `search add`, in order: the first makes the person when no one is kept, the rest add to them. */
  readonly adds: readonly SearchAddRequestV1[];
  /** The person it adds to, when one is kept; else the first add makes them. */
  readonly to: string | null;
  /** Identities that can't be added where they were seen (core's place rule, or no handle or place it takes): said. */
  readonly dropped: number;
}

/**
 * A row's Add (§5.1, plan "Add"): one that meets two or more people kept links them into the first; then a new person
 * is one `search add`, named and with their identities, and a row that meets someone kept adds to them (`to`) only the
 * identities no one kept holds. More than 20 identities go in batches to the same person. The provider's names go as
 * they are read, cleaned; the name is the person's own label. What can't go where it was seen is counted, never lost.
 */
export function addPlan(
  row: FoundRow,
  name: string | null,
  fits: (handle: string, place: string) => boolean = placeFitsHandle,
): AddPlan {
  // Held by someone kept already: after the links, theirs is the row's person's; sent, core would refuse it.
  const held = new Set([
    ...row.handles.filter((each) => each.known).map((each) => each.handle),
    ...row.kept.flatMap((person) => person.keys),
  ]);
  const fresh = row.identities.filter((each) => !held.has(each.handle));
  const takes = (each: SearchAddIdentityV1) =>
    isPlace(each.place) && isSearchHandle(each.handle) && fits(each.handle, each.place);
  const fitting = fresh.filter(takes);
  // Theirs already, seen here: sent to the first person kept, once the links have made every one of them theirs, so
  // core records where they were seen in this workspace. Never before the links, and never to anyone else.
  const known = row.kept.length === 0 ? [] : row.identities.filter((each) => held.has(each.handle) && takes(each));
  const identities = [...fitting, ...known].map((each) => {
    const named = each.name == null ? null : cleanName(envelopedText(each.name), 200);
    return { handle: each.handle, place: each.place, count: each.count, ...(named === null ? {} : { name: named }) };
  });
  const batches: SearchAddIdentityV1[][] = [];
  for (let at = 0; at < identities.length; at += ADD_MOST_IDENTITIES)
    batches.push(identities.slice(at, at + ADD_MOST_IDENTITIES));
  const [first, ...others] = row.kept;
  const label = name === null ? null : labelOf(name);
  const adds: SearchAddRequestV1[] = batches.map((batch, at) => ({
    ...(first === undefined ? {} : { to: first.id }),
    ...(at === 0 && first === undefined && label !== null ? { label } : {}),
    identities: batch,
  }));
  return {
    key: row.key,
    name: name ?? '',
    link: first === undefined ? [] : others.map((other) => [first.id, other.id] as [string, string]),
    adds,
    to: first?.id ?? null,
    // Counted by handle: an identity seen in two places, one fitting, is added.
    dropped: new Set(fresh.map((each) => each.handle)).size - new Set(fitting.map((each) => each.handle)).size,
  };
}

/**
 * The pairs Separate keeps apart for `handle` in a row: with each other handle there, but never two that one person
 * kept already holds — that is their profile's Separate (`search unlink`), not Discover's.
 */
export function separatePairs(row: FoundRow, handle: string): [string, string][] {
  const owner = (each: string) => row.kept.find((person) => person.keys.includes(each))?.id ?? null;
  const mine = owner(handle);
  return row.handles
    .map((each) => each.handle)
    .filter((other) => other !== handle && (mine === null || owner(other) !== mine))
    .map((other): [string, string] => (handle < other ? [handle, other] : [other, handle]));
}
