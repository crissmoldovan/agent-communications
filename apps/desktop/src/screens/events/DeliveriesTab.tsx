/**
 * Deliveries' list (owner feedback 0.32.0, §3.5; the screens rework, design 2026-11-16, board `deliveries.html`): each
 * delivery a workflow made, newest first, as a calm row — "workflow → where it went" and when; its channel, its account
 * and its tries; how it stands, as a dot and a word. A row opens the delivery's page beside the list (`DeliveryDetail`).
 *
 * The list header is the board's one row (L2): the title, and at its right a chip while the list is narrowed to one
 * workflow's, and one Show menu — All, Waiting, Will try again, Failed, Delivered, each with its count, and, apart, the
 * dry-run log. All and the states count only real deliveries, so each count is the rows its choice shows (W4); the
 * dry-run log holds a workflow's tries in dry run, and a dry run whose entry is gone keeps its row, folded under
 * "<n> removed after 24 hours".
 *
 * A next try is said only while a delivery waits to be tried, and only as a positive time (`nextTry`): the owner saw
 * "next try 1970" on every delivered row, where the event service had left 0. No raw id shows on a row (W1): an account
 * no list names is left out of its line, and a delivery's id is behind its page's ⋯.
 *
 * From 0.36.0 a delivery a workflow run made carries Its run beside its row, which opens that run's page.
 */
import { Button, Chip, Link, Panel } from '@cueplusplus/ui';
import { ChevronRight, Send, X } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { productLabel } from '../../components/ApprovalCard.tsx';
import { inWords } from '../../components/EventServiceSettings.tsx';
import { ListDetail } from '../../components/ListDetail.tsx';
import { ListItem, ListItems, type MarkTone, NothingOpen, RowLines, StatusMark } from '../../components/ListItems.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { MenuButton, type MenuGroup } from '../../components/MenuButton.tsx';
import { useCloseHelp } from '../../components/PageHelp.tsx';
import { PageEmpty, PageError, RowsSkeleton } from '../../components/PageStates.tsx';
import { isSlow, ReadProblem } from '../../components/ScreenState.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { Screen } from '../../copy.ts';
import {
  type DeliveryRow,
  deliveryGroup,
  dryRunRemoved,
  runOfDelivery,
  stateWords,
  waitingForSession,
} from '../../events-deliveries.ts';
import { channelOf, currentVersion, dryRunOnly, workflowInView } from '../../events-rules.ts';
import { useNavigate } from '../../navigation.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { DeliveryDetail } from './DeliveryDetail.tsx';
import { type EventsLists, type EventsNav, readVersions } from './lists.ts';
import { Short } from './parts.tsx';
import { documentOf, madeAtOf, targetOf, whereItWent } from './targets.ts';

/** The list's words (board `deliveries.html`), in sentence case. */
export const DELIVERIES_COPY = {
  // In the page's help since 0.37 (`DELIVERIES_HELP` in `Deliveries.tsx`), with how to use the page.
  intro:
    'A delivery is one match a workflow passed on: to the Queue, an agent session, Linear, a webhook, or the dry-run log.',
  show: 'Show',
  filters: {
    all: 'All',
    waiting: 'Waiting',
    trying: 'Will try again',
    session: 'Waiting for a session',
    failed: 'Failed',
    done: 'Delivered',
    cancelled: 'Cancelled',
    expired: 'Expired',
    dryRun: 'Dry-run log',
  },
  /** The Show menu's name for a screen reader: what it shows now. */
  showLabel: (chosen: string) => `Show: ${chosen}`,
  inDryRun:
    "each match is written to the dry-run log instead of being sent anywhere. Agents can't read it through their tools; one with a terminal, such as Claude Code, runs commands as you and can.",
  openLog: 'Open the dry-run log ›',
  removed: 'Removed',
  inTheLog: 'In the log',
  reach: {
    title: 'Something reached your agent?',
    intro: "A workflow's match goes to one of these. Two are meant for an agent; the dry-run log is meant for you.",
    forAgent: 'An agent sees it',
    forYou: 'For you',
    queue: 'The Queue',
    queueWhat: 'Items an agent works through, one at a time.',
    queueLink: 'Open Active work ›',
    session: 'A session',
    sessionWhat: 'A workflow that hands the message to an agent session claude-stream runs on this Mac.',
    sessionLink: 'Settings → Integrations ›',
    log: 'The dry-run log',
    logWhat:
      "For trying a workflow out. Nothing is sent. An agent with a terminal can read it as you can; its tools can't.",
    others: 'A workflow can also add a Linear issue or call a webhook. Neither reaches an agent here.',
  },
  empty: 'No deliveries yet',
  toWorkflows: 'Open Workflows',
  unreadable: 'Deliveries couldn’t be read',
  noneHere: 'No deliveries here.',
  /** The chip of a list narrowed to one workflow's: its × shows every workflow's. */
  showAll: (rule: string) => `Show every workflow’s deliveries, not only ${rule}’s`,
  // What the list holds and keeps, in the page's help since the screen text design (2026-11-13).
  kept: 'Kept',
  keptLines: [
    'The list shows the 100 most recent deliveries; the events CLI and MCP list every one.',
    'The dry-run log keeps each entry 24 hours, then deletes it. A dry run whose entry is gone keeps its row, folded at the end of the list.',
  ],
  itsRun: 'Its run',
  itsRunLabel: 'Open the run that made this delivery',
  // A workflow's page, its Deliveries part (sub-navigation design, board `Workflow`).
  newest: 'The newest',
  // Beside the list while no delivery is open (the owner, 2026-11-13: a list and its detail, everywhere).
  nothingOpen: 'Choose a delivery',
  list: 'Deliveries',
} as const;

