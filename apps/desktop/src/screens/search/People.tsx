import { AlertDialog, Button, Dialog, IconButton, Input, Link } from '@cueplusplus/ui';
import { ArrowUpDown, Pencil, Search, SearchX, Users } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { IconTip } from '../../components/IconTip.tsx';
import { ListDetail } from '../../components/ListDetail.tsx';
import {
  ChoiceMenu,
  DISCOVER_ICON,
  ListControls,
  ListIconButton,
  ListSearch,
  type ShowChoice,
  type WhereGroup,
} from '../../components/ListHeader.tsx';
import { DetailHeader, ListItem, ListItems, NothingOpen, RowLines, StatusMark } from '../../components/ListItems.tsx';
import { LoadingLine } from '../../components/Loading.tsx';
import { MenuButton } from '../../components/MenuButton.tsx';
import { NeedsNewerCli } from '../../components/NeedsNewerCli.tsx';
import { NewTag } from '../../components/NewTag.tsx';
import { SenderWords } from '../../components/OutsideText.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { DetailSkeleton, PageEmpty, RowsSkeleton } from '../../components/PageStates.tsx';
import { RowMenu, type RowMenuItem, SEPARATOR } from '../../components/RowMenu.tsx';
import { useScreenPart } from '../../components/ScreenParts.tsx';
import { ReadProblem } from '../../components/ScreenState.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { Screen } from '../../copy.ts';
import { type Loadable, useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { isPersonId, isPersonLabel, isSearchHandle } from '../../grammar.ts';
import { keptReading, keptWhenSlow, loadedAs, readKept } from '../../hooks/use-call.ts';
import { type Call, type CliResult, errorMessage } from '../../ipc.ts';
import type { JoinedMessage } from '../../messages/join.ts';
import { ALL_PLACE, accountPlace, channelPlace, placeOf, railAccounts, railChannels } from '../../messages/list.ts';
import { channelWords, type StoryContext } from '../../messages/story.ts';
import { NavigationProvider, takeDestination, useNavigate } from '../../navigation.tsx';
import { SEARCH_DAYS } from '../../screen-reads.ts';
import {
  type ApartPairView,
  envelopedText,
  folded,
  handleParts,
  type PersonMessageView,
  type PersonView,
  type ProfileView,
  providerOf,
  questionProblem,
  readPerson,
  readSearchResult,
  type SearchHitView,
  type SearchStatusView,
} from '../../search.ts';
import { Problem, StatusWord } from '../MessageParts.tsx';
import { MessageStory } from '../MessageStory.tsx';
import { timeWords } from '../Messages.tsx';
import { ScreenFrame } from '../Screen.tsx';
import { STORY_HELP_SECTION } from '../story-help.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { PEOPLE_COPY, SEARCH_COPY } from './copy.ts';
import { DISCOVER_PEOPLE_COPY, DiscoverPeople } from './DiscoverPeople.tsx';
import { FillBanner, FillOfferView, useFill } from './FillOffer.tsx';
import {
  type AkaChip,
  AlsoKnownAs,
  akaChips,
  Identities,
  type IdentityLine,
  identityLines,
  identityText,
  JoinWith,
  type PlaceNames,
  seenWhere,
  useLinearConnections,
  useShowsPlace,
} from './ProfileParts.tsx';
import {
  ChannelMark,
  PersonName,
  SearchOff,
  SentAt,
  SOMEONE_ON_SLACK,
  storyOf,
  storyReads,
  useAccountsInfo,
  useIndexOnOpen,
  usePeople,
  useSearchStatus,
  useSearchSupported,
  useStories,
  useStoryTakes,
  useWaiting,
  whereLine,
} from './parts.tsx';
import {
  accountLookup,
  isFromOutside,
  matchesPerson,
  ownPlaces,
  PEOPLE_CHANNELS,
  PEOPLE_SORTS,
  type PeopleSort,
  personChannels,
  sortPeople,
} from './people-list.ts';
import { SEARCH_LIMIT } from './Search.tsx';

/** How many of a person's messages their page reads: as many as one join reads (`activity items --ids`). */
export const PERSON_LIMIT = 50;

/** The words of the list beside a person's page (the owner, 2026-11-13: a list and its detail, everywhere). */
export const PEOPLE_LIST_COPY = {
  nothingOpen: 'Choose a person',
  /** The find field's hint, short enough for the list's column (the owner, 2026-11-14: nothing cut mid-word). */
  find: 'Find',
  /** The page's one empty state (board `People`, Empty). */
  none: 'No one yet',
  why: 'Why?',
  rename: 'Rename',
  cancel: 'Cancel',
  more: 'More',
  copyId: 'Copy the person’s id',
  /** The profile's ⋯ (board `#profile-menu`): the pairs kept apart, with how many. */
  keptApart: (count: number) => `Kept apart · ${count}…`,
  keptApartTitle: 'Kept apart',
  forget: 'Forget',
  forgetLabel: (a: string, b: string) => `Forget ${a} and ${b}`,
  apartWhy: { 'not-them': 'Not them', separated: 'Separated' },
  /** Joining two people kept apart (core's `KEPT_APART`): asked first, and joined only on the person's yes. */
  keptApartAsk: 'These two are kept apart. Join them anyway?',
  joinAnyway: 'Join',
  close: 'Close',
  /** The question card's heading, around the other person's name: "Same person as David Example?" */
  sameAsBefore: 'Same person as ',
  sameAsAfter: '?',
  sameQuestionLabel: 'Same person?',
  gaveSame: 'gave the same name.',
  notThem: 'Not them',
  joinThem: 'Join them',
  inDays: (count: number, days: number) => `${count} in ${days} days`,
  askedCounts: (count: number, days: number, replied: number, waiting: number) =>
    `${count} in ${days} days · ${replied} replied · ${waiting} waiting`,
} as const;

/**
 * The page's help (0.37 design §1), in the board's words (board `People`, sub-navigation design 2026-11-11): what it is
 * for, why the list is short — which Why so few? opens — and how to use it; and what stood as lines on the list and on
 * a person's page (screen text T3).
 */
export const PEOPLE_HELP: PageHelpContent = {
  what: [PEOPLE_COPY.whatFor],
  steps: PEOPLE_COPY.steps,
  sections: [
    {
      heading: PEOPLE_COPY.whyShort,
      lines: [PEOPLE_COPY.whyShortLine, PEOPLE_COPY.whyShortFill, PEOPLE_COPY.onlyWorkspace],
      first: true,
    },
    {
      heading: PEOPLE_COPY.personPage,
      lines: [
        PEOPLE_COPY.about1,
        PEOPLE_COPY.joinedAuto,
        PEOPLE_COPY.sameAsWhy,
        PEOPLE_COPY.sameName,
        PEOPLE_COPY.nameWhy,
        PEOPLE_COPY.footnote,
      ],
    },
    { heading: SEARCH_COPY.whenOff, lines: [SEARCH_COPY.offWhy] },
    STORY_HELP_SECTION,
  ],
};

function Frame({
  children,
  helpOpen,
  actions,
}: {
  children: ReactNode;
  helpOpen?: { open: boolean; onOpenChange: (open: boolean) => void } | undefined;
  /** At the end of the list's title row: Discover people, as an icon (the owner, 2026-11-20). */
  actions?: ReactNode;
}) {
  return (
    <ScreenFrame
      filtered
      title={PEOPLE_COPY.title}
      help={PEOPLE_HELP}
      helpOpen={helpOpen}
      actions={actions}
      width="full"
    >
      {children}
    </ScreenFrame>
  );
}

/** Whether Discover people can run (design 2026-11-20): core's `search add` and `activity people`, with workspaces. */
function useCanDiscoverPeople(): boolean {
  const { installation } = useAppData();
  const { supported } = useTenantView();
  return supported && supports(installation.state === 'ready' ? installation.value.version : null, 'discoverPeople');
}

/**
 * People (0.35.0, design 2026-10-26-local-search S5, board `Person`): everyone a kept message is from. A person is a set
 * of exact handles — a Gmail address, a Slack user — joined on their own only where one handle is seen in several
 * accounts; a Gmail person and a Slack person are one only when the person says so, and names never join anyone.
 *
 * The list (board `People`, sub-navigation design 2026-11-11): a rail of where people wrote — Everyone, each channel,
 * each account inside the workspace chosen, with counts — how many Search keeps and Why so few?, find, sort, and Show.
 */
export function People({ onScreen }: { onScreen?: (screen: Screen) => void }) {
  const { supported, installed } = useSearchSupported();
  // A person another screen asked for (`navigation.tsx`), by their id: read once, as the screen opens.
  const [requested] = useState(() => {
    const person = takeDestination('people')?.person ?? null;
    return person !== null && isPersonId(person) ? person : null;
  });
  if (!supported) {
    return (
      <Frame>
        <NeedsNewerCli feature="search" installed={installed} />
      </Frame>
    );
  }
  return (
    <NavigationProvider onScreen={onScreen}>
      <PeopleView requested={requested} onScreen={onScreen} />
    </NavigationProvider>
  );
}

function PeopleView({
  requested,
  onScreen,
}: {
  requested: string | null;
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const navigate = useNavigate();
  const { status, reload: reloadStatus } = useSearchStatus(true);
  const { people, loaded, answered, reload } = usePeople();
  // The indexer runs once the list's own read has answered (the owner, 2026-11-16: People took "a very long time to
  // load"): the list shows first, as kept or as read, and is read again after it only when the run changed what Search
  // keeps, as before.
  useIndexOnOpen(answered, () => {
    void reload();
    void reloadStatus();
  });
  // The person open beside the list (the owner, 2026-11-13): opening one never takes the list away.
  const [open, setOpen] = useState<string | null>(requested);
  // Discover people (design 2026-11-20): open beside the list in place of a person, from the title row's icon.
  const canDiscover = useCanDiscoverPeople();
  const [discovering, setDiscovering] = useState(false);
  // The people Discover added while the screen is open: New in the list.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const openPerson = (id: string) => {
    setDiscovering(false);
    setOpen(id);
  };
  // Why so few? opens the page's help, at Why the list is short.
  const [helpOpen, setHelpOpen] = useState(false);
  // Fill from the past 30 days: its offer at the list's foot, its banner over the list while it fills and after.
  const fill = useFill(() => void reload());
  const { view } = useTenantView();
  // A person shows in a workspace where their messages' accounts, or the places they were seen, are (§8, T4).
  const showsPlace = useShowsPlace();
  // Search's days, as the preloading reads them until the status says (`SEARCH_DAYS`).
  const days = status.state === 'ready' ? status.value.retentionDays : SEARCH_DAYS;
  const off = status.state === 'ready' && !status.value.on;
  // In view only (design 2026-11-06-workspaces §12): the call is the same, and a person shows under a workspace they wrote
  // to; someone whose messages name no account shows only in All.
  const list = useMemo(
    () =>
      loaded.state !== 'ready'
        ? null
        : loaded.value.filter((person) => view.kind === 'all' || seenWhere(person, showsPlace)),
    [loaded, view.kind, showsPlace],
  );
  const toSettings = navigate === null ? undefined : () => navigate({ screen: 'settings', section: 'search' });
  if (list !== null && list.length === 0 && off && open === null) {
    return (
      <Frame helpOpen={{ open: helpOpen, onOpenChange: setHelpOpen }}>
        <PageEmpty
          icon={SearchX}
          title={SEARCH_COPY.off}
          actions={
            toSettings === undefined ? undefined : (
              <Button size="sm" variant="primary" onClick={toSettings}>
                {SEARCH_COPY.settings}
              </Button>
            )
          }
        />
      </Frame>
    );
  }
  return (
    <Frame
      helpOpen={{ open: helpOpen, onOpenChange: setHelpOpen }}
      actions={
        canDiscover ? (
          <ListIconButton
            label={DISCOVER_PEOPLE_COPY.open}
            icon={DISCOVER_ICON}
            pressed={discovering}
            onClick={() => setDiscovering(true)}
          />
        ) : null
      }
    >
      <PeopleList
        list={list}
        problem={loaded.state === 'error' ? loaded : null}
        days={days}
        kept={status.state === 'ready' ? status.value : null}
        onWhy={() => setHelpOpen(true)}
        fill={<FillOfferView fill={fill} offerOnly />}
        fillAlone={<FillOfferView fill={fill} />}
        fillBanner={<FillBanner fill={fill} />}
        off={off && people.length > 0 ? <SearchOff onSettings={toSettings} /> : null}
        open={discovering ? null : open}
        onOpen={openPerson}
        fresh={fresh}
        detail={
          discovering && canDiscover ? (
            <DiscoverPeople
              people={people}
              onClose={() => setDiscovering(false)}
              onAdded={(ids) => {
                setFresh((now) => new Set([...now, ...ids]));
                void reload();
              }}
              onOpen={openPerson}
            />
          ) : open === null ? null : (
            <PersonPage
              key={open}
              id={open}
              people={people}
              days={days}
              onPeopleChanged={() => void reload()}
              onScreen={onScreen}
            />
          )
        }
        onBack={() => {
          setDiscovering(false);
          setOpen(null);
          void reload();
        }}
      />
    </Frame>
  );
}

/** Show's views (board `People`), in its order. */
const PEOPLE_SHOWS = ['all', 'waiting', 'outside'] as const;
type PeopleShow = (typeof PEOPLE_SHOWS)[number];

/**
 * The list of people (board `People`, screens rework design 2026-11-16, L2): at its top the title, then one row — find
 * behind an icon that opens over the row, one menu of where they wrote (Everyone, each channel, each account inside the
 * workspace chosen) and what to show (All; Waiting for you and From outside), labelled by its choice with how many it
 * shows, and sort behind an icon. Each count in the menu is what the list shows once it is picked, so the counts agree
 * (W4). Why so few? and Fill from the past 30 days… at the list's foot.
 *
 * The list is a column of its own beside the person open (the owner, 2026-11-13), with its scroll and its choices kept
 * while people open and close.
 */
function PeopleList({
  list,
  problem,
  days,
  kept,
  onWhy,
  fill,
  fillAlone,
  fillBanner,
  off,
  open,
  onOpen,
  fresh,
  detail,
  onBack,
}: {
  /** Everyone in view; null while the list is still read. */
  list: readonly PersonView[] | null;
  /** What the list's read came to, when it went wrong. */
  problem: { readonly message: string; readonly code?: string | undefined } | null;
  /** Search's days: how far back a message waiting for you is looked for. */
  days: number;
  kept: SearchStatusView | null;
  onWhy: () => void;
  /** Fill from the past 30 days, beside Why so few? as the board has it; it draws nothing when there is nothing to fill. */
  fill?: ReactNode;
  /** The offer with its banner, where nobody is listed yet and the page says so alone. */
  fillAlone?: ReactNode;
  /** A fill going, or what it came to: pinned over the list while it scrolls (owner, 2026-11-18). */
  fillBanner?: ReactNode;
  /** Search is off: said at the list's top, with the way to Settings. */
  off: ReactNode;
  open: string | null;
  onOpen: (id: string) => void;
  /** People Discover people added while the screen is open: New. */
  fresh?: ReadonlySet<string> | undefined;
  /** The person open, beside the list. */
  detail: ReactNode | null;
  onBack: () => void;
}) {
  const accounts = useAccountsInfo();
  const { showsAccount, tenants, accountsInView } = useTenantView();
  const [searching, setSearching] = useState(false);
  const [draft, setDraft] = useState('');
  const [words, setWords] = useState('');
  const [sort, setSort] = useState<PeopleSort>('last');
  const [show, setShow] = useState<PeopleShow>('all');
  const keptAccounts = useMemo(
    () =>
      (kept?.accounts ?? [])
        .filter((account) => showsAccount(account.id))
        .map((account) => ({ id: account.id, name: account.alias, channel: account.channel })),
    [kept, showsAccount],
  );
  const offered = useMemo(
    () =>
      railAccounts({ inView: accountsInView, tenants, accounts, messages: [], extra: keptAccounts }).filter((account) =>
        PEOPLE_CHANNELS.includes(account.channel),
      ),
    [accountsInView, tenants, accounts, keptAccounts],
  );
  const { channelOf } = useMemo(
    () => accountLookup(offered, kept?.accounts ?? [], accounts),
    [offered, kept, accounts],
  );
  const channels = railChannels(offered);
  const placeIds = [ALL_PLACE, ...channels.map(channelPlace), ...offered.map((account) => accountPlace(account.id))];
  // Where is remembered as the rail's choice was, under the same key.
  const { part, pick } = useScreenPart({ key: 'people', parts: placeIds, fallback: ALL_PLACE });
  const shows = (accountId: string) => showsAccount(accountId);
  const own = useMemo(() => ownPlaces(accounts), [accounts]);
  const wroteIn = (person: PersonView, channel: string) => personChannels(person, channelOf, shows).has(channel);
  const inPlace = (person: PersonView, where: string) => {
    const at = placeOf(where, offered) ?? ({ kind: 'all' } as const);
    return at.kind === 'all'
      ? true
      : at.kind === 'channel'
        ? wroteIn(person, at.channel)
        : person.accounts.includes(at.account.id) || person.places.includes(at.account.id);
  };
  const everyone = list ?? [];
  const found = everyone.filter((person) => matchesPerson(person, words));
  const outside = (person: PersonView) => isFromOutside(person, own);
  // Waiting for you: someone one of whose kept messages in this workspace waits for you, as their own page says it of each
  // message — from one read for the whole list. A core that names nobody's messages can't say who, so it isn't offered.
  const named = everyone.some((person) => person.sourceIds !== null);
  const asking = everyone.some((person) => (person.sourceIds?.length ?? 0) > 0);
  const waiting = useWaiting(asking, days);
  const waitingIds = useMemo(
    () =>
      !asking
        ? new Set<string>()
        : waiting.state === 'ready'
          ? new Set(waiting.value.filter((each) => showsAccount(each.accountId)).map((each) => each.sourceId))
          : null,
    [asking, waiting, showsAccount],
  );
  const waits = (person: PersonView) =>
    waitingIds !== null && (person.sourceIds ?? []).some((sourceId) => waitingIds.has(sourceId));
  const inShow = (person: PersonView, each: PeopleShow) =>
    each === 'all' ? true : each === 'waiting' ? waits(person) : outside(person);
  const views = PEOPLE_SHOWS.filter((each) => each !== 'waiting' || named || show === 'waiting');
  const shown = sortPeople(
    found.filter((person) => inPlace(person, part) && inShow(person, show)),
    sort,
  );
  // Until it is known who waits, Waiting for you neither counts nor lists anyone.
  const undecided = show === 'waiting' && waitingIds === null;
  // Each choice's count is how many the list shows once it is picked, with the rest of the choice as it is (W4).
  const counted = (where: string, view: PeopleShow): number | undefined =>
    list === null || (view === 'waiting' && waitingIds === null)
      ? undefined
      : found.filter((person) => inPlace(person, where) && inShow(person, view)).length;
  const where: WhereGroup[] = [
    {
      choices: [
        { id: ALL_PLACE, label: PEOPLE_COPY.everyone, count: counted(ALL_PLACE, show) },
        ...channels.map((channel) => ({
          id: channelPlace(channel),
          label: channelWords(channel),
          count: counted(channelPlace(channel), show),
        })),
      ],
    },
    ...(offered.length === 0
      ? []
      : [
          {
            caption: PEOPLE_COPY.account,
            choices: offered.map((account) => ({
              id: accountPlace(account.id),
              label: account.name,
              count: counted(accountPlace(account.id), show),
            })),
          },
        ]),
  ];
  const showChoices: ShowChoice[] = views.map((each) => {
    const count = each === 'all' ? undefined : counted(part, each);
    return {
      id: each,
      label: PEOPLE_COPY.shows[each],
      count,
      warn: each === 'waiting' && (count ?? 0) > 0,
    };
  });
  // One row: find, where and show, and sort (L2; the owner, 2026-11-14 and 2026-11-16).
  const header = (
    <ListControls
      searching={searching}
      search={
        <ListSearch
          label={PEOPLE_COPY.find}
          placeholder={PEOPLE_LIST_COPY.find}
          value={draft}
          onValueChange={setDraft}
          onSubmit={setWords}
          open={searching}
          onOpenChange={setSearching}
        />
      }
    >
      <ChoiceMenu
        where={where}
        whereCurrent={part}
        onWhere={pick}
        show={showChoices}
        showCurrent={show}
        onShow={(id) => setShow(PEOPLE_SHOWS.find((each) => each === id) ?? 'all')}
        count={list === null || undecided ? null : shown.length}
      />
      <MenuButton
        icon={ArrowUpDown}
        ariaLabel={PEOPLE_COPY.sort}
        align="end"
        groups={[
          {
            items: PEOPLE_SORTS.map((each) => ({ id: each, label: PEOPLE_COPY.sorts[each], checked: sort === each })),
          },
        ]}
        onPick={(id) => setSort(PEOPLE_SORTS.find((each) => each === id) ?? 'last')}
      />
    </ListControls>
  );
  // Why so few? and Fill from the past 30 days…, about how much the list holds: at its foot, after the people.
  const keptFoot = (
    <div
      data-slot="people-kept"
      className="flex flex-wrap items-center gap-(--cue-space-3) px-(--cue-space-3) pt-(--cue-space-2) pb-(--cue-space-1)"
    >
      <Button size="sm" variant="ghost" onClick={onWhy}>
        {PEOPLE_COPY.whyFew}
      </Button>
      {fill}
    </div>
  );
  return (
    <ListDetail
      label={PEOPLE_COPY.title}
      header={header}
      detail={detail}
      placeholder={<NothingOpen title={PEOPLE_LIST_COPY.nothingOpen} />}
      onBack={onBack}
      busy={list === null || undecided}
      // No one at all: one empty state for the page, with the way to fill the list (L6).
      empty={
        problem === null && list !== null && !undecided && list.length === 0 && open === null ? (
          <>
            {off}
            <PageEmpty
              icon={Users}
              title={PEOPLE_LIST_COPY.none}
              actions={
                <span data-slot="people-kept" className="flex flex-wrap justify-center gap-(--cue-space-2)">
                  {fillAlone ?? fill}
                  <Button size="sm" variant="ghost" onClick={onWhy}>
                    {PEOPLE_LIST_COPY.why}
                  </Button>
                </span>
              }
            />
          </>
        ) : undefined
      }
    >
      {fillBanner}
      {off}
      {problem !== null ? (
        <ReadProblem value={problem} />
      ) : list === null || undecided ? (
        waiting.state === 'error' && undecided ? (
          <Problem message={waiting.message} />
        ) : (
          <RowsSkeleton rows={6} />
        )
      ) : shown.length === 0 ? (
        <>
          <p className="m-0 px-(--cue-space-3) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
            {words === '' ? PEOPLE_COPY.nobodyHere : PEOPLE_COPY.nobodyMatches(words)}
          </p>
          {keptFoot}
        </>
      ) : (
        <>
          <ListItems label={PEOPLE_COPY.title}>
            {shown.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                workspaces={accounts.slackWorkspaces}
                outside={outside(person)}
                waits={waits(person)}
                fresh={fresh?.has(person.id) === true}
                current={person.id === open}
                onOpen={() => onOpen(person.id)}
              />
            ))}
          </ListItems>
          {keptFoot}
        </>
      )}
    </ListDetail>
  );
}

