/**
 * A workspace's accounts (sub-navigation design N14, one home for each thing): mail, Slack, Resend and WhatsApp accounts
 * belong to a workspace, so they are Workspace's Accounts part, and have no screen of their own. The list sits beside the
 * account opened from it (`ListDetail`): a row is its name, who it is and how it is doing; its page, beside the list, is
 * everything else — who it is signed in as, its facts, what agents may do there, signing in again, renaming and
 * disconnecting it. In one workspace the list is grouped by channel; in All, by workspace, with any account in no
 * workspace last; an older core with no workspaces lists every account by channel.
 *
 * Add an account… knows the workspace it is pressed in, and asks only what kind; only All asks which workspace too, and an
 * older core asks for a name instead. Adding an account, and signing in again, happen only in Terminal: the app never
 * handles a password or a token.
 */
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  InfoTip,
  Input,
  SegmentedControl,
  Tooltip,
} from '@cueplusplus/ui';
import { PenLine } from 'lucide-react';
import { type ElementType, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import type {
  BehaviourReport,
  InboxView,
  LabelReport,
  ResendAccountView,
  WhatsappStatusResult,
  WorkspaceView,
} from '../cli-types.ts';
import { Fact as FactLine, Facts } from '../components/Facts.tsx';
import { JourneyTicked } from '../components/JourneyParts.tsx';
import { ListDetail } from '../components/ListDetail.tsx';
import { DetailLoading, ListItem, ListItems, NothingOpen, RowLines, StatusMark } from '../components/ListItems.tsx';
import { LoadingRows } from '../components/Loading.tsx';
import { NeedsNewerCli } from '../components/NeedsNewerCli.tsx';
import { type RowMenuItem, SEPARATOR } from '../components/RowMenu.tsx';
import { TerminalResult } from '../components/TerminalResult.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { COPY } from '../copy.ts';
import { type Loadable, useAppData, useEventsVersion } from '../data.tsx';
import { type Feature, GATES, supports } from '../gates.ts';
import { accountNameSchema, isAccountName } from '../grammar.ts';
import { useCall } from '../hooks/use-call.ts';
import { useReadAt } from '../hooks/use-read-at.ts';
import { useReloadOnReturn } from '../hooks/use-reload-on-return.ts';
import { type AccountsProduct, errorMessage, type Product, type TerminalOutcome } from '../ipc.ts';
import { guardLeave } from '../leave-guard.ts';
import { useShellNavigate } from '../navigation.tsx';
import type { TenantViewV1 } from '../tenants.ts';
import { DETAILS_COPY, useAccountDetails } from './accounts/AccountDetails.tsx';
import { AccountPage } from './accounts/AccountPage.tsx';
import { useAccountNames } from './accounts/account-names.tsx';
import { useDisconnect } from './accounts/disconnect.tsx';
import { keepAccountList, useMoveAccount } from './accounts/MoveAccountSheet.tsx';
import { EMAILS_COPY, EmailsFact } from './accounts/SlackEmailsSheet.tsx';
import { checkedWords, shownName, signedInLines, type AccountFacts as WhoItIs } from './accounts/shown-name.ts';
import { SignInHereView, signingIn, useSignInHere } from './accounts/sign-in-here.tsx';
import { SaidLine } from './agents-parts.tsx';
import { LINEAR_COPY } from './tenant/LinearPage.tsx';
import { TenantChoice } from './tenant/Switcher.tsx';
import { useTenantView } from './tenant/TenantProvider.tsx';
import { type RowTone, TenantTile } from './tenant/TenantRow.tsx';

/** Each channel with accounts to add: what it calls one, and what its tab says. */
const CHANNELS: Readonly<
  Record<AccountsProduct, { title: string; caption: string; add: string; whose: string; empty: string; again: boolean }>
> = {
  gmail: {
    title: 'Gmail',
    caption: 'Gmail mailboxes',
    add: 'Add a mailbox',
    whose: "A mailbox's",
    empty: 'No mailboxes yet.',
    again: true,
  },
  slack: {
    title: 'Slack',
    caption: 'Slack workspaces',
    add: 'Add a workspace',
    whose: "A workspace's",
    empty: 'No workspaces yet.',
    again: true,
  },
  // A Resend key is added again, not signed in again: Rust refuses `again` for it.
  resend: {
    title: 'Resend',
    caption: 'Resend accounts',
    add: 'Add a Resend account',
    whose: "A Resend account's",
    empty: 'No Resend accounts yet.',
    again: false,
  },
};

/** A channel the screen has a tab for: the three with accounts to add, and WhatsApp, read from its status. */
export type Channel = AccountsProduct | 'whatsapp';

/** The tabs, in the order the app lists its products (D7: one tab per channel). */
export const ORDER: readonly Channel[] = ['gmail', 'slack', 'resend', 'whatsapp'];

/** What each channel's tab and list are called, and what its list says when it is empty. */
export const TABS: Readonly<Record<Channel, { title: string; caption: string; empty: string }>> = {
  gmail: CHANNELS.gmail,
  slack: CHANNELS.slack,
  resend: CHANNELS.resend,
  whatsapp: { title: 'WhatsApp', caption: 'WhatsApp accounts', empty: 'No WhatsApp account is set up.' },
};

/**
 * A channel's mark, as a rail's item draws it before an account's name: its initial in a small outlined square, as wide
 * as the rail's icons' boxes, so every name in the rail starts at one edge.
 */
function markOf(letter: string): ElementType<{ className?: string }> {
  return function ChannelMark() {
    return (
      <span
        aria-hidden="true"
        className="flex size-[1.125rem] shrink-0 items-center justify-center rounded-[0.3125rem] border border-border-strong font-semibold text-[0.625rem] leading-none"
      >
        {letter}
      </span>
    );
  };
}

/** Each channel's mark, for a rail's account items. */
export const CHANNEL_MARKS: Readonly<Record<Channel, ElementType<{ className?: string }>>> = {
  gmail: markOf('G'),
  slack: markOf('S'),
  resend: markOf('R'),
  whatsapp: markOf('W'),
};

/** Whether a workspace's account names a channel the app lists accounts of (`TenantAccountV1.platform`). */
export function isChannel(platform: string): platform is Channel {
  return (ORDER as readonly string[]).includes(platform);
}

/** The features an account's page fills that a later CLI brings (DA12): both 0.22.0 today, so one line says so. */
const LATER: readonly Feature[] = ['behaviour', 'profiles'];

export const ACCOUNTS_COPY = {
  list: 'Accounts',
  choose: 'Choose an account',
  none: 'No accounts here yet.',
  inNoWorkspace: 'In no workspace',
  ownProfile: 'Open your own writing profile',
  ownProfileRow: 'Your writing profile',
  everyAccount: 'Every account',
  aboutProfiles: 'About writing profiles',
  add: 'Add an account…',
  addTitle: 'Add an account',
  addTo: (label: string) => `Add an account to ${label}`,
  which: 'Which workspace does it belong to?',
  what: 'What is it?',
  name: 'Name',
  nameHelp: (product: string) => `organisation/${product}, with -qualifier for a second one: example/${product}-work.`,
  connect: (what: string) => `Connect ${what}…`,
  aiAccount: 'Adding an AI account? ›',
  unsafeName: "This account's name cannot be passed on safely.",
  signInAgain: 'Sign in again',
  signedInAgain: 'Signed in again',
  signedIn: 'Signed in',
  openProfile: 'Open writing profile',
  copyName: 'Copy name for agents',
  checkedAt: (when: string) => `checked ${when.charAt(0).toLowerCase()}${when.slice(1)}`,
  labelUnread: (message: string) => `The label could not be read: ${message}`,
  behaviourUnread: (message: string) => `What agents may do could not be read: ${message}`,
  label: 'Label',
} as const;

/** What a writing profile is, said once beside it rather than as a line of its own (D3). */
export const PROFILE_HINT =
  "Your own profile applies to every message an agent writes for you; each account's adds to it.";

/** An account asked for from elsewhere, by its name, and the part of its page asked for. */
export interface AskedAccount {
  readonly account: string;
  readonly part: string | undefined;
  /** One line its page says as it opens: what a move did, once it has moved it here (screens rework §4a). */
  readonly said?: string | undefined;
}

/** The account whose page is open beside the list, at the part a link asked for: `seq` counts each asking. */
export interface OpenedAccount {
  readonly channel: Channel;
  readonly account: string;
  readonly part: string | undefined;
  readonly seq: number;
  /** What the link that opened it asked its page to say. */
  readonly said?: string | undefined;
}

/** A row under its heading: its channel with it, as its page needs. */
export interface PlacedRow {
  readonly channel: Channel;
  readonly row: AccountRow;
}

/** One heading of the list and its rows: a channel's, or a workspace's. */
export interface AccountGroup {
  readonly key: string;
  readonly title: ReactNode;
  /** Its name, for a screen reader. */
  readonly label: string;
  readonly mark?: ReactNode;
  /** A channel's group: its heading says what kind each row is, so a row doesn't say it again (T4). */
  readonly channel?: Channel | undefined;
  readonly rows: readonly PlacedRow[];
  /** What it says with no rows, once its list has answered; a group with none to say is left out while empty. */
  readonly empty?: string | undefined;
  /** Its list is still being read: placeholder rows stand where its rows will go. */
  readonly loading?: boolean | undefined;
  /** Its list could not be read. */
  readonly problem?: string | undefined;
}

/** Every channel whose launcher is here, in the app's order. */
export function channelsHere(present: readonly Product[]): Channel[] {
  return ORDER.filter((channel) => present.includes(channel));
}

/** Every account of `channels`' lists that `keep` keeps, in the channels' order. */
export function placedRows(
  channels: readonly Channel[],
  lists: Record<Channel, Loadable<AccountRow[]>>,
  keep: (account: string) => boolean = () => true,
): PlacedRow[] {
  return channels.flatMap((channel) => {
    const list = lists[channel];
    return list.state === 'ready' ? list.value.filter((row) => keep(row.account)).map((row) => ({ channel, row })) : [];
  });
}

/** Each channel's list that could not be read, in its own words. */
export function listProblems(channels: readonly Channel[], lists: Record<Channel, Loadable<AccountRow[]>>): string[] {
  return channels.flatMap((channel) => {
    const list = lists[channel];
    return list.state === 'error' ? [`${TABS[channel].title}: ${list.message}`] : [];
  });
}

/** Rows grouped by their channel, each channel with rows here a heading. */
export function byChannel(rows: readonly PlacedRow[]): AccountGroup[] {
  return ORDER.flatMap((channel) => {
    const here = rows.filter((placed) => placed.channel === channel);
    return here.length === 0
      ? []
      : [{ key: channel, title: TABS[channel].title, label: TABS[channel].caption, channel, rows: here }];
  });
}

/**
 * The account open beside the list, and the one a link asked for (`asked`, from `navigation.tsx`), which opens once a
 * list has it and `here` says it is this list's. One another workspace holds is handed to `elsewhere`, once, which moves
 * the switcher there, and waits; one no list has is let go once every list has answered. `done` says the asking is over.
 */
export function useOpenedAccount({
  channels,
  lists,
  here,
  asked,
  done,
  elsewhere,
}: {
  channels: readonly Channel[];
  lists: Record<Channel, Loadable<AccountRow[]>>;
  here: (account: string) => boolean;
  asked: AskedAccount | null;
  done: () => void;
  elsewhere?: ((account: string) => void) | undefined;
}): {
  opened: OpenedAccount | null;
  open: (channel: Channel, account: string, part?: string) => void;
  close: () => void;
} {
  const [opened, setOpened] = useState<OpenedAccount | null>(null);
  const moved = useRef<AskedAccount | null>(null);
  useEffect(() => {
    if (asked === null) return;
    const found = channels.find((channel) => {
      const list = lists[channel];
      return list.state === 'ready' && list.value.some((row) => row.account === asked.account);
    });
    if (found !== undefined) {
      if (!here(asked.account)) {
        if (moved.current !== asked) {
          moved.current = asked;
          elsewhere?.(asked.account);
        }
        return;
      }
      setOpened((before) => ({
        channel: found,
        account: asked.account,
        part: asked.part,
        seq: (before?.seq ?? 0) + 1,
        ...(asked.said === undefined ? {} : { said: asked.said }),
      }));
      done();
    } else if (channels.every((channel) => lists[channel].state !== 'loading')) {
      done();
    }
  }, [asked, channels, lists, here, done, elsewhere]);
  // Another account, or none, is a way out of the one open: a part of it holding changes not applied asks first.
  const open = useCallback(
    (channel: Channel, account: string, part?: string) =>
      guardLeave(() => setOpened((before) => ({ channel, account, part, seq: (before?.seq ?? 0) + 1 }))),
    [],
  );
  const close = useCallback(() => guardLeave(() => setOpened(null)), []);
  // An account this list no longer shows (another workspace chosen, or one disconnected) is no longer open.
  return { opened: opened !== null && here(opened.account) ? opened : null, open, close };
}

/**
 * The Accounts part: the list in its own column, and the account opened from it beside it (`ListDetail`). While its row is
 * read again, or could not be, the account's page stays as it was, so a preview waiting on it is never revoked by a read.
 */
export function AccountsPart({
  groups,
  problems,
  loading,
  lists,
  opened,
  onOpen,
  onClose,
  add,
  opening = false,
  flat = false,
  profileRow = true,
  title,
  titleAdd,
  rowAside,
  detailInstead,
}: {
  groups: readonly AccountGroup[];
  problems: readonly string[];
  /** A list is still out: more rows may come. */
  loading: boolean;
  lists: Record<Channel, Loadable<AccountRow[]>>;
  opened: OpenedAccount | null;
  onOpen: (channel: Channel, account: string) => void;
  onClose: () => void;
  /** Add an account…, at the list's top beside the writing profile, so the screen's title row has room for its name. */
  add?: ReactNode;
  /** An account will open by itself once its list answers: the page beside the list says it is loading till then. */
  opening?: boolean;
  /**
   * One workspace's list, as the board draws it (screens rework design §6): no headings, each row a tile and what kind
   * it is under its name; the person's writing profile the list's first row.
   */
  flat?: boolean;
  /** A flat list's first row, the person's writing profile: not where the accounts are no workspace's. */
  profileRow?: boolean;
  /** The list's own title at its top: Accounts. */
  title?: ReactNode;
  /** + Add, on the title's row. */
  titleAdd?: ReactNode;
  /** Beside a row, outside its button: what acts on that account from the list (Not in a workspace's Move to…). */
  rowAside?: ((placed: PlacedRow) => ReactNode) | undefined;
  /** Beside the list in the account's place, while it is there: a question that waits on the person (J2's card). */
  detailInstead?: ReactNode;
}) {
  const last = useRef<AccountRow | null>(null);
  const openedList = opened === null ? null : lists[opened.channel];
  const row =
    opened === null || openedList === null
      ? undefined
      : openedList.state === 'ready'
        ? openedList.value.find((each) => each.account === opened.account)
        : last.current?.account === opened.account
          ? last.current
          : undefined;
  last.current = row ?? null;
  const shown = groups.filter(
    (group) => group.rows.length > 0 || group.empty !== undefined || group.loading || group.problem !== undefined,
  );
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0);
  // A list still out may add rows to any group that isn't a channel's own: each such group says so, and says it has none
  // only once every list has answered. A channel's group knows its own list; with only those, more show at the end.
  const stillOut = (group: AccountGroup) => group.loading === true || (loading && group.channel === undefined);
  const outAtEnd = loading && shown.every((group) => group.channel !== undefined);
  return (
    <ListDetail
      label={ACCOUNTS_COPY.list}
      header={flat ? <ListNotices /> : <ListHeader add={add} />}
      title={title}
      titleActions={titleAdd}
      busy={loading}
      onBack={onClose}
      placeholder={opening ? <DetailLoading /> : count === 0 ? undefined : <NothingOpen title={ACCOUNTS_COPY.choose} />}
      // No account to list: one empty state in the page, no list column beside nothing (the owner, 2026-11-14).
      empty={
        count === 0 && !loading && problems.length === 0 && shown.length === 0 ? (
          // The one way to start, with it (screens rework design L6).
          <EmptyState title={ACCOUNTS_COPY.none} action={add} />
        ) : undefined
      }
      detail={
        detailInstead != null ? (
          detailInstead
        ) : opened === null || row === undefined ? null : (
          <OpenedAccountPage key={row.account} channel={opened.channel} row={row} asked={opened} />
        )
      }
    >
      {problems.map((message) => (
        <Problem key={message} message={message} />
      ))}
      <div className="flex flex-col gap-(--cue-space-4)">
        {flat && profileRow ? <WritingProfileRow /> : null}
        {shown.map((group) => (
          <section key={group.key} aria-label={group.label} className="flex flex-col gap-(--cue-space-1)">
            {flat ? null : (
              <h3 className="flex min-w-0 items-center gap-(--cue-space-2) px-(--cue-space-2) font-semibold text-(length:--cue-text-label) text-fg-muted">
                {group.mark}
                <span className="min-w-0 truncate">{group.title}</span>
              </h3>
            )}
            {group.problem === undefined ? null : <Problem message={group.problem} />}
            {group.rows.length > 0 ? (
              <ListItems label={group.label}>
                {group.rows.map((placed) => (
                  <AccountListRow
                    key={placed.row.account}
                    channel={placed.channel}
                    row={placed.row}
                    tiled={flat}
                    kindShown={flat || group.channel === undefined}
                    open={opened?.account === placed.row.account}
                    onOpen={() => onOpen(placed.channel, placed.row.account)}
                    aside={rowAside?.(placed)}
                  />
                ))}
              </ListItems>
            ) : null}
            {stillOut(group) ? (
              <LoadingRows rows={1} />
            ) : group.rows.length > 0 || group.empty === undefined || group.problem !== undefined ? null : (
              <p className="px-(--cue-space-2) text-(length:--cue-text-label) text-fg-subtle">{group.empty}</p>
            )}
          </section>
        ))}
        {outAtEnd ? <LoadingRows rows={count === 0 ? 2 : 1} /> : null}
        {count === 0 && !loading && shown.length === 0 ? <EmptyState title={ACCOUNTS_COPY.none} /> : null}
      </div>
    </ListDetail>
  );
}

