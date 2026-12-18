/**
 * Settings → Your agents (screens rework design 2026-11-16, §4, §6, §6a; board `settings.html`, How agents sign of 17
 * Nov, #inline… and #sign-…; the owner's default-and-custom of 18 Nov): two parts, switched at the top. How agents sign —
 * first Default, the main setting: the tag's rows (Name · Word · Icon, each with its switch, edited in place: `TagRows`)
 * and one preview of the default tag. Then Custom: the accounts with a tag of their own, empty until Add custom picks one
 * (core's `label custom`), under the workspace each is in; beside the list the chosen one — its three rows (Default where
 * it follows the default), Remove custom, a Slack workspace's Posts, what goes as you there, and its preview, which is
 * core's label for that account (`look`). Nothing here leaves the page. Sessions — the agent sessions of the last day and
 * the lanes that wake them (`SessionsPart.tsx`).
 *
 * Every change — a switch, a value kept, Add custom, Remove custom, Posts — goes into one draft (`sign/Draft.tsx`, the
 * owner's of 2026-11-18): the rows and the previews show it, marked Changed; a banner at the top counts what is not
 * applied, and leaving asks first. Review and approve shows the whole set and approves it once: what only adds applies
 * with it, and what loosens is one approval — in the app once macOS has confirmed the device's owner, in Terminal where
 * nothing attests the app. An older core shows the label read-only, with the line that asks for an update.
 */
import { Avatar, Button, Chip, DropdownMenu, EmptyState, SegmentedControl } from '@cueplusplus/ui';
import { Plus } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { isSlackPersonId, isSlackPlaceId, type LineNames, type Part, slackIdPlace } from '../activity.ts';
import type { InboxView, LabelAccountView, LabelReport, ResendAccountView, WorkspaceView } from '../cli-types.ts';
import { InfoPopover } from '../components/InfoPopover.tsx';
import { RowLines, StatusMark } from '../components/ListItems.tsx';
import { LoadingSections } from '../components/Loading.tsx';
import { NeedsNewerCli } from '../components/NeedsNewerCli.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { useScreenPart } from '../components/ScreenParts.tsx';
import { ScreenState } from '../components/ScreenState.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import type { Screen } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import { isAccountName } from '../grammar.ts';
import { useCall } from '../hooks/use-call.ts';
import { useReloadOnReturn } from '../hooks/use-reload-on-return.ts';
import { LABEL_WORDS } from '../ipc.ts';
import {
  accountStates,
  defaultStates,
  LABEL_LOOK_COPY,
  signsTagged,
  type TagStates,
  tagWords,
  withPart,
} from '../label-look.ts';
import { NavigationProvider } from '../navigation.tsx';
import { PeopleNamesProvider, usePeopleNames, useWantNames } from '../people-names.tsx';
import { accountsRead } from '../screen-reads.ts';
import { byWorkspace, type TenantViewV1 } from '../tenants.ts';
import { Words } from './Activity.tsx';
import { useSlackPlaces } from './activity-names.ts';
import { ScreenFrame } from './Screen.tsx';
import { SESSIONS_COPY, SessionsPart, useSessions } from './SessionsPart.tsx';
import { DraftBar, LabelDraftProvider, useLabelDraft } from './sign/Draft.tsx';
import { draftAccount, draftCustom, draftDefaults, draftedLook, draftFollowing, draftStyle } from './sign/draft.ts';
import { ChangedMark, TAG_ROWS_COPY, TagEditProvider, TagRows } from './sign/TagRows.tsx';
import { TenantMark } from './tenant/Switcher.tsx';
import { useTenantView } from './tenant/TenantProvider.tsx';
import { IN_NO_WORKSPACE, TenantTile } from './tenant/TenantRow.tsx';

/** The screen's own words (boards `agents.html`, `settings.html`): labels and chips; what they mean is the help's (T3). */
export const YOUR_AGENTS_COPY = {
  title: 'Your agents',
  parts: 'Your agents’ parts',
  sign: 'How agents sign',
  sessions: 'Sessions',
  /** How agents sign's two blocks (the owner, 2026-11-18): the main setting, then the accounts that override it. */
  default: 'Default',
  custom: TAG_ROWS_COPY.custom,
  addCustom: TAG_ROWS_COPY.addCustom,
  noCustom: 'No custom accounts yet.',
  /** The ⓘ beside each block's name: what it is, never a line on the page (T3). */
  defaultInfo: [
    'The tag every account signs with, unless it has a custom one.',
    ...TAG_ROWS_COPY.info.slice(1),
  ] as readonly string[],
  customInfo: [
    'Accounts that sign with a tag of their own. Each part says Default while it follows the default above.',
    'Remove custom puts an account back on the default.',
  ] as readonly string[],
  goesAsYouChip: 'Goes as you',
  preview: 'Preview',
  posts: 'Posts',
  asApp: 'As the app',
  asYou: 'As you',
  goesAsYou: 'Goes as you',
  everything: 'Everything',
  nothing: 'Nothing',
  /** How an account signs, under it in the list: `Gmail`, `Slack · as the app`, `Slack · as you`. */
  signsApp: (channel: string) => `${channel} · as the app`,
  signsYou: (channel: string) => `${channel} · as you`,
  /** The chosen account's line under its name: `Gmail · Acme Studio`. */
  where: (channel: string, workspace: string) => `${channel} · ${workspace}`,
  sample: 'Thanks, I’ll look at this today.',
  sampleTime: '10:42',
  subject: 'Re: Thursday’s review',
  from: 'From',
  to: 'To',
  toName: 'David Example',
  subjectTerm: 'Subject',
  appBadge: 'APP',
  yourName: 'Your name',
  yourAddress: 'Your address',
} as const;