/**
 * One person in the list (board `People`, L4): their name and when they last wrote, on the first line; their handles,
 * and how they stand as a dot and a word — Waiting for you, else From outside — quieter, on the second. The one open is
 * marked.
 */
function PersonRow({
  person,
  workspaces,
  outside,
  waits,
  fresh = false,
  current,
  onOpen,
}: {
  person: PersonView;
  /** Each Slack workspace's name, by its id, for the handles. */
  workspaces: ReadonlyMap<string, string>;
  outside: boolean;
  waits: boolean;
  /** Added by Discover people while the screen is open (board: New). */
  fresh?: boolean;
  current: boolean;
  onOpen: () => void;
}) {
  return (
    <ListItem
      current={current}
      onOpen={onOpen}
      item={{ 'data-person': person.id, 'data-outside': outside ? '' : undefined }}
    >
      <RowLines
        title={<PersonName person={person} />}
        when={fresh ? <NewTag /> : person.lastAt === null ? null : <SentAt at={person.lastAt} />}
        meta={<Handles person={person} workspaces={workspaces} />}
        status={
          waits ? (
            <span data-slot="person-waiting">
              <StatusMark tone="warn">{PEOPLE_COPY.shows.waiting}</StatusMark>
            </span>
          ) : outside ? (
            <span data-slot="person-outside">
              <StatusMark tone="neutral">{PEOPLE_COPY.fromOutside}</StatusMark>
            </span>
          ) : null
        }
      />
    </ListItem>
  );
}