/**
 * At the list's top: Add an account…, where the screen puts it here, and the person's own writing profile, which every
 * message an agent writes starts from.
 */
function ListHeader({ add }: { add?: ReactNode }) {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const opening = useProfile();
  // One update line for each later version an account's page waits for, not one per row.
  const waiting = [...new Map(LATER.filter((f) => !supports(version, f)).map((f) => [GATES[f], f])).values()];
  if (waiting.length > 0)
    return (
      <>
        {add}
        {waiting.map((feature) => (
          <NeedsNewerCli key={feature} feature={feature} installed={version} />
        ))}
      </>
    );
  return (
    <div className="flex flex-col gap-(--cue-space-1)">
      <div className="flex flex-wrap items-center gap-x-(--cue-space-2) gap-y-(--cue-space-1)">
        {add}
        <span className="flex items-center gap-(--cue-space-1)">
          <Button size="sm" variant="ghost" loading={opening.busy} onClick={() => void opening.open(undefined)}>
            {ACCOUNTS_COPY.ownProfile}
          </Button>
          <InfoTip label={ACCOUNTS_COPY.aboutProfiles} text={PROFILE_HINT} />
        </span>
      </div>
      {opening.said}
    </div>
  );
}

/** At a flat list's top: one update line for each later version an account's page waits for, and nothing else. */
function ListNotices() {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const waiting = [...new Map(LATER.filter((f) => !supports(version, f)).map((f) => [GATES[f], f])).values()];
  if (waiting.length === 0) return null;
  return (
    <>
      {waiting.map((feature) => (
        <NeedsNewerCli key={feature} feature={feature} installed={version} />
      ))}
    </>
  );
}