/** The page's help (T3): what it is, its parts, and how a change applies, which the page itself does not say. */
export const YOUR_AGENTS_HELP: PageHelpContent = {
  what: ['How the messages your agents write for you are signed, and the agent sessions your lanes wake.'],
  parts: [
    'How agents sign: Default — the tag’s name, word and icon, each with its switch — which every account uses; then Custom, the accounts with a tag of their own, each with its rows beside the list and how its messages look.',
    'Sessions: the agent sessions of the last day, and the lane that wakes each one.',
  ],
  steps: [
    'Change… edits a row in place: type the name, or pick the word or the icon from its strip, then ✓ (Enter) or ✕ (Esc).',
    'Add custom gives an account a tag of its own. Its rows say Default while they follow the default; choosing the default’s value again follows it again. Remove custom puts the account back on the default.',
    'Where Slack or Gmail already has a name for you, that one is used; the Name row is for where they have none, or for an account’s own.',
    'Each change waits, marked Changed, until you press Review and approve on the banner: it shows every change, and Approve applies them together. Switching the word or the icon off, or a new name, word or icon, needs your approval — macOS asks for you once — and the rest applies with them. Leaving first asks whether to discard them.',
    'A tag longer than Slack’s 80 characters is refused, never cut.',
    SESSIONS_COPY.about,
    SESSIONS_COPY.bindHint,
    SESSIONS_COPY.noLanesHint,
  ],
};

