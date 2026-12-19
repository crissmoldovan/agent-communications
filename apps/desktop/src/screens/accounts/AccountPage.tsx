/**
 * One account's page (0.34.0, spec 2026-10-26-desktop-0340 §B2; sub-navigation design 2026-11-11, board `Account`, and
 * N14): an account is its workspace's, so its page opens in Workspace → Accounts, beside the list it was opened from, as
 * a message opens beside Messages' list. Its head says who it is and how it is doing; its parts, one shown at a time, are
 * tabs under it, since the workspace's rail is the screen's one rail. Its name for agents is About's, said once. About is
 * who it is, its facts and its own buttons, with Disconnect… last; then, for every channel whose accounts act on other
 * people, what agents may do there, the conversations or people that allow less or more, taking messages, and for Slack
 * how messages look and the replies approved in advance. WhatsApp's only drafts a link the person sends, so its page has
 * About alone.
 *
 * Every part stays mounted while another is shown, so a preview waiting in one is never revoked by a look at another.
 */
import { Chip, ScrollableTabsList, Tabs, Tooltip } from '@cueplusplus/ui';
import { type ReactNode, useEffect } from 'react';
import type { BehaviourReport, LabelReport, StandingReport } from '../../cli-types.ts';
import { DraftBar, DraftKit } from '../../components/DraftKit.tsx';
import { DetailHeader, type MarkTone } from '../../components/ListItems.tsx';
import { PageHelp, type PageHelpContent } from '../../components/PageHelp.tsx';
import { RowMenu, type RowMenuItem, type SEPARATOR } from '../../components/RowMenu.tsx';
import { useScreenPart } from '../../components/ScreenParts.tsx';
import { TakingHere, useTaking } from '../../components/TakingSettings.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import type { Read } from '../Agent.tsx';
import { type RowTone, TenantTile } from '../tenant/TenantRow.tsx';
import { AdvancePart, AGENTS_HERE_COPY, ExceptionsPart, LookPart, MayPart } from './AgentsHere.tsx';
import { ACTS, isActing } from './acts.ts';
import { GoesAsYouPart } from './GoesAsYou.tsx';
import { TagPart } from './TagHere.tsx';

export const ACCOUNT_PAGE_COPY = {
  rail: 'This account’s parts',
  /** The tabs (screens rework design §6): About · Agents · Taking · Look. */
  agents: 'Agents',
  takingTab: 'Taking',
  lookTab: 'Look',
  more: (name: string) => `More for ${name}`,
  helpTitle: 'One account',
  /** Its info button's name: the workspace's own, beside the screen's title, is About this page. */
  helpLabel: 'About this account',
  about: 'About',
  agentsHere: 'Agents here',
  may: 'What agents may do',
  conversations: 'In one conversation',
  people: 'For some people',
  taking: 'Taking messages',
  takingRequired: 'Required',
  takingNotRequired: 'Not required',
  /** The help's: this tab is where it is set (S2: Settings has no Taking part any more). */
  takingHere: 'Set here, for this account only: what it is, and what each setting means, are behind How it works',
  look: 'How messages look',
  advance: 'Approved in advance',
  ofAll: (allowed: number, all: number) => `${allowed} of ${all}`,
  disconnect: 'Disconnect this account',
  disconnectOpen: 'Disconnect…',
  /** The review's heading: the page's draft. */
  what: (count: number, account: string) => `${count} ${count === 1 ? 'change' : 'changes'} to ${account}`,
} as const;

/**
 * The page's help, as the board's info sheet says it: what the page is for, and its parts. How a part's changes apply,
 * which the page itself no longer says under each part, follows under How to use it.
 */