/**
 * The person's own writing profile, the list's first row (board `workspace-settings.html`): every message an agent
 * writes for them starts from it, in every account. It opens in the person's editor, as it always has.
 */
function WritingProfileRow() {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const opening = useProfile();
  if (!supports(version, 'profiles')) return null;
  return (
    <div className="flex flex-col gap-(--cue-space-1) border-border border-b pb-(--cue-space-2)">
      <ListItems label={ACCOUNTS_COPY.ownProfileRow}>
        <ListItem current={false} onOpen={() => void opening.open(undefined)} data-profile-row="">
          <span className="flex min-w-0 items-center gap-(--cue-space-3)">
            <TenantTile>
              <PenLine aria-hidden="true" className="size-icon-sm" />
            </TenantTile>
            <span className="min-w-0 flex-1">
              <RowLines title={ACCOUNTS_COPY.ownProfileRow} meta={ACCOUNTS_COPY.everyAccount} />
            </span>
          </span>
        </ListItem>
      </ListItems>
      {opening.said}
    </div>
  );
}

/**
 * One account in the list (`RowLines`): its name, and under it, quieter, what kind it is — unless its group is its
 * channel's — or, once renamed, who it is; and how it is doing, as a dot and a word. Pressing it opens its page beside
 * the list.
 */
