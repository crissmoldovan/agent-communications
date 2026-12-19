/**
 * Moving this Mac over to workspaces (design 2026-11-06-workspaces WS30): offered once, as the app first opens on a core
 * that has them, with `workspace adopt --dry-run` as its preview. The person says yes, and the same words run without
 * the dry run. It is theirs: core refuses it to an agent, and it can also be done at a terminal.
 *
 * Drawn as the boards `AdoptSheet` and `AdoptSheetMore` (approved 2026-11-08): a header with the info button and a close
 * button, each workspace a card with its accounts by channel and address, then what else gets a place, a fixed footer,
 * and a Done view that says what was placed. What it all means is behind the info button.
 */
import { Button, Chip, IconButton, Link, Sheet } from '@cueplusplus/ui';
import { Check, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { DoInTerminal, refusedAsUnattested } from '../../components/DoInTerminal.tsx';
import { PageHelp, type PageHelpContent } from '../../components/PageHelp.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { Screen } from '../../copy.ts';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { keptOrRead } from '../../hooks/use-call.ts';
import { AI_ACCOUNT_IDS, type AiAccountId, type CliResult, errorMessage, type Product } from '../../ipc.ts';
import { EVENTS_VERSION_READ } from '../../screen-reads.ts';
import {
  type AdoptPlacedV1,
  type EventsAdoptV1,
  eventsAdoptWaits,
  readEventsAdopt,
  readTenantAdopt,
  type TenantAdoptV1,
  type TenantViewV1,
} from '../../tenants.ts';
import { type Channel, ORDER, TABS, useChannelLists } from '../Accounts.tsx';
import { AI_ACCOUNT_WORDS } from './ai-account-words.ts';
import { TenantMark, tenantChipTone } from './Switcher.tsx';
import { useTenantView } from './TenantProvider.tsx';

/** Set once the person has answered: the app asks once, and the terminal's command stays. */
export const ADOPT_ANSWERED_KEY = 'agent-comms.tenant-adopt-answered';

/**
 * The same for the event service's half (WS30 step 5 on), asked apart, as a Mac that moved over before this half came has
 * answered the first already. Each phase's steps are new, and it runs again safely.
 */
export const EVENTS_ADOPT_ANSWERED_KEY = 'agent-comms.tenant-adopt-events-answered';

/** What the Done view counts: core's half (null when it did not run here), and what the event service's placed. */
export interface AdoptDoneCounts {
  workspaces: number | null;
  accounts: number;
  placed: Readonly<Record<AdoptPlacedV1['kind'], number>>;
  unplaced: number;
}

const many = (count: number, one: string, more: string): string => `${count} ${count === 1 ? one : more}`;

function joinAnd(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

export const ADOPT_COPY = {
  title: 'Put each account in its workspace',
  line: 'Each account goes in the workspace its name starts with. Nothing else changes.',
  about: 'About moving over to workspaces',
  close: 'Close',
  yes: 'Put them there',
  notNow: 'Not now',
  unreadable: 'The answer could not be read.',
  accounts: (count: number) => many(count, 'account', 'accounts'),
  accountsIn: (label: string) => `Accounts going in ${label}`,
  kept: (name: string, stamp: string, word: string) =>
    `${name} stays as it is: it is marked ${stamp}, and its name says ${word}.`,
  empty: 'No account goes here yet.',
  nothingElse: 'Nothing else needs a place: there are no projects, delivery targets or Linear key yet.',
  secondHalf: 'Projects, AI accounts and Linear',
  aiTitle: 'AI accounts',
  aiLine: 'Each is enabled in the workspaces whose workflows already use it.',
  jobFills: (job: string, where: string, value: string) => `${where}: ${job} runs on ${value}.`,
  linearTitle: 'Your Linear key',
  linear: (organization: string, where: string) =>
    `Your Linear key becomes a connection to ${organization}, in ${where}.`,
  linearTeams: (names: readonly string[]) =>
    names.length === 0
      ? 'No workflow names a team yet, so it starts with none. Choose them on its Linear page.'
      : `Workflows may use ${names.join(', ')}, the teams your workflows already name.`,
  linearChoose: 'Which workspace is it for?',
  decideLater: 'Decide later',
  linearLater: 'Until you choose one, your Linear key stays as it is, and you can run this again.',
  firstDone: 'Each account is in its workspace.',
  secondNotDone: 'The rest could not be done, and what is done stays done. Run it again when you can:',
  // Projects, targets and subscribers (WS30 steps 3 and 4): where each goes, what nothing could place, and what crosses.
  placedTitle: 'Projects, targets and subscribers',
  placedLine: (count: number) =>
    count === 1
      ? '1 goes in the workspace its name, or the workflows that use it, say.'
      : `${count} go in the workspace their name, or the workflows that use them, say.`,
  unplaced: 'Unplaced',
  unplacedLine:
    'Nothing says which workspace these belong to, so they go in Personal for now. Move each one where it belongs: a project on Projects; a target or a subscriber is made again there.',
  disagreed: (kind: string, id: string, where: string) =>
    `${kind} ${id} goes in ${where}, as its name says, though the workflows that use it are elsewhere.`,
  kinds: { project: 'Project', target: 'Delivery target', subscriber: 'Subscriber' },
  /** The letter on each kind's badge, as the board's P and T. */
  kindMarks: { project: 'P', target: 'T', subscriber: 'S' },
  crossingTitle: 'These workflows reach outside their workspace, so they stop',
  crossingLine:
    'Nothing is moved to hide it. Each comes back once what it reaches is in its own workspace, or it is changed not to.',
  crossing: (ruleId: string, what: string, step: string | null) =>
    step === null ? `${ruleId}: ${what}` : `${ruleId}: ${what}, at its step ${step}`,
  reaches: {
    'trigger-accounts': 'its accounts are in two workspaces',
    target: 'what it delivers to',
    subscriber: 'a subscriber',
    folder: 'a folder',
    lane: 'a lane',
    project: 'a project',
    'ai-account': 'an AI account',
    linear: 'Linear',
    chain: 'the workflow it starts from',
  } as Readonly<Record<string, string>>,
  // The Done view.
  doneTitle: 'Your accounts are in their workspaces',
  doneSub: 'You can move a project or make a target again in another workspace at any time.',
  done: 'Done',
  doneLine: ({ workspaces, accounts, placed, unplaced }: AdoptDoneCounts): string => {
    const parts: string[] = [];
    if (workspaces !== null) {
      parts.push(`${many(workspaces, 'workspace', 'workspaces')}, ${many(accounts, 'account', 'accounts')} placed`);
    }
    const kinds = [
      placed.project === 0 ? null : many(placed.project, 'project', 'projects'),
      placed.target === 0 ? null : many(placed.target, 'delivery target', 'delivery targets'),
      placed.subscriber === 0 ? null : many(placed.subscriber, 'subscriber', 'subscribers'),
    ].filter((each): each is string => each !== null);
    if (kinds.length > 0) parts.push(`${joinAnd(kinds)} placed`);
    if (unplaced > 0) parts.push(`${unplaced} in Personal for now`);
    return parts.length === 0 ? ADOPT_COPY.doneNothing : `${parts.join(', ')}.`;
  },
  doneNothing: 'Everything is in its workspace.',
  seeWorkspaces: 'See your workspaces',
} as const;

/** What the sheet means, behind its info button: the board's info text (`INFO_ADOPT`). */
export const ADOPT_HELP = {
  title: 'Moving over to workspaces',
  what: [
    'Workspaces keep each organisation’s mail, Slack, projects and workflows apart. This puts what is already on this Mac in its workspace, once.',
    'Describe it and Analyse don’t get an AI account switched on by this. Choose one for each in a workspace’s AI part if you want them.',
  ],
  steps: [
    'Check each account is in the right workspace.',
    'If it asks about your Linear key, choose the workspace it is for, or Decide later.',
    'Put them there. You can move a project, or make a target again elsewhere, later.',
  ],
} satisfies PageHelpContent;

/**
 * The scrim behind the sheet: darker than the theme's in dark mode, as the board draws it, by mixing the theme's scrim
 * with its sunken ground; the theme's own in light mode.
 */
const SCRIM =
  'bg-[color-mix(in_oklab,var(--cue-scrim),var(--cue-sunken)_15%)] backdrop-blur-[2px] mode-light:bg-(--cue-scrim)';

/** Each channel's badge, as the board colours them; a channel it has no colour for is quiet. */
const CHANNEL_TONE: Readonly<Record<Channel, string>> = {
  gmail: 'bg-(--cue-danger-soft) text-danger',
  slack: 'bg-accent-soft text-accent',
  whatsapp: 'bg-(--cue-ok-soft) text-ok',
  resend: 'bg-surface-3 text-fg-muted',
};
const QUIET = 'bg-surface-3 text-fg-muted';

/** A badge's size: a little over an icon's, as the board's are beside a workspace's tile. */
const BADGE_SIZE = 'size-[calc(var(--cue-icon-md)+var(--cue-space-1))]';

/** Where a row's words start under its card's heading: past the workspace's tile and the gap after it. */
const UNDER_TILE = 'ps-[calc(var(--cue-control-md)+var(--cue-space-3))]';

const known = (id: string): id is AiAccountId => (AI_ACCOUNT_IDS as readonly string[]).includes(id);
const aiName = (id: string): string => (known(id) ? AI_ACCOUNT_WORDS[id].name : id);
const aiTile = (id: string): string => (known(id) ? AI_ACCOUNT_WORDS[id].tile : id.charAt(0).toUpperCase() || '·');

function answered(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function keepAnswer(key: string): void {
  try {
    localStorage.setItem(key, 'yes');
  } catch {
    // Not kept: it is asked again next time the app opens.
  }
}

const failedWords = (result: Exclude<CliResult, { status: 'ok' }>): string =>
  result.status === 'failed' ? [result.message, result.hint].filter(Boolean).join(' ') : ADOPT_COPY.unreadable;

/** What the Done view says was placed: core's half as it ran, and the event service's. */
function countsOf(first: TenantAdoptV1 | null, second: EventsAdoptV1 | null): AdoptDoneCounts {
  const placed = second?.placed ?? [];
  const settled = (kind: AdoptPlacedV1['kind']) =>
    placed.filter((each) => each.kind === kind && each.how !== 'unplaced').length;
  return {
    workspaces: first === null ? null : first.records.length,
    accounts: first?.stamps.length ?? 0,
    placed: { project: settled('project'), target: settled('target'), subscriber: settled('subscriber') },
    unplaced: placed.filter((each) => each.how === 'unplaced').length,
  };
}

/** A small badge with a letter on it, as the board marks a channel, a kind or an AI account. */
function Badge({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className={`flex ${BADGE_SIZE} shrink-0 items-center justify-center rounded-control font-semibold text-(length:--cue-text-micro) ${tone}`}
    >
      {children}
    </span>
  );
}

/** The workspace something goes in, as a chip in that workspace's colour. */
function WhereChip({ word, labelOf }: { word: string; labelOf: (word: string) => string }) {
  return (
    <Chip tone={tenantChipTone(word)} variant="tinted" data-slot="adopt-where" className="shrink-0">
      <UntrustedText text={labelOf(word)} />
    </Chip>
  );
}

/**
 * Each workspace as a card, with each account going there by its channel and what Accounts shows for it: its address,
 * or its Slack workspace's name. Its name stands in, in the plain face, only while nothing better is known.
 */
function WorkspaceCards({
  first,
  tenants,
  present,
}: {
  first: TenantAdoptV1;
  tenants: readonly TenantViewV1[];
  present: readonly Product[];
}) {
  const lists = useChannelLists(present);
  const lookUp = (name: string): { channel: Channel | null; detail: string | undefined } => {
    for (const channel of ORDER) {
      const list = lists[channel];
      const row = list.state === 'ready' ? list.value.find((each) => each.account === name) : undefined;
      if (row !== undefined) return { channel, detail: row.detail };
    }
    const platform =
      tenants.flatMap((tenant) => tenant.accounts).find((account) => account.name === name)?.platform ??
      /^[^/]+\/([a-z]+)/.exec(name)?.[1];
    return { channel: ORDER.find((channel) => channel === platform) ?? null, detail: undefined };
  };
  return (
    <div className="flex flex-col gap-(--cue-space-3)">
      {first.records.map((record) => {
        const accounts = first.stamps.filter((stamp) => stamp.word === record.word);
        return (
          <section
            key={record.word}
            aria-label={record.label}
            data-adopt-workspace={record.word}
            className="flex flex-col gap-(--cue-space-2) rounded-surface bg-surface-2 px-(--cue-space-4) py-(--cue-space-3)"
          >
            <div className="flex min-w-0 items-center gap-(--cue-space-3)">
              <TenantMark tenant={record} large />
              <span className="min-w-0 grow truncate font-medium text-fg">
                <UntrustedText text={record.label} />
              </span>
              <span data-slot="adopt-count" className="shrink-0 text-(length:--cue-text-label) text-fg-subtle">
                {ADOPT_COPY.accounts(accounts.length)}
              </span>
            </div>
            {accounts.length === 0 ? (
              <p className={`${UNDER_TILE} text-(length:--cue-text-label) text-fg-muted`}>{ADOPT_COPY.empty}</p>
            ) : (
              <ul
                aria-label={ADOPT_COPY.accountsIn(record.label)}
                className={`flex flex-col gap-(--cue-space-2) ${UNDER_TILE}`}
              >
                {accounts.map((account) => {
                  const { channel, detail } = lookUp(account.name);
                  return (
                    <li
                      key={account.name}
                      data-adopt-account={account.name}
                      className="flex min-w-0 items-center gap-(--cue-space-2)"
                    >
                      <Badge tone={channel === null ? QUIET : CHANNEL_TONE[channel]}>
                        {channel === null ? account.name.charAt(0).toUpperCase() || '·' : TABS[channel].title.charAt(0)}
                      </Badge>
                      {channel === null ? (
                        <span className="min-w-0 truncate text-fg">
                          <UntrustedText text={account.name} />
                        </span>
                      ) : (
                        <>
                          <span data-slot="adopt-channel" className="shrink-0 text-fg">
                            {TABS[channel].title}
                          </span>
                          <span className="min-w-0 truncate text-(length:--cue-text-label) text-fg-muted">
                            <UntrustedText text={detail ?? account.name} />
                          </span>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** Where adoption puts projects, targets and subscribers (WS30 step 3), and the workflows that cross (step 4). */
function Placed({ adopt, labelOf }: { adopt: EventsAdoptV1; labelOf: (word: string) => string }) {
  const unplaced = adopt.placed.filter((each) => each.how === 'unplaced');
  const listed = adopt.placed.filter((each) => each.how !== 'unplaced');
  const settled = listed.filter((each) => each.how !== 'disagreed').length;
  const C = ADOPT_COPY;
  return (
    <>
      {adopt.placed.length === 0 ? null : (
        <section aria-label={C.placedTitle} className="flex flex-col gap-(--cue-space-2)">
          <h3 className="font-semibold text-fg">{C.placedTitle}</h3>
          {settled === 0 ? null : (
            <p className="text-(length:--cue-text-label) text-fg-muted">{C.placedLine(settled)}</p>
          )}
          {listed.length === 0 ? null : (
            <ul className="flex flex-col gap-(--cue-space-2)">
              {listed.map((each) => (
                <li
                  key={`${each.kind}:${each.id}`}
                  data-adopt-placed={each.id}
                  className="flex flex-col gap-(--cue-space-1)"
                >
                  <span className="flex min-w-0 items-center gap-(--cue-space-2)">
                    <Badge tone={QUIET}>{C.kindMarks[each.kind]}</Badge>
                    <span className="min-w-0 shrink truncate font-medium text-fg">
                      <UntrustedText text={each.id} />
                    </span>
                    <span className="min-w-0 grow truncate text-(length:--cue-text-label) text-fg-subtle">
                      {C.kinds[each.kind]}
                    </span>
                    <WhereChip word={each.tenant} labelOf={labelOf} />
                  </span>
                  {each.how === 'disagreed' ? (
                    <span
                      data-adopt-disagreed={each.id}
                      className="ps-[calc(var(--cue-icon-md)+var(--cue-space-1)+var(--cue-space-2))] text-(length:--cue-text-label) text-fg-muted"
                    >
                      <UntrustedText text={C.disagreed(C.kinds[each.kind], each.id, labelOf(each.tenant))} />
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {unplaced.length === 0 ? null : (
            <div
              data-slot="adopt-unplaced"
              className="flex flex-col gap-(--cue-space-1) rounded-surface bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-3) text-fg"
            >
              <span className="font-medium">{C.unplaced}</span>
              <span>{C.unplacedLine}</span>
              <ul aria-label={C.unplaced} className="flex flex-col gap-(--cue-space-1)">
                {unplaced.map((each) => (
                  <li key={`${each.kind}:${each.id}`} data-adopt-unplaced={each.id} className="font-medium">
                    <UntrustedText text={`${C.kinds[each.kind]} ${each.id}`} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
      {adopt.crossing.length === 0 ? null : (
        <section
          aria-label={C.crossingTitle}
          className="flex flex-col gap-(--cue-space-1) rounded-surface bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-3) text-fg"
        >
          <h3 className="font-medium">{C.crossingTitle}</h3>
          <span className="text-(length:--cue-text-label) text-fg-muted">{C.crossingLine}</span>
          <ul className="flex flex-col gap-(--cue-space-1)">
            {adopt.crossing.map((each, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: one workflow can cross more than once, at one step.
              <li key={`${each.ruleId}:${index}`} data-adopt-crossing={each.ruleId}>
                <UntrustedText text={C.crossing(each.ruleId, C.reaches[each.kind] ?? each.kind, each.step)} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The Linear question, as pills: a workspace, or Decide later. Nothing chosen runs as Decide later does. */
function LinearChoice({
  tenants,
  chosen,
  onChoose,
}: {
  tenants: readonly TenantViewV1[];
  chosen: { into: string | null } | null;
  onChoose: (choice: { into: string | null }) => void;
}) {
  const id = useId();
  const pill = (key: string, on: boolean, label: ReactNode, into: string | null) => (
    <Button
      key={key}
      role="radio"
      aria-checked={on}
      variant={on ? 'primary' : 'secondary'}
      size="sm"
      className="rounded-full"
      onClick={() => onChoose({ into })}
    >
      {label}
    </Button>
  );
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-(--cue-space-2)">
      <h3 id={`${id}-title`} className="font-semibold text-fg">
        {ADOPT_COPY.linearTitle}
      </h3>
      <p className="text-fg-muted">{ADOPT_COPY.linearChoose}</p>
      <div role="radiogroup" aria-labelledby={`${id}-title`} className="flex flex-wrap gap-(--cue-space-2)">
        {tenants.map((tenant) =>
          pill(tenant.word, chosen?.into === tenant.word, <UntrustedText text={tenant.label} />, tenant.word),
        )}
        {pill('', chosen !== null && chosen.into === null, ADOPT_COPY.decideLater, null)}
      </div>
      <p className="text-(length:--cue-text-label) text-fg-subtle">{ADOPT_COPY.linearLater}</p>
    </section>
  );
}

/** The event service's half: the AI accounts it enables, what it places and what crosses, and the Linear key. */
function SecondHalf({
  second,
  tenants,
  labelOf,
  linear,
  onLinear,
}: {
  second: EventsAdoptV1;
  tenants: readonly TenantViewV1[];
  labelOf: (word: string) => string;
  linear: { into: string | null } | null;
  onLinear: (choice: { into: string | null }) => void;
}) {
  const C = ADOPT_COPY;
  return (
    <section aria-label={C.secondHalf} className="flex flex-col gap-(--cue-space-4)">
      {second.aiAccounts.length === 0 && second.jobs.length === 0 ? null : (
        <section aria-label={C.aiTitle} className="flex flex-col gap-(--cue-space-2)">
          <h3 className="font-semibold text-fg">{C.aiTitle}</h3>
          {second.aiAccounts.length === 0 ? null : (
            <>
              <p className="text-(length:--cue-text-label) text-fg-muted">{C.aiLine}</p>
              <ul className="flex flex-col gap-(--cue-space-2)">
                {second.aiAccounts.map((each) => (
                  <li
                    key={each.id}
                    data-adopt-ai={each.id}
                    className="flex min-w-0 flex-wrap items-center gap-(--cue-space-2)"
                  >
                    <Badge tone={QUIET}>{aiTile(each.id)}</Badge>
                    <span className="min-w-0 grow truncate font-medium text-fg">
                      <UntrustedText text={aiName(each.id)} />
                    </span>
                    {each.in.map((word) => (
                      <WhereChip key={word} word={word} labelOf={labelOf} />
                    ))}
                  </li>
                ))}
              </ul>
            </>
          )}
          {second.jobs.map((each) => (
            <p key={`${each.word}-${each.job}`} className="text-(length:--cue-text-label) text-fg-muted">
              <UntrustedText text={C.jobFills(each.job, labelOf(each.word), aiName(each.value))} />
            </p>
          ))}
        </section>
      )}
      <Placed adopt={second} labelOf={labelOf} />
      {second.linear === null ? null : 'needsChoice' in second.linear ? (
        <LinearChoice tenants={tenants} chosen={linear} onChoose={onLinear} />
      ) : (
        <section aria-label={C.linearTitle} className="flex flex-col gap-(--cue-space-2)">
          <h3 className="font-semibold text-fg">{C.linearTitle}</h3>
          <p className="text-fg">
            <UntrustedText text={C.linear(second.linear.organization, labelOf(second.linear.tenant))} />
          </p>
          <p data-slot="adopt-linear-teams" className="text-fg-muted">
            <UntrustedText text={C.linearTeams(second.linear.teams)} />
          </p>
        </section>
      )}
    </section>
  );
}

export function AdoptSheet({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined } = {}) {
  const bridge = useBridge();
  const { supported, reload, tenants, openSection } = useTenantView();
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const hasEvents = present.includes('events-daemon');
  // Only an installation read without the event service says there is nothing of its to place.
  const eventsAbsent = installation.state === 'ready' && !hasEvents;
  const [first, setFirst] = useState<TenantAdoptV1 | null>(null);
  const [second, setSecond] = useState<EventsAdoptV1 | null>(null);
  /** Whether the event service said, or could only say, that nothing else needs a place. */
  const [nothingRest, setNothingRest] = useState(false);
  const [linear, setLinear] = useState<{ into: string | null } | null>(null);
  const [firstDone, setFirstDone] = useState(false);
  /** Core's half as it ran, for the Done view's count. */
  const [firstRan, setFirstRan] = useState<TenantAdoptV1 | null>(null);
  const [done, setDone] = useState<AdoptDoneCounts | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [atTerminal, setAtTerminal] = useState(false);
  const looked = useRef(false);
  const popup = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!supported || looked.current) return;
    looked.current = true;
    void (async () => {
      if (!answered(ADOPT_ANSWERED_KEY)) {
        try {
          const result = await bridge.cli({ kind: 'tenantAdopt', dryRun: true });
          const read = result.status === 'ok' ? readTenantAdopt(result.data) : null;
          // Only a stamp to write is worth asking about: a workspace with no record already works.
          if (read !== null && read.stamps.length > 0) setFirst(read);
        } catch {
          // Not offered this time: the accounts already show under their name's word.
        }
      }
      if (!hasEvents) {
        if (eventsAbsent) setNothingRest(true);
        return;
      }
      if (answered(EVENTS_ADOPT_ANSWERED_KEY)) return;
      try {
        // The version the app already has, or the read of it already out: no read of its own (the owner, 2026-11-15).
        const version = await keptOrRead<string>(bridge, EVENTS_VERSION_READ);
        if (version.state !== 'ready' || !supports(version.value, 'tenants')) return;
        const result = await bridge.cli({ kind: 'eventsTenantAdopt', dryRun: true });
        const read = result.status === 'ok' ? readEventsAdopt(result.data) : null;
        if (read === null) return;
        if (eventsAdoptWaits(read)) setSecond(read);
        else setNothingRest(true);
      } catch {
        // Not offered this time: with the event service off, it is asked the next time the app opens.
      }
    })();
  }, [bridge, supported, hasEvents, eventsAbsent]);

  const close = () => {
    if (first !== null) keepAnswer(ADOPT_ANSWERED_KEY);
    if (second !== null) keepAnswer(EVENTS_ADOPT_ANSWERED_KEY);
    setFirst(null);
    setSecond(null);
    setFirstDone(false);
    setFirstRan(null);
    setDone(null);
  };
  const linearTenant = linear?.into ?? null;
  /** Core's half, then the event service's: each is safe to run again, so a refused second half leaves the first done. */
  const adopt = async () => {
    setBusy(true);
    setProblem(null);
    try {
      let ran = firstRan;
      if (first !== null && !firstDone) {
        const result = await bridge.cli({ kind: 'tenantAdopt', dryRun: false });
        if (result.status !== 'ok') {
          setProblem(failedWords(result));
          return;
        }
        keepAnswer(ADOPT_ANSWERED_KEY);
        ran = readTenantAdopt(result.data) ?? first;
        setFirstRan(ran);
        setFirstDone(true);
        await reload();
      }
      let placed: EventsAdoptV1 | null = null;
      if (second !== null) {
        const result = await bridge.cli({
          kind: 'eventsTenantAdopt',
          dryRun: false,
          ...(linearTenant === null ? {} : { linearTenant }),
        });
        if (result.status !== 'ok') {
          setProblem(`${ADOPT_COPY.secondNotDone} ${failedWords(result)}`);
          if (result.status === 'failed' && refusedAsUnattested(result.code)) setAtTerminal(true);
          return;
        }
        await reload();
        // A step that didn't finish says so, in the event service's words; what else it did stands.
        const finished = readEventsAdopt(result.data);
        if (finished !== null && finished.unfinished.length > 0) {
          setProblem(
            `${ADOPT_COPY.secondNotDone} ${finished.unfinished.map((each) => `${each.message} ${each.hint}`.trim()).join(' ')}`,
          );
          return;
        }
        keepAnswer(EVENTS_ADOPT_ANSWERED_KEY);
        placed = finished ?? second;
      }
      setDone(countsOf(first === null ? null : ran, placed));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  if (first === null && second === null) return null;
  const labelOf = (word: string) => tenants.find((tenant) => tenant.word === word)?.label ?? word;
  const nothingElse =
    second === null
      ? nothingRest
      : second.placed.length === 0 && second.linear === null && second.crossing.length === 0;
  const C = ADOPT_COPY;
  return (
    <Sheet.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Sheet.Content
        side="right"
        ref={popup}
        // It opens on its own, unasked: focus goes to the sheet, not to one of its buttons, so a stray Enter does nothing.
        initialFocus={popup}
        showCloseButton={false}
        backdropClassName={SCRIM}
        className="gap-0 overflow-hidden p-0 [--cue-style-overlay-ground:var(--cue-surface-1)]"
      >
        <header className="flex flex-col gap-(--cue-space-2) border-surface-2 border-b px-(--cue-space-6) pt-(--cue-space-6) pb-(--cue-space-4)">
          <div className="flex items-center gap-(--cue-space-2)">
            <Sheet.Title className="min-w-0 grow">{done === null ? C.title : C.doneTitle}</Sheet.Title>
            <PageHelp title={ADOPT_HELP.title} help={ADOPT_HELP} label={C.about} />
            <Sheet.Close render={<IconButton aria-label={C.close} icon={X} size="sm" />} />
          </div>
          <Sheet.Description>{done === null ? C.line : C.doneSub}</Sheet.Description>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-(--cue-space-4) overflow-y-auto px-(--cue-space-6) py-(--cue-space-4)">
          {done !== null ? (
            <div role="status" className="flex flex-col items-start gap-(--cue-space-2) py-(--cue-space-3)">
              <span
                aria-hidden="true"
                className="flex size-control-lg items-center justify-center rounded-full bg-(--cue-ok-soft) text-ok"
              >
                <Check className="size-(--cue-icon-md)" />
              </span>
              <h3 className="font-semibold text-(length:--cue-text-emphasis) text-fg">{C.done}</h3>
              <p className="text-fg-muted">{C.doneLine(done)}</p>
              {onScreen === undefined ? null : (
                <Link
                  render={<button type="button" />}
                  className="font-medium text-accent"
                  onClick={() => {
                    close();
                    openSection({ kind: 'main' });
                    onScreen('workspace');
                  }}
                >
                  {C.seeWorkspaces}
                  <span aria-hidden="true"> ›</span>
                </Link>
              )}
            </div>
          ) : (
            <>
              {first === null ? null : firstDone ? (
                <p role="status" className="text-fg-muted">
                  {C.firstDone}
                </p>
              ) : (
                <>
                  <WorkspaceCards first={first} tenants={tenants} present={present} />
                  {first.disagreements.map((each) => (
                    <p key={each.name} className="text-(length:--cue-text-label) text-fg-muted">
                      <UntrustedText text={C.kept(each.name, each.stamp, each.word)} />
                    </p>
                  ))}
                </>
              )}
              {second === null ? null : (
                <SecondHalf second={second} tenants={tenants} labelOf={labelOf} linear={linear} onLinear={setLinear} />
              )}
              {nothingElse ? <p className="text-(length:--cue-text-label) text-fg-subtle">{C.nothingElse}</p> : null}
            </>
          )}
          {problem === null ? null : (
            <p role="alert" className="text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
          {atTerminal ? (
            <DoInTerminal
              command={{
                kind: 'atTerminal',
                call: {
                  kind: 'eventsTenantAdopt',
                  dryRun: false,
                  ...(linearTenant === null ? {} : { linearTenant }),
                },
              }}
              onDone={close}
            />
          ) : null}
        </div>
        <Sheet.Footer className="border-surface-2 border-t px-(--cue-space-6) py-(--cue-space-4)">
          {done === null ? (
            <>
              <Button variant="ghost" disabled={busy} onClick={close}>
                {C.notNow}
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void adopt()}>
                {C.yes}
              </Button>
            </>
          ) : (
            <Button variant="primary" onClick={close}>
              {C.close}
            </Button>
          )}
        </Sheet.Footer>
      </Sheet.Content>
    </Sheet.Root>
  );
}