export function accountHelp(channel: string): PageHelpContent {
  const slack = channel === 'slack';
  const acting = isActing(channel);
  const exceptions = slack ? ACCOUNT_PAGE_COPY.conversations : ACCOUNT_PAGE_COPY.people;
  return {
    title: ACCOUNT_PAGE_COPY.helpTitle,
    what: [
      'Everything about one account: who it is, what agents may do in it, and how they act there. Pick a part from the tabs under its name; only that part shows.',
    ],
    parts: [
      'About: who it is, its names, and how it sends. Rename, sign in again, copy its name for agents or disconnect it from the buttons on its name’s row.',
      ...(acting
        ? [
            `Agents: what agents may do here, each act on or off${channel === 'resend' ? '' : `; ${exceptions.toLowerCase()} where they may do less, or more`}${slack ? '; the replies approved in advance; and what goes as you, without the tag' : ''}.`,
            'Taking: whether a session must take a message first.',
          ]
        : []),
      ...(slack ? ['Look: how their messages look, your name with “agent”, or the app.'] : []),
    ],
    steps: acting
      ? [
          `${ACCOUNT_PAGE_COPY.may}: ${AGENTS_HERE_COPY.mayIntro} ${AGENTS_HERE_COPY.mayNote}`,
          ...(channel === 'resend'
            ? []
            : [
                `${exceptions}: ${slack ? AGENTS_HERE_COPY.conversationsIntro : AGENTS_HERE_COPY.peopleIntro} ${slack ? AGENTS_HERE_COPY.addSlackHint : AGENTS_HERE_COPY.addMailHint}`,
              ]),
          `${ACCOUNT_PAGE_COPY.taking}: ${ACCOUNT_PAGE_COPY.takingHere}.`,
          ...(slack
            ? [
                `${ACCOUNT_PAGE_COPY.look}: ${AGENTS_HERE_COPY.asApp}: ${AGENTS_HERE_COPY.asAppHint} ${AGENTS_HERE_COPY.asYou}: ${AGENTS_HERE_COPY.asYouHint} ${AGENTS_HERE_COPY.lookHow} ${AGENTS_HERE_COPY.whereNoApp} ${AGENTS_HERE_COPY.exceptions}`,
                `${ACCOUNT_PAGE_COPY.advance}: ${AGENTS_HERE_COPY.advanceIntro} ${AGENTS_HERE_COPY.picks} ${AGENTS_HERE_COPY.endingApplies}`,
              ]
            : [AGENTS_HERE_COPY.fromLine]),
        ]
      : [],
    // What each act means, which its switch no longer says under its name (screen text design T1).
    sections: isActing(channel)
      ? [
          {
            heading: AGENTS_HERE_COPY.actsHeading,
            lines: ACTS[channel].map((each) => `${each.label}: ${each.hint}.`),
          },
        ]
      : undefined,
  };
}

/**
 * A part a link names, as the tabs have it now: what agents may do, the people or conversations, and the replies
 * approved in advance are all Agents.
 */
export function partOf(asked: string | undefined): string | undefined {
  return asked === 'may' || asked === 'over' || asked === 'advance' ? 'agents' : asked;
}

/** A head's state, as a dot of its tone: the chip's tones, as a list row marks them. */
function markTone(tone: RowTone): MarkTone {
  return tone === 'neutral' ? 'neutral' : tone;
}

/** A part's count, said only when there is something to count. */
function _countOf(count: number): number | undefined {
  return count === 0 ? undefined : count;
}

/** What the page's head says of the account: who it is, and how it is doing; its name for agents is About's. */
export interface AccountHead {
  /** Its name for agents: `example/slack`. */
  account: string;
  /** Who it is, or the name the person gave it. */
  name: string;
  /** Under it, quieter: what kind it is, or, once renamed, who it is. */
  meta?: string | undefined;
  /** Its channel's name and initial. */
  channelTitle: string;
  /**
   * How it is doing; `say`, what that means, is its hover (screen text design T2). None where the head's own button says
   * it already: Sign in again, beside a chip saying Sign in again, would say it twice (N14).
   */
  chip?: { words: string; tone: RowTone; say?: string | undefined } | undefined;
  /** When its channel's list was last read, as the quiet line says it: "checked 09:12". */
  checked?: string | undefined;
}

/** Disconnect…, where the channel has it: what opens it, and the sheet it opens. */
export interface AccountDisconnect {
  open(): void;
  dialog: ReactNode;
}