function AccountListRow({
  channel,
  row,
  kindShown,
  tiled = false,
  open,
  onOpen,
  aside,
}: {
  channel: Channel;
  row: AccountRow;
  kindShown: boolean;
  /** A tile with its kind's initial before its name. */
  tiled?: boolean;
  open: boolean;
  onOpen: () => void;
  aside?: ReactNode;
}) {
  const names = useAccountNames();
  const shown = shownName(row.who, names.entries);
  const sub = shown.renamed || kindShown ? shown.sub : null;
  const chip = statusOfRow(channel, row);
  return (
    <ListItem
      current={open}
      onOpen={onOpen}
      item={{ 'data-account': row.account }}
      {...(aside == null ? {} : { aside })}
    >
      {tiled ? (
        <span className="flex min-w-0 items-center gap-(--cue-space-3)">
          <TenantTile>{TABS[channel].title.charAt(0)}</TenantTile>
          <span className="min-w-0 flex-1">
            <AccountLines channel={channel} row={row} sub={sub ?? TABS[channel].title} chip={chip} name={shown.name} />
          </span>
        </span>
      ) : (
        <AccountLines channel={channel} row={row} sub={sub} chip={chip} name={shown.name} />
      )}
    </ListItem>
  );
}

/** An account row's two lines: its name; what it is or who, and how it stands. */
function AccountLines({
  sub,
  chip,
  name,
}: {
  channel: Channel;
  row: AccountRow;
  sub: string | null;
  chip: { words: string; tone: RowTone };
  name: string;
}) {
  return (
    <RowLines
      title={
        <span data-slot="account-name">
          <UntrustedText text={name} />
        </span>
      }
      meta={
        sub === null ? undefined : (
          <span data-slot="account-sub">
            <UntrustedText text={sub} />
          </span>
        )
      }
      status={<StatusMark tone={chip.tone}>{chip.words}</StatusMark>}
    />
  );
}

/**
 * One account's page (0.34.0; board `Account`), beside the list or opened from a workspace's rail: who it is at its head,
 * with Sign in again; About, its facts and its own buttons — Rename… where names can be given, its writing profile, and
 * Disconnect… last, where the workspaces have it — then the parts agents act by. The label and what agents may do are
 * read for it as it opens. `asked` is a link's, which opens it at the part it names, each time its `seq` changes.
 */
