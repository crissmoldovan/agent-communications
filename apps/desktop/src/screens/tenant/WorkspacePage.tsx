/**
 * The Workspace section (design 2026-11-06-workspaces §12; sub-navigation design 2026-11-11, board `Workspace`, and N14):
 * with a workspace chosen, its page, its parts in a rail beside them, one shown at a time — Set up while something is
 * left, Accounts, Linear, AI and its Profile; with All, every workspace rolled up, and every account. Its accounts are
 * its own (N14): this is their one home, each opened beside the list. AI accounts are this Mac's, with a screen of their
 * own; here the AI part says what each job runs on, and sets each up as a journey (`AiPart.tsx`).
 */
import { Button, Panel } from '@cueplusplus/ui';
import { Plus, SquareKanban } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ListIconButton } from '../../components/ListHeader.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { NeedsNewerCli } from '../../components/NeedsNewerCli.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { PageEmpty } from '../../components/PageStates.tsx';
import { PartHeading } from '../../components/PartHeading.tsx';
import { type ScreenPart, type ScreenPartGroup, ScreenParts, useScreenPart } from '../../components/ScreenParts.tsx';
import { BANNER_COPY, ServiceBanner } from '../../components/ServiceBanner.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useListSlot } from '../../components/Workspace.tsx';
import type { Screen } from '../../copy.ts';
import { type Loadable, useAppData, useEventsVersion } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { isAccountName } from '../../grammar.ts';
import { useCall } from '../../hooks/use-call.ts';
import { NavigationProvider, SUBSCRIBERS_PART, takeDestination, useArrival } from '../../navigation.tsx';
import {
  ALL_TENANTS,
  type LinearConnectionView,
  type OrgCheckV1,
  readOrgCheck,
  readOrgView,
  type TenantViewV1,
} from '../../tenants.ts';
import {
  ACCOUNTS_COPY,
  type AccountGroup,
  type AccountRow,
  AccountsPart,
  AddAccount,
  type AskedAccount,
  type Channel,
  canAddAccount,
  channelsHere,
  isChannel,
  ORDER,
  type PlacedRow,
  placedRows,
  TABS,
  useChannelLists,
  useOpenedAccount,
} from '../Accounts.tsx';
import { AddAccountJourney, useInstallsChannels } from '../accounts/AddAccountJourney.tsx';
import { AccountNamesScope } from '../accounts/account-names.tsx';
import { SUBSCRIBERS_COPY, SubscribersHere } from '../events/SubscribersTab.tsx';
import { ScreenFrame } from '../Screen.tsx';
import { AddWorkspaceJourney } from './AddWorkspace.tsx';
import { AiPart, useAiHere } from './AiPart.tsx';
import { AllWorkspaces } from './AllWorkspaces.tsx';
import {
  ConnectionRow,
  ConnectLinearDialog,
  LINEAR_COPY,
  LinearPage,
  SuggestionRow,
  useLinearConnections,
  useLinearSuggestions,
} from './LinearPage.tsx';
import { PROFILE_COPY, ProfilePart } from './ProfilePage.tsx';
import { SetUpPart } from './SetUpPart.tsx';
import { TenantMark } from './Switcher.tsx';
import { setNoLinear, setUpItems, useNoLinear } from './set-up.ts';
import { useTenantView } from './TenantProvider.tsx';
import { TenantGroup, TenantRow } from './TenantRow.tsx';
import { useAiAccountList } from './use-ai-accounts.ts';
import { useSetUpHere } from './use-set-up.ts';