/**
 * One handle in words: an address in Gmail; in Slack, the name they wrote under and the workspace's name — never the
 * ids in the handle (W1): a Slack user nobody named is "Someone on Slack", and a workspace the app has no name for is
 * Slack.
 */
function handleText(handle: string, name: string | null, workspaces: ReadonlyMap<string, string>): string {
  const { channel, shown } = handleParts(handle, { name, workspaces });
  if (channel !== 'slack') return shown;
  const team = handle.slice('slack:'.length).split('/')[0] ?? '';
  const known = name === null ? '' : envelopedText(name).trim();
  const workspace = workspaces.get(team)?.trim() ?? '';
  const where = workspace === '' ? PEOPLE_COPY.slack : workspace;
  return known === '' ? `${SOMEONE_ON_SLACK} · ${where}` : `@${known} · ${where}`;
}

/** One handle in words (`handleText`): a name or an address a sender gave stands as their words. */
function HandleWords({
  handle,
  name,
  workspaces,
}: {
  handle: string;
  name: string | null;
  workspaces: ReadonlyMap<string, string>;
}) {
  const text = handleText(handle, name, workspaces);
  const unnamed =
    (handle.startsWith('slack:') || handle.startsWith('linear:')) &&
    (name === null || envelopedText(name).trim() === '');
  return unnamed ? <span>{text}</span> : <SenderWords text={text} />;
}