export function OpenedAccountPage({
  channel,
  row,
  asked,
}: {
  channel: Channel;
  row: AccountRow;
  asked: { readonly part: string | undefined; readonly seq: number; readonly said?: string | undefined } | null;
}) {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const inWorkspaces = supports(version, 'tenants');
  const profiles = supports(version, 'profiles');
  const behaviourOn = supports(version, 'behaviour');
  const label = useCall<LabelReport>({ kind: 'label' });
  const behaviour = useCall<BehaviourReport>(behaviourOn ? { kind: 'behaviour' } : null);
  useReloadOnReturn(async () => {
    await Promise.all([label.reload(), behaviour.reload()]);
  });
  const again = signsInAgain(channel);
  const actions = useAccountActions(channel, row.account);
  const names = useAccountNames();
  const details = useAccountDetails({
    facts: row.who,
    tile: TABS[channel].title.charAt(0),
    agentName: row.account,
    checkedAt: row.checkedAt ?? null,
  });
  const disconnect = useDisconnect(channel, row.account);
  const moving = useMoveAccount({
    channel,
    account: row.account,
    who: details.shown.name,
    organisation: row.organisation,
  });
  const checkedAt = row.checkedAt ?? null;
  const unread = [
    ...(label.result.state === 'error' ? [ACCOUNTS_COPY.labelUnread(label.result.message)] : []),
    ...(behaviourOn && behaviour.result.state === 'error'
      ? [ACCOUNTS_COPY.behaviourUnread(behaviour.result.message)]
      : []),
  ];
  const bridge = useBridge();
  const [copied, setCopied] = useState(false);
  const signsInNow = again && row.warning;
  // The primary first (L3): Sign in again where it needs it, else Rename where names can be given; the rest in ⋯.
  const primary = signsInNow ? (
    <Button size="sm" variant="primary" loading={actions.signing} onClick={() => void actions.signInAgain()}>
      {ACCOUNTS_COPY.signInAgain}
    </Button>
  ) : names.canRename ? (
    <Button size="sm" variant="secondary" onClick={() => details.open(true)}>
      {DETAILS_COPY.rename}
    </Button>
  ) : null;
  const menu: (RowMenuItem | typeof SEPARATOR)[] = [];
  if (again && !signsInNow)
    menu.push({
      label: ACCOUNTS_COPY.signInAgain,
      disabled: actions.signing,
      onSelect: () => void actions.signInAgain(),
    });
  if (profiles)
    menu.push({
      label: ACCOUNTS_COPY.openProfile,
      disabled: actions.opening,
      onSelect: () => void actions.openProfile(),
    });
  menu.push({
    label: copied ? COPY.copied : ACCOUNTS_COPY.copyName,
    onSelect: () => {
      void bridge
        .copyText(row.account)
        .then(() => setCopied(true))
        .catch(() => undefined);
    },
  });
  // Move to… above Disconnect…, as Projects has Move to another workspace… (board `move-account.html`).
  if (inWorkspaces && moving.item !== null) menu.push(moving.item);
  if (inWorkspaces && disconnect.item !== null) menu.push(SEPARATOR, { ...disconnect.item, danger: true });
  return (
    <AccountPage
      channel={channel}
      head={{
        account: row.account,
        name: details.shown.name,
        meta: details.shown.sub ?? TABS[channel].title,
        channelTitle: TABS[channel].title,
        chip: statusOfRow(channel, row),
        checked: checkedAt === null ? undefined : ACCOUNTS_COPY.checkedAt(checkedWords(checkedAt)),
      }}
      initial={asked?.part}
      asked={asked === null ? undefined : { part: asked.part, seq: asked.seq }}
      headActions={primary}
      menu={menu}
      about={
        <div className="flex flex-col gap-(--cue-space-4)">
          <Facts>
            {signedInLines(row.who).map((line) => (
              <FactLine key={line.term} name={line.term}>
                <UntrustedText text={line.value} />
              </FactLine>
            ))}
            <FactLine name={DETAILS_COPY.nameForAgents}>
              <span className="font-mono">
                <UntrustedText text={row.account} />
              </span>
            </FactLine>
            {row.facts.map((fact) => (
              <FactLine key={fact.term} name={fact.term}>
                {fact.value}
              </FactLine>
            ))}
            <FactLine name={ACCOUNTS_COPY.label}>
              <LabelStyle label={label.result} account={row.account} />
            </FactLine>
          </Facts>
          {details.sheet}
          {moving.sheet}
        </div>
      }
      said={
        unread.length === 0 && actions.said === null && asked?.said === undefined ? null : (
          <div className="flex flex-col gap-(--cue-space-1)">
            {asked?.said === undefined ? null : (
              <SaidLine said={{ ok: true, text: <UntrustedText text={asked.said} /> }} />
            )}
            {unread.map((message) => (
              <Problem key={message} message={message} />
            ))}
            {actions.said}
          </div>
        )
      }
      disconnect={
        inWorkspaces && disconnect.item !== null ? { open: disconnect.item.onSelect, dialog: disconnect.dialog } : null
      }
      behaviour={{ result: behaviourOn ? behaviour.result : { state: 'loading' }, reload: behaviour.reload }}
      label={{ result: label.result, reload: label.reload }}
    />
  );
}

/** What can be added from here, in the board's order: Linear follows, on its own part, and WhatsApp only reads. */
const ADDABLE: readonly AccountsProduct[] = ['gmail', 'slack', 'resend'];

/**
 * Add an account… (boards `Accounts`, `WorkspaceAddAccount`): in a workspace (`into`), only what it is, and its name follows
 * the workspace; in All, which workspace too, unless there is only one; with an older core and no workspaces, what it is
 * and a name. A question with one answer is not asked. The sign-in opens in Terminal, as every sign-in does. Linear opens
 * the workspace's own Linear part (`onLinear`); from All, the Linear page of every workspace, where each says what it
 * has and connects one there, so the workspace isn't asked here first.
 */