/** `<rule> is in dry-run:`, or `<a> and <b> are in dry-run:`. */
export function inDryRunLead(rules: readonly string[]): string {
  return `${inWords(rules)} ${rules.length === 1 ? 'is' : 'are'} in dry-run:`;
}

/** `<n> removed after 24 hours` */
export function removedLine(count: number): string {
  return `${count} removed after 24 hours`;
}

/** The most deliveries the list shows; the CLI and MCP list every one. */
const SHOWN = 100;

/**
 * What a delivery is under (board `deliveries.html`): one state's choice, or the dry-run log. Each delivery is under one
 * at most, so All's count is the states' sum; one in a state this release does not know is under All alone.
 */
export type DeliveryShow = 'waiting' | 'trying' | 'session' | 'failed' | 'done' | 'cancelled' | 'expired' | 'dryRun';

/** What Show narrows the list to: All, one state's, or the dry-run log. Kept by the screen, so its help can choose. */
export type DeliveriesFilter = 'all' | DeliveryShow;

/** The states' choices, in the menu's order; those after Failed only while one is there. */
const STATES: readonly DeliveryShow[] = ['waiting', 'trying', 'session', 'failed', 'done', 'cancelled', 'expired'];
/** Offered always; the rest only while a delivery is under them, or one is chosen. */
const ALWAYS: ReadonlySet<DeliveryShow> = new Set(['waiting', 'trying', 'failed', 'done']);

/** Where a delivery went, by its kind: as the list says it, or as its rule version's document does. */
function kindOf(lists: EventsLists, row: DeliveryRow): string | null {
  return row.targetKind ?? targetOf(lists, row)?.kind ?? null;
}

/** The choice a delivery is under: the dry-run log for a dry run's, else its state's; null for a state not known. */
export function showOf(lists: EventsLists, row: DeliveryRow): DeliveryShow | null {
  if (kindOf(lists, row) === 'dry-run') return 'dryRun';
  if (waitingForSession(row)) return 'session';
  switch (row.state) {
    case 'queued':
      return 'waiting';
    case 'retention-expired':
      return 'expired';
    case 'cancelled':
    case 'in-flight-at-disable':
    case 'in-flight-at-account-removal':
      return 'cancelled';
    case 'delivered':
      return 'done';
    default: {
      const group = deliveryGroup(row);
      return group === 'trying' ? 'trying' : group === 'failed' ? 'failed' : null;
    }
  }
}

/** Whether a delivery is under `filter`: All holds every delivery but the dry-run log's. */
function under(lists: EventsLists, row: DeliveryRow, filter: DeliveriesFilter): boolean {
  const show = showOf(lists, row);
  return filter === 'all' ? show !== 'dryRun' : show === filter;
}

/** Whether a dry run's entry has left the log (`dryRunRemoved`), by its target's own retention. */
function removedFromLog(lists: EventsLists, row: DeliveryRow, now: number): boolean {
  return dryRunRemoved({ ...row, kind: kindOf(lists, row) }, targetOf(lists, row)?.retentionMs ?? null, now);
}