/** A person's handles, each by its channel, on one line. */
function Handles({ person, workspaces }: { person: PersonView; workspaces: ReadonlyMap<string, string> }) {
  // On one line, as a row's second line keeps to one: the mark inline before each, and a sender's words unwrapped.
  return (
    <span className="[&_[data-slot=sender-words]>span]:whitespace-nowrap">
      {person.handles.map(({ handle, name }, index) => {
        const channel = handle.startsWith('email:') ? 'gmail' : handle.startsWith('slack:') ? 'slack' : null;
        return (
          <span key={handle} data-handle={handle}>
            {index === 0 ? null : ' · '}
            {channel === null ? null : (
              <span className="mr-(--cue-space-1) inline-flex align-[-0.15em]">
                <ChannelMark channel={channel} />
              </span>
            )}
            <HandleWords handle={handle} name={name} workspaces={workspaces} />
          </span>
        );
      })}
    </span>
  );
}

type PersonRead = { person: PersonView; profile: ProfileView; messages: PersonMessageView[]; more: boolean };

/** One person's read: their handles and their newest messages. */
const personRead = (id: string): Call => ({ kind: 'searchPerson', personId: id, limit: PERSON_LIMIT });

/** What a person's read came to: them, that they are gone, or what went wrong. */
function personOf(read: Loadable<unknown>): Loadable<PersonRead> {
  if (read.state === 'error' && read.code === 'NOT_FOUND') return { state: 'error', message: PEOPLE_COPY.gone };
  return loadedAs(read, readPerson, SEARCH_COPY.unreadable);
}