export const WORKSPACE_COPY = {
  title: 'Workspace',
  /** Under the workspace's name at the rail's top (board `workspace-settings.html`). */
  railSubtitle: 'Settings',
  accounts: 'Accounts',
  connectLinear: 'Connect Linear…',
  connectAnotherLinear: 'Connect another…',
  ai: 'AI',
  noProfile: 'No profile',
  madeByHand: 'Made by hand',
  addProfile: 'Add a profile…',
  rail: 'Workspace settings',
  subscribers: SUBSCRIBERS_COPY.title,
  /** The Accounts part's dot, said: how many of its accounts need the person. */
  needs: (count: number) => (count === 1 ? '1 needs you' : `${count} need you`),
  setUp: 'Set up',
  profile: 'Profile',
  /** The AI item's dot, said: a job here runs on nothing. */
  aiNeedsYou: 'Not set up',
  /** A channel's item whose list could not be read. */
  unread: 'Couldn’t be read',
} as const;

/**
 * The page's help: what a workspace is, and its settings' parts, as the board's info sheet says them; and what the parts
 * themselves no longer say on the page.
 */
export const WORKSPACE_HELP: PageHelpContent = {
  what: [
    'A workspace is one organisation. Its mail, Slack, Resend and WhatsApp accounts belong to it, and a workflow can only use what is in its own workspace. Pick a part on the left; only that part shows.',
    'These are the settings of the workspace the switcher shows: the cog beside it opens them. With All workspaces chosen, the cog lists every workspace, and every account.',
    'AI accounts belong to this Mac, so they keep their own screen, under This Mac; what each job here runs on is its AI part.',
  ],
  parts: [
    'Set up: what is still left to connect. It shows only until everything is done.',
    'Accounts: the mail, Slack, Resend and WhatsApp accounts that belong to this workspace, beside the one open; a dot on the part marks one that needs you. What agents may do, Taking messages and how messages look are each account’s own.',
    'Linear: the Linear workspaces agents may add issues to from here. Its number is how many are connected.',
    'AI: what each job runs on, and how it stands. Each job’s ⓘ says what it does.',
    'Profile: the file your organisation gave you, and whether this Mac still matches it: a green dot while it does.',
    'Event subscribers: the programs that receive the events this workspace’s workflows raise, each once you approve it.',
  ],
  steps: [
    'Add an account… connects a new one here. It belongs to this workspace, so it asks only what kind it is. Adding an account, and signing in again, open Terminal: the app never handles a password or a token.',
    'An account’s page has its parts as tabs under its name: About, what agents may do, and how they act there. Rename it, sign in again or disconnect it there. Disconnect shows what stops first, and you approve it in Terminal.',
    'Open your own writing profile, at the top of the accounts, to write how you write. It applies to every message an agent writes for you.',
    'Hover a dot on the left, or a row’s state, for what it means.',
    'AI: Set up, or Change…, asks only what is not answered yet. A key it needs is typed in place, and kept with your AI accounts. Choosing an AI account this workspace may not use yet allows it here too.',
    'AI: ⋯ then Stop using it here lists what would stop first.',
    `Profile: ${PROFILE_COPY.copyNote} ${PROFILE_COPY.secretsSay} ${PROFILE_COPY.suggestsNote}`,
    'Removing a profile keeps its workspace, as if it were made by hand.',
    'Event subscribers: Add a subscriber…, give it a name, and say where it receives events. It receives nothing until you approve it; Remove stops it at once.',
  ],
};

/** The account a destination asks for, with its part, when its name can be passed on safely. */
function askedAccount(
  destination: {
    readonly account?: string | undefined;
    readonly accountPart?: string | undefined;
    readonly said?: string | undefined;
  } | null,
): AskedAccount | null {
  const account = destination?.account;
  if (account === undefined || !isAccountName(account)) return null;
  const said = destination?.said;
  return { account, part: destination?.accountPart, ...(said === undefined ? {} : { said }) };
}

/**
 * The section: a page for the workspace chosen, every workspace in All, or, on an older core with no workspaces, every
 * account and the update line. Linear and a profile, asked for from elsewhere (`openSection`), open as the chosen
 * workspace's parts; Linear asked for in All opens the Linear page, every workspace's. An account asked for from elsewhere
 * opens in its own workspace's Accounts, the switcher moved there first (N14).
 */