/** The rules that are on and only write to the dry-run log, by id, as the Rules tab reads them; one rule's, when asked. */
function rulesInDryRun(
  lists: EventsLists,
  only: string | null,
  showsAccount: (accountId: string | null) => boolean,
): string[] {
  if (lists.rules.state !== 'ready') return [];
  return lists.rules.value
    .filter((rule) => rule.status === 'on' && (only === null || rule.id === only))
    .filter((rule) => {
      const versions = readVersions(lists, rule.id);
      const document = versions === null ? null : (currentVersion(versions)?.document ?? null);
      // Only this workspace's, as the rows are (screen audit 2026-11-16: it named another workspace's workflow).
      return versions !== null && dryRunOnly(document) && workflowInView(document, showsAccount);
    })
    .map((rule) => rule.id);
}

/** An account by the name the person gave it; null where no list names it, so its id never shows (W1). */
export function accountWords(lists: EventsLists, accountId: string | null): string | null {
  if (accountId === null) return null;
  return lists.names.get(accountId)?.alias ?? null;
}

/** Its tries in a few words, for a row's quiet line and its page's: "try 3 of 5", "5 tries". */
export function triesWords(lists: EventsLists, row: DeliveryRow): string | null {
  if (row.attempts === 0) return null;
  const limit = targetOf(lists, row)?.retryLimit ?? null;
  if (row.state === 'retryable' || row.state === 'disclosing')
    return limit === null
      ? `tried ${row.attempts} ${row.attempts === 1 ? 'time' : 'times'}`
      : `try ${row.attempts} of ${limit}`;
  if (row.state === 'dead-lettered') return `${row.attempts} ${row.attempts === 1 ? 'try' : 'tries'}`;
  return null;
}

/** A row's quiet line: its channel, its account by name, and its tries while they matter. */
function rowFacts(lists: EventsLists, row: DeliveryRow): string {
  const channel = channelOf(documentOf(lists, row));
  return [
    channel === null ? null : productLabel(channel),
    accountWords(lists, row.accountId),
    waitingForSession(row) ? null : triesWords(lists, row),
  ]
    .filter((fact): fact is string => fact !== null)
    .join(' · ');
}

/** A delivery's state as a dot and a word: a dry run's is In the log, or Removed once its entry is gone. */
export function markOf(lists: EventsLists, row: DeliveryRow, removed = false): { words: string; tone: MarkTone } {
  const kind = kindOf(lists, row);
  if (kind === 'dry-run' && row.state === 'delivered')
    return removed
      ? { words: DELIVERIES_COPY.removed, tone: 'neutral' }
      : { words: DELIVERIES_COPY.inTheLog, tone: 'accent' };
  const { words, tone } = stateWords({ state: row.state, targetKind: kind, lastErrorCode: row.lastErrorCode });
  return { words, tone: markTone(tone) };
}

/**
 * One delivery's row (the owner, 2026-11-14: rows "difficult to read"): where it went and when, on the first line; its
 * channel, account and tries, and how it stands, quieter, on the second. The whole row opens its page, when its id is one
 * the allow-list takes, marked while it is open; the run that made it sits beside it.
 */
function DeliveryLine({
  row,
  lists,
  removed = false,
  current = false,
  onOpen,
  onRun,
}: {
  row: DeliveryRow;
  lists: EventsLists;
  /** A dry run whose entry has left the log: its row stays, and says so. */
  removed?: boolean;
  /** The delivery open beside the list. */
  current?: boolean;
  onOpen: () => void;
  /** Opens the run that made it (0.36.0), when one did. */
  onRun?: ((runId: string) => void) | undefined;
}) {
  const { words, tone } = markOf(lists, row, removed);
  const made = madeAtOf(lists, row);
  const run = lists.runs === 'off' || lists.runs.state !== 'ready' ? null : runOfDelivery(row, lists.runs.value);
  return (
    <ListItem
      current={current}
      onOpen={onOpen}
      disabled={!row.openable}
      data-delivery={row.id}
      // Its run sits beside the row, never inside it: the row is a button of its own.
      aside={
        run === null || onRun === undefined ? undefined : (
          <Button
            size="sm"
            variant="ghost"
            data-run-of={row.id}
            aria-label={DELIVERIES_COPY.itsRunLabel}
            onClick={() => onRun(run)}
          >
            {DELIVERIES_COPY.itsRun}
          </Button>
        )
      }
    >
      <RowLines
        title={
          <span data-slot="delivery-title">
            <UntrustedText text={`${row.ruleId} → ${whereItWent(lists, row)}`} />
          </span>
        }
        when={
          made === null ? null : (
            <span data-slot="made-at">
              <Short at={made} />
            </span>
          )
        }
        meta={
          <span data-slot="delivery-facts">
            <UntrustedText text={rowFacts(lists, row)} />
          </span>
        }
        status={<StatusMark tone={tone}>{words}</StatusMark>}
      />
    </ListItem>
  );
}