/**
 * `search person <id>`, read when the page opens and again on `reload`: what it said when the page was open last in this
 * run of the app at once, read again behind it — joining a read already out as the page opens, anew after a change.
 */
function usePerson(id: string): { read: Loadable<PersonRead>; reload: () => Promise<void> } {
  const bridge = useBridge();
  const [read, setRead] = useState<Loadable<PersonRead>>(() => {
    const kept = keptReading<unknown>(bridge, personRead(id));
    return kept === null ? { state: 'loading' } : personOf(kept.result);
  });
  const asked = useRef(0);
  const load = useCallback(
    async (join: boolean) => {
      const ask = ++asked.current;
      const next = personOf(await readKept<unknown>(bridge, personRead(id), { join }));
      if (ask === asked.current) setRead((previous) => keptWhenSlow(previous, next));
    },
    [bridge, id],
  );
  const reload = useCallback(() => load(false), [load]);
  useEffect(() => {
    void load(true);
  }, [load]);
  return { read, reload };
}

/** A change to the person's own data — joined, parted, named — applied at once, and what it came to. */
function usePeopleChange(after: () => void) {
  const bridge = useBridge();
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; ok: boolean } | null>(null);
  /**
   * Runs `call`, says what it came to, and gives back its result. A refusal whose code is in `quiet` is left for the
   * caller to say (Join with… asks first on `KEPT_APART`).
   */
  const run = async (
    key: string,
    call: Call,
    done: string,
    quiet: readonly string[] = [],
  ): Promise<CliResult | null> => {
    setBusy(key);
    setSaid(null);
    try {
      const result = await bridge.cli(call);
      if (result.status === 'ok') {
        setSaid({ text: done, ok: true });
        after();
      } else if (result.status === 'failed' && quiet.includes(result.code)) {
        // Said by the caller.
      } else {
        setSaid({
          text:
            result.status === 'failed'
              ? [result.message, result.hint].filter(Boolean).join(' ')
              : SEARCH_COPY.unreadable,
          ok: false,
        });
      }
      return result;
    } catch (error) {
      setSaid({ text: errorMessage(error), ok: false });
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, said, run, setSaid };
}

/** What a name is to compare by: the person's own, else the latest a sender gave, case-folded. */
function nameKey(person: PersonView): string | null {
  const name = person.label ?? (person.name === null ? null : envelopedText(person.name));
  const key = name === null ? '' : folded(name).trim();
  return key === '' ? null : key;
}

/** A handle as a pair kept apart names it, in words: this person's identity, else whoever People holds with it. */
function pairWords(handle: string | null, profile: ProfileView, people: readonly PersonView[]): string {
  if (handle === null) return PEOPLE_COPY.someone;
  const provider = providerOf(handle);
  if (provider === null) return envelopedText(handle);
  const own = profile.identities.find((each) => each.handle === handle);
  const held = people.flatMap((each) => each.handles).find((each) => each.handle === handle);
  return identityText(handle, provider, own?.name ?? held?.name ?? null);
}

/**
 * One person's page, a profile (discover people design §7, board `#profile`; screens rework design 2026-11-16, L3 and
 * L5): a header — their name, with Rename beside it, renamed in place, and ⋯ (Kept apart…, Copy the person's id); then
 * Identities by provider, with Join with… at its head and Separate behind each one's ⋯; Also known as, with + Add and
 * remove; a question card only where someone else gave the same name; then What they asked, with its counts, newest
 * first, each a calm row that opens its story, searchable by their words and their meaning.
 *
 * It stands beside the list (2026-11-13), at a reading width; a message it opens shows in its place there, with its own
 * way back to the person.
 */