export function WorkspaceScreen({ onScreen }: { onScreen: (screen: Screen) => void }) {
  const { installation } = useAppData();
  const { supported, status, current, view, section, tenants, choose, openSection } = useTenantView();
  const [asked, setAsked] = useState<AskedAccount | null>(() =>
    askedAccount(takeDestination('workspace', (destination) => destination.account !== undefined)),
  );
  useArrival(
    'workspace',
    (destination) => setAsked(askedAccount(destination)),
    (destination) => destination.account !== undefined,
  );
  const done = useCallback(() => setAsked(null), []);
  // An account asked for while every workspace's Linear is open: the page that lists it shows first.
  useEffect(() => {
    if (asked !== null && section.kind === 'linear') openSection({ kind: 'main' });
  }, [asked, section, openSection]);
  // An account another workspace holds: the switcher moves to its own, or to All for one in no workspace.
  const elsewhere = useCallback(
    (account: string) => {
      const home = tenants.find((tenant) => tenant.accounts.some((each) => each.name === account));
      choose(home === undefined ? ALL_TENANTS : { kind: 'one', word: home.word });
    },
    [tenants, choose],
  );
  if (
    installation.state === 'loading' ||
    (supported && (status === 'loading' || (view.kind === 'one' && current === null)))
  ) {
    return (
      <ScreenFrame title={WORKSPACE_COPY.title} help={WORKSPACE_HELP}>
        <LoadingRows />
      </ScreenFrame>
    );
  }
  if (!supported) {
    return (
      <NavigationProvider onScreen={onScreen}>
        <NoWorkspaces asked={asked} done={done} />
      </NavigationProvider>
    );
  }
  if (section.kind === 'linear' && current === null) return <LinearPage />;
  return (
    <NavigationProvider onScreen={onScreen}>
      {current === null ? (
        <AllWorkspaces asked={asked} done={done} elsewhere={elsewhere} />
      ) : (
        <WorkspacePage tenant={current} onScreen={onScreen} asked={asked} done={done} elsewhere={elsewhere} />
      )}
      {/* Add workspace is a journey over the page it was asked from (J1): Workspaces, or a workspace's Profile. */}
      {section.kind === 'add' ? (
        <AddWorkspaceJourney forWord={section.forWord} onClose={() => openSection({ kind: 'main' })} />
      ) : null}
    </NavigationProvider>
  );
}

/**
 * An older core, with no workspaces (N14): the update line, and every account by channel, each opened beside the list, so
 * nothing Accounts showed is out of reach.
 */
function NoWorkspaces({ asked, done }: { asked: AskedAccount | null; done: () => void }) {
  const { installation } = useAppData();
  const found = installation.state === 'ready' ? installation.value : null;
  const present = found?.present ?? [];
  const lists = useChannelLists(present);
  const channels = channelsHere(present);
  const everyone = useCallback(() => true, []);
  const opener = useOpenedAccount({ channels, lists, here: everyone, asked, done });
  const groups: AccountGroup[] = channels.map((channel) => {
    const list = lists[channel];
    return {
      key: channel,
      title: TABS[channel].title,
      label: TABS[channel].caption,
      channel,
      rows: list.state === 'ready' ? list.value.map((row) => ({ channel, row })) : [],
      empty: TABS[channel].empty,
      loading: list.state === 'loading',
      problem: list.state === 'error' ? list.message : undefined,
    };
  });
  // The event service's subscribers have no other home (they were Deliveries' Who gets events): a part beside Accounts.
  const parts: ScreenPart[] = [
    { id: 'accounts', name: WORKSPACE_COPY.accounts },
    ...(present.includes('events-daemon') ? [{ id: SUBSCRIBERS_PART, name: WORKSPACE_COPY.subscribers }] : []),
  ];
  const { part, pick } = useScreenPart({
    key: 'workspace-none',
    parts: parts.map((each) => each.id),
    fallback: 'accounts',
    screen: 'workspace',
    initial: asked === null ? undefined : 'accounts',
  });
  useEffect(() => {
    if (asked !== null) pick('accounts');
  }, [asked, pick]);
  const accounts = (
    <AccountsPart
      groups={groups}
      problems={[]}
      loading={false}
      lists={lists}
      opened={opener.opened}
      onOpen={opener.open}
      onClose={opener.close}
      add={<AddAccount present={present} lists={lists} into={null} compact />}
    />
  );
  return (
    <ScreenFrame title={WORKSPACE_COPY.title} help={WORKSPACE_HELP}>
      <NeedsNewerCli feature="tenants" installed={found?.version ?? null} />
      <AccountNamesScope>
        {parts.length === 1 ? (
          accounts
        ) : (
          <ScreenParts label={WORKSPACE_COPY.rail} groups={[{ parts }]} current={part} onPick={pick}>
            {part === SUBSCRIBERS_PART ? <SubscribersHere /> : accounts}
          </ScreenParts>
        )}
      </AccountNamesScope>
    </ScreenFrame>
  );
}