/** A state's chip tone, as a row's mark draws it. */
function markTone(tone: string): MarkTone {
  return tone === 'ok' || tone === 'warn' || tone === 'danger' || tone === 'info' || tone === 'accent'
    ? tone
    : 'neutral';
}

/** The newest first, by when each was made; one made at an unknown time by its expiry, as the list always sorted. */
function newestFirst(lists: EventsLists, rows: readonly DeliveryRow[]): DeliveryRow[] {
  const key = (row: DeliveryRow) => madeAtOf(lists, row) ?? row.expiresAt ?? Number.NEGATIVE_INFINITY;
  return [...rows].sort((a, b) => key(b) - key(a));
}

/** How many a workflow's page lists: the newest, problems first; Deliveries lists every one. */
const NEWEST = 6;

/**
 * A workflow's newest deliveries, problems first (sub-navigation design, board `Workflow`): its page's Deliveries part.
 * A row opens the delivery's page, on Deliveries.
 */
export function NewestDeliveries({ ruleId, lists, nav }: { ruleId: string; lists: EventsLists; nav: EventsNav }) {
  const id = useId();
  const { deliveries } = lists;
  if (deliveries.state === 'loading') return <LoadingRows rows={2} />;
  if (deliveries.state === 'error') return <ReadProblem value={deliveries} />;
  const sorted = newestFirst(
    lists,
    deliveries.value.filter((row) => row.ruleId === ruleId),
  );
  if (sorted.length === 0) return null;
  const shown = [
    ...sorted.filter((row) => deliveryGroup(row) === 'failed'),
    ...sorted.filter((row) => deliveryGroup(row) !== 'failed'),
  ].slice(0, NEWEST);
  return (
    <section aria-labelledby={id} className="flex flex-col gap-(--cue-space-2)">
      <div className="flex flex-wrap items-baseline gap-x-(--cue-space-3) px-(--cue-space-1)">
        <h4 id={id} className="font-semibold text-fg">
          {DELIVERIES_COPY.newest}
        </h4>
      </div>
      <Panel className="p-(--cue-space-1)">
        <ListItems>
          {shown.map((row) => (
            <DeliveryLine key={row.id} row={row} lists={lists} onOpen={() => nav.openDelivery(row.id)} />
          ))}
        </ListItems>
      </Panel>
    </section>
  );
}

/** One place a match can go, who it is meant for, and the way to it. */
function Way({ name, who, what, link }: { name: string; who: 'agent' | 'you'; what: string; link: ReactNode }) {
  return (
    <div className="flex flex-col gap-(--cue-space-1) border-border border-t pt-(--cue-space-3)">
      <div className="flex items-center gap-(--cue-space-2)">
        <span className="min-w-0 flex-1 font-medium text-fg">{name}</span>
        <Chip tone={who === 'agent' ? 'ok' : 'neutral'}>
          {who === 'agent' ? DELIVERIES_COPY.reach.forAgent : DELIVERIES_COPY.reach.forYou}
        </Chip>
      </div>
      <span className="text-fg-muted">{what}</span>
      {link}
    </div>
  );
}

/**
 * A way to another place, as a link; none where the screen was shown without the shell, which has nowhere to go. It
 * stands in the page's help: the sheet closes first.
 */
function WayLink({ label, onClick }: { label: string; onClick: (() => void) | null }) {
  const closeHelp = useCloseHelp();
  if (onClick === null) return null;
  return (
    <div>
      <Link
        variant="underline"
        render={<button type="button" />}
        onClick={() => {
          closeHelp();
          onClick();
        }}
      >
        {label}
      </Link>
    </div>
  );
}

/**
 * Something reached your agent? (the board's side note; in the page's help since the sub-navigation design): where a
 * rule's match can reach an agent — the Queue, which an agent works through, and a session, which a rule hands the
 * message to — and the dry-run log, which is the person's. Its title is the help's heading for it.
 */