function PersonPage({
  id,
  people,
  days,
  onPeopleChanged,
  onScreen,
}: {
  id: string;
  people: readonly PersonView[];
  days: number;
  onPeopleChanged: () => void;
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const bridge = useBridge();
  const titleId = useId();
  const { installation } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  // Also known as and Kept apart are core's from 0.37.0 (discover people design §7, §8).
  const profiles = supports(installation.state === 'ready' ? installation.value.version : null, 'discoverPeople');
  const context: StoryContext = useMemo(() => ({ time: timeWords, home }), [home]);
  const accounts = useAccountsInfo();
  const linear = useLinearConnections();
  const placeNames: PlaceNames = useMemo(() => ({ accounts, linear: linear ?? [] }), [accounts, linear]);
  const { read, reload } = usePerson(id);
  const changed = () => {
    void reload();
    onPeopleChanged();
  };
  const change = usePeopleChange(changed);
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState<string | null>(null);
  // A likely match the person said is not them: put away for as long as the page is open. Nothing records it.
  const [notThem, setNotThem] = useState<ReadonlySet<string>>(() => new Set());
  const [keptApartOpen, setKeptApartOpen] = useState(false);
  // Join with… or Join them on someone kept apart (core's `KEPT_APART`): the other person, until the person answers.
  const [joinApart, setJoinApart] = useState<string | null>(null);
  // The same-name card's Not them reads the other person first, for their handles as core stores them.
  const [readingOther, setReadingOther] = useState<string | null>(null);
  const [akaProblem, setAkaProblem] = useState<string | null>(null);
  const [searchingAsked, setSearchingAsked] = useState(false);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [found, setFound] = useState<Loadable<SearchHitView[]> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const shown = read.state === 'ready' ? read.value : null;
  // Opened in one workspace, they stay in it (design 2026-11-06-workspaces §12): how many are elsewhere is all it says of the rest.
  const { view, showsAccount } = useTenantView();
  const unfiltered = found?.state === 'ready' ? found.value : (shown?.messages ?? null);
  const messages = useMemo(
    () => (unfiltered === null ? null : unfiltered.filter((each) => showsAccount(each.account.id))),
    [unfiltered, showsAccount],
  );
  const elsewhere = unfiltered === null || messages === null ? 0 : unfiltered.length - messages.length;
  const heldHere = useMemo(
    () => (shown === null ? [] : shown.messages.filter((each) => showsAccount(each.account.id))),
    [shown, showsAccount],
  );
  const toJoin = useMemo(
    () => (messages === null ? null : messages.map((each) => ({ sourceId: each.sourceId, eventId: each.eventId }))),
    [messages],
  );
  const stories = useStories(toJoin, { days, aliases: accounts.aliases });
  const joinedOf = (sourceId: string): JoinedMessage | null | undefined =>
    stories === null ? undefined : (stories.bySource.get(sourceId) ?? null);
  // Who has each message (0.35.0), read as Messages reads it once a story is open: its Who has it, from here too.
  const storyTakes = useStoryTakes(open !== null);
  const reads = useMemo(
    () =>
      stories === null
        ? null
        : storyReads(stories, days, accounts, {
            takes: storyTakes.takes,
            taking: storyTakes.taking,
            readAt: storyTakes.readAt,
          }),
    [stories, days, accounts, storyTakes.takes, storyTakes.taking, storyTakes.readAt],
  );
  const opened =
    open === null || stories === null || reads === null
      ? undefined
      : storyOf(stories, open, reads, messages?.find((each) => each.sourceId === open)?.account);

  const searchHere = async () => {
    const why = questionProblem(draft);
    setProblem(why);
    if (why !== null) return;
    setFound({ state: 'loading' });
    try {
      const result = await bridge.cli({ kind: 'searchQuery', text: draft.trim(), person: id, limit: SEARCH_LIMIT });
      const hits = result.status === 'ok' ? readSearchResult(result.data) : null;
      setFound(
        hits !== null
          ? { state: 'ready', value: hits.hits }
          : { state: 'error', message: result.status === 'failed' ? result.message : SEARCH_COPY.unreadable },
      );
    } catch (error) {
      setFound({ state: 'error', message: errorMessage(error) });
    }
  };

  if (opened !== undefined && reads !== null) {
    return (
      // The story's own page, inside the person's place: its gutters are the screen's already.
      <div data-slot="person-story" className="[&>[data-slot=page-shell]]:p-0">
        <MessageStory
          listed={opened}
          reads={reads}
          context={context}
          onBack={() => setOpen(null)}
          onScreen={onScreen}
          onChanged={storyTakes.reload}
        />
      </div>
    );
  }

  if (shown === null) {
    return (
      <section aria-label={PEOPLE_COPY.someone} aria-busy={read.state === 'loading' || undefined}>
        {read.state === 'error' ? (
          <ReadProblem value={read} />
        ) : (
          <div data-slot="detail-loading">
            <DetailSkeleton />
          </div>
        )}
      </section>
    );
  }
  const { person, profile } = shown;
  const others = people.filter((each) => each.id !== person.id);
  const key = nameKey(person);
  const likely = key === null ? undefined : others.find((each) => nameKey(each) === key && !notThem.has(each.id));
  const joiningStories = stories === null && heldHere.length > 0;
  const counts = { replied: 0, done: 0, waiting: 0 };
  for (const message of heldHere) {
    const kind = joinedOf(message.sourceId)?.status.kind;
    if (kind === 'replied' || kind === 'done' || kind === 'waiting') counts[kind] += 1;
  }
  const total = view.kind === 'all' ? person.count : heldHere.length;
  const typedLabel = label ?? person.label ?? '';
  const saveLabel = () => {
    const text = typedLabel.trim();
    if (!isPersonLabel(text)) {
      change.setSaid({ text: PEOPLE_COPY.nameRefused, ok: false });
      return;
    }
    void change.run('label', { kind: 'searchLabel', personId: person.id, label: text }, PEOPLE_COPY.saved);
    setRenaming(false);
  };
  const handleWords = (handle: string, name: string | null) => (
    <HandleWords handle={handle} name={name} workspaces={accounts.slackWorkspaces} />
  );
  // Identities (§7): each handle by provider, with where it was seen; Separate on each, where there are two or more.
  const lines = identityLines(profile.identities, placeNames);
  // Separate names the handle as core stores it (`key`), never the shown words.
  const separate = (line: IdentityLine) => {
    const handle = line.matchKey ?? null;
    if (handle === null || !isSearchHandle(handle)) return;
    void change.run(`unlink:${line.key}`, { kind: 'searchUnlink', handle }, PEOPLE_COPY.separated);
  };
  const separating = change.busy?.startsWith('unlink:') === true ? change.busy.slice('unlink:'.length) : null;
  // Join with… (§5.3, §7): anyone else People holds, found by name or handle; joined at once, as Join them does.
  const joinOptions = others.map((each) => {
    const first = each.handles[0];
    return {
      id: each.id,
      name: <PersonName person={each} />,
      sub: first === undefined ? null : handleWords(first.handle, first.name),
      words: [
        each.label ?? '',
        each.name === null ? '' : envelopedText(each.name),
        ...each.handles.map(({ handle, name }) => handleText(handle, name, accounts.slackWorkspaces)),
      ].join(' '),
    };
  });
  // Join with… and Join them (§5.4): core refuses two people kept apart; the person is asked, and only on their yes is
  // it asked again to join them anyway, forgetting the pairs.
  const join = async (other: string, anyway = false): Promise<void> => {
    const result = await change.run(
      `link:${other}`,
      { kind: 'searchLink', personId: person.id, otherId: other, ...(anyway ? { forgetApart: true as const } : {}) },
      PEOPLE_COPY.joined,
      anyway ? [] : ['KEPT_APART'],
    );
    if (result?.status === 'failed' && result.code === 'KEPT_APART' && !anyway) setJoinApart(other);
    else setJoinApart(null);
  };
  // Not them on the same-name card (§5.4): every pair of their handles kept apart first, then the card goes.
  // Both sides by the handles as core stores them: theirs read with `search person`, so an odd address is paired too.
  const notThemPairs = (theirs: readonly string[]): [string, string][] => {
    const mine = profile.identities.flatMap((each) => (each.key === null ? [] : [each.key]));
    return mine.flatMap((a) => theirs.filter((b) => b !== a).map((b): [string, string] => (a < b ? [a, b] : [b, a])));
  };
  const keepNotThem = async (other: PersonView) => {
    setReadingOther(other.id);
    let theirs: string[] | null = null;
    try {
      const result = await bridge.cli({ kind: 'searchPerson', personId: other.id, limit: 1 });
      const read = result.status === 'ok' ? readPerson(result.data) : null;
      if (read === null)
        change.setSaid({ text: result.status === 'failed' ? result.message : SEARCH_COPY.unreadable, ok: false });
      else theirs = read.profile.identities.flatMap((each) => (each.key === null ? [] : [each.key]));
    } catch (error) {
      change.setSaid({ text: errorMessage(error), ok: false });
    } finally {
      setReadingOther(null);
    }
    if (theirs === null) return;
    for (const [a, b] of notThemPairs(theirs)) {
      const result = await change.run(
        `apart:${other.id}`,
        { kind: 'searchApart', a, b, why: 'not-them' },
        PEOPLE_COPY.saved,
      );
      if (result?.status !== 'ok') return;
    }
    setNotThem((before) => new Set([...before, other.id]));
  };
  // Also known as (§7): a provider's name is hidden, the person's own removed; a name added is checked as a label is.
  const addAka = async (name: string): Promise<boolean> => {
    setAkaProblem(null);
    if (!isPersonLabel(name)) {
      setAkaProblem(PEOPLE_COPY.nameRefused);
      return false;
    }
    await change.run('aka:add', { kind: 'searchAka', personId: person.id, add: name }, PEOPLE_COPY.saved);
    return true;
  };
  const removeAka = (chip: AkaChip) => {
    setAkaProblem(null);
    const name = chip.from === 'you' ? chip.name : envelopedText(chip.name).trim();
    if (!isPersonLabel(name)) {
      setAkaProblem(PEOPLE_COPY.nameRefused);
      return;
    }
    void change.run(
      `aka:${chip.key}`,
      chip.from === 'you'
        ? { kind: 'searchAka', personId: person.id, remove: name }
        : { kind: 'searchAka', personId: person.id, hide: name },
      PEOPLE_COPY.saved,
    );
  };
  const akaBusy =
    change.busy === 'aka:add'
      ? 'add'
      : change.busy?.startsWith('aka:') === true
        ? change.busy.slice('aka:'.length)
        : null;
  const pairs = profile.apart;
  const menu: (RowMenuItem | typeof SEPARATOR)[] = [
    ...(profiles && pairs.length > 0
      ? ([
          { label: PEOPLE_LIST_COPY.keptApart(pairs.length), onSelect: () => setKeptApartOpen(true) },
          SEPARATOR,
        ] as const)
      : []),
    { label: PEOPLE_LIST_COPY.copyId, onSelect: () => void bridge.copyText(person.id).catch(() => undefined) },
  ];
  const facts = person.linked ? [<span key="joined">{PEOPLE_COPY.joinedByYou}</span>] : [];

  return (
    <section
      aria-labelledby={titleId}
      data-slot="person-page"
      className="flex w-full max-w-(--cue-measure-narrow) flex-col gap-(--cue-space-5)"
    >
      {renaming ? (
        <div className="flex flex-col gap-(--cue-space-1)">
          <h2 id={titleId} className="sr-only">
            <PersonName person={person} />
          </h2>
          <form
            data-slot="person-rename"
            className="flex min-w-0 items-center gap-(--cue-space-2)"
            onSubmit={(event) => {
              event.preventDefault();
              saveLabel();
            }}
          >
            <Input
              className="min-w-0 flex-1"
              aria-label={PEOPLE_COPY.name}
              placeholder={PEOPLE_COPY.name}
              value={typedLabel}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              onValueChange={(value: string) => setLabel(value)}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={change.busy === 'label'}
              disabled={change.busy !== null && change.busy !== 'label'}
            >
              {PEOPLE_COPY.save}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setLabel(null);
                setRenaming(false);
              }}
            >
              {PEOPLE_LIST_COPY.cancel}
            </Button>
          </form>
        </div>
      ) : (
        <DetailHeader
          titleId={titleId}
          title={<PersonName person={person} />}
          beside={
            <IconTip label={PEOPLE_LIST_COPY.rename}>
              <IconButton
                aria-label={PEOPLE_LIST_COPY.rename}
                icon={Pencil}
                size="sm"
                variant="ghost"
                onClick={() => setRenaming(true)}
              />
            </IconTip>
          }
          actions={<RowMenu always label={PEOPLE_LIST_COPY.more} items={menu} />}
          facts={facts}
        />
      )}
      {change.said === null ? null : (
        <p role={change.said.ok ? 'status' : 'alert'} className={change.said.ok ? 'm-0 text-fg' : 'm-0 text-danger'}>
          <UntrustedText text={change.said.text} />
        </p>
      )}
      <Identities
        lines={lines}
        join={
          others.length === 0 ? null : (
            <JoinWith options={joinOptions} onPick={(id) => void join(id)} disabled={change.busy !== null} />
          )
        }
        onSeparate={separate}
        separating={separating}
        disabled={change.busy !== null}
      />
      {profiles && profile.profiled ? (
        <AlsoKnownAs
          chips={akaChips(profile.aka)}
          onAdd={addAka}
          onRemove={removeAka}
          busy={akaBusy}
          disabled={change.busy !== null}
          problem={akaProblem}
        />
      ) : null}
      {likely === undefined ? null : (
        // The one card on the page (L5): a question that waits on the person, only where a likely match is.
        <section
          aria-label={PEOPLE_LIST_COPY.sameQuestionLabel}
          data-slot="same-name"
          className="flex max-w-[40rem] flex-col gap-(--cue-space-3) rounded-surface border border-border bg-surface-1 px-(--cue-space-5) py-(--cue-space-4)"
        >
          <h3 className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">
            {PEOPLE_LIST_COPY.sameAsBefore}
            <PersonName person={likely} inLine />
            {PEOPLE_LIST_COPY.sameAsAfter}
          </h3>
          <p className="m-0 text-(length:--cue-text-body) text-fg-muted">
            {likely.handles[0] === undefined ? null : handleWords(likely.handles[0].handle, likely.handles[0].name)}{' '}
            {PEOPLE_LIST_COPY.gaveSame}
          </p>
          <div className="flex flex-wrap justify-end gap-(--cue-space-2)">
            <Button
              size="sm"
              variant="secondary"
              data-slot="same-name-not-them"
              loading={readingOther === likely.id || change.busy === `apart:${likely.id}`}
              disabled={
                (change.busy !== null && change.busy !== `apart:${likely.id}`) ||
                (readingOther !== null && readingOther !== likely.id)
              }
              onClick={() => void keepNotThem(likely)}
            >
              {PEOPLE_LIST_COPY.notThem}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={change.busy === `link:${likely.id}`}
              disabled={(change.busy !== null && change.busy !== `link:${likely.id}`) || readingOther !== null}
              onClick={() => void join(likely.id)}
            >
              {PEOPLE_LIST_COPY.joinThem}
            </Button>
          </div>
        </section>
      )}
      <KeptApartDialog
        open={keptApartOpen}
        onOpenChange={setKeptApartOpen}
        pairs={pairs}
        words={(handle) => pairWords(handle, profile, people)}
        busy={change.busy}
        onForget={(pair) =>
          // Forget names the pair as core stores it (`aKey`, `bKey`), never the shown words.
          pair.aKey === null || pair.bKey === null
            ? undefined
            : void change.run(
                `forget:${pair.a}\u0000${pair.b}`,
                { kind: 'searchApart', a: pair.aKey, b: pair.bKey, forget: true },
                PEOPLE_COPY.saved,
              )
        }
      />
      {/* Joining two people kept apart (§5.4): a plain button, which works and stays busy until done. */}
      <AlertDialog.Root
        open={joinApart !== null}
        onOpenChange={(next: boolean) => (next || change.busy !== null ? undefined : setJoinApart(null))}
      >
        <AlertDialog.Content data-slot="join-apart">
          <AlertDialog.Title>{PEOPLE_LIST_COPY.keptApartAsk}</AlertDialog.Title>
          <AlertDialog.Footer>
            <AlertDialog.Cancel disabled={change.busy !== null}>{PEOPLE_LIST_COPY.cancel}</AlertDialog.Cancel>
            <Button
              variant="primary"
              data-slot="join-apart-confirm"
              loading={joinApart !== null && change.busy === `link:${joinApart}`}
              onClick={() => (joinApart === null ? undefined : void join(joinApart, true))}
            >
              {PEOPLE_LIST_COPY.joinAnyway}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
      <section aria-label={PEOPLE_COPY.asked} className="flex flex-col gap-(--cue-space-2)">
        <div className="flex min-h-control-sm items-center gap-(--cue-space-3)">
          <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">{PEOPLE_COPY.asked}</h3>
          <span data-slot="person-counts" className="text-(length:--cue-text-ui) text-fg-subtle tabular-nums">
            {/* How far each got is known once its messages are joined: until then, loading, not 0. */}
            {joiningStories ? (
              <>
                {PEOPLE_LIST_COPY.inDays(total, days)} <LoadingLine />
              </>
            ) : (
              PEOPLE_LIST_COPY.askedCounts(total, days, counts.replied, counts.waiting)
            )}
          </span>
          <span className="ml-auto flex">
            <ListIconButton
              label={PEOPLE_COPY.searchField}
              icon={Search}
              pressed={searchingAsked}
              onClick={() => setSearchingAsked(!searchingAsked)}
            />
          </span>
        </div>
        {!searchingAsked ? null : (
          <form
            className="flex flex-wrap items-center gap-(--cue-space-2)"
            onSubmit={(event) => {
              event.preventDefault();
              void searchHere();
            }}
          >
            <Input
              className="min-w-0 flex-1"
              type="search"
              size="sm"
              aria-label={PEOPLE_COPY.searchField}
              placeholder={PEOPLE_COPY.searchPlaceholder}
              value={draft}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              onValueChange={(value: string) => {
                setDraft(value);
                setProblem(null);
              }}
            />
            <Button type="submit" variant="primary" size="sm">
              {PEOPLE_COPY.search}
            </Button>
            {found === null ? null : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDraft('');
                  setFound(null);
                }}
              >
                {PEOPLE_COPY.clear}
              </Button>
            )}
          </form>
        )}
        {problem === null ? null : (
          <p role="status" className="m-0 text-fg-muted">
            {problem}
          </p>
        )}
        {found?.state === 'ready' && onScreen !== undefined ? (
          <p className="m-0 text-(length:--cue-text-ui)">
            <Link
              href="#search"
              onClick={(event) => {
                event.preventDefault();
                onScreen('search');
              }}
            >
              {PEOPLE_COPY.askAll} ›
            </Link>
          </p>
        ) : null}
        {found?.state === 'loading' ? <RowsSkeleton rows={3} /> : null}
        {found?.state === 'error' ? (
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={found.message} />
          </p>
        ) : null}
        {stories?.problem ? (
          <p role="alert" className="m-0 text-danger">
            {SEARCH_COPY.storyProblem} <UntrustedText text={stories.problem} />
          </p>
        ) : null}
        {messages === null ? null : messages.length === 0 ? (
          <p className="m-0 text-fg-muted">
            {elsewhere > 0
              ? PEOPLE_COPY.elsewhere(elsewhere)
              : found === null
                ? PEOPLE_COPY.nothingKept
                : PEOPLE_COPY.noMatch}
          </p>
        ) : (
          <div className="-mx-(--cue-space-3)" data-slot="person-messages">
            <ListItems label={PEOPLE_COPY.asked}>
              {messages.map((message) => (
                <AskedRow
                  key={message.sourceId}
                  message={message}
                  joined={joinedOf(message.sourceId)}
                  onOpen={() => setOpen(message.sourceId)}
                />
              ))}
            </ListItems>
          </div>
        )}
        {found === null && shown.more ? <p className="m-0 text-fg-muted">{PEOPLE_COPY.more}</p> : null}
      </section>
    </section>
  );
}