/** One part's content, kept mounted while another is shown, so what it read and what it waits on stay. */
function Shown({ when, children }: { when: boolean; children: React.ReactNode }) {
  return (
    <div hidden={!when || undefined} className={when ? 'contents' : 'hidden'}>
      {children}
    </div>
  );
}

/** How a profile stands, as the rail's dot says it: its tone, and its words for a screen reader and on hover. */
function profileState(
  tenant: TenantViewV1,
  check: OrgCheckV1 | null,
): { tone: 'ok' | 'warn' | 'bad'; words: string } | undefined {
  if (!tenant.hasProfile || check === null) return undefined;
  if (check.drift.length > 0) return { tone: 'bad', words: 'Changed' };
  if (check.state === 'file-changed') return { tone: 'warn', words: 'Changed' };
  if (check.state === 'file-gone') return { tone: 'warn', words: 'Gone' };
  if (check.state === 'cannot-read') return { tone: 'warn', words: 'Can’t be read' };
  return { tone: 'ok', words: 'Up to date' };
}

/** How the accounts stand, as the rail's dot says it: a list that could not be read, or an account that needs you. */
function accountsState(unread: number, needs: number): { tone: 'warn' | 'bad'; words: string } | undefined {
  if (unread > 0) return { tone: 'bad', words: WORKSPACE_COPY.unread };
  if (needs > 0) return { tone: 'warn', words: WORKSPACE_COPY.needs(needs) };
  return undefined;
}

/**
 * This workspace's accounts by channel, for the Accounts part's list: a heading for each channel that holds one of them,
 * with placeholder rows while its list is read and what went wrong where it could not be.
 */
function accountGroups(
  tenant: TenantViewV1,
  channels: readonly Channel[],
  lists: Record<Channel, Loadable<AccountRow[]>>,
  rows: readonly PlacedRow[],
): AccountGroup[] {
  return channels.flatMap((channel) => {
    const list = lists[channel];
    const holds = tenant.accounts.some((account) => account.platform === channel);
    const placed = rows.filter((each) => each.channel === channel);
    const head = { key: channel, title: TABS[channel].title, label: TABS[channel].caption, channel };
    if (list.state === 'loading') return holds ? [{ ...head, rows: [], loading: true }] : [];
    if (list.state === 'error') return holds ? [{ ...head, rows: [], problem: list.message }] : [];
    return placed.length === 0 ? [] : [{ ...head, rows: placed }];
  });
}

/**
 * One workspace's settings (screens rework design 2026-11-16, S1 and §4; the board `workspace-settings`): the screen
 * behind the cog beside the switcher, its own rail beside the main sidebar — Set up while something is left, Accounts,
 * Linear, AI, Profile and Event subscribers — and one part shown at a time. Accounts is a list beside the account open
 * (`AccountsPart`), splitting the content to the rail's right; the rail stays a column whatever the window's width (the
 * shell folds its own sidebar to icons first). Every part but Accounts, Profile and Event subscribers stays mounted while
 * another is shown, as they were all on one page before; Profile reads its file while it is shown, as its own page did.
 */