export function ReachedYourAgent({
  onScreen,
  onOpenLog,
}: {
  onScreen: ((screen: Screen) => void) | undefined;
  onOpenLog: () => void;
}) {
  const navigate = useNavigate();
  const { reach } = DELIVERIES_COPY;
  return (
    <div data-slot="reached-your-agent" className="flex flex-col gap-(--cue-space-3)">
      <p className="text-fg-muted">{reach.intro}</p>
      <Way
        name={reach.queue}
        who="agent"
        what={reach.queueWhat}
        link={<WayLink label={reach.queueLink} onClick={onScreen === undefined ? null : () => onScreen('queue')} />}
      />
      <Way
        name={reach.session}
        who="agent"
        what={reach.sessionWhat}
        link={
          <WayLink
            label={reach.sessionLink}
            onClick={navigate === null ? null : () => navigate({ screen: 'settings', section: 'integrations' })}
          />
        }
      />
      <Way
        name={reach.log}
        who="you"
        what={reach.logWhat}
        link={<WayLink label={DELIVERIES_COPY.openLog} onClick={onOpenLog} />}
      />
      <p className="text-(length:--cue-text-label) text-fg-muted">{reach.others}</p>
    </div>
  );
}

/** The deliveries in view, narrowed to one workflow's where the screen is: null while the list is still read. */
function useDeliveryRows(lists: EventsLists, nav: EventsNav) {
  const { showsAccount } = useTenantView();
  const { deliveries } = lists;
  const rows = deliveries.state === 'ready' ? deliveries.value.filter((row) => showsAccount(row.accountId)) : null;
  const ofRule =
    rows === null ? [] : nav.deliveriesOf === null ? rows : rows.filter((row) => row.ruleId === nav.deliveriesOf);
  const count = (each: DeliveriesFilter) => ofRule.filter((row) => under(lists, row, each)).length;
  const dryRun = rulesInDryRun(lists, nav.deliveriesOf, showsAccount);
  return { rows, ofRule, count, dryRun };
}

/**
 * The list header's right end (L2, board `deliveries.html`): a chip while the list is narrowed to one workflow's, its ×
 * widening it again; and Show, one menu labelled by its choice and its count, the dry-run log apart under a line. Nothing
 * while there is nothing to narrow.
 */
export function DeliveriesShow({
  lists,
  nav,
  filter,
  onFilter,
}: {
  lists: EventsLists;
  nav: EventsNav;
  filter: DeliveriesFilter;
  onFilter: (filter: DeliveriesFilter) => void;
}) {
  const { rows, count, dryRun } = useDeliveryRows(lists, nav);
  if (rows === null || rows.length === 0) return null;
  const states = STATES.filter((each) => ALWAYS.has(each) || count(each) > 0 || filter === each);
  const withLog = count('dryRun') > 0 || dryRun.length > 0 || filter === 'dryRun';
  const groups: MenuGroup[] = [
    {
      items: (['all', ...states] as const).map((each) => ({
        id: each,
        label: DELIVERIES_COPY.filters[each],
        count: count(each),
        warn: each === 'failed' && count(each) > 0,
        checked: filter === each,
      })),
    },
    ...(withLog
      ? [
          {
            items: [
              {
                id: 'dryRun',
                label: DELIVERIES_COPY.filters.dryRun,
                count: count('dryRun'),
                checked: filter === 'dryRun',
              },
            ],
          },
        ]
      : []),
  ];
  const chosen = DELIVERIES_COPY.filters[filter];
  return (
    <span data-slot="deliveries-show" className="flex min-w-0 items-center gap-(--cue-space-2)">
      {nav.deliveriesOf === null ? null : (
        <span
          data-slot="workflow-chip"
          className="inline-flex h-control-sm min-w-0 shrink items-center gap-(--cue-space-1) rounded-control bg-(--cue-accent-soft) pr-(--cue-space-1) pl-(--cue-space-3) text-(length:--cue-text-ui) text-fg"
        >
          <span className="min-w-0 truncate">
            <UntrustedText text={nav.deliveriesOf} />
          </span>
          <button
            type="button"
            aria-label={DELIVERIES_COPY.showAll(nav.deliveriesOf)}
            onClick={() => nav.showDeliveriesOf(null)}
            className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent p-0 text-fg-muted hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <X aria-hidden="true" className="size-3" />
          </button>
        </span>
      )}
      <span className="flex shrink-0">
        <MenuButton
          label={chosen}
          count={count(filter)}
          ariaLabel={DELIVERIES_COPY.showLabel(chosen)}
          groups={groups}
          align="end"
          onPick={(id) => onFilter(id as DeliveriesFilter)}
        />
      </span>
    </span>
  );
}

