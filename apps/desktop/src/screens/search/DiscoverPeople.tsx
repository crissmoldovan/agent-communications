/**
 * Discover people (design 2026-11-20-discover-people; board `people-discover.html`, approved by the owner 2026-11-20):
 * in People, for the workspace in view, the people its mailboxes write with, its Slack conversations hold, its Linear
 * workspaces hold and its past sessions met — read only when the person presses Discover, a batch a call, each source
 * with its own progress, and Stop between calls. What is certainly one person joins by itself (the same handle, the same
 * address another provider gives, someone already in People); an agent is asked about the rest, once, as Same person?
 * cards the person answers; and the people ticked are added to People with `search add`, one row at a time.
 *
 * Nothing is ticked at first (§11). Only Not them and Separate are written while it runs, at once (§5.4, §8). Every name
 * a provider gave is a sender's words (`SenderWords`); a Slack or Linear id is never shown (W1). What the pane means is in
 * its ⓘ alone (screen text T3).
 */
import {
  AlertDialog,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DropdownMenu,
  IconButton,
  Input,
  Progress,
  Select,
  Skeleton,
  Spinner,
  Toast,
  useToast,
} from '@cueplusplus/ui';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Ellipsis,
  History,
  Mail,
  MessageSquare,
  User,
  Users,
  X,
} from 'lucide-react';
import { type ElementType, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import type { InboxView, WorkspaceView } from '../../cli-types.ts';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { DetailHeader, StatusMark } from '../../components/ListItems.tsx';
import { SenderWords } from '../../components/OutsideText.tsx';
import { PageEmpty } from '../../components/PageStates.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { useAppData } from '../../data.tsx';
import { useCall } from '../../hooks/use-call.ts';
import { type EventService, useEventService } from '../../hooks/use-event-service.ts';
import { useReloadOnServiceTurn } from '../../hooks/use-reload-on-return.ts';
import {
  ANALYSE_PROVIDERS,
  type AnalyseProvider,
  type CliResult,
  errorMessage,
  PEOPLE_SPANS,
  type PeopleSpan,
} from '../../ipc.ts';
import { useShellNavigate } from '../../navigation.tsx';
import {
  envelopedText,
  type PersonView,
  type ProfileView,
  readAddResult,
  readApartResult,
  readPerson,
} from '../../search.ts';
import { isServiceDown } from '../../service-down.ts';
import { aiEnabledIn, type TenantViewV1 } from '../../tenants.ts';
import { EMAILS_COPY, emailsWorkspace, SlackEmailsSheet } from '../accounts/SlackEmailsSheet.tsx';
import { workspaceHere } from '../projects/discover-model.ts';
import { AI_ACCOUNT_WORDS } from '../tenant/ai-account-words.ts';
import { TenantMark } from '../tenant/Switcher.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { useAiAccountList } from '../tenant/use-ai-accounts.ts';
import {
  type AddPlan,
  addPlan,
  addressOf,
  buildRows,
  type DiscoverSource,
  type Find,
  type FoundRow,
  findsOf,
  type KeptPerson,
  keptPeople,
  liveProposal,
  type MatchAsk,
  matchAsk,
  type Proposal,
  pairKey,
  pairsBetween,
  proposalsOf,
  REASON_WORDS,
  readPeopleMatch,
  rowOf,
  SPAN_DAYS,
  separatePairs,
  sourceCall,
  withProfile,
} from './discover-people-model.ts';
import {
  AlsoKnownAs,
  countWords,
  Identities,
  type IdentityLine,
  IdentityWords,
  identityText,
  JoinWith,
  useEventsHere,
  useLinearConnections,
} from './ProfileParts.tsx';
import { useAccountsInfo } from './parts.tsx';

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

export const DISCOVER_PEOPLE_COPY = {
  open: 'Discover people',
  title: 'Discover people',
  about: 'About Discover people',
  // The ⓘ (board `#choose`'s info): what it reads and what it does, never on the page.
  info: (workspace: string) => [
    `Reads ${workspace}’s mail threads you wrote in, the Slack conversations you’re in, Linear’s members and issues, and who past sessions heard from. Never what a message says.`,
    'The same address joins two rows by itself: from mail, Slack or Linear. Anything less sure is asked under Same person?',
    'Not them and Separate are remembered. Nothing is added until you press Add. Another workspace’s accounts are never read here.',
  ],
  close: 'Close',
  // Choose (`#choose`, `#choose-ready`, `#runon`).
  workspace: 'Workspace',
  read: 'Read',
  from: 'From',
  lastDays: (n: number) => `Last ${n} days`,
  samePerson: 'Same person?',
  runOn: 'Run on',
  whatSent: 'What it is sent',
  agentInfo: [
    'Sent: each person’s names and the names they are also known as, their addresses, Slack and Linear names, and how often each was seen. Never what a message says.',
    'It only suggests. Nobody is joined until you press Join them.',
  ],
  discover: 'Discover',
  noEmails: 'No emails',
  signInAgain: 'Sign in again…',
  pastSessions: 'Past sessions',
  words: { mail: 'Mail', slack: 'Slack', linear: 'Linear', sessions: 'Activity' },
  // Reading (`#reading`, `#stopped`).
  discovering: 'Discovering people',
  stop: 'Stop',
  goOn: 'Go on',
  units: { mail: 'threads', slack: 'conversations', linear: 'issues', sessions: 'days' },
  progress: (done: number, of: number | null, unit: string) =>
    of === null ? `${done} ${unit}` : `${done} of ${of} ${unit}`,
  couldntRead: 'Couldn’t read',
  sourcesRead: (read: number, of: number) => `${read} of ${of} read`,
  // Results (`#results`, `#results-no-email`, `#source-failed`).
  selectAll: 'Select all',
  ticked: (n: number, of: number) => `${n} of ${of}`,
  add: (n: number) => (n === 0 ? 'Add people' : n === 1 ? 'Add 1 person' : `Add ${n} people`),
  failedLine: (name: string) => `Couldn’t read ${name}`,
  tryAgain: 'Try again',
  noEmailsLine: (name: string) => `${name} Slack: no emails`,
  found: 'Found',
  // Same person? (`#asking`, `#no-agent`, `#agent-failed`, `#joined`).
  noAgent: 'No AI account',
  setUp: 'Set up…',
  couldntAsk: (who: string) => `Couldn’t ask ${who}`,
  asking: (who: string) => `Asking ${who}…`,
  notThem: 'Not them',
  joinThem: 'Join them',
  // A row (`#split`, `#join`, `#row-profile`).
  joinWith: 'Join with…',
  joinWithTitle: (name: string) => `Join ${name} with`,
  separate: 'Separate',
  moreFor: (name: string) => `More for ${name}`,
  openRow: (name: string) => `Open ${name}`,
  addRow: (name: string) => `Add ${name}`,
  nameFor: (name: string) => `Name for ${name}`,
  addsTo: 'Adds',
  to: 'to',
  joinsPeople: (n: number) => `Joins ${n} people`,
  messages: (n: number) => plural(n, 'message', 'messages'),
  slackConversations: (n: number) => plural(n, 'Slack conversation', 'Slack conversations'),
  linearIssues: (n: number) => plural(n, 'Linear issue', 'Linear issues'),
  readInSessions: (n: number) => `${n} read in sessions`,
  joined: 'Joined',
  joinedBy: {
    slack: 'Slack gives the same address',
    linear: 'Linear gives the same address',
    both: 'Slack and Linear give the same address',
  },
  back: '‹ Found',
  newRow: 'New',
  addTick: 'Add',
  // Join with… on two rows kept apart: it asks first, then forgets the pair (§5.4).
  joinApartTitle: (a: string, b: string) => `Join ${a} and ${b}?`,
  joinApartBody: 'You kept them apart.',
  join: 'Join',
  // Adding and Done (`#adding`, `#done`, `#nothing`).
  adding: 'Adding',
  added: 'Added',
  notAdded: 'Not added',
  addedN: (n: number) => (n === 0 ? 'No one added' : n === 1 ? 'Added 1 person' : `Added ${n} people`),
  identities: (n: number) => plural(n, 'identity', 'identities'),
  identitiesAdded: (n: number) => `${plural(n, 'identity', 'identities')} added`,
  openIt: 'Open',
  openLabel: (name: string) => `Open ${name}`,
  done: 'Done',
  showOthers: (n: number) => `Show the other ${n}`,
  nobody: 'Nobody new found',
  // What came of a row whose add went and whose join did not, or of a row added in part (the security review, 2026-11-20).
  addedNotJoined: 'Added, not joined',
  addedInPart: 'Added in part',
  // Add joins first (the re-review, 2026-11-20): what came of a join refused, or of an add refused after it; a row that
  // only joined says Joined, as its details do.
  joinedInPart: 'Joined in part, not added',
  joinedNotAdded: 'Joined, not added',
  notJoinedApart: 'Not joined or added: kept apart',
  notJoined: 'Not joined or added',
  // Nothing new to them, as core counted it: theirs already.
  alreadyTheirs: 'Already theirs',
  nothingToAdd: 'Nothing to add',
  notAddedCount: (n: number) => `${n} not added`,
  // A row the reads would have joined to someone, but a pair is kept apart: it stands on its own, and says why.
  keptApart: 'Kept apart',
  // Same person?, when the request had to fit: how many rows it asked about.
  askedOf: (asked: number, of: number) => `Asked about ${asked} of ${of}`,
  unreadable: 'The answer could not be read.',
  // The event service off where the pane needed it (the owner, 2026-11-20): one action, never a dead end.
  serviceOff: 'Event service off',
  startService: 'Start the event service',
  serviceAbout: 'About the event service here',
  serviceInfo: [
    'Same person?, Linear and past sessions are read through the event service.',
    'Start it, then Try again. What was read stays.',
  ],
  couldntAskAny: 'Couldn’t ask',
} as const;

/** The icon a source, a handle or a count is marked with. */
const KIND_ICON: Readonly<Record<'mail' | 'slack' | 'linear' | 'sessions', ElementType>> = {
  mail: Mail,
  slack: MessageSquare,
  linear: CircleDot,
  sessions: History,
};

/** How many reads of one source run at most, so a long one can't hold the pane forever. */
const MOST_BATCHES = 40;

// ── The sources of the workspace in view ───────────────────────────────────────────────────────────────────────

/** Where one source's read stands. */
interface SourceRun {
  readonly state: 'waiting' | 'running' | 'done' | 'stopped' | 'failed';
  readonly cursor: string | null;
  /** How much it has read, and of how much where the read says. */
  readonly done: number;
  readonly of: number | null;
  readonly problem: string | null;
  /** Slack: whether its people came with their emails. */
  readonly emails: boolean | null;
  /** Whether it failed only because the event service isn't running (`isServiceDown`). */
  readonly down: boolean;
}

const WAITING: SourceRun = {
  state: 'waiting',
  cursor: null,
  done: 0,
  of: null,
  problem: null,
  emails: null,
  down: false,
};

/** A Slack workspace's row in the read list: its name, and whether it gives emails, from `workspace list`. */
function slackOf(list: unknown): Map<string, WorkspaceView> {
  const map = new Map<string, WorkspaceView>();
  if (!Array.isArray(list)) return map;
  for (const each of list as WorkspaceView[]) if (typeof each?.alias === 'string') map.set(each.alias, each);
  return map;
}

/** A mailbox's address, by its name, from `inbox list`. */
function gmailOf(list: unknown): Map<string, InboxView> {
  const map = new Map<string, InboxView>();
  if (!Array.isArray(list)) return map;
  for (const each of list as InboxView[]) if (typeof each?.alias === 'string') map.set(each.alias, each);
  return map;
}

/**
 * The workspace's sources (§3): its mailboxes and Slack workspaces where those channels are here, its Linear workspaces
 * where the event service is, and its past sessions. Only this workspace's: another's accounts are never offered.
 */
function useSources(tenant: TenantViewV1 | null): {
  sources: DiscoverSource[];
  /** `workspace list`'s views, by account name: null until it is read, so the emails sheet never guesses its app. */
  slackViews: ReadonlyMap<string, WorkspaceView> | null;
  reloadSlack: () => Promise<void>;
} {
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const gmailHere = present.includes('gmail');
  const slackHere = present.includes('slack');
  const gmail = useCall<unknown>(gmailHere ? { kind: 'accounts', product: 'gmail' } : null);
  const slack = useCall<unknown>(slackHere ? { kind: 'accounts', product: 'slack' } : null);
  const linear = useLinearConnections();
  const sources = useMemo(() => {
    if (tenant === null) return [];
    const inboxes = gmailOf(gmail.result.state === 'ready' ? gmail.result.value : null);
    const workspaces = slackOf(slack.result.state === 'ready' ? slack.result.value : null);
    const list: DiscoverSource[] = [];
    for (const account of tenant.accounts) {
      if (account.platform === 'gmail' && gmailHere) {
        const inbox = inboxes.get(account.name);
        list.push({
          id: `mail:${account.id}`,
          kind: 'mail',
          ask: account.name,
          place: account.id,
          name: inbox?.email ?? account.name,
          emails: null,
        });
      }
      if (account.platform === 'slack' && slackHere) {
        const workspace = workspaces.get(account.name);
        list.push({
          id: `slack:${account.id}`,
          kind: 'slack',
          ask: account.name,
          place: account.id,
          name: workspace?.workspaceName ?? account.name,
          emails: typeof workspace?.emails === 'boolean' ? workspace.emails : null,
        });
      }
    }
    for (const connection of linear ?? []) {
      if (connection.tenant !== tenant.word) continue;
      list.push({
        id: `linear:${connection.id}`,
        kind: 'linear',
        ask: connection.id,
        place: connection.id,
        name: connection.organization || connection.name,
        emails: null,
      });
    }
    list.push({
      id: 'sessions',
      kind: 'sessions',
      ask: tenant.word,
      place: null,
      name: DISCOVER_PEOPLE_COPY.pastSessions,
      emails: null,
    });
    return list;
  }, [tenant, gmail.result, slack.result, linear, gmailHere, slackHere]);
  const slackViews = useMemo(
    () =>
      !slackHere
        ? new Map<string, WorkspaceView>()
        : slack.result.state === 'ready'
          ? slackOf(slack.result.value)
          : slack.result.state === 'error'
            ? new Map<string, WorkspaceView>()
            : null,
    [slack.result, slackHere],
  );
  return { sources, slackViews, reloadSlack: slack.reload };
}

/** A source as its banner chip and its lines name it: a mailbox by its address, the others with their kind. */
function sourceWords(source: DiscoverSource): string {
  if (source.kind === 'mail' || source.kind === 'sessions') return source.name;
  return `${source.name} ${DISCOVER_PEOPLE_COPY.words[source.kind]}`;
}

/** Run on's choices (§6): the AI accounts this workspace may use for Analyse, signed in or with a key. */
function useRunOn(word: string | null, tenant: TenantViewV1 | null) {
  const { accounts, reload } = useAiAccountList({ check: 'once' });
  // The AI accounts are read through the event service: read again as soon as it starts, or stops.
  useReloadOnServiceTurn(reload);
  const offered = useMemo((): AnalyseProvider[] => {
    if (accounts === null || word === null) return [];
    return ANALYSE_PROVIDERS.filter((each) => {
      const account = accounts.find((entry) => entry.id === each);
      return account !== undefined && account.hasCredential !== false && aiEnabledIn(account, word);
    });
  }, [accounts, word]);
  const choice = tenant?.jobs.analyse;
  const fallback = offered.find((each) => each === choice) ?? offered[0] ?? null;
  return { offered, fallback, known: accounts !== null, reload };
}

/** Run on's words for an account: Claude or Codex on this Mac, or a provider on its key. */
function runOnWords(provider: AnalyseProvider): string {
  const words = AI_ACCOUNT_WORDS[provider];
  return provider === 'claude' || provider === 'codex' ? `${words.short} · this Mac` : `${words.short} · key`;
}

// ── One row ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A row's outcome while and after Add runs. */
type Outcome =
  | { readonly state: 'adding' }
  | {
      readonly state: 'added';
      readonly person: string;
      /** Identities new to them, as core counted them (`added`). */
      readonly count: number;
      readonly into: boolean;
      /** People kept it met were joined. */
      readonly joined: boolean;
      /** Identities that couldn't go where they were seen: said, never lost. */
      readonly dropped: number;
    }
  /** Something was kept and something after it refused: joined, not added; joined in part; added in part. */
  | {
      readonly state: 'partial';
      readonly person: string;
      readonly count: number;
      readonly into: boolean;
      readonly dropped: number;
      readonly words: string;
      readonly message: string;
    }
  /** Nothing written: not joined, or not added. */
  | { readonly state: 'refused'; readonly words: string; readonly message: string | null; readonly dropped: number }
  /** Nothing new to anyone: no join, and core added nothing. Never said Added, nor counted as added. */
  | { readonly state: 'nothing'; readonly reason: string | null; readonly dropped: number };

/** What a row's outcome is called, as its mark says it. */
function outcomeWords(outcome: Exclude<Outcome, { state: 'adding' }>): string {
  if (outcome.state === 'nothing') return DISCOVER_PEOPLE_COPY.nothingToAdd;
  if (outcome.state === 'added')
    return outcome.count === 0 && outcome.joined ? DISCOVER_PEOPLE_COPY.joined : DISCOVER_PEOPLE_COPY.added;
  return outcome.words;
}

/** Whether a row's outcome left someone kept: added, or added in part. */
const keptSomeone = (outcome: Outcome | undefined): outcome is Extract<Outcome, { person: string }> =>
  outcome?.state === 'added' || outcome?.state === 'partial';

/** A row's name, as its field starts: the best name a provider gave, else its address, else someone on Slack. */
function rowName(row: FoundRow): string {
  const best = row.names[0];
  if (best !== undefined) {
    const text = envelopedText(best).trim();
    if (text !== '') return text;
  }
  const address = row.handles.map((each) => addressOf(each.handle)).find((each) => each !== null);
  if (address != null) return address;
  const first = row.handles[0];
  return first === undefined ? '' : identityText(first.handle, first.kind, first.name);
}

/** Someone kept, in words: the person's own name for them, else the latest a provider gave. */
function keptName(person: KeptPerson): string {
  if (person.label !== null) return person.label;
  if (person.name !== null) return envelopedText(person.name).trim();
  return person.handles.map(addressOf).find((each) => each !== null) ?? '';
}

/** A kept person's name as the screen draws it: their own plain, a provider's as a sender's words. */
function KeptName({ person }: { person: KeptPerson }) {
  return person.label !== null ? <span>{person.label}</span> : <SenderWords text={keptName(person)} />;
}

/** How often a row was seen, as its evidence line says it. */
function evidenceWords(row: FoundRow): string {
  return [
    row.seen.mail > 0 ? DISCOVER_PEOPLE_COPY.messages(row.seen.mail) : null,
    row.seen.slack > 0 ? DISCOVER_PEOPLE_COPY.slackConversations(row.seen.slack) : null,
    row.seen.linear > 0 ? DISCOVER_PEOPLE_COPY.linearIssues(row.seen.linear) : null,
    row.seen.sessions > 0 ? DISCOVER_PEOPLE_COPY.readInSessions(row.seen.sessions) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A handle's chip: its kind's mark and its words; dashed where someone kept has it already (board `.hc.known`). */
function HandleChip({
  handle,
  workspaces,
}: {
  handle: FoundRow['handles'][number];
  workspaces: (handle: string) => string | null;
}) {
  const Icon = KIND_ICON[handle.kind];
  const where = handle.kind === 'mail' ? null : workspaces(handle.handle);
  return (
    <span
      data-slot="handle-chip"
      data-known={handle.known ? '' : undefined}
      className={`inline-flex max-w-full items-center gap-(--cue-space-1) overflow-hidden whitespace-nowrap rounded-full px-(--cue-space-2) text-(length:--cue-text-label) leading-5 ${handle.known ? 'border border-border border-dashed text-fg-subtle' : 'bg-surface-2 text-fg-muted'}`}
    >
      <Icon aria-hidden="true" className="size-3 shrink-0 text-fg-subtle" />
      <span className="min-w-0 truncate">
        <IdentityWords handle={handle.handle} provider={handle.kind} name={handle.name} />
        {where === null ? null : (
          <>
            {' · '}
            <UntrustedText text={where} />
          </>
        )}
      </span>
    </span>
  );
}

/** A row's details (board `.det`): each source that saw them and how much, and what joined them. */
function RowDetails({ id, row, sources }: { id: string; row: FoundRow; sources: readonly DiscoverSource[] }) {
  const lines = [...row.bySource.entries()].flatMap(([sourceId, count]) => {
    const source = sources.find((each) => each.id === sourceId);
    if (source === undefined) return [];
    const kind = source.kind === 'sessions' ? 'mail' : source.kind;
    return [
      {
        key: sourceId,
        k: DISCOVER_PEOPLE_COPY.words[source.kind],
        v: source.name,
        n:
          source.kind === 'sessions'
            ? DISCOVER_PEOPLE_COPY.readInSessions(count)
            : countWords(kind === 'mail' ? 'mail' : kind, count),
      },
    ];
  });
  const by = row.joinedBy;
  const joined =
    by.length === 0
      ? null
      : by.length > 1
        ? DISCOVER_PEOPLE_COPY.joinedBy.both
        : DISCOVER_PEOPLE_COPY.joinedBy[by[0] as 'slack' | 'linear'];
  return (
    <dl
      id={id}
      data-slot="row-details"
      className="col-span-2 col-start-2 m-0 mt-(--cue-space-1) flex flex-col rounded-surface bg-surface-2 px-(--cue-space-3) py-(--cue-space-1)"
    >
      {[
        ...lines,
        ...(joined === null ? [] : [{ key: 'joined', k: DISCOVER_PEOPLE_COPY.joined, v: joined, n: '' }]),
      ].map((line) => (
        <div
          key={line.key}
          className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-baseline gap-(--cue-space-3) border-border border-t py-(--cue-space-2) text-(length:--cue-text-ui) first:border-t-0"
        >
          <dt className="text-fg-subtle">{line.k}</dt>
          <dd className="m-0 min-w-0 break-words text-fg">
            <UntrustedText text={line.v} />
          </dd>
          <dd className="m-0 whitespace-nowrap text-fg-subtle tabular-nums">{line.n}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What a row says of the people kept it meets: Adds N to Dana Reyes; Joins 2 people. */
function KeptMark({ row }: { row: FoundRow }) {
  const [first] = row.kept;
  if (first === undefined)
    return row.keptApart ? (
      <span data-slot="row-kept-apart">
        <StatusMark tone="warn">{DISCOVER_PEOPLE_COPY.keptApart}</StatusMark>
      </span>
    ) : null;
  if (row.kept.length > 1)
    return <StatusMark tone="accent">{DISCOVER_PEOPLE_COPY.joinsPeople(row.kept.length)}</StatusMark>;
  return (
    <StatusMark tone="accent">
      <span data-slot="row-adds">
        {DISCOVER_PEOPLE_COPY.addsTo} {row.adds} {DISCOVER_PEOPLE_COPY.to} <KeptName person={first} />
      </span>
    </StatusMark>
  );
}

/** One row of Found (board `.pr`): tick · name, editable · its state, ⋯ and ›; its handles; how often, which opens. */
function PersonFoundRow({
  row,
  name,
  named,
  onName,
  ticked,
  onTick,
  open,
  onToggle,
  outcome,
  busy,
  sources,
  workspaces,
  onJoinWith,
  onSeparate,
  onOpen,
  separating = false,
  problem = null,
}: {
  row: FoundRow;
  name: string;
  /** The person typed the name: no longer a provider's. */
  named: boolean;
  onName: (name: string) => void;
  ticked: boolean;
  onTick: (on: boolean) => void;
  open: boolean;
  onToggle: () => void;
  outcome: Outcome | undefined;
  busy: boolean;
  sources: readonly DiscoverSource[];
  workspaces: (handle: string) => string | null;
  onJoinWith: () => void;
  onSeparate: (handle: string) => void;
  onOpen: () => void;
  /** Separate is being written: the row's ⋯ waits. */
  separating?: boolean | undefined;
  /** What a write from the row came to, when it was refused. */
  problem?: string | null | undefined;
}) {
  const detailsId = useId();
  const [kept] = row.kept;
  const shown = kept !== undefined ? keptName(kept) : name;
  // Separate between two handles one person kept holds is their profile's, not Discover's: offered only across people.
  const separable = row.handles.filter((handle) => separatePairs(row, handle.handle).length > 0);
  const status =
    outcome?.state === 'added' ? (
      <StatusMark tone="ok">{outcomeWords(outcome)}</StatusMark>
    ) : outcome?.state === 'adding' ? (
      <span className="flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
        <Spinner size="sm" aria-hidden="true" />
        {DISCOVER_PEOPLE_COPY.adding}
      </span>
    ) : outcome?.state === 'partial' ? (
      <StatusMark tone="warn">{outcome.words}</StatusMark>
    ) : outcome?.state === 'refused' ? (
      <StatusMark tone="danger">{outcome.words}</StatusMark>
    ) : outcome?.state === 'nothing' ? (
      <StatusMark tone="neutral">{outcomeWords(outcome)}</StatusMark>
    ) : (
      <KeptMark row={row} />
    );
  return (
    <li
      data-slot="found-row"
      data-row={row.key}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-(--cue-space-3) gap-y-(--cue-space-1) border-border border-t py-(--cue-space-3) first:border-t-0"
    >
      <Checkbox
        size="sm"
        aria-label={DISCOVER_PEOPLE_COPY.addRow(shown)}
        checked={ticked}
        disabled={busy}
        onCheckedChange={(checked: boolean) => onTick(checked)}
      />
      {kept !== undefined ? (
        <span className="min-w-0 truncate font-semibold text-(length:--cue-text-body) text-fg">
          <KeptName person={kept} />
        </span>
      ) : (
        <Input
          size="sm"
          value={name}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          aria-label={DISCOVER_PEOPLE_COPY.nameFor(shown)}
          // A name a provider gave is someone else's words until the person edits it (§10).
          title={named ? undefined : COPY.fromOutside}
          data-from-outside={named ? undefined : ''}
          onValueChange={(value: string) => onName(value)}
          className="max-w-80 font-semibold"
        />
      )}
      <span className="flex items-center justify-end gap-(--cue-space-2)">
        {status}
        {outcome !== undefined ? null : (
          <>
            {separating ? (
              <Spinner size="sm" label={DISCOVER_PEOPLE_COPY.separate} />
            ) : (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger
                  render={
                    <IconButton
                      size="sm"
                      variant="ghost"
                      icon={Ellipsis}
                      aria-label={DISCOVER_PEOPLE_COPY.moreFor(shown)}
                      disabled={busy}
                      data-slot="row-menu"
                    />
                  }
                />
                <DropdownMenu.Content align="end">
                  <DropdownMenu.Item onClick={onJoinWith}>{DISCOVER_PEOPLE_COPY.joinWith}</DropdownMenu.Item>
                  {separable.length > 0 ? (
                    <>
                      <DropdownMenu.Separator />
                      {separable.map((handle) => (
                        <DropdownMenu.Item key={handle.handle} onClick={() => onSeparate(handle.handle)}>
                          <span>
                            {DISCOVER_PEOPLE_COPY.separate}{' '}
                            <IdentityWords handle={handle.handle} provider={handle.kind} name={handle.name} />
                          </span>
                        </DropdownMenu.Item>
                      ))}
                    </>
                  ) : null}
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            )}
            <IconButton
              size="sm"
              variant="ghost"
              icon={ChevronRight}
              aria-label={DISCOVER_PEOPLE_COPY.openRow(shown)}
              title={DISCOVER_PEOPLE_COPY.openIt}
              disabled={busy}
              data-slot="row-open"
              onClick={onOpen}
            />
          </>
        )}
      </span>
      <span
        data-slot="row-handles"
        className="col-span-2 col-start-2 flex min-w-0 flex-wrap items-center gap-(--cue-space-2)"
      >
        {row.handles.map((handle) => (
          <HandleChip key={handle.handle} handle={handle} workspaces={workspaces} />
        ))}
      </span>
      {(outcome?.state === 'refused' || outcome?.state === 'partial') && outcome.message !== null ? (
        <span role="alert" className="col-span-2 col-start-2 text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={outcome.message} />
        </span>
      ) : problem !== null ? (
        <span
          role="alert"
          data-slot="row-problem"
          className="col-span-2 col-start-2 text-(length:--cue-text-ui) text-danger"
        >
          <UntrustedText text={problem} />
        </span>
      ) : null}
      {outcome?.state === 'nothing' && outcome.reason !== null ? (
        <span data-slot="row-reason" className="col-span-2 col-start-2 text-(length:--cue-text-ui) text-fg-muted">
          {outcome.reason}
        </span>
      ) : null}
      {outcome !== undefined && outcome.state !== 'adding' && outcome.dropped > 0 ? (
        <span data-slot="row-dropped" className="col-span-2 col-start-2 text-(length:--cue-text-ui) text-fg-muted">
          {DISCOVER_PEOPLE_COPY.notAddedCount(outcome.dropped)}
        </span>
      ) : null}
      <button
        type="button"
        data-slot="row-evidence"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        onClick={onToggle}
        className="col-span-2 col-start-2 inline-flex cursor-pointer items-center gap-(--cue-space-2) justify-self-start rounded-control border-0 bg-transparent px-(--cue-space-1) py-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted tabular-nums hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span>{evidenceWords(row)}</span>
        <ChevronDown aria-hidden="true" className={`size-3.5 text-fg-subtle ${open ? 'rotate-180' : ''}`} />
      </button>
      {open ? <RowDetails id={detailsId} row={row} sources={sources} /> : null}
    </li>
  );
}

/** Where the rows will go while the sources are read (board `#reading`): rows in their shape. */
function RowSkeletons() {
  return (
    <div role="presentation" aria-hidden="true" data-slot="found-skeleton" className="flex flex-col">
      {['w-1/3', 'w-1/4'].map((width) => (
        <div
          key={width}
          className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-(--cue-space-3) gap-y-(--cue-space-2) border-border border-t py-(--cue-space-3)"
        >
          <Skeleton className="size-4" />
          <Skeleton className={`h-3.5 ${width}`} />
          <Skeleton className="col-start-2 h-4 w-2/5" />
          <Skeleton className="col-start-2 h-2.5 w-1/3" />
        </div>
      ))}
    </div>
  );
}

// ── The pane ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The pane's phase: choosing what to read, reading and its results, adding, and done. */
type Phase = 'choose' | 'reading' | 'results' | 'adding' | 'done';

/** The agent's part: not yet asked, asking, its cards, no AI account, or couldn't. */
type Agent =
  | { readonly state: 'idle' }
  | { readonly state: 'asking'; readonly provider: AnalyseProvider | null }
  | {
      readonly state: 'answered';
      readonly provider: AnalyseProvider | null;
      readonly proposals: readonly Proposal[];
      /** How many rows it asked about, of how many could have been: fewer where the request had to fit. */
      readonly asked: number;
      readonly of: number;
    }
  /** `down`: none could be read because the event service wasn't running. */
  | { readonly state: 'none'; readonly down?: boolean }
  /** `down`: it couldn't be asked because the event service wasn't running. */
  | { readonly state: 'failed'; readonly provider: AnalyseProvider | null; readonly down?: boolean };

/** One run of reads: replaced by the next, so an older one's answers are never said of it. */
interface Control {
  readonly token: symbol;
  stop: boolean;
  /** Every read of this run, a Try again during it too: the agent is asked once all of them end. */
  readonly pending: Set<Promise<void>>;
}

/** The most profiles of people kept read for one ask: those its rows meet and those it may ask about. */
const MOST_PROFILES = 40;

/** One read of a run, kept until it ends. */
function track(own: Control, reading: Promise<void>): void {
  own.pending.add(reading);
  void reading.finally(() => own.pending.delete(reading));
}

/** The pane, with its toasts. */
export function DiscoverPeople(props: {
  people: readonly PersonView[];
  onClose: () => void;
  /** People were added or added to: the list reads them again and marks them New. */
  onAdded: (ids: readonly string[]) => void;
  /** Done's Open: the person's profile. */
  onOpen: (id: string) => void;
}) {
  return (
    <Toast.Provider>
      <DiscoverPeoplePane {...props} />
      {/* A hairline all round, never a stripe down its left edge (the hard rule). */}
      <Toast.Viewport toastClassName="border-l border-l-border" />
    </Toast.Provider>
  );
}

function DiscoverPeoplePane({
  people,
  onClose,
  onAdded,
  onOpen,
}: {
  people: readonly PersonView[];
  onClose: () => void;
  onAdded: (ids: readonly string[]) => void;
  onOpen: (id: string) => void;
}) {
  const bridge = useBridge();
  const toast = useToast();
  const navigate = useShellNavigate();
  const titleId = useId();
  const { view, tenants } = useTenantView();
  const eventsHere = useEventsHere();
  const service = useEventService();
  // The event service isn't running (or is on its way up), here, where it can be started: what it reads can't be.
  const serviceOff = eventsHere && (service.canStart || service.state === 'starting');
  const accounts = useAccountsInfo();
  const linear = useLinearConnections();
  // Under All workspaces, it asks which first (§3): the one it would choose, until another is picked.
  const [picked, setPicked] = useState<string | null>(null);
  const word = picked ?? workspaceHere(view, tenants);
  const tenant = tenants.find((each) => each.word === word) ?? null;
  const { sources, slackViews, reloadSlack } = useSources(tenant);
  const runOn = useRunOn(word, tenant);
  const [chosenRunOn, setChosenRunOn] = useState<AnalyseProvider | null>(null);
  const provider = chosenRunOn !== null && runOn.offered.includes(chosenRunOn) ? chosenRunOn : runOn.fallback;

  // Choose: every source ticked, the last 30 days (`#choose`).
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [span, setSpan] = useState<PeopleSpan>('30d');
  const [phase, setPhase] = useState<Phase>('choose');
  const [runs, setRuns] = useState<ReadonlyMap<string, SourceRun>>(new Map());
  const [finds, setFinds] = useState<ReadonlyMap<string, readonly Find[]>>(new Map());
  const [stopping, setStopping] = useState(false);
  const control = useRef<Control | null>(null);
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      control.current = null;
    };
  }, []);

  // What the person decided: the pairs kept apart (read once, then each Not them and Separate), their joins.
  const [apart, setApart] = useState<ReadonlySet<string>>(new Set());
  const [joins, setJoins] = useState<readonly (readonly [string, string])[]>([]);
  const [joinsToKept, setJoinsToKept] = useState<ReadonlyMap<string, string>>(new Map());
  const [agent, setAgent] = useState<Agent>({ state: 'idle' });
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [details, setDetails] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [joinAsk, setJoinAsk] = useState<{ a: string; b: string; pairs: [string, string][] } | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [emailsFor, setEmailsFor] = useState<DiscoverSource | null>(null);
  // Not them, Separate: what is being written, and what a refusal said, on its card or its row.
  const [writing, setWriting] = useState<string | null>(null);
  const [refusals, setRefusals] = useState<ReadonlyMap<string, string>>(new Map());
  // The profiles of people kept read for Same person? and for pairs kept apart (`search person`): their keys, and
  // which of their handles were seen in this workspace.
  const [profiles, setProfiles] = useState<ReadonlyMap<string, ProfileView>>(new Map());
  // Add, while and after it runs.
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map());
  const [plans, setPlans] = useState<readonly { row: FoundRow; plan: AddPlan }[]>([]);
  const [leaveOut, setLeaveOut] = useState<ReadonlySet<string>>(new Set());

  const chosen = useMemo(() => sources.filter((source) => !off.has(source.id)), [sources, off]);
  // This workspace's places: its accounts, and its Linear workspaces' connections.
  const placesHere = useMemo(() => {
    const places = new Set(sources.flatMap((source) => (source.place === null ? [] : [source.place])));
    for (const account of tenant?.accounts ?? []) places.add(account.id);
    return places as ReadonlySet<string>;
  }, [sources, tenant]);
  const keptBare = useMemo(() => keptPeople(people), [people]);
  const enrich = useCallback(
    (list: readonly KeptPerson[], read: ReadonlyMap<string, ProfileView>) =>
      list.map((person) => {
        const profile = read.get(person.id);
        return profile === undefined ? person : withProfile(person, profile, placesHere);
      }),
    [placesHere],
  );
  const kept = useMemo(() => enrich(keptBare, profiles), [enrich, keptBare, profiles]);
  // The people kept in this workspace: those its accounts or Linear workspaces saw, for Same person? to read.
  const keptHereIds = useMemo(
    () => new Set(people.filter((person) => person.places.some((place) => placesHere.has(place))).map((p) => p.id)),
    [people, placesHere],
  );
  const keptHere = useMemo(() => kept.filter((person) => keptHereIds.has(person.id)), [kept, keptHereIds]);

  // Rows come in as each source finishes (§11): only finished sources' finds are shown.
  const shownFinds = useMemo(
    () => [...finds.entries()].flatMap(([id, list]) => (runs.get(id)?.state === 'done' ? list : [])),
    [finds, runs],
  );
  const allRows = useMemo(
    () => buildRows({ finds: shownFinds, kept, apart, joins, joinsToKept }),
    [shownFinds, kept, apart, joins, joinsToKept],
  );
  const rows = useMemo(
    () => allRows.filter((row) => !row.handles.some((handle) => leaveOut.has(handle.handle))),
    [allRows, leaveOut],
  );
  const handlesOf = (row: FoundRow) => row.handles.map((each) => each.handle);
  /** Every handle a row stands for, as core stores them: what it found, and every handle of the people kept it meets. */
  const keysOf = (row: FoundRow) => [...new Set([...handlesOf(row), ...row.kept.flatMap((person) => person.keys)])];
  const isTicked = (row: FoundRow) => row.handles.some((each) => ticks.has(each.handle));
  const typedName = (row: FoundRow): string | undefined => {
    for (const each of row.handles) {
      const typed = names.get(each.handle);
      if (typed !== undefined) return typed;
    }
    return undefined;
  };
  const nameOf = (row: FoundRow) => typedName(row) ?? rowName(row);
  const busy = phase === 'adding';

  /** A handle's workspace in words, for its chip: Slack's from its accounts, Linear's from `linear list`. */
  const workspaceOfHandle = useCallback(
    (handle: string): string | null => {
      if (handle.startsWith('slack:')) {
        const team = handle.slice('slack:'.length).split('/')[0] ?? '';
        return accounts.slackWorkspaces.get(team) ?? null;
      }
      if (handle.startsWith('linear:')) {
        const org = handle.slice('linear:'.length).split('/')[0] ?? '';
        const connection = (linear ?? []).find((each) => each.organizationId === org);
        return connection === undefined ? null : connection.organization || connection.name;
      }
      return null;
    },
    [accounts, linear],
  );

  const setRun = useCallback(
    (id: string, change: (now: SourceRun) => SourceRun) =>
      setRuns((now) => new Map(now).set(id, change(now.get(id) ?? WAITING))),
    [],
  );

  /** The agent, once (§6): on the rows so far, the people kept here, and the pairs kept apart among them. */
  /** The profiles of `ids` not read yet, a few at a time; what could not be read is left out. */
  const readProfiles = useCallback(
    async (ids: readonly string[], have: ReadonlyMap<string, ProfileView>) => {
      const next = new Map(have);
      const queue = ids.filter((id) => !have.has(id)).slice(0, MOST_PROFILES);
      const worker = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          try {
            const result = await bridge.cli({ kind: 'searchPerson', personId: id, limit: 1 });
            const read = result.status === 'ok' ? readPerson(result.data) : null;
            if (read !== null) next.set(id, read.profile);
          } catch {
            // Not read: only their plain handles are matched, and none of theirs is sent.
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
      return next;
    },
    [bridge],
  );

  /**
   * The agent, once (§6): the profiles of the people kept that the rows meet or it may ask about are read first — so
   * every pair kept apart is seen, and only their handles seen here are sent — then the rows so far, with the pairs kept
   * apart among them, as many as fit.
   */
  const ask = useCallback(async () => {
    if (!eventsHere || provider === null || word === null) {
      setAgent({ state: 'none', down: serviceOff });
      return;
    }
    setAgent({ state: 'asking', provider });
    const rowsBefore = buildRows({ finds: shownFinds, kept, apart, joins, joinsToKept });
    const first = matchAsk({ workspace: word, provider, rows: rowsBefore, kept: keptHere, apart });
    const wanted = [
      ...rowsBefore.flatMap((row) => row.kept.map((person) => person.id)),
      ...[...(first?.ids.values() ?? [])].flatMap((ref) => ('person' in ref ? [ref.person] : [])),
    ];
    const read = await readProfiles([...new Set(wanted)], profiles);
    if (!alive.current) return;
    setProfiles(read);
    const keptNow = enrich(keptBare, read);
    const rowsNow = buildRows({ finds: shownFinds, kept: keptNow, apart, joins, joinsToKept });
    const asked: MatchAsk | null = matchAsk({
      workspace: word,
      provider,
      rows: rowsNow,
      kept: keptNow.filter((person) => keptHereIds.has(person.id)),
      apart,
    });
    if (asked === null) {
      setAgent({ state: 'answered', provider, proposals: [], asked: 0, of: 0 });
      return;
    }
    let result: CliResult;
    try {
      result = await bridge.cli({ kind: 'peopleMatch', request: asked.request });
    } catch {
      if (alive.current) setAgent({ state: 'failed', provider });
      return;
    }
    if (!alive.current) return;
    const answer = result.status === 'ok' ? readPeopleMatch(result.data) : null;
    if (answer === null || answer.kind === 'failed')
      setAgent({ state: 'failed', provider, down: result.status === 'failed' && isServiceDown(result) });
    else if (answer.kind === 'no-account') setAgent({ state: 'none' });
    else
      setAgent({
        state: 'answered',
        provider,
        proposals: proposalsOf(answer.groups, asked, rowsNow),
        asked: asked.asked,
        of: asked.of,
      });
  }, [
    apart,
    bridge,
    enrich,
    eventsHere,
    joins,
    joinsToKept,
    kept,
    keptBare,
    keptHere,
    keptHereIds,
    profiles,
    provider,
    readProfiles,
    serviceOff,
    shownFinds,
    word,
  ]);

  // The agent is asked once the reads end (§6), on the rows as the last answers left them: after they are drawn.
  const [askPending, setAskPending] = useState(false);
  /**
   * Same person?'s Try again: the AI accounts read again first when none were, as with the event service off — busy
   * with its spinner while they are read — then asked as the reads' end asks.
   */
  const reloadAi = runOn.reload;
  const [askingAgain, setAskingAgain] = useState(false);
  const askAgain = useCallback(async () => {
    if (provider !== null) {
      await ask();
      return;
    }
    setAskingAgain(true);
    try {
      await reloadAi();
    } finally {
      if (alive.current) setAskingAgain(false);
    }
    if (alive.current) setAskPending(true);
  }, [provider, ask, reloadAi]);
  useEffect(() => {
    if (!askPending || phase !== 'results') return;
    setAskPending(false);
    void ask();
  }, [askPending, phase, ask]);

  /** One source, a batch a call, from where it stood: Stop takes effect between calls (§11). */
  const readSource = useCallback(
    async (source: DiscoverSource, own: Control, since: PeopleSpan) => {
      for (let batch = 0; batch < MOST_BATCHES; batch += 1) {
        const live = () => control.current?.token === own.token && alive.current;
        if (!live()) return;
        if (own.stop) {
          setRun(source.id, (now) => ({ ...now, state: 'stopped' }));
          return;
        }
        const before = runsRef.current.get(source.id) ?? WAITING;
        setRun(source.id, (now) => ({ ...now, state: 'running', problem: null, down: false }));
        let result: CliResult | null = null;
        let problem: string = DISCOVER_PEOPLE_COPY.unreadable;
        try {
          result = await bridge.cli(sourceCall(source, since, before.cursor));
        } catch (error) {
          problem = errorMessage(error);
        }
        if (!live()) return;
        const read = result !== null && result.status === 'ok' ? findsOf(source, result.data) : null;
        if (read === null) {
          const down = result !== null && result.status === 'failed' && isServiceDown(result);
          if (result !== null && result.status === 'failed') problem = result.message;
          setRun(source.id, (now) => ({ ...now, state: 'failed', problem, down }));
          return;
        }
        setFinds((now) => new Map(now).set(source.id, [...(now.get(source.id) ?? []), ...read.finds]));
        const next = read.read.cursor;
        setRun(source.id, (now) => ({
          ...now,
          cursor: next,
          done: now.done + read.read.done,
          of: read.read.of ?? now.of,
          emails: read.read.emails ?? now.emails,
          state: next === null ? 'done' : now.state,
        }));
        runsRef.current = new Map(runsRef.current).set(source.id, { ...before, cursor: next });
        if (next === null) return;
      }
      setRun(source.id, (now) => ({ ...now, state: 'done' }));
    },
    [bridge, setRun],
  );

  /** Reads the sources not done yet, each on its own, and asks the agent once they all end (§6). */
  const read = useCallback(
    async (which: readonly DiscoverSource[], since: PeopleSpan) => {
      const own: Control = { token: Symbol('discover'), stop: false, pending: new Set() };
      control.current = own;
      setStopping(false);
      setPhase('reading');
      for (const source of which) track(own, readSource(source, own, since));
      // A Try again during the run joins it: the agent waits for that read too.
      while (own.pending.size > 0) await Promise.all([...own.pending]);
      if (control.current?.token !== own.token || !alive.current) return;
      control.current = null;
      setStopping(false);
      setPhase('results');
      setAskPending(true);
    },
    [readSource],
  );

  /** Discover: the pairs kept apart, then every source ticked, from the start. */
  const start = async () => {
    setProblem(null);
    setRuns(new Map(chosen.map((source) => [source.id, WAITING])));
    setFinds(new Map());
    setAgent({ state: 'idle' });
    setAnswered(new Set());
    setTicks(new Set());
    try {
      const listed = await bridge.cli({ kind: 'searchApart', list: true });
      const pairs = listed.status === 'ok' ? (readApartResult(listed.data) ?? []) : [];
      // Matched by the handles as core stores them (`aKey`, `bKey`), never the shown words.
      if (alive.current)
        setApart(
          new Set(
            pairs.flatMap((pair) => (pair.aKey === null || pair.bKey === null ? [] : [pairKey(pair.aKey, pair.bKey)])),
          ),
        );
    } catch {
      // No pairs read: nothing joins across one that is kept, and Not them writes them again.
    }
    void read(chosen, span);
  };

  const stop = () => {
    if (control.current !== null) control.current.stop = true;
    setStopping(true);
  };

  const goOn = () => {
    const left = chosen.filter((source) => runs.get(source.id)?.state === 'stopped');
    void read(left, span);
  };

  const retry = (source: DiscoverSource) => {
    // A source that failed is read again from where it stood. While the others are read, it joins their run, and the
    // agent waits for it; after, it is a run of its own, with the banner and Stop, and Add waits for it.
    const own = control.current;
    if (own !== null) track(own, readSource(source, own, span));
    else void read([source], span);
  };

  /**
   * Keeps `pairs` apart (§5.4): Not them, or Separate. Each is written first, one call a pair, and only once every one
   * is kept does the screen move; a refusal is given back, and nothing is marked.
   */
  const keepApart = async (
    pairs: readonly [string, string][],
    why: 'not-them' | 'separated',
  ): Promise<string | null> => {
    for (const [a, b] of pairs) {
      try {
        const result = await bridge.cli({ kind: 'searchApart', a, b, why });
        if (result.status !== 'ok')
          return result.status === 'failed' ? result.message : DISCOVER_PEOPLE_COPY.unreadable;
      } catch (error) {
        return errorMessage(error);
      }
    }
    if (alive.current) setApart((now) => new Set([...now, ...pairs.map(([a, b]) => pairKey(a, b))]));
    return null;
  };

  const refused = (key: string, message: string | null) =>
    setRefusals((now) => {
      const next = new Map(now);
      if (message === null) next.delete(key);
      else next.set(key, message);
      return next;
    });

  const notThem = async (proposal: Proposal, row: FoundRow, other: { row: FoundRow } | { person: KeptPerson }) => {
    const theirs = 'row' in other ? handlesOf(other.row) : other.person.keys;
    setWriting(proposal.id);
    const said = await keepApart(pairsBetween(handlesOf(row), theirs), 'not-them');
    if (!alive.current) return;
    setWriting(null);
    refused(proposal.id, said);
    if (said === null) setAnswered((now) => new Set([...now, proposal.id]));
  };

  const joinThem = (proposal: Proposal, row: FoundRow, other: { row: FoundRow } | { person: KeptPerson }) => {
    setAnswered((now) => new Set([...now, proposal.id]));
    const first = row.handles[0]?.handle;
    if (first === undefined) return;
    if ('row' in other) {
      const theirs = other.row.handles[0]?.handle;
      if (theirs !== undefined) setJoins((now) => [...now, [first, theirs]]);
    } else setJoinsToKept((now) => new Map(now).set(first, other.person.id));
  };

  const separate = async (row: FoundRow, handle: string) => {
    // Never between two handles one person kept holds: that is their profile's Separate.
    const pairs = separatePairs(row, handle);
    if (pairs.length === 0) return;
    setWriting(`separate:${row.key}`);
    const said = await keepApart(pairs, 'separated');
    if (!alive.current) return;
    setWriting(null);
    refused(row.key, said);
  };

  /** Join with… (§5.3): at once, or — across a pair kept apart — once the person says so, forgetting it first. */
  const joinRows = (row: FoundRow, other: FoundRow) => {
    const a = row.handles[0]?.handle;
    const b = other.handles[0]?.handle;
    if (a === undefined || b === undefined) return;
    // Every pair between them, the handles of the people kept they meet too, as core stores them.
    const pairs = pairsBetween(keysOf(row), keysOf(other)).filter(([x, y]) => apart.has(pairKey(x, y)));
    if (pairs.length > 0) {
      setJoinAsk({ a, b, pairs });
      return;
    }
    setJoins((now) => [...now, [a, b]]);
  };

  const joinApart = async () => {
    if (joinAsk === null) return;
    setJoinBusy(true);
    let said: string | null = null;
    for (const [a, b] of joinAsk.pairs) {
      try {
        const result = await bridge.cli({ kind: 'searchApart', a, b, forget: true });
        if (result.status !== 'ok')
          said = result.status === 'failed' ? result.message : DISCOVER_PEOPLE_COPY.unreadable;
      } catch (error) {
        said = errorMessage(error);
      }
      if (said !== null) break;
    }
    if (!alive.current) return;
    if (said !== null) {
      // Not forgotten: nothing joins, and the dialog closes on what it said.
      setProblem(said);
      setJoinBusy(false);
      setJoinAsk(null);
      return;
    }
    const forgotten = new Set(joinAsk.pairs.map(([a, b]) => pairKey(a, b)));
    setApart((now) => new Set([...now].filter((key) => !forgotten.has(key))));
    setJoins((now) => [...now, [joinAsk.a, joinAsk.b]]);
    setJoinBusy(false);
    setJoinAsk(null);
  };

  const tick = (row: FoundRow, on: boolean) =>
    setTicks((now) => {
      const next = new Set(now);
      if (on) next.add(row.key);
      else for (const each of row.handles) next.delete(each.handle);
      return next;
    });

  const ticked = rows.filter(isTicked);

  /**
   * Where `search add` takes an identity (core's place rule): only a place of this workspace's — core refuses any other
   * — and of these, an address under a mailbox, a Slack account or a Linear connection; a Slack handle only under a
   * Slack account; a Linear handle only under a connection.
   */
  const slackPlaces = new Set(
    (tenant?.accounts ?? []).flatMap((account) => (account.platform === 'slack' ? [account.id] : [])),
  );
  const placeFits = (handle: string, place: string): boolean => {
    if (!placesHere.has(place)) return false;
    // Any Slack account of this workspace: a Grid or Slack Connect member is seen from another team's account.
    if (handle.startsWith('slack:')) return slackPlaces.has(place);
    if (handle.startsWith('linear:')) return place.startsWith('lnc_');
    return true;
  };

  /** Add (plan "Add"): each ticked row in turn, the button busy and everything off until the last is done. */
  const addAll = async () => {
    const chosenRows = ticked;
    // The workspace in view: core keeps a person only with what that workspace saw.
    const workspace = word;
    if (chosenRows.length === 0 || workspace === null) return;
    const planned = chosenRows.map((row) => ({
      row,
      plan: addPlan(row, row.kept.length > 0 ? null : nameOf(row), placeFits),
    }));
    setPlans(planned);
    setDetails(new Set());
    setOpened(null);
    setOutcomes(new Map());
    setPhase('adding');
    const said = (key: string, outcome: Outcome) => setOutcomes((now) => new Map(now).set(key, outcome));
    const addedIds: string[] = [];
    // In each row's order (`AddPlan`): the links first — core refuses two people kept apart, so a refusal there leaves
    // nothing written and nothing is added — then the adds of what no one kept holds. What a later call refuses is said
    // as it is: joined, not added.
    for (const { row, plan } of planned) {
      said(row.key, { state: 'adding' });
      let outcome: Outcome;
      let person = plan.to;
      let created = false;
      let linked = 0;
      let added = 0;
      let already = 0;
      let kept = false;
      // Where a thrown error left it: during the links, or the adds.
      let stage: 'link' | 'add' = 'link';
      const { dropped } = plan;
      const words = (result: CliResult): string =>
        result.status === 'failed' ? result.message : DISCOVER_PEOPLE_COPY.unreadable;
      try {
        let refusal: { stage: 'link' | 'add'; message: string; apart: boolean } | null = null;
        for (const [personId, otherId] of plan.link) {
          // Never `forgetApart`: two people kept apart stay apart, whatever the row says.
          const result = await bridge.cli({ kind: 'searchLink', personId, otherId });
          if (result.status !== 'ok') {
            refusal = {
              stage: 'link',
              message: words(result),
              apart: result.status === 'failed' && result.code === 'KEPT_APART',
            };
            break;
          }
          linked += 1;
        }
        if (refusal === null) stage = 'add';
        if (refusal === null)
          for (const request of plan.adds) {
            // Once the first add made them, the rest add to them: by their id, with no name of their own.
            const result = await bridge.cli({
              kind: 'searchAdd',
              workspace,
              request: person === null ? request : { to: person, identities: request.identities },
            });
            const answer = result.status === 'ok' ? readAddResult(result.data) : null;
            if (answer === null) {
              // Core's own words: a CONFLICT is a handle kept apart, or someone else's already.
              refusal = { stage: 'add', message: words(result), apart: false };
              break;
            }
            kept = true;
            added += answer.added;
            already += answer.already;
            created = created || answer.created;
            person = answer.person;
          }
        if (refusal !== null) {
          const into = !created;
          if (refusal.stage === 'link')
            outcome =
              linked > 0 && person !== null
                ? {
                    state: 'partial',
                    person,
                    count: 0,
                    into,
                    dropped,
                    words: DISCOVER_PEOPLE_COPY.joinedInPart,
                    message: refusal.message,
                  }
                : {
                    state: 'refused',
                    words: refusal.apart ? DISCOVER_PEOPLE_COPY.notJoinedApart : DISCOVER_PEOPLE_COPY.notJoined,
                    message: refusal.message,
                    dropped,
                  };
          else
            outcome =
              person !== null && (kept || linked > 0)
                ? {
                    state: 'partial',
                    person,
                    count: added,
                    into,
                    dropped,
                    words: kept ? DISCOVER_PEOPLE_COPY.addedInPart : DISCOVER_PEOPLE_COPY.joinedNotAdded,
                    message: refusal.message,
                  }
                : { state: 'refused', words: DISCOVER_PEOPLE_COPY.notAdded, message: refusal.message, dropped };
        } else if (person === null || (linked === 0 && added === 0 && !created)) {
          // Nothing could go where it was seen, or core had nothing new for the one person kept it meets: never Added.
          outcome = {
            state: 'nothing',
            reason: person !== null && already > 0 ? DISCOVER_PEOPLE_COPY.alreadyTheirs : null,
            dropped,
          };
        } else outcome = { state: 'added', person, count: added, into: !created, joined: linked > 0, dropped };
      } catch (error) {
        const message = errorMessage(error);
        outcome =
          stage === 'link'
            ? // Thrown during the links: joined in part where some went, else nothing joined and nothing added.
              linked > 0 && person !== null
              ? {
                  state: 'partial',
                  person,
                  count: 0,
                  into: !created,
                  dropped,
                  words: DISCOVER_PEOPLE_COPY.joinedInPart,
                  message,
                }
              : { state: 'refused', words: DISCOVER_PEOPLE_COPY.notJoined, message, dropped }
            : person !== null && (kept || linked > 0)
              ? {
                  state: 'partial',
                  person,
                  count: added,
                  into: !created,
                  dropped,
                  words: kept ? DISCOVER_PEOPLE_COPY.addedInPart : DISCOVER_PEOPLE_COPY.joinedNotAdded,
                  message,
                }
              : { state: 'refused', words: DISCOVER_PEOPLE_COPY.notAdded, message, dropped };
      }
      if (!alive.current) return;
      said(row.key, outcome);
      if (keptSomeone(outcome)) addedIds.push(outcome.person);
    }
    if (!alive.current) return;
    setTicks(new Set());
    setPhase('done');
    if (addedIds.length > 0) {
      onAdded(addedIds);
      toast.add({ title: DISCOVER_PEOPLE_COPY.addedN(addedIds.length), tone: 'ok', timeout: 3000 });
    }
  };

  const reading = phase === 'reading';
  const runState = (source: DiscoverSource) => runs.get(source.id) ?? WAITING;
  const allDone = chosen.length > 0 && chosen.every((source) => runState(source).state === 'done');
  const stoppedCount = chosen.filter((source) => runState(source).state === 'stopped').length;
  const doneCount = chosen.filter((source) => runState(source).state === 'done').length;

  // Same person? cards, as the rows stand now (`#results`, `#joined`).
  const cards =
    agent.state === 'answered'
      ? agent.proposals.flatMap((proposal) => {
          if (answered.has(proposal.id)) return [];
          const live = liveProposal(proposal, rows, keptHere, apart);
          return live === null ? [] : [{ proposal, ...live }];
        })
      : [];

  const header = (
    <DetailHeader
      titleId={titleId}
      title={DISCOVER_PEOPLE_COPY.title}
      beside={
        <span className="flex items-center gap-(--cue-space-2)">
          {tenant === null ? null : (
            <span
              data-slot="discover-workspace"
              className="inline-flex items-center gap-(--cue-space-2) rounded-full bg-surface-2 py-(--cue-space-1) pr-(--cue-space-2) pl-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted"
            >
              <TenantMark tenant={tenant} />
              <UntrustedText text={tenant.label} />
            </span>
          )}
          <InfoPopover
            term={DISCOVER_PEOPLE_COPY.title}
            label={DISCOVER_PEOPLE_COPY.about}
            sentences={DISCOVER_PEOPLE_COPY.info(tenant?.label ?? '')}
          />
        </span>
      }
      actions={
        <IconButton
          size="sm"
          variant="ghost"
          icon={X}
          aria-label={DISCOVER_PEOPLE_COPY.close}
          title={DISCOVER_PEOPLE_COPY.close}
          onClick={onClose}
        />
      }
    />
  );

  const runOnName = provider === null ? null : runOnWords(provider);
  const who = provider === null ? '' : AI_ACCOUNT_WORDS[provider].short;
  const agentInfo = (
    <InfoPopover
      term={runOnName ?? DISCOVER_PEOPLE_COPY.samePerson}
      label={DISCOVER_PEOPLE_COPY.whatSent}
      sentences={DISCOVER_PEOPLE_COPY.agentInfo}
    />
  );

  let body: ReactNode;
  const openedRow = opened === null ? undefined : rowOf(rows, opened);
  if (phase === 'choose') {
    body = (
      <ChooseView
        tenants={view.kind === 'all' && tenants.length > 1 ? tenants : []}
        word={word}
        onWord={(next) => {
          setPicked(next);
          setOff(new Set());
        }}
        sources={sources}
        off={off}
        onPick={(id, on) =>
          setOff((now) => {
            const next = new Set(now);
            if (on) next.delete(id);
            else next.add(id);
            return next;
          })
        }
        span={span}
        onSpan={setSpan}
        offered={runOn.offered}
        provider={provider}
        onProvider={setChosenRunOn}
        agentInfo={agentInfo}
        onSetUp={navigate === null ? null : () => navigate({ screen: 'ai-accounts' })}
        serviceOff={serviceOff ? <ServiceOffLine service={service} /> : null}
        onSignIn={setEmailsFor}
        slackViews={slackViews}
        canStart={chosen.length > 0}
        onStart={() => void start()}
      />
    );
  } else if (phase === 'done') {
    const tried = plans.filter(({ row }) => {
      const state = outcomes.get(row.key)?.state;
      return state === 'added' || state === 'partial' || state === 'refused' || state === 'nothing';
    });
    const addedHandles = tried.flatMap(({ row }) => (keptSomeone(outcomes.get(row.key)) ? handlesOf(row) : []));
    const others = rows.filter((row) => !row.handles.some((each) => addedHandles.includes(each.handle))).length;
    body = (
      <DoneView
        tried={tried}
        outcomes={outcomes}
        others={others}
        onDone={onClose}
        onOpen={onOpen}
        onOthers={() => {
          setLeaveOut((now) => new Set([...now, ...addedHandles]));
          setPlans([]);
          setOutcomes(new Map());
          setPhase('results');
        }}
      />
    );
  } else if (openedRow !== undefined && !busy) {
    body = (
      <RowProfile
        row={openedRow}
        name={nameOf(openedRow)}
        named={typedName(openedRow) !== undefined}
        onName={(value) => setNames((now) => new Map(now).set(openedRow.key, value))}
        ticked={isTicked(openedRow)}
        onTick={(on) => tick(openedRow, on)}
        others={rows.filter((row) => row.key !== openedRow.key)}
        onJoin={(other) => joinRows(openedRow, other)}
        onSeparate={(handle) => void separate(openedRow, handle)}
        sources={sources}
        workspaces={workspaceOfHandle}
        onBack={() => setOpened(null)}
      />
    );
  } else if (phase === 'results' && allDone && agent.state !== 'asking' && rows.length === 0) {
    body = (
      <PageEmpty
        icon={Users}
        title={DISCOVER_PEOPLE_COPY.nobody}
        fact={DISCOVER_PEOPLE_COPY.lastDays(SPAN_DAYS[span])}
        actions={
          <Button variant="secondary" onClick={onClose}>
            {DISCOVER_PEOPLE_COPY.done}
          </Button>
        }
      />
    );
  } else {
    const shownRows = busy ? plans.map(({ row }) => row) : rows;
    const all = rows.length > 0 && ticked.length === rows.length;
    const failed = chosen.filter((source) => runState(source).state === 'failed');
    // Same person? couldn't ask, or found no AI account, because the event service was off: it says it couldn't ask,
    // with Try again, also once the service runs again; and while it is off, the one action is offered above.
    const agentDown = (agent.state === 'none' || agent.state === 'failed') && (agent.down === true || serviceOff);
    const agentNeedsService = serviceOff && agentDown;
    const noEmails = chosen.filter(
      (source) => source.kind === 'slack' && runState(source).state === 'done' && runState(source).emails === false,
    );
    body = (
      <>
        {reading ? (
          <ReadingBanner sources={chosen} runs={runs} stopping={stopping} onStop={stop} />
        ) : (
          <div data-slot="discover-select-pin" className="sticky top-0 z-10 min-w-0 bg-bg pb-(--cue-space-2)">
            <div
              data-slot="discover-select"
              className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3) rounded-surface border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
            >
              <Checkbox
                size="sm"
                label={DISCOVER_PEOPLE_COPY.selectAll}
                checked={all}
                indeterminate={ticked.length > 0 && !all}
                disabled={rows.length === 0 || busy}
                onCheckedChange={() => setTicks(all ? new Set() : new Set(rows.map((row) => row.key)))}
              />
              <span data-slot="discover-count" className="text-(length:--cue-text-ui) text-fg-subtle tabular-nums">
                {DISCOVER_PEOPLE_COPY.ticked(ticked.length, rows.length)}
              </span>
              {stoppedCount > 0 && !busy ? (
                <>
                  <Chip tone="neutral" variant="tinted" data-slot="discover-progress" className="tabular-nums">
                    {DISCOVER_PEOPLE_COPY.sourcesRead(doneCount, chosen.length)}
                  </Chip>
                  <Button size="sm" variant="ghost" className="text-accent" onClick={goOn}>
                    {DISCOVER_PEOPLE_COPY.goOn}
                  </Button>
                </>
              ) : null}
              <span className="ml-auto flex items-center gap-(--cue-space-2)">
                {/* The button that starts the work stays, with its spinner, until the last row is done (owner, 2026-11-20). */}
                <Button
                  variant="primary"
                  size="sm"
                  data-slot="discover-add"
                  loading={busy}
                  disabled={!busy && ticked.length === 0}
                  onClick={() => void addAll()}
                >
                  {DISCOVER_PEOPLE_COPY.add(busy ? plans.length : ticked.length)}
                </Button>
              </span>
            </div>
          </div>
        )}
        {problem === null ? null : (
          <p role="alert" data-slot="discover-problem" className="m-0 text-(length:--cue-text-ui) text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
        {/* One action for all that needed the event service: its sources, and Same person? (2026-11-20). */}
        {serviceOff && (failed.some((source) => runState(source).down) || agentNeedsService) ? (
          <ServiceOffLine service={service} />
        ) : null}
        {failed.map((source) => (
          <p
            key={source.id}
            role="alert"
            data-slot="source-failed"
            data-source={source.id}
            data-down={runState(source).down ? 'true' : undefined}
            className="m-0 flex min-w-0 items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
          >
            <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
            <span className="min-w-0 truncate">
              <UntrustedText text={DISCOVER_PEOPLE_COPY.failedLine(sourceWords(source))} />
              {/* The CLI's own words for a service that isn't running are never shown: the line above says it. */}
              {runState(source).problem === null || runState(source).down ? null : (
                <>
                  {': '}
                  <UntrustedText text={runState(source).problem ?? ''} />
                </>
              )}
            </span>
            <Button size="sm" variant="ghost" className="text-accent" disabled={busy} onClick={() => retry(source)}>
              {DISCOVER_PEOPLE_COPY.tryAgain}
            </Button>
          </p>
        ))}
        {noEmails.map((source) => (
          <p
            key={source.id}
            data-slot="source-no-emails"
            className="m-0 flex min-w-0 items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
          >
            <StatusMark tone="warn">
              <UntrustedText text={DISCOVER_PEOPLE_COPY.noEmailsLine(source.name)} />
            </StatusMark>
            <SignInAgain source={source} views={slackViews} disabled={busy} onOpen={setEmailsFor} />
          </p>
        ))}
        {reading || busy ? null : (
          <SameSection
            agent={agent}
            who={who}
            runOnName={runOnName}
            info={agentInfo}
            cards={cards}
            workspaces={workspaceOfHandle}
            onSetUp={navigate === null ? null : () => navigate({ screen: 'ai-accounts' })}
            down={agentDown}
            askingAgain={askingAgain}
            onAsk={() => void askAgain()}
            onNotThem={(proposal, row, other) => void notThem(proposal, row, other)}
            onJoin={joinThem}
            writing={writing}
            refusals={refusals}
          />
        )}
        <section
          aria-label={DISCOVER_PEOPLE_COPY.found}
          data-slot="found"
          className="flex flex-col gap-(--cue-space-1)"
        >
          <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">{DISCOVER_PEOPLE_COPY.found}</h3>
          <ul aria-label={DISCOVER_PEOPLE_COPY.found} className="m-0 flex list-none flex-col p-0">
            {shownRows.map((row) => (
              <PersonFoundRow
                key={row.key}
                row={row}
                name={nameOf(row)}
                named={typedName(row) !== undefined}
                onName={(value) => setNames((now) => new Map(now).set(row.key, value))}
                ticked={busy || isTicked(row)}
                onTick={(on) => tick(row, on)}
                open={details.has(row.key)}
                onToggle={() =>
                  setDetails((now) => {
                    const next = new Set(now);
                    if (next.has(row.key)) next.delete(row.key);
                    else next.add(row.key);
                    return next;
                  })
                }
                outcome={outcomes.get(row.key)}
                busy={busy}
                sources={sources}
                workspaces={workspaceOfHandle}
                onJoinWith={() => setPicking(row.key)}
                onSeparate={(handle) => void separate(row, handle)}
                onOpen={() => setOpened(row.key)}
                separating={writing === `separate:${row.key}`}
                problem={refusals.get(row.key) ?? null}
              />
            ))}
          </ul>
          {reading ? <RowSkeletons /> : null}
        </section>
      </>
    );
  }

  const pickingRow = picking === null ? undefined : rowOf(rows, picking);
  return (
    <section
      aria-labelledby={titleId}
      data-slot="discover-people"
      data-phase={phase}
      className="flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-3)"
    >
      {header}
      {body}
      {pickingRow === undefined ? null : (
        <JoinWithDialog
          row={pickingRow}
          name={pickingRow.kept[0] === undefined ? nameOf(pickingRow) : keptName(pickingRow.kept[0])}
          others={rows.filter((row) => row.key !== pickingRow.key)}
          nameOf={(row) => (row.kept[0] === undefined ? nameOf(row) : keptName(row.kept[0]))}
          workspaces={workspaceOfHandle}
          onClose={() => setPicking(null)}
          onPick={(other) => {
            setPicking(null);
            joinRows(pickingRow, other);
          }}
        />
      )}
      {/* Join with… across a pair kept apart (§5.4): it asks first; the dialog's own button works, and stays until done. */}
      <AlertDialog.Root
        open={joinAsk !== null}
        onOpenChange={(next: boolean) => (next || joinBusy ? undefined : setJoinAsk(null))}
      >
        <AlertDialog.Content>
          <AlertDialog.Title>
            {joinAsk === null ? null : (
              <JoinAskTitle a={rowOf(rows, joinAsk.a)} b={rowOf(rows, joinAsk.b)} nameOf={nameOf} />
            )}
          </AlertDialog.Title>
          <AlertDialog.Description>{DISCOVER_PEOPLE_COPY.joinApartBody}</AlertDialog.Description>
          <AlertDialog.Footer>
            <AlertDialog.Cancel disabled={joinBusy}>{COPY.cancel}</AlertDialog.Cancel>
            <Button
              variant="primary"
              data-slot="join-apart-confirm"
              loading={joinBusy}
              onClick={() => void joinApart()}
            >
              {DISCOVER_PEOPLE_COPY.join}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
      {emailsFor === null || slackViews?.get(emailsFor.ask) === undefined ? null : (
        <EmailsSheetFor
          view={slackViews.get(emailsFor.ask) as WorkspaceView}
          onClose={() => setEmailsFor(null)}
          onEmails={() => {
            const source = emailsFor;
            setEmailsFor(null);
            toast.add({ title: EMAILS_COPY.emailsOn(source.name), tone: 'ok', timeout: 3000 });
            // Its row in Read no longer says No emails.
            void reloadSlack();
            // Read again, now with people's addresses: its rows join mail and Linear by them.
            if (phase !== 'choose') {
              setFinds((now) => new Map(now).set(source.id, []));
              setRuns((now) => new Map(now).set(source.id, WAITING));
              runsRef.current = new Map(runsRef.current).set(source.id, WAITING);
              retry({ ...source, emails: true });
            }
          }}
        />
      )}
    </section>
  );
}

/**
 * The sheet for one Slack source, from `workspace list`'s view of it: its mode and the kind of app it signs in through
 * are known before it opens, never guessed.
 */
function EmailsSheetFor({
  view,
  onClose,
  onEmails,
}: {
  view: WorkspaceView;
  onClose: () => void;
  onEmails: () => void;
}) {
  return <SlackEmailsSheet workspace={emailsWorkspace(view)} onClose={onClose} onEmails={onEmails} />;
}

/** Sign in again… for a Slack source: busy until `workspace list` says which app it is, off where it can't say. */
function SignInAgain({
  source,
  views,
  disabled,
  onOpen,
}: {
  source: DiscoverSource;
  views: ReadonlyMap<string, WorkspaceView> | null;
  disabled: boolean;
  onOpen: (source: DiscoverSource) => void;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="text-accent"
      data-slot="sign-in-again"
      loading={views === null}
      disabled={disabled || (views !== null && !views.has(source.ask))}
      onClick={() => onOpen(source)}
    >
      {DISCOVER_PEOPLE_COPY.signInAgain}
    </Button>
  );
}

/** The join's question: both rows' names, as the screen draws them. */
function JoinAskTitle({
  a,
  b,
  nameOf,
}: {
  a: FoundRow | undefined;
  b: FoundRow | undefined;
  nameOf: (row: FoundRow) => string;
}) {
  const words = (row: FoundRow | undefined) =>
    row === undefined ? '' : row.kept[0] === undefined ? nameOf(row) : keptName(row.kept[0]);
  return <SenderWords text={DISCOVER_PEOPLE_COPY.joinApartTitle(words(a), words(b))} />;
}

// ── Choose ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Choose (`#choose`, `#choose-ready`, `#runon`): what to read, from when, and what Same person? runs on. */
function ChooseView({
  tenants,
  word,
  onWord,
  sources,
  off,
  onPick,
  span,
  onSpan,
  offered,
  provider,
  onProvider,
  agentInfo,
  onSetUp,
  serviceOff,
  onSignIn,
  slackViews,
  canStart,
  onStart,
}: {
  /** Under All workspaces with more than one: which is read. */
  tenants: readonly TenantViewV1[];
  word: string | null;
  onWord: (word: string) => void;
  sources: readonly DiscoverSource[];
  off: ReadonlySet<string>;
  onPick: (id: string, on: boolean) => void;
  span: PeopleSpan;
  onSpan: (span: PeopleSpan) => void;
  offered: readonly AnalyseProvider[];
  provider: AnalyseProvider | null;
  onProvider: (provider: AnalyseProvider) => void;
  agentInfo: ReactNode;
  onSetUp: (() => void) | null;
  /** The event service's line, while it is off: then no AI account can be read, and this says why, with its start. */
  serviceOff: ReactNode;
  onSignIn: (source: DiscoverSource) => void;
  slackViews: ReadonlyMap<string, WorkspaceView> | null;
  canStart: boolean;
  onStart: () => void;
}) {
  const head = (text: string) => (
    <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">{text}</h3>
  );
  return (
    <div data-slot="discover-choose" className="flex flex-col gap-(--cue-space-5)">
      {tenants.length === 0 ? null : (
        <section aria-label={DISCOVER_PEOPLE_COPY.workspace} className="flex flex-col gap-(--cue-space-2)">
          {head(DISCOVER_PEOPLE_COPY.workspace)}
          <Select
            aria-label={DISCOVER_PEOPLE_COPY.workspace}
            size="sm"
            items={tenants.map((each) => ({ value: each.word, label: <UntrustedText text={each.label} /> }))}
            value={word}
            onValueChange={(value) => (value === null ? undefined : onWord(String(value)))}
          />
        </section>
      )}
      <section aria-label={DISCOVER_PEOPLE_COPY.read} className="flex flex-col">
        {head(DISCOVER_PEOPLE_COPY.read)}
        <ul data-slot="discover-sources" className="m-0 mt-(--cue-space-1) flex list-none flex-col p-0">
          {sources.map((source) => {
            const Icon = KIND_ICON[source.kind];
            const words = sourceWords(source);
            return (
              <li
                key={source.id}
                data-source={source.id}
                className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2)"
              >
                <Checkbox
                  size="sm"
                  aria-label={words}
                  checked={!off.has(source.id)}
                  onCheckedChange={(checked: boolean) => onPick(source.id, checked)}
                />
                <Icon aria-hidden="true" className="size-4 shrink-0 text-fg-subtle" />
                <span className="min-w-0 flex-1 truncate text-(length:--cue-text-body) text-fg">
                  <UntrustedText text={source.name} />
                </span>
                {source.kind === 'slack' && source.emails === false ? (
                  <span data-slot="source-no-emails" className="flex shrink-0 items-center gap-(--cue-space-2)">
                    <StatusMark tone="warn">{DISCOVER_PEOPLE_COPY.noEmails}</StatusMark>
                    <SignInAgain source={source} views={slackViews} disabled={false} onOpen={onSignIn} />
                  </span>
                ) : null}
                <span className="shrink-0 text-(length:--cue-text-ui) text-fg-subtle">
                  {DISCOVER_PEOPLE_COPY.words[source.kind]}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-label={DISCOVER_PEOPLE_COPY.from} className="flex flex-col gap-(--cue-space-2)">
        {head(DISCOVER_PEOPLE_COPY.from)}
        <Select
          aria-label={DISCOVER_PEOPLE_COPY.from}
          size="sm"
          items={PEOPLE_SPANS.map((each) => ({ value: each, label: DISCOVER_PEOPLE_COPY.lastDays(SPAN_DAYS[each]) }))}
          value={span}
          onValueChange={(value) => {
            const next = PEOPLE_SPANS.find((each) => each === value);
            if (next !== undefined) onSpan(next);
          }}
        />
      </section>
      <section aria-label={DISCOVER_PEOPLE_COPY.samePerson} className="flex flex-col gap-(--cue-space-2)">
        {head(DISCOVER_PEOPLE_COPY.samePerson)}
        {provider === null && serviceOff !== null ? (
          serviceOff
        ) : provider === null ? (
          <p
            data-slot="no-agent"
            className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
          >
            <StatusMark tone="neutral">{DISCOVER_PEOPLE_COPY.noAgent}</StatusMark>
            {onSetUp === null ? null : (
              <Button size="sm" variant="ghost" className="text-accent" onClick={onSetUp}>
                {DISCOVER_PEOPLE_COPY.setUp}
              </Button>
            )}
          </p>
        ) : (
          <div className="flex items-center gap-(--cue-space-3)">
            <span className="w-32 shrink-0 text-(length:--cue-text-ui) text-fg-subtle">
              {DISCOVER_PEOPLE_COPY.runOn}
            </span>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                render={
                  <Button size="sm" variant="secondary" aria-label={DISCOVER_PEOPLE_COPY.runOn} data-slot="run-on">
                    {runOnWords(provider)}
                    <ChevronDown aria-hidden="true" className="size-3.5 text-fg-subtle" />
                  </Button>
                }
              />
              <DropdownMenu.Content align="start" aria-label={DISCOVER_PEOPLE_COPY.runOn}>
                {offered.map((each) => (
                  <DropdownMenu.CheckboxItem
                    key={each}
                    closeOnClick
                    checked={each === provider}
                    onCheckedChange={() => onProvider(each)}
                  >
                    {runOnWords(each)}
                  </DropdownMenu.CheckboxItem>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            {agentInfo}
          </div>
        )}
      </section>
      <div className="flex">
        <Button variant="primary" data-slot="discover-start" disabled={!canStart} onClick={onStart}>
          {DISCOVER_PEOPLE_COPY.discover}
        </Button>
      </div>
    </div>
  );
}

// ── Reading ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The banner while the sources are read (board `.bn`): a spinner, a bar, Stop, and each source's own progress. */
function ReadingBanner({
  sources,
  runs,
  stopping,
  onStop,
}: {
  sources: readonly DiscoverSource[];
  runs: ReadonlyMap<string, SourceRun>;
  stopping: boolean;
  onStop: () => void;
}) {
  const fraction = (run: SourceRun) =>
    run.state === 'done' || run.state === 'failed'
      ? 1
      : run.of !== null && run.of > 0
        ? Math.min(1, run.done / run.of)
        : run.state === 'running'
          ? 0.3
          : 0;
  const value =
    sources.length === 0
      ? 0
      : (sources.reduce((sum, source) => sum + fraction(runs.get(source.id) ?? WAITING), 0) / sources.length) * 100;
  return (
    <div data-slot="discover-banner-pin" className="sticky top-0 z-10 min-w-0 bg-bg pb-(--cue-space-2)">
      <section
        aria-label={DISCOVER_PEOPLE_COPY.discovering}
        aria-busy="true"
        data-slot="discover-banner"
        className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3) rounded-surface border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
      >
        <Spinner size="sm" label={DISCOVER_PEOPLE_COPY.discovering} />
        <span className="shrink-0 font-semibold text-(length:--cue-text-ui) text-fg">
          {DISCOVER_PEOPLE_COPY.discovering}
        </span>
        <Progress
          value={Math.round(value)}
          aria-label={DISCOVER_PEOPLE_COPY.discovering}
          height={4}
          className="min-w-16 flex-1"
        />
        <Button size="sm" variant="secondary" loading={stopping} onClick={onStop}>
          {DISCOVER_PEOPLE_COPY.stop}
        </Button>
        <span
          data-slot="discover-sources-progress"
          className="flex basis-full flex-wrap gap-x-(--cue-space-4) gap-y-(--cue-space-1)"
        >
          {sources.map((source) => {
            const run = runs.get(source.id) ?? WAITING;
            const Icon = KIND_ICON[source.kind];
            const unit = DISCOVER_PEOPLE_COPY.units[source.kind];
            const tail =
              run.state === 'failed'
                ? ` · ${DISCOVER_PEOPLE_COPY.couldntRead}`
                : (run.state === 'running' || run.state === 'stopped') && source.kind !== 'sessions'
                  ? ` · ${DISCOVER_PEOPLE_COPY.progress(run.done, run.of, unit)}`
                  : '';
            return (
              <span
                key={source.id}
                data-source={source.id}
                data-state={run.state}
                className={`inline-flex items-center gap-(--cue-space-1) whitespace-nowrap text-(length:--cue-text-label) tabular-nums ${run.state === 'waiting' ? 'text-fg-subtle' : 'text-fg-muted'}`}
              >
                {run.state === 'done' ? (
                  <CircleCheck aria-hidden="true" className="size-3.5 text-ok" />
                ) : run.state === 'running' ? (
                  <Spinner size="sm" aria-hidden="true" />
                ) : run.state === 'failed' ? (
                  <CircleAlert aria-hidden="true" className="size-3.5 text-danger" />
                ) : (
                  <Icon aria-hidden="true" className="size-3.5 text-fg-subtle" />
                )}
                <UntrustedText text={`${sourceWords(source)}${tail}`} />
              </span>
            );
          })}
        </span>
      </section>
    </div>
  );
}

// ── Same person? ───────────────────────────────────────────────────────────────────────────────────────────────

/** One side of a card: a row's name and its first handles, or someone kept and theirs. */
function CardSide({
  side,
  workspaces,
}: {
  side: { row: FoundRow } | { person: KeptPerson };
  workspaces: (handle: string) => string | null;
}) {
  if ('person' in side) {
    const address = side.person.handles.map(addressOf).find((each) => each !== null);
    return (
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-semibold text-(length:--cue-text-body) text-fg">
          <KeptName person={side.person} />
        </span>
        {address == null ? null : (
          <span className="truncate text-(length:--cue-text-label) text-fg-subtle">
            <UntrustedText text={address} />
          </span>
        )}
      </span>
    );
  }
  const { row } = side;
  const kept = row.kept[0];
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-semibold text-(length:--cue-text-body) text-fg">
        {kept === undefined ? <SenderWords text={rowName(row)} /> : <KeptName person={kept} />}
      </span>
      <span className="truncate text-(length:--cue-text-label) text-fg-subtle">
        {row.handles.slice(0, 2).map((handle, at) => (
          <span key={handle.handle}>
            {at === 0 ? null : ' · '}
            <IdentityWords handle={handle.handle} provider={handle.kind} name={handle.name} />
            {handle.kind === 'mail' || workspaces(handle.handle) === null ? null : (
              <>
                {' · '}
                <UntrustedText text={workspaces(handle.handle) ?? ''} />
              </>
            )}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * The event service isn't running, and the pane needed it (the owner, 2026-11-20): its status and the one action that
 * ends it, Start the event service — the switch's own start, as the screens' banner starts it (`useEventService`). The
 * button is busy with its spinner from the press until the service runs; then the line goes, and each Try again goes
 * on from what was read. What it is for is in its ⓘ.
 */
function ServiceOffLine({ service }: { service: EventService }) {
  const { eventServiceProblem } = useAppData();
  const [pressed, setPressed] = useState(false);
  const starting = pressed || service.state === 'starting';
  return (
    <div data-slot="service-off" className="flex flex-col gap-(--cue-space-1)">
      <p className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
        <StatusMark tone="warn">{DISCOVER_PEOPLE_COPY.serviceOff}</StatusMark>
        <InfoPopover
          term={DISCOVER_PEOPLE_COPY.serviceOff}
          label={DISCOVER_PEOPLE_COPY.serviceAbout}
          sentences={DISCOVER_PEOPLE_COPY.serviceInfo}
        />
        <Button
          size="sm"
          variant="secondary"
          className="ml-auto"
          data-slot="start-service"
          loading={starting}
          onClick={() => {
            if (starting) return;
            setPressed(true);
            void service.start().finally(() => setPressed(false));
          }}
        >
          {DISCOVER_PEOPLE_COPY.startService}
        </Button>
      </p>
      {eventServiceProblem === null ? null : (
        <p role="alert" className="m-0 text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={eventServiceProblem} />
        </p>
      )}
    </div>
  );
}

/** Same person? (`#results`, `#asking`, `#no-agent`, `#agent-failed`): the agent's cards, or why there are none. */
function SameSection({
  agent,
  who,
  runOnName,
  info,
  cards,
  workspaces,
  onSetUp,
  down,
  askingAgain,
  onAsk,
  onNotThem,
  onJoin,
  writing,
  refusals,
}: {
  agent: Agent;
  who: string;
  runOnName: string | null;
  info: ReactNode;
  cards: readonly { proposal: Proposal; row: FoundRow; other: { row: FoundRow } | { person: KeptPerson } }[];
  workspaces: (handle: string) => string | null;
  onSetUp: (() => void) | null;
  /** Whether it has no answer because the event service was off: then it couldn't ask, and Try again is offered. */
  down: boolean;
  /** Whether Try again is reading the AI accounts before it asks. */
  askingAgain: boolean;
  onAsk: () => void;
  onNotThem: (proposal: Proposal, row: FoundRow, other: { row: FoundRow } | { person: KeptPerson }) => void;
  onJoin: (proposal: Proposal, row: FoundRow, other: { row: FoundRow } | { person: KeptPerson }) => void;
  /** The card whose Not them is being written. */
  writing: string | null;
  /** What a card's Not them came to, when it was refused. */
  refusals: ReadonlyMap<string, string>;
}) {
  let content: ReactNode;
  if (agent.state === 'idle') return null;
  if (down && (agent.state === 'none' || agent.state === 'failed'))
    content = (
      <p
        role="alert"
        data-slot="agent-failed"
        data-down="true"
        className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
      >
        <StatusMark tone="danger">
          {who === '' ? DISCOVER_PEOPLE_COPY.couldntAskAny : DISCOVER_PEOPLE_COPY.couldntAsk(who)}
        </StatusMark>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto text-accent"
          loading={askingAgain}
          onClick={() => {
            if (!askingAgain) onAsk();
          }}
        >
          {DISCOVER_PEOPLE_COPY.tryAgain}
        </Button>
      </p>
    );
  else if (agent.state === 'none')
    content = (
      <p
        data-slot="no-agent"
        className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
      >
        <StatusMark tone="neutral">{DISCOVER_PEOPLE_COPY.noAgent}</StatusMark>
        {onSetUp === null ? null : (
          <Button size="sm" variant="ghost" className="ml-auto text-accent" onClick={onSetUp}>
            {DISCOVER_PEOPLE_COPY.setUp}
          </Button>
        )}
      </p>
    );
  else if (agent.state === 'failed')
    content = (
      <p
        role="alert"
        data-slot="agent-failed"
        className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
      >
        <StatusMark tone="danger">{DISCOVER_PEOPLE_COPY.couldntAsk(who)}</StatusMark>
        <Button size="sm" variant="ghost" className="ml-auto text-accent" onClick={onAsk}>
          {DISCOVER_PEOPLE_COPY.tryAgain}
        </Button>
      </p>
    );
  else if (agent.state === 'asking')
    content = (
      <p
        role="status"
        data-slot="agent-asking"
        className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
      >
        <Spinner size="sm" aria-hidden="true" />
        {DISCOVER_PEOPLE_COPY.asking(who)}
      </p>
    );
  else {
    if (cards.length === 0) return null;
    content = (
      <ul className="m-0 flex list-none flex-col gap-(--cue-space-2) p-0">
        {cards.map(({ proposal, row, other }) => (
          <li
            key={proposal.id}
            data-slot="same-card"
            data-reason={proposal.reason}
            className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3) rounded-surface border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
          >
            <CardSide side={{ row }} workspaces={workspaces} />
            <span aria-hidden="true" className="text-fg-subtle">
              ≈
            </span>
            <CardSide side={other} workspaces={workspaces} />
            <Chip tone="neutral" variant="tinted" data-slot="same-why">
              {REASON_WORDS[proposal.reason]}
            </Chip>
            <span className="ml-auto flex gap-(--cue-space-2)">
              {/* Written first: the button stays, busy with its spinner, until the pairs are kept. */}
              <Button
                size="sm"
                variant="secondary"
                loading={writing === proposal.id}
                onClick={() => onNotThem(proposal, row, other)}
              >
                {DISCOVER_PEOPLE_COPY.notThem}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={writing === proposal.id}
                onClick={() => onJoin(proposal, row, other)}
              >
                {DISCOVER_PEOPLE_COPY.joinThem}
              </Button>
            </span>
            {refusals.has(proposal.id) ? (
              <span
                role="alert"
                data-slot="same-card-problem"
                className="basis-full text-(length:--cue-text-ui) text-danger"
              >
                <UntrustedText text={refusals.get(proposal.id) ?? ''} />
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section
      aria-label={DISCOVER_PEOPLE_COPY.samePerson}
      data-slot="same-person"
      className="flex flex-col gap-(--cue-space-2)"
    >
      <div className="flex items-center gap-(--cue-space-2)">
        <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">
          {DISCOVER_PEOPLE_COPY.samePerson}
        </h3>
        <span className="ml-auto flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-subtle">
          {agent.state === 'answered' && agent.asked < agent.of ? (
            <span data-slot="asked-of" className="tabular-nums">
              {DISCOVER_PEOPLE_COPY.askedOf(agent.asked, agent.of)}
            </span>
          ) : null}
          {agent.state === 'none' || runOnName === null ? null : <span>{runOnName}</span>}
          {info}
        </span>
      </div>
      {content}
    </section>
  );
}

// ── Join with…, a row's profile, Done ──────────────────────────────────────────────────────────────────────────

/** Join with… from a row's ⋯ (board `#join`): the other rows, found by name or handle. */
function JoinWithDialog({
  row,
  name,
  others,
  nameOf,
  workspaces,
  onClose,
  onPick,
}: {
  row: FoundRow;
  name: string;
  others: readonly FoundRow[];
  nameOf: (row: FoundRow) => string;
  workspaces: (handle: string) => string | null;
  onClose: () => void;
  onPick: (other: FoundRow) => void;
}) {
  const [words, setWords] = useState('');
  const shown = others.filter((other) => {
    const wanted = words.trim().toLowerCase();
    if (wanted === '') return true;
    return [nameOf(other), ...other.handles.map((each) => identityText(each.handle, each.kind, each.name))]
      .join(' ')
      .toLowerCase()
      .includes(wanted);
  });
  return (
    <Dialog.Root open onOpenChange={(next: boolean) => (next ? undefined : onClose())}>
      <Dialog.Content
        data-slot="join-with-dialog"
        data-row={row.key}
        className="flex max-w-md flex-col gap-(--cue-space-3)"
      >
        <Dialog.Title>
          <SenderWords text={DISCOVER_PEOPLE_COPY.joinWithTitle(name)} />
        </Dialog.Title>
        <Input
          size="sm"
          autoFocus
          aria-label={PROFILE_SEARCH}
          placeholder={PROFILE_SEARCH}
          value={words}
          spellCheck={false}
          autoComplete="off"
          onValueChange={(value: string) => setWords(value)}
        />
        <div
          role="listbox"
          aria-label={DISCOVER_PEOPLE_COPY.joinWith}
          className="flex max-h-72 flex-col overflow-y-auto"
        >
          {shown.map((other) => (
            <button
              key={other.key}
              type="button"
              role="option"
              aria-selected={false}
              data-join={other.key}
              onClick={() => onPick(other)}
              className="flex min-w-0 cursor-pointer flex-col items-start rounded-control border-0 bg-transparent px-(--cue-space-2) py-(--cue-space-1) text-left hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <CardSide side={{ row: other }} workspaces={workspaces} />
            </button>
          ))}
        </div>
        <Dialog.Footer>
          <Dialog.Close render={<Button variant="secondary">{COPY.cancel}</Button>} />
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

const PROFILE_SEARCH = 'Search people';

/**
 * A row opened (board `#row-profile`): the profile it would make, or add to — its name, editable, Add as its tick,
 * its identities marked New where they are, with Join with… and Separate, and the names it goes by — and ‹ Found.
 */
function RowProfile({
  row,
  name,
  named,
  onName,
  ticked,
  onTick,
  others,
  onJoin,
  onSeparate,
  sources,
  workspaces,
  onBack,
}: {
  row: FoundRow;
  name: string;
  named: boolean;
  onName: (name: string) => void;
  ticked: boolean;
  onTick: (on: boolean) => void;
  others: readonly FoundRow[];
  onJoin: (other: FoundRow) => void;
  onSeparate: (handle: string) => void;
  sources: readonly DiscoverSource[];
  workspaces: (handle: string) => string | null;
  onBack: () => void;
}) {
  const kept = row.kept[0];
  const titleId = useId();
  const lines: IdentityLine[] = row.handles.map((handle) => {
    const seen = handle.sources.flatMap((sourceId) => {
      const source = sources.find((each) => each.id === sourceId);
      if (source === undefined) return [];
      const count = row.bySource.get(sourceId) ?? 0;
      const kind = source.kind === 'sessions' ? 'mail' : source.kind;
      return [
        {
          key: sourceId,
          words: source.kind === 'sessions' ? DISCOVER_PEOPLE_COPY.pastSessions : source.name,
          count: countWords(kind, count),
        },
      ];
    });
    const workspace = handle.kind === 'mail' ? null : workspaces(handle.handle);
    return {
      key: handle.handle,
      provider: handle.kind,
      handle: handle.handle,
      name: handle.name,
      isNew: !handle.known,
      where:
        seen.length === 0 ? (
          workspace === null ? null : (
            <UntrustedText text={workspace} />
          )
        ) : (
          seen.map((each, at) => (
            <span key={each.key}>
              {at === 0 ? null : ', '}
              <UntrustedText text={each.words} /> · {each.count}
            </span>
          ))
        ),
    };
  });
  const chips = row.names.map((each, at) => ({
    key: `${at}:${envelopedText(each)}`,
    name: each,
    from: (row.handles.find((handle) => handle.name === each)?.kind ?? 'mail') as 'mail' | 'slack' | 'linear',
  }));
  return (
    <section
      aria-labelledby={titleId}
      data-slot="row-profile"
      data-row={row.key}
      className="flex flex-col gap-(--cue-space-5)"
    >
      <div className="flex flex-col gap-(--cue-space-2)">
        <Button size="sm" variant="ghost" className="self-start text-accent" icon={ChevronLeft} onClick={onBack}>
          {DISCOVER_PEOPLE_COPY.back.replace('‹ ', '')}
        </Button>
        <div className="flex min-w-0 items-center gap-(--cue-space-3)">
          <h2 id={titleId} className="sr-only">
            {kept === undefined ? <SenderWords text={name} /> : <KeptName person={kept} />}
          </h2>
          {kept !== undefined ? (
            <span className="min-w-0 flex-1 truncate font-semibold text-(length:--cue-text-emphasis) text-fg">
              <KeptName person={kept} />
            </span>
          ) : (
            <Input
              value={name}
              autoComplete="off"
              spellCheck={false}
              aria-label={DISCOVER_PEOPLE_COPY.nameFor(name)}
              title={named ? undefined : COPY.fromOutside}
              data-from-outside={named ? undefined : ''}
              onValueChange={(value: string) => onName(value)}
              className="min-w-0 flex-1 font-semibold"
            />
          )}
          <Checkbox
            size="sm"
            label={DISCOVER_PEOPLE_COPY.addTick}
            checked={ticked}
            onCheckedChange={(checked: boolean) => onTick(checked)}
          />
        </div>
        <span data-slot="row-profile-meta" className="text-(length:--cue-text-ui) text-fg-muted">
          {kept === undefined ? DISCOVER_PEOPLE_COPY.newRow : <KeptMark row={row} />}
        </span>
      </div>
      <Identities
        lines={lines}
        join={
          others.length === 0 ? null : (
            <JoinWith
              options={others.map((other) => ({
                id: other.key,
                name:
                  other.kept[0] === undefined ? (
                    <SenderWords text={rowName(other)} />
                  ) : (
                    <KeptName person={other.kept[0]} />
                  ),
                sub: <CardSideSub row={other} />,
                words: [
                  rowName(other),
                  ...other.handles.map((each) => identityText(each.handle, each.kind, each.name)),
                ].join(' '),
              }))}
              onPick={(id) => {
                const other = others.find((each) => each.key === id);
                if (other !== undefined) onJoin(other);
              }}
              disabled={false}
            />
          )
        }
        onSeparate={(line) => onSeparate(line.handle)}
        canSeparate={(line) => separatePairs(row, line.handle).length > 0}
      />
      <AlsoKnownAs chips={chips} onAdd={null} onRemove={null} />
    </section>
  );
}

/** A row's first handles, quietly, as a list option's second line. */
function CardSideSub({ row }: { row: FoundRow }) {
  return (
    <>
      {row.handles.slice(0, 2).map((handle, at) => (
        <span key={handle.handle}>
          {at === 0 ? null : ' · '}
          <IdentityWords handle={handle.handle} provider={handle.kind} name={handle.name} />
        </span>
      ))}
    </>
  );
}

/** Done (board `#done`): each person added, with Open; a refusal on its row; Done, and Show the other N. */
function DoneView({
  tried,
  outcomes,
  others,
  onDone,
  onOpen,
  onOthers,
}: {
  tried: readonly { row: FoundRow; plan: AddPlan }[];
  outcomes: ReadonlyMap<string, Outcome>;
  others: number;
  onDone: () => void;
  onOpen: (id: string) => void;
  onOthers: () => void;
}) {
  const added = tried.filter(({ row }) => keptSomeone(outcomes.get(row.key))).length;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section
      data-slot="discover-done"
      aria-label={DISCOVER_PEOPLE_COPY.addedN(added)}
      className="flex flex-col gap-(--cue-space-4)"
    >
      <h3
        ref={heading}
        tabIndex={-1}
        role="status"
        className="m-0 flex items-center gap-(--cue-space-2) font-semibold text-(length:--cue-text-emphasis) text-fg focus-visible:outline-none"
      >
        {added === 0 ? (
          <CircleAlert aria-hidden="true" className="size-5 shrink-0 text-warn" />
        ) : (
          <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-ok" />
        )}
        {DISCOVER_PEOPLE_COPY.addedN(added)}
      </h3>
      <ul className="m-0 flex list-none flex-col rounded-surface border border-border bg-surface-1 p-0">
        {tried.map(({ row, plan }) => {
          const outcome = outcomes.get(row.key);
          const kept = row.kept[0];
          const name = kept === undefined ? plan.name : keptName(kept);
          return (
            <li
              key={row.key}
              data-slot="discover-outcome"
              data-row={row.key}
              data-outcome={outcome?.state}
              className="flex min-w-0 items-start gap-(--cue-space-3) border-border border-t px-(--cue-space-3) py-(--cue-space-3) first:border-t-0"
            >
              <User aria-hidden="true" className="mt-(--cue-space-1) size-4 shrink-0 text-fg-subtle" />
              <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
                <span className="truncate font-medium text-(length:--cue-text-body) text-fg">
                  {kept === undefined ? <SenderWords text={name} /> : <KeptName person={kept} />}
                </span>
                <span className="truncate text-(length:--cue-text-ui) text-fg-muted">
                  {outcome?.state === 'partial'
                    ? outcome.words
                    : keptSomeone(outcome)
                      ? outcome.into
                        ? DISCOVER_PEOPLE_COPY.identitiesAdded(outcome.count)
                        : DISCOVER_PEOPLE_COPY.identities(outcome.count)
                      : outcome?.state === 'refused'
                        ? outcome.words
                        : outcome?.state === 'nothing'
                          ? (outcome.reason ?? DISCOVER_PEOPLE_COPY.nothingToAdd)
                          : DISCOVER_PEOPLE_COPY.identities(row.adds)}
                </span>
                {outcome !== undefined && outcome.state !== 'adding' && outcome.dropped > 0 ? (
                  <span data-slot="discover-dropped" className="text-(length:--cue-text-ui) text-fg-muted">
                    {DISCOVER_PEOPLE_COPY.notAddedCount(outcome.dropped)}
                  </span>
                ) : null}
                {(outcome?.state === 'refused' || outcome?.state === 'partial') && outcome.message !== null ? (
                  <span data-slot="discover-refused" className="text-(length:--cue-text-ui) text-danger">
                    <UntrustedText text={outcome.message} />
                  </span>
                ) : null}
              </span>
              {keptSomeone(outcome) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-accent"
                  aria-label={DISCOVER_PEOPLE_COPY.openLabel(name)}
                  onClick={() => onOpen(outcome.person)}
                >
                  {DISCOVER_PEOPLE_COPY.openIt}
                  <ChevronRight aria-hidden="true" className="size-3.5" />
                </Button>
              ) : (
                <StatusMark tone={outcome?.state === 'nothing' ? 'neutral' : 'danger'}>
                  {outcome?.state === 'refused'
                    ? outcome.words
                    : outcome?.state === 'nothing'
                      ? DISCOVER_PEOPLE_COPY.nothingToAdd
                      : DISCOVER_PEOPLE_COPY.notAdded}
                </StatusMark>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-(--cue-space-2)">
        <Button variant="primary" onClick={onDone}>
          {DISCOVER_PEOPLE_COPY.done}
        </Button>
        {others > 0 ? (
          <Button variant="secondary" onClick={onOthers}>
            {DISCOVER_PEOPLE_COPY.showOthers(others)}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