function WorkspacePage(props: {
  tenant: TenantViewV1;
  onScreen: (screen: Screen) => void;
  asked: AskedAccount | null;
  done: () => void;
  elsewhere: (account: string) => void;
}) {
  // The list names each account as its page does: the names the person gave are read once, for both.
  return (
    <AccountNamesScope>
      <WorkspaceParts {...props} />
    </AccountNamesScope>
  );
}

function WorkspaceParts({
  tenant,
  onScreen,
  asked,
  done,
  elsewhere,
}: {
  tenant: TenantViewV1;
  onScreen: (screen: Screen) => void;
  asked: AskedAccount | null;
  done: () => void;
  elsewhere: (account: string) => void;
}) {
  const { openSection, section, tenants, choose } = useTenantView();
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const lists = useChannelLists(present);
  const channels = channelsHere(present);
  const accountNames = tenant.accounts.map((account) => account.name).join('\n');
  const isHere = useCallback((account: string) => accountNames.split('\n').includes(account), [accountNames]);
  const rows = placedRows(ORDER, lists, isHere);
  // Its accounts on a list still out: the list shows where they will go until their lists answer.
  const accountsOut = tenant.accounts.some(
    (account) =>
      isChannel(account.platform) && present.includes(account.platform) && lists[account.platform].state === 'loading',
  );
  const opener = useOpenedAccount({ channels, lists, here: isHere, asked, done, elsewhere });
  const unread = channels.filter(
    (channel) => lists[channel].state === 'error' && tenant.accounts.some((account) => account.platform === channel),
  );
  // What its profile brought, and what of it is left (Set up); and how its file stands (Profile's dot): each read as the
  // page opens, as the checklist and the profile's chip read them.
  const shown = useCall<unknown>(tenant.hasProfile ? { kind: 'orgShow', organisation: tenant.word } : null);
  const checked = useCall<unknown>(tenant.hasProfile ? { kind: 'orgCheck', organisation: tenant.word } : null);
  const org = shown.result.state === 'ready' ? readOrgView(shown.result.value) : null;
  const check = checked.result.state === 'ready' ? readOrgCheck(checked.result.value) : null;
  const { result: eventsVersion } = useEventsVersion();
  const linearOn = eventsVersion.state === 'ready' && supports(eventsVersion.value, 'tenants');
  const linear = useLinearConnections({ off: !linearOn });
  const linearHere = (linear.connections ?? []).filter((connection) => connection.tenant === tenant.word);
  const linearSuggestions = useLinearSuggestions(linearOn ? [tenant] : []);
  // Connecting Linear here: from its part, from Set up, and from Add an account….
  const [linearAdding, setLinearAdding] = useState(false);
  const [linearSaid, setLinearSaid] = useState<string | null>(null);
  const ai = useAiHere(tenant);
  // Set up by the one rule the cog's dot, All workspaces and Overview count by (W4), from the same reads.
  const aiList = useAiAccountList({ check: 'once' });
  const setUpOf = useSetUpHere([tenant], present, aiList);
  const reads = setUpOf(tenant).reads;
  const setUp = setUpItems(tenant, { ...reads, org: org ?? reads.org, judgingOn: ai.judgingOn });
  // Add an account…, from Set up as from the list's top: a journey in this workspace, never asking which (N14).
  const [adding, setAdding] = useState(false);
  // On a Mac with a 0.37.0 core, Add an account offers a channel that is not here too, and installs it first.
  const installsChannels = useInstallsChannels();
  const canAdd = canAddAccount(present, true, 1) || installsChannels;
  const left = setUp.filter((item) => !item.done).length;
  const linearShown = !(eventsVersion.state === 'ready' && !linearOn);
  // Event subscribers are the event service's: a part where it is installed (they were Deliveries' Who gets events).
  const subscribersShown = present.includes('events-daemon');
  const needs = rows.filter(({ row }) => row.warning).length;

  const parts: ScreenPart[] = [
    ...(left > 0 ? [{ id: 'setup', name: WORKSPACE_COPY.setUp, count: left, countTone: 'warn' as const }] : []),
    { id: 'accounts', name: WORKSPACE_COPY.accounts, state: accountsState(unread.length, needs) },
    ...(linearShown
      ? [{ id: 'linear', name: LINEAR_COPY.title, count: linearHere.length === 0 ? undefined : linearHere.length }]
      : []),
    {
      id: 'ai',
      name: WORKSPACE_COPY.ai,
      state: ai.needsYou ? { tone: 'warn' as const, words: WORKSPACE_COPY.aiNeedsYou } : undefined,
    },
    { id: 'profile', name: WORKSPACE_COPY.profile, state: profileState(tenant, check) },
    ...(subscribersShown ? [{ id: SUBSCRIBERS_PART, name: WORKSPACE_COPY.subscribers }] : []),
  ];
  const groups: ScreenPartGroup[] = [{ parts }];
  const ids = parts.map((each) => each.id);
  // With nothing asked or kept, Accounts.
  const first = 'accounts';
  // Linear, or this workspace's profile, asked for from elsewhere through the section the switcher keeps.
  const askedPart =
    section.kind === 'linear'
      ? 'linear'
      : section.kind === 'profile' && section.word === tenant.word
        ? 'profile'
        : undefined;
  // A part a link asked for as the screen opened (AI, from the workflow editor): it is the part shown, and Set up never
  // takes its place.
  const [linked] = useState(() => takeDestination('workspace', (destination) => destination.part !== undefined)?.part);
  const { part, pick } = useScreenPart({
    key: 'workspace',
    parts: ids,
    fallback: first,
    screen: 'workspace',
    initial: askedPart ?? linked ?? (asked !== null && isHere(asked.account) ? 'accounts' : undefined),
  });
  useEffect(() => {
    if (askedPart === undefined) return;
    pick(askedPart);
    openSection({ kind: 'main' });
  }, [askedPart, pick, openSection]);
  // An account of this workspace asked for from elsewhere opens in Accounts, at the part of its page asked for.
  useEffect(() => {
    if (asked !== null && isHere(asked.account)) pick('accounts');
  }, [asked, isHere, pick]);
  const askedOpen = opener.opened;
  useEffect(() => {
    if (askedOpen !== null) pick('accounts');
  }, [askedOpen, pick]);
  // While something is left to set up, the page opens on Set up, as the board's Open does, unless a part other than the
  // first was chosen or asked for. It decides once, when it first knows something is left.
  const leftSeen = useRef(false);
  useEffect(() => {
    if (leftSeen.current || left === 0) return;
    leftSeen.current = true;
    if (part === first && askedOpen === null && asked === null && (linked === undefined || linked === 'accounts'))
      pick('setup');
  }, [left, part, pick, askedOpen, asked, linked]);
  // Beside the list, Accounts opens on its first account, as the rail that listed them did; one at a time, on the list.
  const sideBySide = useListSlot() !== undefined;
  const firstRow = rows[0];
  // Once for each workspace shown.
  const firstOpened = useRef<string | null>(null);
  const { open: openAccount } = opener;
  useEffect(() => {
    // Its first account once every list holding one has answered, so it is the first in the list's order.
    if (firstOpened.current === tenant.word || part !== 'accounts' || !sideBySide || accountsOut) return;
    if (askedOpen !== null || asked !== null) return;
    if (firstRow === undefined) return;
    firstOpened.current = tenant.word;
    openAccount(firstRow.channel, firstRow.row.account);
  }, [tenant.word, part, sideBySide, accountsOut, askedOpen, asked, firstRow, openAccount]);
  const { close } = opener;
  const choosePart = (id: string) => {
    // A part the person picks is theirs: what a link asked for is over.
    if (id !== 'accounts') close();
    pick(id);
  };
  return (
    <ScreenFrame
      title={tenant.label}
      mark={<TenantMark tenant={tenant} large />}
      help={{ ...WORKSPACE_HELP, title: WORKSPACE_COPY.title }}
    >
      <ScreenParts
        label={WORKSPACE_COPY.rail}
        groups={groups}
        current={part}
        onPick={choosePart}
        quietCounts
        titled
        subtitle={WORKSPACE_COPY.railSubtitle}
      >
        {left > 0 ? (
          <Shown when={part === 'setup'}>
            <SetUpPart
              tenant={tenant}
              items={setUp}
              ai={ai}
              onAddAccount={() => setAdding(true)}
              onConnectLinear={() => setLinearAdding(true)}
            />
          </Shown>
        ) : null}
        {part === 'accounts' ? (
          <AccountsPart
            groups={accountGroups(tenant, channels, lists, rows)}
            problems={[]}
            loading={accountsOut}
            lists={lists}
            opened={opener.opened}
            onOpen={opener.open}
            onClose={opener.close}
            opening={sideBySide && accountsOut && opener.opened === null && firstOpened.current !== tenant.word}
            flat
            title={WORKSPACE_COPY.accounts}
            titleAdd={
              // A + icon as Discover's, its name on hover (the owner, 2026-11-23: no filled button on a head).
              canAdd ? <ListIconButton label={ACCOUNTS_COPY.add} icon={Plus} onClick={() => setAdding(true)} /> : null
            }
            add={
              canAdd ? (
                <Button variant="primary" onClick={() => setAdding(true)}>
                  {ACCOUNTS_COPY.add}
                </Button>
              ) : null
            }
          />
        ) : null}
        {linearOn ? (
          <Shown when={part === 'linear'}>
            <LinearHere
              tenant={tenant}
              linear={linear}
              here={linearHere}
              suggestions={linearSuggestions}
              said={linearSaid}
              onConnect={() => setLinearAdding(true)}
            />
          </Shown>
        ) : null}
        <Shown when={part === 'ai'}>
          <AiPart tenant={tenant} ai={ai} />
        </Shown>
        {part === 'profile' ? (
          <ProfileHere tenant={tenant} checked={checked} shown={shown} onScreen={onScreen} />
        ) : null}
        {part === SUBSCRIBERS_PART ? <SubscribersHere /> : null}
      </ScreenParts>
      {adding ? (
        <AddAccountJourney
          into={tenant}
          present={present}
          taken={new Set(placedRows(ORDER, lists).map(({ row }) => row.account))}
          hasLinear={linearOn}
          onClose={() => setAdding(false)}
          onLinear={() => {
            setAdding(false);
            pick('linear');
            setLinearAdding(true);
          }}
          onOpen={(product, account, accountPart) => {
            setAdding(false);
            pick('accounts');
            opener.open(product, account, accountPart);
          }}
        />
      ) : null}
      {linearAdding ? (
        <ConnectLinearDialog
          tenants={tenants}
          into={tenant.word}
          fixed
          suggests={linearSuggestions.suggests}
          profiles={linearSuggestions}
          onClose={() => setLinearAdding(false)}
          onConnected={(_connection, where) => {
            setLinearAdding(false);
            setLinearSaid(LINEAR_COPY.saved(where));
            void linear.reload();
          }}
          onGoTo={(word) => {
            setLinearAdding(false);
            choose({ kind: 'one', word });
            openSection({ kind: 'linear' });
          }}
        />
      ) : null}
    </ScreenFrame>
  );
}