/** How the account is doing, beside its name: what that means is its hover, and a screen reader hears it with it. */
function _HeadChip({ chip }: { chip: NonNullable<AccountHead['chip']> }) {
  const words = (
    <Chip tone={chip.tone} variant="tinted">
      {chip.words}
    </Chip>
  );
  if (chip.say === undefined) return words;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={<span />}
        tabIndex={0}
        data-slot="row-say"
        className="inline-flex rounded-full focus-visible:outline-solid focus-visible:outline-[length:var(--cue-style-focus-width,var(--cue-focus-ring))] focus-visible:outline-(--cue-focus) focus-visible:outline-offset-1"
      >
        {words}
        <span className="sr-only">
          {'. '}
          <UntrustedText text={chip.say} />
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content className="max-w-(--cue-measure-narrow)">
        <UntrustedText text={chip.say} />
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

/**
 * The account's name at the title's size, broken where it reads well (the owner, 2026-11-14: an address cut "…culture.co
 * / m"): an address keeps its name and its @-domain whole, each on a line of its own when both don't fit, and only a
 * part too long for a line on its own breaks inside. Any other name wraps at its spaces.
 */
export function TitleName({ text }: { text: string }) {
  const at = text.indexOf('@');
  if (at <= 0 || /\s/u.test(text)) return <UntrustedText text={text} />;
  return (
    <span data-slot="title-name" className="break-words">
      <span className="inline-block max-w-full">{text.slice(0, at)}</span>
      <wbr />
      <span className="inline-block max-w-full">{text.slice(at)}</span>
    </span>
  );
}

/** One of the page's parts, as its tab says it: its name, and how it stands, as a word or a count. */
interface AccountPart {
  readonly id: string;
  readonly name: string;
  readonly hint?: string | undefined;
  readonly count?: number | undefined;
}

/** What a tab says after its name: a count, or a word. */
function TabBadge({ part }: { part: AccountPart }) {
  if (part.count !== undefined)
    return (
      <span className="inline-flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-full bg-surface-2 px-(--cue-space-1) font-semibold text-(length:--cue-text-label) text-fg-muted">
        {part.count}
      </span>
    );
  if (part.hint === undefined) return null;
  return <span className="font-medium text-(length:--cue-text-label) text-fg-subtle">{part.hint}</span>;
}

export function AccountPage({
  channel,
  head,
  initial,
  asked,
  headActions,
  menu,
  about,
  said,
  disconnect,
  behaviour,
  label,
}: {
  channel: string;
  head: AccountHead;
  /** The part a link asked for as the page opened: `{ screen: 'workspace', account, accountPart }`. */
  initial?: string | undefined;
  /** A part asked for while the page is open, each time `seq` changes. */
  asked?: { part: string | undefined; seq: number } | undefined;
  /** On the head's row, the primary first: Sign in again where it needs it, else Rename. */
  headActions?: ReactNode;
  /** ⋯ on the head's row: the rest (Sign in again, its writing profile, Copy name for agents, Disconnect…). */
  menu: readonly (RowMenuItem | typeof SEPARATOR)[];
  /** About's facts, as the screen draws them. */
  about: ReactNode;
  /** What one of the page's buttons came to. */
  said?: ReactNode;
  disconnect: AccountDisconnect | null;
  behaviour: Read<BehaviourReport>;
  label: Read<LabelReport>;
}) {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const acting = isActing(channel);
  const slack = channel === 'slack';
  const withAdvance = slack && supports(version, 'standing');
  // Read once for the page, so its tabs can count them and its part list them.
  const standing = useCall<StandingReport>(withAdvance ? { kind: 'standingList' } : null);
  useReloadOnReturn(standing.reload);

  // Read once for the page too, so a tab can say whether a session must take this account's messages first.
  const taking = useTaking(acting && supports(version, 'taking'));
  const takingView =
    taking.result.state === 'ready'
      ? taking.result.value.accounts.find((each) => each.account === head.account)
      : undefined;
  // At most four tabs (L3): About, then what agents may do there — every act, the people or conversations that allow
  // less or more, and the replies approved in advance — then Taking, then, for Slack, how their messages look.
  const takingShown =
    acting && supports(version, 'taking') && !(taking.result.state === 'ready' && takingView === undefined);
  const parts: AccountPart[] = [
    { id: 'about', name: ACCOUNT_PAGE_COPY.about },
    ...(acting ? [{ id: 'agents', name: ACCOUNT_PAGE_COPY.agents }] : []),
    ...(takingShown ? [{ id: 'taking', name: ACCOUNT_PAGE_COPY.takingTab }] : []),
    ...(slack ? [{ id: 'look', name: ACCOUNT_PAGE_COPY.lookTab }] : []),
  ];
  const ids = parts.map((each) => each.id);
  // The tabs share the page's one draft and each stays mounted: moving between them is no way out.
  const { part, pick } = useScreenPart({
    key: 'account',
    parts: ids,
    fallback: 'about',
    initial: partOf(initial),
    guarded: false,
  });
  // A link that asks for one of this account's parts while its page is open opens that part.
  const askedPart = asked?.part;
  const askedSeq = asked?.seq;
  useEffect(() => {
    const shown = partOf(askedPart);
    if (askedSeq !== undefined && shown !== undefined) pick(shown);
  }, [askedPart, askedSeq, pick]);

  // About is who it is and its facts, plain (L5): no heading repeating the tab (L3). Disconnect… is in ⋯.
  const aboutPart = (
    <section aria-label={ACCOUNT_PAGE_COPY.about} className="flex flex-col gap-(--cue-space-4)">
      {about}
      {disconnect?.dialog}
    </section>
  );
  const agentsPart = isActing(channel) ? (
    <div className="flex flex-col gap-(--cue-space-6)">
      <TagPart account={head.account} who={head.name} read={label} />
      <MayPart channel={channel} account={head.account} read={behaviour} />
      {channel === 'resend' ? null : <ExceptionsPart channel={channel} account={head.account} read={behaviour} />}
      {withAdvance ? <AdvancePart account={head.account} read={standing} /> : null}
      {slack ? <GoesAsYouPart account={head.account} read={label} /> : null}
    </div>
  ) : null;

  return (
    // One draft for the page (the owner's decision of 2026-11-18): what Agents, Taking and Look change waits under one
    // banner, and one Review and approve applies it.
    <DraftKit what={(count) => ACCOUNT_PAGE_COPY.what(count, head.account)}>
      <section aria-label={head.account} data-slot="account-page" className="flex min-w-0 flex-col gap-(--cue-space-4)">
        <DetailHeader
          mark={<TenantTile>{head.channelTitle.charAt(0)}</TenantTile>}
          title={<TitleName text={head.name} />}
          meta={head.meta === undefined ? undefined : <UntrustedText text={head.meta} />}
          state={head.chip === undefined ? undefined : { tone: markTone(head.chip.tone), words: head.chip.words }}
          facts={head.checked === undefined ? undefined : [head.checked]}
          actions={
            <>
              {headActions == null ? null : (
                <span data-slot="account-actions" className="flex flex-wrap items-center gap-(--cue-space-2)">
                  {headActions}
                </span>
              )}
              <RowMenu always label={ACCOUNT_PAGE_COPY.more(head.name)} items={menu} />
              <PageHelp
                title={ACCOUNT_PAGE_COPY.helpTitle}
                label={ACCOUNT_PAGE_COPY.helpLabel}
                help={accountHelp(channel)}
              />
            </>
          }
        />
        {said}
        <DraftBar />
        {parts.length > 1 ? (
          <Tabs.Root swipe value={part} onValueChange={(value) => pick(String(value))}>
            <ScrollableTabsList aria-label={ACCOUNT_PAGE_COPY.rail} activeValue={part}>
              {parts.map((each) => (
                <Tabs.Tab key={each.id} value={each.id} data-part={each.id}>
                  <span className="flex items-center gap-(--cue-space-2)">
                    {each.name}
                    <TabBadge part={each} />
                  </span>
                </Tabs.Tab>
              ))}
              <Tabs.Indicator />
            </ScrollableTabsList>
            <Tabs.Panel value="about" keepMounted className="pt-(--cue-space-4)">
              {aboutPart}
            </Tabs.Panel>
            {acting ? (
              <Tabs.Panel value="agents" keepMounted className="pt-(--cue-space-4)">
                {agentsPart}
              </Tabs.Panel>
            ) : null}
            {ids.includes('taking') ? (
              <Tabs.Panel value="taking" keepMounted className="pt-(--cue-space-4)">
                <TakingHere account={head.account} taking={taking} />
              </Tabs.Panel>
            ) : null}
            {slack ? (
              <Tabs.Panel value="look" keepMounted className="pt-(--cue-space-4)">
                <LookPart account={head.account} read={label} />
              </Tabs.Panel>
            ) : null}
          </Tabs.Root>
        ) : (
          aboutPart
        )}
      </section>
    </DraftKit>
  );
}