export function AddAccount({
  present,
  lists,
  into,
  onLinear,
  open: shown,
  onOpenChange,
  compact = false,
}: {
  present: readonly Product[];
  lists: Record<Channel, Loadable<AccountRow[]>>;
  /** The workspace it is pressed in; null in All, or with no workspaces. */
  into: TenantViewV1 | null;
  /** Connecting Linear in `into`: its own part's dialog. */
  onLinear?: (() => void) | undefined;
  /**
   * Opened from elsewhere (a workspace's rail item): the dialog alone, with no button of its own, open while this is
   * true and closing through `onOpenChange`.
   */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Its button at a list's top, beside the screen's title: the small size. */
  compact?: boolean;
}) {
  const bridge = useBridge();
  const { tenants, supported, choose, openSection } = useTenantView();
  const navigate = useShellNavigate();
  const { result: eventsVersion } = useEventsVersion(supported && present.includes('events-daemon'));
  const hasLinear =
    supported &&
    eventsVersion.state === 'ready' &&
    supports(eventsVersion.value, 'tenants') &&
    (onLinear !== undefined || navigate !== null);
  const kinds = ADDABLE.filter((product) => present.includes(product));
  const [opened, setOpened] = useState(false);
  const open = shown ?? opened;
  const setOpen = (next: boolean) => {
    setOpened(next);
    onOpenChange?.(next);
  };
  const [word, setWord] = useState<string | null>(null);
  const [product, setProduct] = useState<AccountsProduct | 'linear' | null>(null);
  const [typed, setTyped] = useState('');
  const [issues, setIssues] = useState<{ message: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<TerminalOutcome | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Gmail and Slack sign in from the app on a Mac (DA17); the lists read it again as the window has the focus back.
  const sign = useSignInHere();
  const [signingAs, setSigningAs] = useState<{ account: string; channel: 'gmail' | 'slack' } | null>(null);
  // With no workspaces (an older core), the person names it; with workspaces, it is named after the one it goes in.
  const named = !supported;
  if (!canAddAccount(present, supported, tenants.length)) return null;
  const only = tenants.length === 1 ? (tenants[0]?.word ?? null) : null;
  const intoWord = into?.word ?? word ?? only;
  const intoLabel = into?.label ?? tenants.find((tenant) => tenant.word === intoWord)?.label ?? null;
  const what = product ?? (kinds[0] as AccountsProduct);
  const choices = [
    ...kinds.map((kind) => ({ value: kind, label: TABS[kind].title as string })),
    ...(hasLinear ? [{ value: 'linear', label: LINEAR_COPY.title as string }] : []),
  ];
  const taken = new Set(placedRows(ORDER, lists).map(({ row }) => row.account));
  const name = named ? null : intoWord === null || what === 'linear' ? null : nameInWorkspace(intoWord, what, taken);
  const reset = () => {
    sign.stop();
    setSigningAs(null);
    setWord(null);
    setProduct(null);
    setTyped('');
    setIssues([]);
    setOutcome(null);
    setProblem(null);
  };
  const close = () => {
    setOpen(false);
    reset();
  };
  const connect = async () => {
    if (what === 'linear') {
      // Linear's key and teams are its own part's: it opens there, in the workspace chosen.
      close();
      if (into !== null && onLinear !== undefined) {
        onLinear();
        return;
      }
      if (only !== null) choose({ kind: 'one', word: only });
      openSection({ kind: 'linear' });
      navigate?.({ screen: 'workspace' });
      return;
    }
    setProblem(null);
    const account = named ? typed : name;
    if (account === null) return;
    if (named) {
      const found = nameIssues(what, account);
      setIssues(found);
      if (found.length > 0) return;
    } else if (!isAccountName(account)) {
      setProblem(ACCOUNTS_COPY.unsafeName);
      return;
    }
    if (what === 'gmail' || what === 'slack') {
      setSigningAs({ account, channel: what });
      await sign.start({ channel: what, account, again: false });
      return;
    }
    setBusy(true);
    try {
      setOutcome(await bridge.openInTerminal({ kind: 'signIn', product: what, account, again: false }));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      {shown === undefined ? (
        <Dialog.Trigger
          render={
            <Button variant="primary" {...(compact ? { size: 'sm' as const } : {})}>
              {ACCOUNTS_COPY.add}
            </Button>
          }
        />
      ) : null}
      <Dialog.Content width="md" showCloseButton={false}>
        <Dialog.Title>
          {intoLabel === null ? ACCOUNTS_COPY.addTitle : <UntrustedText text={ACCOUNTS_COPY.addTo(intoLabel)} />}
        </Dialog.Title>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
          className="flex flex-col gap-(--cue-space-4)"
        >
          {into !== null || named || only !== null || what === 'linear' ? null : (
            <div className="flex flex-col gap-(--cue-space-2)">
              <span id="add-into" className="font-medium text-fg">
                {ACCOUNTS_COPY.which}
              </span>
              <SegmentedControl
                indicator
                aria-labelledby="add-into"
                size="sm"
                items={tenants.map((tenant) => ({ value: tenant.word, label: <TenantChoice tenant={tenant} /> }))}
                value={intoWord ?? ''}
                onValueChange={setWord}
              />
            </div>
          )}
          {choices.length < 2 ? null : (
            <div className="flex flex-col gap-(--cue-space-2)">
              <span id="add-what" className="font-medium text-fg">
                {ACCOUNTS_COPY.what}
              </span>
              <SegmentedControl
                indicator
                aria-labelledby="add-what"
                size="sm"
                items={choices}
                value={what}
                onValueChange={(value) => {
                  setProduct(value as AccountsProduct | 'linear');
                  setIssues([]);
                }}
              />
            </div>
          )}
          {named && what !== 'linear' ? (
            <Field name="account" invalid={issues.length > 0}>
              <FieldLabel>{ACCOUNTS_COPY.name}</FieldLabel>
              <Input
                value={typed}
                placeholder={`example/${what}`}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setIssues([]);
                }}
              />
              <FieldDescription>{ACCOUNTS_COPY.nameHelp(what)}</FieldDescription>
              <FieldError issues={issues} />
            </Field>
          ) : null}
          {name === null ? null : (
            <p className="text-fg-muted">
              It will be called <span className="font-mono">{name}</span>.
            </p>
          )}
          {signingAs === null || sign.here.at === 'idle' ? null : sign.here.at === 'signed-in' ? (
            <JourneyTicked>{ACCOUNTS_COPY.signedIn}</JourneyTicked>
          ) : (
            <SignInHereView sign={sign} account={signingAs.account} channel={signingAs.channel} />
          )}
          {outcome === null ? null : <TerminalResult outcome={outcome} />}
          {problem === null ? null : <Problem message={problem} />}
          <Dialog.Footer>
            {navigate === null ? null : (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto"
                onClick={() => {
                  close();
                  navigate({ screen: 'ai-accounts' });
                }}
              >
                {ACCOUNTS_COPY.aiAccount}
              </Button>
            )}
            <Dialog.Close render={<Button variant="ghost">{COPY.cancel}</Button>} />
            <Button
              type="submit"
              variant="primary"
              loading={busy || signingIn(sign.here)}
              disabled={(what !== 'linear' && !named && name === null) || sign.here.at === 'signed-in'}
            >
              {ACCOUNTS_COPY.connect(what === 'linear' ? LINEAR_COPY.title : TABS[what].title)}
            </Button>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/**
 * Whether Add an account… has anything to offer: a channel whose launcher is here, and — where there are workspaces — a
 * workspace to add it to.
 */
export function canAddAccount(present: readonly Product[], supported: boolean, workspaces: number): boolean {
  return ADDABLE.some((product) => present.includes(product)) && (!supported || workspaces > 0);
}

/** Every channel's accounts, read from each launcher that is here: only a channel whose launcher is here is asked. */
export function useChannelLists(present: readonly Product[]): Record<Channel, Loadable<AccountRow[]>> {
  return {
    gmail: useGmail(present.includes('gmail')),
    slack: useSlack(present.includes('slack')),
    resend: useResend(present.includes('resend')),
    whatsapp: useWhatsapp(present.includes('whatsapp')),
  };
}

/** How an account is doing, in a chip's words, as the board draws it. */
export function statusOfRow(channel: Channel, row: AccountRow): { words: string; tone: RowTone } {
  if (row.warning) return { words: signsInAgain(channel) ? 'Sign in again' : 'Needs a look', tone: 'warn' };
  if (row.readOnly === true) return { words: 'Reading only', tone: 'neutral' };
  return { words: 'Working', tone: 'ok' };
}

/** The name a new account of `product` takes in a workspace: its plain name, or the next number when that is taken. */
export function nameInWorkspace(word: string, product: AccountsProduct, taken: ReadonlySet<string>): string {
  const plain = `${word}/${product}`;
  if (!taken.has(plain)) return plain;
  let count = 2;
  while (taken.has(`${plain}-${count}`)) count += 1;
  return `${plain}-${count}`;
}

/** Opens a writing profile, and says which file: `Created <path>` when `profile init` made it. */
function useProfile(): { busy: boolean; said: ReactNode; open(account: string | undefined): Promise<void> } {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<ReactNode>(null);
  return {
    busy,
    said,
    async open(account) {
      if (account !== undefined && !isAccountName(account)) {
        setSaid(<Problem message={ACCOUNTS_COPY.unsafeName} />);
        return;
      }
      setBusy(true);
      try {
        const opened = await bridge.openProfile(account === undefined ? {} : { account });
        setSaid(
          <p role="status" className="text-fg-muted">
            {opened.created ? 'Created ' : 'Opened '}
            <span className="font-mono">
              <UntrustedText text={opened.path} />
            </span>
          </p>,
        );
      } catch (error) {
        setSaid(<Problem message={errorMessage(error)} />);
      } finally {
        setBusy(false);
      }
    },
  };
}

function Problem({ message }: { message: string }) {
  return (
    <p role="alert" className="text-danger">
      <UntrustedText text={message} />
    </p>
  );
}

/** One fact about an account, under the name its channel gives it. */
interface Fact {
  term: string;
  value: ReactNode;
}

/** One account's row: its name and what its channel says of it, then the facts every channel has. */
export interface AccountRow {
  account: string;
  /** Its address, or its workspace's name, which the workspace wrote. */
  detail?: string | undefined;
  /** Something to know at once, such as a mailbox that needs attention. */
  flag?: string | undefined;
  /** Whether it needs a look: its tab counts it. */
  warning: boolean;
  /** This channel's own facts, in its order. */
  facts: Fact[];
  /** What it is connected to do, in a sentence: its page says it under its name (0.34.0). */
  summary?: string | undefined;
  /** Agents can read here, and can't post or send. */
  readOnly?: boolean | undefined;
  /** Who it is, as its channel said (design 2026-11-10-account-names §3): what its shown name is made from. */
  who: WhoItIs;
  /** When its channel's list was last read: its details say when it was checked. */
  checkedAt?: Date | null | undefined;
  /** The organisation whose app it signs in through, where it does: such an account stays in its workspace. */
  organisation?: string | undefined;
}

/** Whether a channel's accounts sign in again in Terminal: Gmail's and Slack's. */
function signsInAgain(channel: Channel): boolean {
  return channel === 'whatsapp' ? false : CHANNELS[channel].again;
}

/**
 * A fact whose explanation is its hover, reachable by keyboard, and heard with it by a screen reader (screen text design
 * T1 and T2), as `TenantRow`'s chip has its own.
 */
function WithHover({ say, slot, children }: { say: string; slot: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={<span />}
        tabIndex={0}
        data-slot={slot}
        className="inline-flex rounded-control focus-visible:outline-solid focus-visible:outline-[length:var(--cue-style-focus-width,var(--cue-focus-ring))] focus-visible:outline-(--cue-focus) focus-visible:outline-offset-1"
      >
        {children}
        <span className="sr-only">
          {'. '}
          <UntrustedText text={say} />
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content className="max-w-(--cue-measure-narrow)">
        <UntrustedText text={say} />
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

/** A channel's accounts, read from its own launcher when it is here, and read again when the person comes back. */
function useAccounts<T>(
  product: AccountsProduct,
  here: boolean,
  rowsOf: (data: T) => AccountRow[],
): Loadable<AccountRow[]> {
  const { result, reload } = useCall<T>(here ? { kind: 'accounts', product } : null);
  useReloadOnReturn(reload);
  // Read again on a move, which renames an account (`readAccountsAgain`).
  useEffect(() => keepAccountList(reload), [reload]);
  const at = useReadAt(result);
  return rowsOrError(CHANNELS[product].title, result, rowsOf, at);
}

/** A read's rows, or — for an answer in a shape this app cannot read — an error saying so, rather than a broken screen. */
function rowsOrError<T>(
  title: string,
  result: Loadable<T>,
  rowsOf: (data: T) => AccountRow[],
  checkedAt: Date | null,
): Loadable<AccountRow[]> {
  if (result.state !== 'ready') return result;
  try {
    return { state: 'ready', value: rowsOf(result.value).map((row) => ({ ...row, checkedAt })) };
  } catch {
    return { state: 'error', message: `${title} answered in a shape this app cannot read.` };
  }
}

/** A policy, and whether it is the account's own or the default. */
function policy(value: string, inherited: boolean): string {
  return inherited ? `${value} (default)` : value;
}

/** What a send policy means for each email, as an account page says it under its name. */
const SENDING: Readonly<Record<InboxView['sendPolicy'], string>> = {
  chat: 'Every send waits for your yes in the chat.',
  confirm: 'Every send waits for your yes at your terminal.',
  never: 'Nothing is sent from it.',
};

function useGmail(here: boolean): Loadable<AccountRow[]> {
  return useAccounts<InboxView[]>('gmail', here, (inboxes) =>
    inboxes.map((inbox) => ({
      account: inbox.alias,
      detail: inbox.email,
      who: { kind: 'gmail', id: inbox.alias, email: inbox.email },
      flag: inbox.health === 'needs-attention' ? 'needs attention' : undefined,
      warning: inbox.health === 'needs-attention',
      summary: SENDING[inbox.sendPolicy],
      ...(typeof inbox.organisation === 'string' ? { organisation: inbox.organisation } : {}),
      facts: [
        { term: 'Send policy', value: policy(inbox.sendPolicy, inbox.sendPolicyInherited) },
        { term: 'Change policy', value: policy(inbox.changePolicy, inbox.changePolicyInherited) },
      ],
    })),
  );
}

function useSlack(here: boolean): Loadable<AccountRow[]> {
  return useAccounts<WorkspaceView[]>('slack', here, (workspaces) =>
    workspaces.map((workspace) => ({
      account: workspace.alias,
      detail: workspace.workspaceName,
      who: {
        kind: 'slack',
        id: workspace.alias,
        workspace: workspace.workspaceName ?? null,
        you: typeof workspace.you === 'string' ? workspace.you : null,
      },
      warning: false,
      summary: workspace.mode === 'send' ? 'Connected to read and post.' : 'Connected to read only.',
      readOnly: workspace.mode !== 'send',
      ...(typeof workspace.organisation === 'string' ? { organisation: workspace.organisation } : {}),
      // Emails (discover people design §4, board `#slack-account`): On, or Off with Sign in again…, from a Slack that says.
      facts: [
        { term: 'Mode', value: workspace.mode },
        ...(typeof workspace.emails === 'boolean'
          ? [{ term: EMAILS_COPY.emails, value: <EmailsFact workspace={workspace} /> }]
          : []),
      ],
    })),
  );
}

function useResend(here: boolean): Loadable<AccountRow[]> {
  return useAccounts<{ accounts: ResendAccountView[] }>('resend', here, ({ accounts }) =>
    accounts.map((account) => ({
      account: account.name,
      who: {
        kind: 'resend',
        id: account.name,
        domains: Array.isArray(account.domains)
          ? account.domains.filter((domain): domain is string => typeof domain === 'string')
          : null,
        keyAccess: account.keyAccess === 'full' || account.keyAccess === 'sending' ? account.keyAccess : null,
      },
      warning: false,
      summary: account.mode === 'read' ? 'Connected to read only.' : SENDING[account.sendPolicy],
      readOnly: account.mode === 'read',
      facts: [
        { term: 'Mode', value: account.mode },
        { term: 'Send policy', value: policy(account.sendPolicy, account.sendPolicyFrom === 'default') },
        { term: 'Change policy', value: policy(account.changePolicy, account.changePolicyFrom === 'default') },
      ],
    })),
  );
}

/**
 * Whether WhatsApp's access needs a look, as Doctor reads the same status: readable is fine and not-checked is
 * skipped; waiting is a warning, and missing, denied, unreadable or a state this app does not know is a failure.
 */
function accessNeedsALook(state: string): boolean {
  return state !== 'readable' && state !== 'not-checked';
}

/** WhatsApp's accounts, from its status, which stands as its doctor: whether this machine can read each one's chats. */
function useWhatsapp(here: boolean): Loadable<AccountRow[]> {
  const { result, reload } = useCall<WhatsappStatusResult>(here ? { kind: 'doctor', product: 'whatsapp' } : null);
  useReloadOnReturn(reload);
  useEffect(() => keepAccountList(reload), [reload]);
  const at = useReadAt(result);
  return rowsOrError(
    'WhatsApp',
    result,
    (status) =>
      status.accounts.map((each) => {
        const warning = accessNeedsALook(each.access.state);
        return {
          account: each.account,
          who: {
            kind: 'whatsapp',
            id: each.account,
            app: each.app === 'mac' || each.app === 'business' ? each.app : null,
          },
          warning,
          readOnly: true,
          facts: [{ term: 'Access', value: <AccessState access={each.access} warning={warning} /> }],
        };
      }),
    at,
  );
}

/**
 * WhatsApp's access state as it came, in the warning's ink when it needs a look. Where it needs a look, nothing is read
 * until the person acts, so what its channel says it would take stays in view under it (screen text design T6: an error
 * that stops the person, with what fixes it); otherwise what it says is the state's hover (T1, T2).
 */
function AccessState({
  access,
  warning,
}: {
  access: { state: string; message?: string | undefined; hint?: string | undefined };
  warning: boolean;
}) {
  const state = <span className={warning ? 'text-warn' : undefined}>{access.state}</span>;
  const says = [access.message, access.hint].filter((note): note is string => note !== undefined && note !== '');
  if (says.length === 0) return state;
  if (warning)
    return (
      <span className="flex flex-col gap-(--cue-space-1)">
        {state}
        <span data-slot="access-fix" className="text-fg-muted">
          <UntrustedText text={says.join('\n')} />
        </span>
      </span>
    );
  return (
    <WithHover say={says.join('\n')} slot="access-say">
      {state}
    </WithHover>
  );
}

/** How an account's agent messages are labelled (`label`): Slack's style, or who mail appears to come from. */
function LabelStyle({ label, account }: { label: Loadable<LabelReport>; account: string }) {
  if (label.state !== 'ready') return <span className="text-fg-subtle">—</span>;
  const view = label.value.accounts.find((each) => each.account === account);
  if (view === undefined) return <span className="text-fg-subtle">—</span>;
  if (view.style !== undefined) {
    const style = <span className="text-fg">{view.style}</span>;
    // Where the app can't post, what that means is the style's hover (screen text design T1).
    return view.appRoute === false && view.note !== undefined ? (
      <WithHover say={view.note} slot="label-say">
        {style}
      </WithHover>
    ) : (
      style
    );
  }
  if (view.kinds.length === 0) return <span className="text-fg-muted">{view.note ?? '—'}</span>;
  const identities = new Set(view.kinds.map((kind) => kind.identity));
  const text =
    identities.size > 1
      ? 'labelled, but sent as you where a rule says'
      : identities.has('me')
        ? 'as you, with no label'
        : view.phrase === null
          ? 'labelled'
          : `labelled ${view.phrase}`;
  return (
    <span className="text-fg">
      <UntrustedText text={text} />
    </span>
  );
}

/**
 * An account page's own buttons — its writing profile (0.22.0), and signing in again (Gmail and Slack), each in Terminal —
 * and what each came to, which the page shows under its head.
 */
function useAccountActions(
  product: Product,
  account: string,
): {
  said: ReactNode;
  openProfile(): Promise<void>;
  signInAgain(): Promise<void>;
  signing: boolean;
  opening: boolean;
} {
  const bridge = useBridge();
  const opening = useProfile();
  const [signing, setSigning] = useState(false);
  const [signedIn, setSignedIn] = useState<TerminalOutcome | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Gmail and Slack sign in again from the app on a Mac (DA17), and at a terminal elsewhere; the list reads it again as
  // the window has the focus back from the browser.
  const sign = useSignInHere();
  const channel = product === 'gmail' || product === 'slack' ? product : null;
  const signInAgain = async () => {
    setProblem(null);
    if (!isAccountName(account)) {
      setProblem(ACCOUNTS_COPY.unsafeName);
      return;
    }
    if (channel !== null) {
      await sign.start({ channel, account, again: true });
      return;
    }
    setSigning(true);
    try {
      setSignedIn(await bridge.openInTerminal({ kind: 'signIn', product, account, again: true }));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setSigning(false);
    }
  };
  const signView =
    channel === null || sign.here.at === 'idle' ? null : sign.here.at === 'signed-in' ? (
      <JourneyTicked>{ACCOUNTS_COPY.signedInAgain}</JourneyTicked>
    ) : (
      <SignInHereView sign={sign} account={account} channel={channel} />
    );
  const said =
    opening.said === null && signedIn === null && problem === null && signView === null ? null : (
      <div className="flex flex-col gap-(--cue-space-1)">
        {opening.said}
        {signView}
        {signedIn === null ? null : <TerminalResult outcome={signedIn} />}
        {problem === null ? null : <Problem message={problem} />}
      </div>
    );
  return {
    said,
    openProfile: () => opening.open(account),
    signInAgain,
    signing: signing || signingIn(sign.here),
    opening: opening.busy,
  };
}

/** Why a name cannot be used for an account of `product`: the grammar's refusal, or a name for another channel. */
function nameIssues(product: AccountsProduct, name: string): { message: string }[] {
  const parsed = accountNameSchema.safeParse(name);
  if (!parsed.success) return parsed.error.issues.map((issue) => ({ message: issue.message }));
  // A version-2 name says what it is after its slash, and the CLI checks that against the account.
  const [, rest] = name.split('/');
  if (rest !== undefined && rest.split('-')[0] !== product) {
    return [{ message: `${CHANNELS[product].whose} name ends in /${product}, such as example/${product}.` }];
  }
  return [];
}