/**
 * This workspace's Linear (board `Workspace`): its connections, what its profile suggests and nothing connects, and a way
 * to connect one here, the Linear page's own dialog, in this workspace.
 */
function LinearHere({
  tenant,
  linear,
  here,
  suggestions,
  said,
  onConnect,
}: {
  tenant: TenantViewV1;
  linear: ReturnType<typeof useLinearConnections>;
  here: readonly LinearConnectionView[];
  suggestions: ReturnType<typeof useLinearSuggestions>;
  /** What connecting one came to. */
  said: string | null;
  onConnect: () => void;
}) {
  const [changed, say] = useState<string | null>(null);
  const { suggests, reading } = suggestions;
  const { result: read, reload, readAt } = linear;
  const connected = new Set(here.map((connection) => connection.organizationUrlKey));
  const suggested = (suggests.get(tenant.word) ?? []).filter((urlKey) => !connected.has(urlKey));
  const line = changed ?? said;
  const noLinear = useNoLinear().has(tenant.word);
  const known = read.state !== 'loading' && !reading;
  // Nothing connected, and nothing its profile suggests: one empty state with the way to start (L6; board
  // `workspace-settings.html` Linear · none), and Not using Linear, which Set up counts as done.
  if (known && here.length === 0 && suggested.length === 0)
    return (
      <section aria-label={LINEAR_COPY.title} className="flex flex-col gap-(--cue-space-3)">
        <PartHeading title={LINEAR_COPY.title} />
        <ServiceBanner consequence={BANNER_COPY.consequences.linear} />
        {line === null ? null : (
          <p role="status" className="m-0 text-fg-muted">
            <UntrustedText text={line} />
          </p>
        )}
        <PageEmpty
          icon={SquareKanban}
          title={noLinear ? LINEAR_COPY.notUsing : LINEAR_COPY.none}
          actions={
            <>
              <Button variant="primary" onClick={onConnect}>
                {WORKSPACE_COPY.connectLinear}
              </Button>
              {noLinear ? null : (
                <Button variant="ghost" onClick={() => setNoLinear(tenant.word, true)}>
                  {LINEAR_COPY.notUsing}
                </Button>
              )}
            </>
          }
        />
      </section>
    );
  return (
    <section aria-label={LINEAR_COPY.title} className="flex max-w-[48rem] flex-col gap-(--cue-space-3)">
      <PartHeading
        title={LINEAR_COPY.title}
        actions={
          // A row's Change teams… changes that connection; another one is connected from here (board `Workspace`).
          here.length === 0 ? undefined : (
            <Button size="sm" variant="secondary" onClick={onConnect}>
              {WORKSPACE_COPY.connectAnotherLinear}
            </Button>
          )
        }
      />
      <ServiceBanner consequence={BANNER_COPY.consequences.linear} />
      {line === null ? null : (
        <p role="status" className="m-0 text-fg-muted">
          <UntrustedText text={line} />
        </p>
      )}
      <Panel>
        {/* Until the connections, and what its profile suggests, are read, nothing says this workspace has none. */}
        {known ? null : <LoadingRows rows={1} />}
        {here.map((connection) => (
          <ConnectionRow key={connection.id} connection={connection} reload={reload} say={say} checkedAt={readAt} />
        ))}
        {suggested.map((urlKey) => (
          <SuggestionRow key={urlKey} urlKey={urlKey} onConnect={onConnect} />
        ))}
      </Panel>
    </section>
  );
}