/**
 * The list of deliveries, a column of its own, and beside it the delivery open (the owner, 2026-11-13: a list and its
 * detail, everywhere): the rows under the header, and the list as it was while deliveries open and close. Show's choice is
 * the screen's (`filter`), so the help's Open the dry-run log can make it; Show itself is in the header's title row
 * (`DeliveriesShow`). No delivery at all is the page's one empty state; a list that could not be read its error state.
 */
export function DeliveriesTab({
  lists,
  nav,
  filter,
  onScreen,
}: {
  lists: EventsLists;
  nav: EventsNav;
  filter: DeliveriesFilter;
  onScreen?: ((screen: Screen) => void) | undefined;
}) {
  const [showRemoved, setShowRemoved] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const { deliveries } = lists;
  const { rows, ofRule } = useDeliveryRows(lists, nav);
  const now = Date.now();
  const listed = newestFirst(
    lists,
    ofRule.filter((row) => under(lists, row, filter)),
  );
  // A dry run whose entry has left the log keeps its row, folded at the end.
  const removed = listed.filter((row) => removedFromLog(lists, row, now));
  const matching = listed.filter((row) => !removedFromLog(lists, row, now));
  const shown = matching.slice(0, SHOWN);
  const none = rows !== null && rows.length === 0;
  const retry = async () => {
    setRetrying(true);
    try {
      await lists.reloadDeliveries();
    } finally {
      setRetrying(false);
    }
  };
  // None at all, or none read: one state in the page (L6), with no list column beside an empty page.
  const pageState =
    nav.delivery !== null ? undefined : deliveries.state === 'error' && !isSlow(deliveries) ? (
      <PageError
        title={DELIVERIES_COPY.unreadable}
        reason={<UntrustedText text={deliveries.message} />}
        onRetry={() => void retry()}
        retrying={retrying}
      />
    ) : none ? (
      <PageEmpty
        icon={Send}
        title={DELIVERIES_COPY.empty}
        actions={
          onScreen === undefined ? null : (
            <Button size="sm" variant="primary" onClick={() => onScreen('workflows')}>
              {DELIVERIES_COPY.toWorkflows}
            </Button>
          )
        }
      />
    ) : undefined;
  return (
    <ListDetail
      label={DELIVERIES_COPY.list}
      detail={
        nav.delivery === null ? null : <DeliveryDetail key={nav.delivery} id={nav.delivery} lists={lists} nav={nav} />
      }
      placeholder={<NothingOpen title={DELIVERIES_COPY.nothingOpen} />}
      onBack={() => nav.openDelivery(null)}
      busy={deliveries.state === 'loading'}
      empty={pageState}
    >
      {deliveries.state === 'loading' ? (
        <RowsSkeleton rows={6} />
      ) : deliveries.state === 'error' ? (
        <ReadProblem value={deliveries} />
      ) : shown.length === 0 && removed.length === 0 ? (
        <p className="m-0 px-(--cue-space-3) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
          {DELIVERIES_COPY.noneHere}
        </p>
      ) : (
        <ListItems label={DELIVERIES_COPY.list}>
          {shown.map((row) => (
            <DeliveryLine
              key={row.id}
              row={row}
              lists={lists}
              current={row.id === nav.delivery}
              onOpen={() => nav.openDelivery(row.id)}
              onRun={(run) => nav.openRun(run)}
            />
          ))}
          {removed.length === 0 ? null : (
            <li className="flex flex-col gap-(--cue-space-1)">
              <button
                type="button"
                data-slot="removed-fold"
                aria-expanded={showRemoved}
                onClick={() => setShowRemoved(!showRemoved)}
                className="flex w-full cursor-pointer items-center gap-(--cue-space-3) rounded-control border-0 bg-transparent p-(--cue-space-2) text-left hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <ChevronRight
                  aria-hidden="true"
                  className={`size-(--cue-icon-sm) shrink-0 text-fg-muted transition-transform ${showRemoved ? 'rotate-90' : ''}`}
                />
                <span className="min-w-0 flex-1 font-medium text-fg-muted">{removedLine(removed.length)}</span>
              </button>
              {showRemoved ? (
                <ListItems>
                  {removed.map((row) => (
                    <DeliveryLine
                      key={row.id}
                      row={row}
                      lists={lists}
                      removed
                      current={row.id === nav.delivery}
                      onOpen={() => nav.openDelivery(row.id)}
                    />
                  ))}
                </ListItems>
              ) : null}
            </li>
          )}
        </ListItems>
      )}
    </ListDetail>
  );
}