/** `a`, `a and b`, `a, b and c`. */
function listed(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The kinds of message that go as you, as a person says them. */
const KIND_WORDS: Record<string, string> = {
  post: 'new posts',
  reply: 'replies',
  reaction: 'reactions',
  edit: 'edits',
  file: 'files',
  send: 'new mail',
};

/** `reactions and replies` → `Reactions and replies`. */
function capital(words: string): string {
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** One line of what goes as you: plain words, or what goes as you in one conversation, named as Activity names it. */
export type GoesAsYouLine =
  | { readonly kind: 'words'; readonly text: string }
  | { readonly kind: 'place'; readonly what: string; readonly conversation: string };

/**
 * What goes as you on an account, without the tag (board's Goes as you): Everything where its tag shows neither mark or
 * every kind goes as you; else each kind a rule sends as you, and each conversation's; Nothing where none does.
 */
export function goesAsYouOf(report: LabelReport, view: LabelAccountView): GoesAsYouLine[] {
  const words = (text: string): GoesAsYouLine => ({ kind: 'words', text });
  const mine = view.kinds.filter((kind) => kind.identity === 'me');
  if (view.labelled === false || (view.kinds.length > 0 && mine.length === view.kinds.length)) {
    return [words(YOUR_AGENTS_COPY.everything)];
  }
  const kinds =
    mine.length === 0 ? [] : [words(capital(listed(mine.map((kind) => KIND_WORDS[kind.kind] ?? kind.kind))))];
  const places = report.rules.flatMap((each): GoesAsYouLine[] => {
    const rule = each.rule;
    if (rule === undefined || !each.matches || rule.account !== view.account || rule.as !== 'me') return [];
    if (rule.conversation === undefined) return [];
    const what = rule.kinds === undefined ? 'everything' : listed(rule.kinds.map((kind) => KIND_WORDS[kind] ?? kind));
    return [{ kind: 'place', what: capital(what), conversation: rule.conversation }];
  });
  const all = [...kinds, ...places];
  return all.length === 0 ? [words(YOUR_AGENTS_COPY.nothing)] : all;
}

/**
 * A Slack conversation a rule names by id, in words — as Activity names it (`slackIdPlace`): `#name`, `DM with <name>`,
 * a group DM, else `a Slack DM` or `a Slack channel` — never the id, whatever its shape.
 */
export function slackPlaceParts(account: string, id: string, names: LineNames): Part[] {
  return (
    slackIdPlace(account, id, names) ?? [
      { text: id.startsWith('C') || id.startsWith('G') ? 'a Slack channel' : 'a Slack DM' },
    ]
  );
}

/** What goes as you on one account (board's Goes as you): a mail account's conversations as written. */
function GoesAsYouList({ report, view }: { report: LabelReport; view: LabelAccountView }) {
  const lines = goesAsYouOf(report, view);
  const slackIds =
    view.platform === 'slack' ? lines.flatMap((line) => (line.kind === 'place' ? [line.conversation] : [])) : [];
  if (slackIds.length === 0) {
    return <GoesAsYouLines lines={lines} place={(conversation) => <UntrustedText text={conversation} />} />;
  }
  // Only where a Slack conversation is named: the People list and Slack name its person or channel.
  return (
    <PeopleNamesProvider>
      <SlackGoesAsYou account={view.account} lines={lines} ids={slackIds} />
    </PeopleNamesProvider>
  );
}

/** A Slack workspace's lines: each conversation named by Slack's own read of it, and its person by the People list's. */
function SlackGoesAsYou({
  account,
  lines,
  ids,
}: {
  account: string;
  lines: readonly GoesAsYouLine[];
  ids: readonly string[];
}) {
  const { installation } = useAppData();
  const ready = installation.state === 'ready' ? installation.value : null;
  const slackOn = ready?.present.includes('slack') === true && supports(ready.version, 'appApprovals');
  const placeIds = [...new Set(ids.filter(isSlackPlaceId))].sort();
  const wanted = JSON.stringify(isAccountName(account) && placeIds.length > 0 ? [[account, placeIds]] : []);
  const slackPlace = useSlackPlaces(wanted, slackOn);
  const people = usePeopleNames();
  useWantNames([
    ...ids.filter(isSlackPersonId),
    ...placeIds.flatMap((id) => {
      const withUser = slackPlace(account, id)?.withUserId;
      return withUser == null ? [] : [withUser];
    }),
  ]);
  const names: LineNames = { slackPlace, slackPerson: (id) => people.get(id) ?? null };
  return (
    <GoesAsYouLines
      lines={lines}
      place={(conversation) => <Words parts={slackPlaceParts(account, conversation, names)} />}
    />
  );
}

function GoesAsYouLines({
  lines,
  place,
}: {
  lines: readonly GoesAsYouLine[];
  place: (conversation: string) => ReactNode;
}) {
  return (
    <ul data-slot="sign-goes-as-you" className="m-0 flex list-none flex-col gap-(--cue-space-1) p-0 text-fg">
      {lines.map((line) => (
        <li key={line.kind === 'words' ? line.text : `${line.what}\u0000${line.conversation}`} className="break-words">
          {line.kind === 'words' ? (
            line.text
          ) : (
            <>
              {line.what} in {place(line.conversation)}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export function YourAgents({ onScreen }: { onScreen: (screen: Screen) => void }) {
  return (
    <NavigationProvider onScreen={onScreen}>
      <Board onScreen={onScreen} />
    </NavigationProvider>
  );
}

/** The switch between the two parts (board: "How agents sign | Sessions 4"), the sessions counted as listed (W4). */
function PartSwitch({ part, count, onPick }: { part: string; count: number | null; onPick: (part: string) => void }) {
  return (
    <SegmentedControl
      aria-label={YOUR_AGENTS_COPY.parts}
      size="sm"
      indicator
      overflow="clip"
      value={part}
      onValueChange={onPick}
      items={[
        { value: 'sign', label: YOUR_AGENTS_COPY.sign },
        {
          value: 'sessions',
          label: (
            <span className="flex items-center gap-(--cue-space-2)">
              {YOUR_AGENTS_COPY.sessions}
              {count === null ? null : (
                <span data-slot="sessions-count" className="font-normal text-fg-subtle tabular-nums">
                  {count}
                </span>
              )}
            </span>
          ),
        },
      ]}
    />
  );
}

function Board({ onScreen }: { onScreen: (screen: Screen) => void }) {
  const { part, pick } = useScreenPart({
    key: 'agent',
    parts: ['sign', 'sessions'],
    fallback: 'sign',
    screen: 'agent',
  });
  const sessions = useSessions();
  const count = sessions.read.state === 'ready' ? sessions.read.rows.length : null;
  // One heading for both parts, the switch at its right (the owner, 2026-11-18): opening Sessions changes nothing above
  // it or to its left; its list and the session open split the content under it.
  return (
    <ScreenFrame
      title={YOUR_AGENTS_COPY.title}
      help={YOUR_AGENTS_HELP}
      actions={<PartSwitch part={part} count={count} onPick={pick} />}
    >
      {part === 'sessions' ? <SessionsPart sessions={sessions} onScreen={onScreen} /> : <Signing />}
    </ScreenFrame>
  );
}

/** The channels whose accounts the list shows: those the label goes out on. */
const SIGNED: ReadonlySet<string> = new Set(['slack', 'gmail', 'resend']);

/** One account in How agents sign's list, with what its rows and its preview need. */
interface SignAccount {
  readonly view: LabelAccountView;
  /** Gmail's address, the Slack workspace's name, a Resend account's name; the account's own name until those are read. */
  readonly line: string;
  /** The channel's own name for the person, where the app knows it (Slack's). */
  readonly you: string | null;
}

/** The label, and the accounts' own lists the rows and the preview name: Slack's workspace and your name, Gmail's address. */
function Signing() {
  const { installation } = useAppData();
  const found = installation.state === 'ready' ? installation.value : null;
  const version = found?.version ?? null;
  const present = found?.present ?? [];
  const canChange = supports(version, 'labelChanges');
  const label = useCall<LabelReport>({ kind: 'label' });
  const gmail = useCall<InboxView[]>(present.includes('gmail') ? accountsRead('gmail') : null);
  const slack = useCall<WorkspaceView[]>(present.includes('slack') ? accountsRead('slack') : null);
  const resend = useCall<{ accounts?: ResendAccountView[] }>(
    present.includes('resend') ? accountsRead('resend') : null,
  );
  useReloadOnReturn(async () => {
    await Promise.all([label.reload(), gmail.reload(), slack.reload(), resend.reload()]);
  });
  const mail = new Map(
    (gmail.result.state === 'ready' && Array.isArray(gmail.result.value) ? gmail.result.value : []).map((inbox) => [
      inbox.alias,
      inbox.email,
    ]),
  );
  const workspaces = new Map(
    (slack.result.state === 'ready' && Array.isArray(slack.result.value) ? slack.result.value : []).map((workspace) => [
      workspace.alias,
      workspace,
    ]),
  );
  const signAccounts = (report: LabelReport): SignAccount[] =>
    report.accounts
      .filter((view) => SIGNED.has(view.platform))
      .map((view) => {
        const workspace = workspaces.get(view.account);
        const line = view.platform === 'gmail' ? mail.get(view.account) : workspace?.workspaceName;
        return {
          view,
          line: line === undefined || line === '' ? view.account : line,
          you: workspace?.you ?? null,
        };
      });
  return (
    <>
      {canChange ? null : <NeedsNewerCli feature="labelChanges" installed={version} />}
      <ScreenState value={label.result} loading={<LoadingSections sections={2} lines={3} />}>
        {(report) => {
          const accounts = signAccounts(report);
          const of = (view: LabelAccountView) => accounts.find((each) => each.view.account === view.account);
          return (
            // Only a core that reports the parts' switches (L9) takes the rows' changes; an older one shows them read-only.
            <LabelDraftProvider
              report={report}
              reload={label.reload}
              canChange={canChange && report.show !== undefined}
              yourName={(view) => of(view)?.you ?? null}
              who={(view) => of(view)?.line ?? view.account}
            >
              <TagEditProvider>
                <SignParts report={report} accounts={accounts} />
              </TagEditProvider>
            </LabelDraftProvider>
          );
        }}
      </ScreenState>
    </>
  );
}

/** The channel's own name for the person in what an account sends, or the name setting where the app knows none. */
function nameFor(report: LabelReport, account: SignAccount): string {
  if (account.you !== null) return account.you;
  if (report.name !== null) return report.name;
  return account.view.platform === 'slack'
    ? LABEL_LOOK_COPY.yourSlackName
    : account.view.platform === 'gmail'
      ? LABEL_LOOK_COPY.yourGmailName
      : YOUR_AGENTS_COPY.yourName;
}

/** Two columns where there is room (board `.ts-split`): what a part is on the left, its rows on the right. */
function Split({ lead, children, slot }: { lead: ReactNode; children: ReactNode; slot: string }) {
  return (
    <div
      data-slot={slot}
      className="grid min-w-0 grid-cols-1 items-start gap-(--cue-space-5) @min-[42rem]:grid-cols-[15.5rem_minmax(0,1fr)] @min-[42rem]:gap-(--cue-space-7)"
    >
      {lead}
      {children}
    </div>
  );
}

/** A block's heading on the left column: its name, its count where it has one, its ⓘ, and its action at the end. */
function Lead({
  id,
  title,
  info,
  count,
  action,
}: {
  id: string;
  title: string;
  info?: ReactNode;
  count?: number;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-control-lg min-w-0 items-center gap-(--cue-space-2)">
      <h3 id={id} className="m-0 font-semibold text-(length:--cue-text-body) text-fg">
        {title}
      </h3>
      {count === undefined ? null : (
        <span data-slot="sign-count" className="text-(length:--cue-text-ui) text-fg-subtle tabular-nums">
          {count}
        </span>
      )}
      {info}
      {action == null ? null : <span className="ml-auto flex shrink-0">{action}</span>}
    </div>
  );
}

function SignParts({ report, accounts }: { report: LabelReport; accounts: readonly SignAccount[] }) {
  const defaultId = useId();
  const { draft } = useLabelDraft();
  const saved = defaultStates(report);
  const defaults = draftDefaults(report, draft);
  const words = report.words ?? [...LABEL_WORDS];
  return (
    <div className="@container flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-6)">
      <DraftBar />
      <section aria-labelledby={defaultId} data-slot="sign-default" className="min-w-0">
        <Split
          slot="sign-tag"
          lead={
            <Lead
              id={defaultId}
              title={YOUR_AGENTS_COPY.default}
              info={<InfoPopover term={YOUR_AGENTS_COPY.default} sentences={YOUR_AGENTS_COPY.defaultInfo} />}
            />
          }
        >
          <div className="flex min-w-0 flex-col gap-(--cue-space-4)">
            <TagRows
              scope={{ who: TAG_ROWS_COPY.everyAccount }}
              states={defaults}
              saved={saved}
              defaults={defaults}
              words={words}
              standIn={TAG_ROWS_COPY.notSet}
            />
            <DefaultPreview defaults={defaults} />
          </div>
        </Split>
      </section>
      {accounts.length === 0 ? null : <CustomPart report={report} accounts={accounts} words={words} />}
    </div>
  );
}

/** The accounts in one workspace, as the list and the picker group them. */
interface SignGroupOf {
  readonly tenant: TenantViewV1 | null;
  readonly items: readonly SignAccount[];
}

/**
 * Custom (the owner, 2026-11-18): the accounts with a tag of their own, by workspace (This Mac's, so never narrowed by
 * the switcher), empty until Add custom picks one; beside the list the chosen one's rows and its preview. An account
 * just added is chosen, and listed while core makes it.
 */
function CustomPart({
  report,
  accounts,
  words,
}: {
  report: LabelReport;
  accounts: readonly SignAccount[];
  words: readonly string[];
}) {
  const listId = useId();
  const { tenants } = useTenantView();
  const labelDraft = useLabelDraft();
  const [chosen, setChosen] = useState<string | null>(null);
  const custom = accounts.filter((each) => draftCustom(each.view, labelDraft.draft));
  const others = accounts.filter((each) => !custom.includes(each));
  const grouped = (list: readonly SignAccount[]): SignGroupOf[] =>
    tenants.length === 0 ? [{ tenant: null, items: list }] : byWorkspace(tenants, list, (each) => each.view.account);
  const groups = grouped(custom);
  const ordered = groups.flatMap((group) => group.items);
  const current = ordered.find((each) => each.view.account === chosen) ?? ordered[0];
  // Only a core that says which accounts have a tag of their own makes one.
  const canAdd = labelDraft.canChange && report.accounts.some((view) => view.custom !== undefined);
  // Into the draft: the account is listed, and chosen, with every part following the default.
  const add = (account: SignAccount) => {
    setChosen(account.view.account);
    labelDraft.setCustom(account.view.account, true);
  };
  const addButton = canAdd ? (
    <AddCustom groups={grouped(others)} workspaces={tenants.length > 0} disabled={false} onAdd={add} />
  ) : null;
  const head = (
    <Lead
      id={listId}
      title={YOUR_AGENTS_COPY.custom}
      count={custom.length}
      info={<InfoPopover term={YOUR_AGENTS_COPY.custom} sentences={YOUR_AGENTS_COPY.customInfo} />}
      action={current === undefined ? null : addButton}
    />
  );
  if (current === undefined) {
    return (
      <section
        aria-labelledby={listId}
        data-slot="sign-custom"
        className="flex min-w-0 flex-col gap-(--cue-space-2) border-border border-t pt-(--cue-space-5)"
      >
        {head}
        <div
          data-slot="sign-custom-empty"
          className="min-w-0 rounded-surface border border-border border-dashed py-(--cue-space-2)"
        >
          <EmptyState title={YOUR_AGENTS_COPY.noCustom} action={addButton ?? undefined} />
        </div>
      </section>
    );
  }
  const workspace = groups.find((group) => group.items.includes(current))?.tenant;
  return (
    <section
      aria-labelledby={listId}
      data-slot="sign-custom"
      className="min-w-0 border-border border-t pt-(--cue-space-5)"
    >
      <Split
        slot="sign-list"
        lead={
          <div className="flex min-w-0 flex-col gap-(--cue-space-1)">
            {head}
            {groups.map((group) => (
              <SignGroup key={group.tenant?.word ?? ''} tenant={tenants.length === 0 ? undefined : group.tenant}>
                {group.items.map((each) => (
                  <SignRow
                    key={each.view.account}
                    report={report}
                    account={each}
                    current={each === current}
                    changed={labelDraft.changes.some((change) => change.scope === each.view.account)}
                    onChoose={() => setChosen(each.view.account)}
                  />
                ))}
              </SignGroup>
            ))}
          </div>
        }
      >
        <AccountPanel
          key={current.view.account}
          report={report}
          account={current}
          workspace={workspace === undefined ? null : (workspace?.label ?? IN_NO_WORKSPACE)}
          words={words}
        />
      </Split>
    </section>
  );
}

/**
 * Add custom: a menu of the accounts with no tag of their own yet, under the workspace each is in, each by its channel's
 * tile and its account; choosing one makes it custom. Nothing to choose, and it is off.
 */
function AddCustom({
  groups,
  workspaces,
  disabled,
  onAdd,
}: {
  groups: readonly SignGroupOf[];
  workspaces: boolean;
  disabled: boolean;
  onAdd: (account: SignAccount) => void;
}) {
  const shown = groups.filter((group) => group.items.length > 0);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        disabled={disabled || shown.length === 0}
        render={<Button size="sm" variant="secondary" icon={Plus} data-slot="add-custom" />}
      >
        {YOUR_AGENTS_COPY.addCustom}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" aria-label={YOUR_AGENTS_COPY.addCustom} className="max-w-80">
        {shown.map((group) => (
          <DropdownMenu.Group key={group.tenant?.word ?? ''} data-workspace={group.tenant?.word}>
            {workspaces ? (
              <DropdownMenu.Label className="flex min-w-0 items-center gap-(--cue-space-2)">
                {group.tenant === null ? null : <TenantMark tenant={group.tenant} />}
                <span className="min-w-0 truncate [&_*]:whitespace-nowrap">
                  <UntrustedText text={group.tenant?.label ?? IN_NO_WORKSPACE} />
                </span>
              </DropdownMenu.Label>
            ) : null}
            {group.items.map((each) => (
              <DropdownMenu.Item
                key={each.view.account}
                data-account={each.view.account}
                onClick={() => onAdd(each)}
                trailing={<span className="text-fg-subtle">{each.view.channel}</span>}
              >
                <span className="flex min-w-0 items-center gap-(--cue-space-2)">
                  <TenantTile>{each.view.channel.charAt(0)}</TenantTile>
                  <span title={each.line} className="min-w-0 truncate [&_*]:whitespace-nowrap">
                    <UntrustedText text={each.line} />
                  </span>
                </span>
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Group>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

/**
 * One workspace's accounts in the list, under its mark and label (as the app shows a workspace elsewhere), or under In
 * no workspace; with no workspaces to show (`tenant` undefined), the rows alone.
 */
function SignGroup({ tenant, children }: { tenant: TenantViewV1 | null | undefined; children: ReactNode }) {
  const id = useId();
  const rows = <ul className="m-0 flex min-w-0 list-none flex-col gap-(--cue-space-1) p-0">{children}</ul>;
  if (tenant === undefined) return rows;
  return (
    <section aria-labelledby={id} data-workspace={tenant?.word} className="flex min-w-0 flex-col gap-(--cue-space-1)">
      <h4
        id={id}
        className="m-0 flex min-w-0 items-center gap-(--cue-space-2) px-(--cue-space-2) pt-(--cue-space-2) font-medium text-(length:--cue-text-label) text-fg-subtle"
      >
        {tenant === null ? null : <TenantMark tenant={tenant} />}
        <span className="min-w-0 truncate [&_*]:whitespace-nowrap">
          <UntrustedText text={tenant?.label ?? IN_NO_WORKSPACE} />
        </span>
      </h4>
      {rows}
    </section>
  );
}

/**
 * Whether an account goes as you whatever the kind: its tag shows neither mark, or every kind goes as you — as the draft
 * would leave its parts (`states`), where it holds them.
 */
function goesAsYou(view: LabelAccountView, states: TagStates | null): boolean {
  if (states !== null && tagWords(states) === null) return true;
  return (states === null && view.labelled === false) || !signsTagged(view);
}

/**
 * One custom account's row (board: tile, the account on one line, how it signs under it, Goes as you where it goes as
 * you): the row chooses the account, and the chosen one is a soft ground.
 */
function SignRow({
  report,
  account,
  current,
  changed,
  onChoose,
}: {
  report: LabelReport;
  account: SignAccount;
  current: boolean;
  changed: boolean;
  onChoose: () => void;
}) {
  const { view, line } = account;
  const { draft } = useLabelDraft();
  const states = draftAccount(report, view, account.you, draft);
  const how =
    view.platform !== 'slack'
      ? view.channel
      : draftStyle(view, draft) === 'app' && view.appRoute !== false
        ? YOUR_AGENTS_COPY.signsApp(view.channel)
        : YOUR_AGENTS_COPY.signsYou(view.channel);
  return (
    <li
      data-account={view.account}
      data-current={current ? '' : undefined}
      className={`flex min-w-0 rounded-control transition-colors duration-fast ${
        current ? 'bg-(--cue-accent-soft)' : 'bg-transparent hover:bg-surface-2'
      }`}
    >
      <button
        type="button"
        aria-current={current ? 'true' : undefined}
        onClick={onChoose}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-(--cue-space-3) rounded-control border-0 bg-transparent px-(--cue-space-2) py-(--cue-space-2) text-left text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <TenantTile>{view.channel.charAt(0)}</TenantTile>
        <span className="min-w-0 flex-1">
          <RowLines
            title={
              <span data-slot="sign-account" title={line}>
                <UntrustedText text={line} />
              </span>
            }
            meta={
              <span className="flex min-w-0 items-center gap-(--cue-space-2)">
                <span data-slot="sign-how">{how}</span>
                {goesAsYou(view, states) ? <StatusMark tone="warn">{YOUR_AGENTS_COPY.goesAsYouChip}</StatusMark> : null}
                {changed ? <ChangedMark /> : null}
              </span>
            }
          />
        </span>
      </button>
    </li>
  );
}

/**
 * The chosen custom account (board `signPanel`): its name and where it is, and Remove custom, which puts it back on the
 * default; its three rows; a Slack workspace's Posts; what goes as you there; and its preview — core's label for it, or,
 * where the draft changes it, the tag as the draft would leave it. Each of these changes the draft only.
 */
function AccountPanel({
  report,
  account,
  workspace,
  words,
}: {
  report: LabelReport;
  account: SignAccount;
  workspace: string | null;
  words: readonly string[];
}) {
  const { view, line } = account;
  const labelDraft = useLabelDraft();
  const { draft } = labelDraft;
  const name = nameFor(report, account);
  const saved = accountStates(report, view, account.you);
  const states = draftAccount(report, view, account.you, draft);
  const following = draftFollowing(report, draft, account.you);
  const scope = { account: view.account, who: line };
  const style = draftStyle(view, draft);
  const { phrase, appName } = draftedLook(view, saved, states, name, draft);
  return (
    <div data-slot="sign-panel" data-account={view.account} className="flex min-w-0 flex-col gap-(--cue-space-3)">
      <div className="flex min-h-control-lg min-w-0 items-center gap-(--cue-space-3)">
        <span className="flex min-w-0 flex-1 flex-col">
          <span title={line} className="min-w-0 truncate font-medium text-fg [&_*]:whitespace-nowrap">
            <UntrustedText text={line} />
          </span>
          <span className="min-w-0 truncate text-(length:--cue-text-label) text-fg-subtle [&_*]:whitespace-nowrap">
            <UntrustedText text={workspace === null ? view.channel : YOUR_AGENTS_COPY.where(view.channel, workspace)} />
          </span>
        </span>
        {states !== null && labelDraft.canChange ? (
          <Button
            size="sm"
            variant="ghost"
            data-slot="remove-custom"
            className="shrink-0"
            onClick={() => labelDraft.setCustom(view.account, false)}
          >
            {TAG_ROWS_COPY.removeCustom}
          </Button>
        ) : null}
      </div>
      {states === null ? null : (
        <TagRows
          scope={scope}
          states={states}
          saved={view.custom === false ? null : saved}
          defaults={following}
          words={words}
          standIn={name}
        />
      )}
      <dl className="m-0 grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-(--cue-space-3) gap-y-(--cue-space-2) text-(length:--cue-text-ui)">
        {view.platform === 'slack' && style !== undefined ? (
          <>
            <dt className="flex min-h-control-md items-center text-fg-subtle">{YOUR_AGENTS_COPY.posts}</dt>
            <dd className="m-0 flex min-w-0 items-center gap-(--cue-space-2)">
              <SegmentedControl
                aria-label={YOUR_AGENTS_COPY.posts}
                size="sm"
                indicator
                value={style === 'app' ? 'app' : 'you'}
                disabled={!labelDraft.canChange}
                onValueChange={(value: string) =>
                  labelDraft.setStyle(view.account, value === 'app' ? 'app' : 'labelled')
                }
                items={[
                  { value: 'app', label: YOUR_AGENTS_COPY.asApp },
                  { value: 'you', label: YOUR_AGENTS_COPY.asYou },
                ]}
              />
              {style !== view.style ? <ChangedMark /> : null}
            </dd>
          </>
        ) : null}
        <dt className="text-fg-subtle">{YOUR_AGENTS_COPY.goesAsYou}</dt>
        <dd className="m-0 min-w-0">
          {states !== null && tagWords(states) === null ? (
            <GoesAsYouLines lines={[{ kind: 'words', text: YOUR_AGENTS_COPY.everything }]} place={() => null} />
          ) : (
            <GoesAsYouList report={report} view={view} />
          )}
        </dd>
      </dl>
      <SignPreview view={view} line={line} name={name} phrase={phrase} appName={appName} />
    </div>
  );
}

/** A preview under its caption, on a quiet card: the default's, or one account's. */
function PreviewFigure({
  slot,
  account,
  look,
  children,
}: {
  slot: string;
  account?: string | undefined;
  look: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <figure
      aria-labelledby={id}
      data-slot={slot}
      data-account={account}
      data-look={look}
      className="m-0 flex min-w-0 flex-col gap-(--cue-space-2)"
    >
      <figcaption id={id} className="px-(--cue-space-1) font-medium text-(length:--cue-text-label) text-fg-subtle">
        {YOUR_AGENTS_COPY.preview}
      </figcaption>
      <div className="min-w-0 rounded-surface border border-border bg-surface-1 p-(--cue-space-3)">{children}</div>
    </figure>
  );
}

/**
 * The default tag's one preview: a mail From it, as the rows say it — the name setting, else Your name, where the name
 * shows — or the name alone where it shows neither the word nor an icon, and goes as you.
 */
function DefaultPreview({ defaults }: { defaults: TagStates }) {
  const name = defaults.name.value ?? YOUR_AGENTS_COPY.yourName;
  const shown = tagWords(withPart(defaults, 'name', { value: name })) ?? name;
  return (
    <PreviewFigure slot="sign-default-preview" look="mail">
      <MailLook shown={shown} address={YOUR_AGENTS_COPY.yourAddress} />
    </PreviewFigure>
  );
}

/** A person's initials, for a preview's picture. */
function initials(name: string): string {
  const letters = name
    .split(/\s+/u)
    .filter((part) => part !== '')
    .map((part) => [...part][0] ?? '')
    .join('');
  return [...letters].slice(0, 2).join('').toUpperCase();
}

/**
 * The chosen account's preview (board's Preview), as core makes its label (`look`): a mail's From — the name it shows,
 * the address on its own line — To, Subject and the words; a Slack post as the app, with Slack's APP badge, or as the
 * person, the tag before its words. Where the account goes as you, it shows no tag.
 */
function SignPreview({
  view,
  line,
  name,
  phrase,
  appName,
}: {
  view: LabelAccountView;
  line: string;
  name: string;
  phrase: string | null;
  appName: string | null;
}) {
  const kind = view.platform !== 'slack' ? 'mail' : appName !== null && phrase !== null ? 'app' : 'you';
  return (
    <PreviewFigure slot="sign-preview" account={view.account} look={kind}>
      {kind === 'mail' ? (
        <MailLook shown={phrase ?? name} address={line} />
      ) : (
        <SlackLook app={kind === 'app'} name={kind === 'app' ? (appName ?? name) : name} phrase={phrase} />
      )}
    </PreviewFigure>
  );
}

/** A mail as its recipient sees it: From, the shown name and the address under it; To; Subject; the words. */
function MailLook({ shown, address }: { shown: string; address: string }) {
  const term = 'text-fg-subtle';
  const value = 'm-0 min-w-0 truncate text-fg [&_*]:whitespace-nowrap';
  return (
    <div className="flex min-w-0 flex-col gap-(--cue-space-3) text-(length:--cue-text-ui)">
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-(--cue-space-3) gap-y-(--cue-space-1)">
        <dt className={term}>{YOUR_AGENTS_COPY.from}</dt>
        <dd className="m-0 flex min-w-0 flex-col">
          <span data-slot="look-from" title={shown} className={`${value} font-semibold`}>
            <UntrustedText text={shown} />
          </span>
          <span data-slot="look-address" title={address} className={`${value} text-fg-muted`}>
            <UntrustedText text={address} />
          </span>
        </dd>
        <dt className={term}>{YOUR_AGENTS_COPY.to}</dt>
        <dd className={value}>{YOUR_AGENTS_COPY.toName}</dd>
        <dt className={term}>{YOUR_AGENTS_COPY.subjectTerm}</dt>
        <dd className={value}>{YOUR_AGENTS_COPY.subject}</dd>
      </dl>
      <p className="m-0 border-border border-t pt-(--cue-space-2) text-fg">{YOUR_AGENTS_COPY.sample}</p>
    </div>
  );
}

/**
 * A Slack post: as the app, its name core's app-post name, with Slack's APP badge; or as the person, under their name,
 * the tag before its words — none where `phrase` is null.
 */
function SlackLook({ app, name, phrase }: { app: boolean; name: string; phrase: string | null }) {
  return (
    <div className="flex min-w-0 items-start gap-(--cue-space-3)">
      <span aria-hidden="true" className="flex shrink-0">
        <Avatar fallback={app ? 'A' : initials(name)} />
      </span>
      <div className="flex min-w-0 flex-col gap-(--cue-space-1)">
        <span className="flex min-w-0 flex-wrap items-center gap-x-(--cue-space-2)">
          <span data-slot="look-who" className="min-w-0 break-words font-semibold text-fg">
            <UntrustedText text={name} />
          </span>
          {app ? <Chip variant="tag">{YOUR_AGENTS_COPY.appBadge}</Chip> : null}
          <span className="text-(length:--cue-text-label) text-fg-subtle">{YOUR_AGENTS_COPY.sampleTime}</span>
        </span>
        <span className="break-words text-fg">
          {app || phrase === null ? null : (
            <>
              <span data-slot="look-tag" className="font-semibold">
                <UntrustedText text={`${phrase}:`} />
              </span>{' '}
            </>
          )}
          {YOUR_AGENTS_COPY.sample}
        </span>
      </div>
    </div>
  );
}