/**
 * The workspace's Profile (board `Workspace`): how its file stands, what it set up, a newer file, and removing it; for a
 * workspace made by hand, that it has none, and a way to add one.
 */
function ProfileHere({
  tenant,
  checked,
  shown,
  onScreen,
}: {
  tenant: TenantViewV1;
  checked: { result: Loadable<unknown>; reload(): Promise<void> };
  shown: { result: Loadable<unknown>; reload(): Promise<void> };
  onScreen: (screen: Screen) => void;
}) {
  const { openSection } = useTenantView();
  if (tenant.hasProfile) return <ProfilePart word={tenant.word} onScreen={onScreen} checked={checked} shown={shown} />;
  // Its name says how it was made and its chip that it has no profile: each once (screen text design T4).
  return (
    <TenantGroup title={WORKSPACE_COPY.profile}>
      <Panel>
        <TenantRow
          rowKey="no-profile"
          name={WORKSPACE_COPY.madeByHand}
          chip={{ words: WORKSPACE_COPY.noProfile, tone: 'neutral' }}
          actions={
            <Button size="sm" variant="secondary" onClick={() => openSection({ kind: 'add', forWord: tenant.word })}>
              {WORKSPACE_COPY.addProfile}
            </Button>
          }
        />
      </Panel>
    </TenantGroup>
  );
}