/** Kept apart… (board `#profile-menu`): the pairs this person's handles are kept apart in, each with Forget. */
function KeptApartDialog({
  open,
  onOpenChange,
  pairs,
  words,
  busy,
  onForget,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pairs: readonly ApartPairView[];
  words: (handle: string | null) => string;
  busy: string | null;
  onForget: (pair: ApartPairView) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(next: boolean) => onOpenChange(next)}>
      <Dialog.Content>
        <Dialog.Title>{PEOPLE_LIST_COPY.keptApartTitle}</Dialog.Title>
        <ul data-slot="kept-apart" className="m-0 flex list-none flex-col p-0">
          {pairs.map((pair) => {
            // Said from the stored handles where core gives them: an odd address shown enveloped reads as an address.
            const a = words(pair.aKey ?? pair.a);
            const b = words(pair.bKey ?? pair.b);
            const key = `forget:${pair.a}\u0000${pair.b}`;
            return (
              <li
                key={key}
                data-slot="apart-pair"
                className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) first:border-t-0"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-(length:--cue-text-body) text-fg">
                    <SenderWords text={a} /> · <SenderWords text={b} />
                  </span>
                  <span className="text-(length:--cue-text-ui) text-fg-subtle">
                    {PEOPLE_LIST_COPY.apartWhy[pair.why]}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={PEOPLE_LIST_COPY.forgetLabel(a, b)}
                  loading={busy === key}
                  disabled={busy !== null && busy !== key}
                  onClick={() => onForget(pair)}
                >
                  {PEOPLE_LIST_COPY.forget}
                </Button>
              </li>
            );
          })}
        </ul>
        <Dialog.Footer>
          <Dialog.Close render={<Button variant="secondary">{PEOPLE_LIST_COPY.close}</Button>} />
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** One thing a person asked, as a calm row (L4): its line and when; where, and how far it got; opening its story. */
function AskedRow({
  message,
  joined,
  onOpen,
}: {
  message: { sourceId: string; channel: 'gmail' | 'slack'; account: { alias: string }; at: number; line: string };
  joined: JoinedMessage | null | undefined;
  onOpen: () => void;
}) {
  return (
    <ListItem current={false} onOpen={onOpen} disabled={!joined} item={{ 'data-asked': message.sourceId }}>
      <RowLines
        title={<SenderWords text={message.line} />}
        when={<SentAt at={message.at} />}
        meta={whereLine(message.channel, message.account.alias)}
        status={joined ? <StatusWord message={joined} /> : null}
      />
    </ListItem>
  );
}
