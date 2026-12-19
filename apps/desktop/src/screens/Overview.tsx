/**
 * Overview (screens rework design 2026-11-16, §6; board `overview.html`): what waits for the person, each count a tile
 * that opens its list — Approvals waiting opens Approvals; Waiting for you and In progress open Active work at those
 * views — each saying the very number its list does (W4). Above them, while anything is left to set up, the set-up
 * strip with the next step; under them, only when something is wrong, Needs a look, whose rows open Settings → Health or
 * Updates. While the event service is stopped, the screen's banner says so.
 */
import { Button, Skeleton } from '@cueplusplus/ui';
import { ChevronRight } from 'lucide-react';
import { DEFAULT_WHEN, sessionsWorking, shownWork, workCounts } from '../active-work.ts';
import type { DoctorProduct, DoctorView } from '../cli-types.ts';
import { productLabel, readApprovals } from '../components/ApprovalCard.tsx';
import { type MarkTone, StatusMark } from '../components/ListItems.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { BANNER_COPY } from '../components/ServiceBanner.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { COPY, needsLine, type Screen } from '../copy.ts';
import { type Loadable, useAppData } from '../data.tsx';
import { GATES, supports } from '../gates.ts';
import { PRODUCTS } from '../ipc.ts';
import { type Destination, NavigationProvider, useNavigate } from '../navigation.tsx';
import { useActiveWork } from './ActiveWork.tsx';
import { ScreenFrame } from './Screen.tsx';
import { isQueueProblem, useQueueWaiting } from './tenant/queue-in-view.ts';
import { type SetUpItem, setUpItems } from './tenant/set-up.ts';
import { useTenantView } from './tenant/TenantProvider.tsx';
import { useAiAccountList } from './tenant/use-ai-accounts.ts';
import { useSetUpHere } from './tenant/use-set-up.ts';

export const OVERVIEW_COPY = {
  title: 'Overview',
  approvals: 'Approvals waiting',
  waiting: 'Waiting for you',
  progress: 'In progress',
  nothingYes: 'Nothing waits for your yes',
  nothingWaits: 'Nothing waits',
  nothingRunning: 'Nothing running',
  /** Under Waiting for you, when both wait: "3 open · 2 nobody took". */
  openAndLate: (open: number, late: number, cut: boolean) => `${open}${cut ? '+' : ''} open · ${late} nobody took`,
  elsewhere: (count: number) => (count === 1 ? '1 from another workspace' : `${count} from other workspaces`),
  working: (count: number) => (count === 1 ? '1 session working' : `${count} sessions working`),
  unreadable: 'Could not be read',
  needsLook: 'Needs a look',
  health: 'Health',
  updates: 'Updates',
  warnings: (product: string, count: number) => `${product} has ${count} ${count === 1 ? 'warning' : 'warnings'}`,
  failing: (product: string, count: number) => `${product} has ${count} failing ${count === 1 ? 'check' : 'checks'}`,
  notHealthy: (product: string) => `${product} is not healthy`,
  couldNotCheck: (product: string) => `${product} could not be checked`,
  ready: (version: string) => `${version} is ready to install`,
  setUp: (name: string, done: number, of: number) => `${name} · ${done} of ${of} set up`,
  workspaces: 'Your workspaces',
  setUpJudging: 'Set up judging',
  connectLinear: 'Connect Linear',
  openSettings: 'Open settings',
  /** A tile's name for a screen reader, with what it opens. */
  opens: (label: string) => `${label}: open the list`,
} as const;

/** The page's help (0.37 design §1): what Overview is for, and how to read it. */
export const OVERVIEW_HELP: PageHelpContent = {
  what: [
    'What waits for you on this Mac: approvals, what waits in Active work, and the work in progress. Each tile opens its list.',
  ],
  steps: [
    'Approvals waiting opens Approvals. Waiting for you and In progress open Active work at those views; Waiting for you is the count beside Active work in the sidebar.',
    'While something is left to set up in the workspace, a strip above the tiles says what, and its next step.',
    'Needs a look shows only when something is wrong: a part with warnings opens Settings → Health, and a release to install opens Settings → Updates.',
  ],
};

export function Overview({ onScreen }: { onScreen?: (screen: Screen) => void }) {
  return (
    <ScreenFrame filtered title={OVERVIEW_COPY.title} help={OVERVIEW_HELP} service={BANNER_COPY.consequences.overview}>
      <NavigationProvider onScreen={onScreen}>
        <div className="flex flex-col gap-(--cue-space-5)">
          <SetUpStrip onScreen={onScreen} />
          <Tiles onScreen={onScreen} />
          <NeedsALook />
        </div>
      </NavigationProvider>
    </ScreenFrame>
  );
}

// ── The tiles ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A tile's number and the line under it, or a placeholder while it is read, or that it could not be read. */
type Reading =
  | { state: 'loading' }
  | { state: 'ready'; count: string; zero: boolean; sub: string | null }
  | {
      state: 'error';
      message: string;
    };

/**
 * One tile (board `overview.html`): its name with a chevron, its number large, a short line under it; the whole tile
 * opens its list.
 */
function Tile({ label, reading, onOpen }: { label: string; reading: Reading; onOpen?: (() => void) | undefined }) {
  const zero = reading.state === 'ready' && reading.zero;
  return (
    <button
      type="button"
      data-slot="overview-tile"
      data-tile={label}
      aria-label={reading.state === 'ready' ? `${label}: ${reading.count}` : label}
      disabled={onOpen === undefined}
      onClick={onOpen}
      className="flex min-w-0 cursor-pointer flex-col items-stretch gap-(--cue-space-1) rounded-surface border border-transparent bg-surface-1 px-(--cue-space-5) py-(--cue-space-4) text-left text-fg shadow-sm transition-colors duration-fast hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:hover:border-transparent"
    >
      <span className="flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
        {label}
        <ChevronRight aria-hidden="true" className="ml-auto size-icon-sm text-fg-subtle" />
      </span>
      {reading.state === 'loading' ? (
        <span role="status" aria-label={COPY.loading} className="flex flex-col gap-(--cue-space-2) py-(--cue-space-1)">
          <Skeleton aria-hidden="true" className="h-7 w-10" />
          <Skeleton aria-hidden="true" className="h-2.5 w-3/5" />
        </span>
      ) : reading.state === 'error' ? (
        <span
          role="alert"
          className="min-w-0 break-words text-(length:--cue-text-ui) text-danger"
          data-slot="tile-problem"
        >
          <UntrustedText text={reading.message} />
        </span>
      ) : (
        <>
          <span
            data-slot="tile-reading"
            className={`font-semibold text-(length:--cue-text-title) tabular-nums leading-tight ${zero ? 'text-fg-subtle' : 'text-fg'}`}
          >
            {reading.count}
          </span>
          {reading.sub === null ? null : (
            <span data-slot="tile-sub" className="min-w-0 truncate text-(length:--cue-text-label) text-fg-subtle">
              {reading.sub}
            </span>
          )}
        </>
      )}
    </button>
  );
}

function Tiles({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined }) {
  const { installation, eventsVersion } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const events = present.includes('events-daemon');
  const version = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const progress = events && supports(version, 'messages');
  const versionOut = events && eventsVersion !== 'absent' && eventsVersion.state === 'loading';
  return (
    <div data-slot="overview-tiles" className="grid grid-cols-1 gap-(--cue-space-3) sm:grid-cols-3">
      <ApprovalsTile onScreen={onScreen} />
      {events ? <WaitingTile /> : null}
      {progress ? (
        <ProgressTile />
      ) : versionOut ? (
        <Tile label={OVERVIEW_COPY.progress} reading={{ state: 'loading' }} />
      ) : null}
    </div>
  );
}

/** Approvals waiting: how many wait in the workspace shown, and how many in the others. */
function ApprovalsTile({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined }) {
  const { approvals } = useAppData();
  const { showsAccount } = useTenantView();
  let reading: Reading;
  if (approvals.state === 'loading') reading = { state: 'loading' };
  else if (approvals.state === 'error') reading = { state: 'error', message: approvals.message };
  else {
    const read = readApprovals(approvals.value);
    if (read === null) reading = { state: 'error', message: OVERVIEW_COPY.unreadable };
    else {
      const here = read.filter((approval) => showsAccount(approval.accountId)).length;
      const elsewhere = read.length - here;
      reading = {
        state: 'ready',
        count: String(here),
        zero: here === 0,
        sub: elsewhere > 0 ? OVERVIEW_COPY.elsewhere(elsewhere) : here === 0 ? OVERVIEW_COPY.nothingYes : null,
      };
    }
  }
  return (
    <Tile
      label={OVERVIEW_COPY.approvals}
      reading={reading}
      onOpen={onScreen === undefined ? undefined : () => onScreen('approvals')}
    />
  );
}

/**
 * Waiting for you: what Active work's Waiting for you holds, the sidebar badge's count (W4) — the queue's open items and
 * the messages nobody took, said under it when there are both.
 */
function WaitingTile() {
  const { queueCounts, eventsVersion } = useAppData();
  const navigate = useNavigate();
  const { open, late, cut, inView } = useQueueWaiting();
  const { view } = useTenantView();
  let reading: Reading;
  if (queueCounts === 'absent') return null;
  if (queueCounts === 'unsupported') {
    const version = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
    reading = { state: 'error', message: needsLine(GATES.queue, version) };
  } else if (queueCounts.state === 'error') reading = { state: 'error', message: queueCounts.message };
  else if (isQueueProblem(inView)) reading = { state: 'error', message: inView.problem || OVERVIEW_COPY.unreadable };
  else if (queueCounts.state === 'loading' || open === null) reading = { state: 'loading' };
  else {
    const waiting = open + late;
    // In one workspace, what waits only in the others is counted, never hidden: it may need the person there.
    const elsewhere = view.kind !== 'all' && waiting === 0 && !cut ? queueCounts.value.open : 0;
    reading = {
      state: 'ready',
      count: cut ? `${waiting}+` : String(waiting),
      zero: waiting === 0 && !cut,
      sub:
        open > 0 && late > 0
          ? OVERVIEW_COPY.openAndLate(open, late, cut)
          : elsewhere > 0
            ? OVERVIEW_COPY.elsewhere(elsewhere)
            : waiting === 0 && !cut
              ? OVERVIEW_COPY.nothingWaits
              : null,
    };
  }
  return (
    <Tile
      label={OVERVIEW_COPY.waiting}
      reading={reading}
      onOpen={navigate === null ? undefined : () => navigate({ screen: 'active-work', show: 'waiting' })}
    />
  );
}

/** In progress: what Active work's In progress holds over its first 24 hours, and how many sessions work on it now. */
function ProgressTile() {
  const navigate = useNavigate();
  const { items, failed, now } = useActiveWork();
  let reading: Reading;
  if (failed !== null) reading = { state: 'error', message: failed };
  else if (items === null) reading = { state: 'loading' };
  else {
    const count = workCounts(items, DEFAULT_WHEN, now).progress;
    const working = sessionsWorking(shownWork(items, 'progress', DEFAULT_WHEN, now));
    reading = {
      state: 'ready',
      count: String(count),
      zero: count === 0,
      sub: working > 0 ? OVERVIEW_COPY.working(working) : count === 0 ? OVERVIEW_COPY.nothingRunning : null,
    };
  }
  return (
    <Tile
      label={OVERVIEW_COPY.progress}
      reading={reading}
      onOpen={navigate === null ? undefined : () => navigate({ screen: 'active-work', show: 'progress' })}
    />
  );
}

// ── The set-up strip ───────────────────────────────────────────────────────────────────────────────────────────

/** Where a step still to do is done: Judging in the workspace's AI part, Linear in its own, the rest in Set up. */
function stepOf(item: SetUpItem): { label: string; part: string } {
  if (item.key === 'judge') return { label: OVERVIEW_COPY.setUpJudging, part: 'ai' };
  if (item.key === 'linear') return { label: OVERVIEW_COPY.connectLinear, part: 'linear' };
  return { label: item.act?.word ?? item.name, part: 'setup' };
}

/**
 * The set-up strip (board `overview.html`): while anything is left to set up in the workspace shown — in All, across
 * every workspace — how far it is, a bar, the next step, and Open settings (the cog's settings). Gone once all is done,
 * and while a read that could add to it is still out.
 */
function SetUpStrip({ onScreen }: { onScreen?: ((screen: Screen) => void) | undefined }) {
  const { installation } = useAppData();
  const navigate = useNavigate();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const { supported, current, view, tenants } = useTenantView();
  const all = view.kind === 'all';
  const shown = !supported ? [] : all ? tenants : current === null ? [] : [current];
  const ai = useAiAccountList({ off: shown.length === 0 || !present.includes('events-daemon') });
  const setUpOf = useSetUpHere(shown, present, ai);
  if (shown.length === 0) return null;
  const items: SetUpItem[] = [];
  for (const tenant of shown) {
    const setUp = setUpOf(tenant);
    if (setUp.out) return null;
    items.push(...setUpItems(tenant, setUp.reads));
  }
  const done = items.filter((item) => item.done).length;
  if (items.length === 0 || done === items.length) return null;
  const next = items.find((item) => !item.done);
  const step = next === undefined ? null : stepOf(next);
  const name = all ? OVERVIEW_COPY.workspaces : (current?.label ?? '');
  const words = OVERVIEW_COPY.setUp(name, done, items.length);
  return (
    <section
      aria-label={words}
      data-slot="set-up-strip"
      className="flex flex-wrap items-center gap-(--cue-space-3) rounded-surface bg-surface-1 px-(--cue-space-4) py-(--cue-space-3) shadow-sm"
    >
      <StatusMark tone="warn">
        <UntrustedText text={words} />
      </StatusMark>
      <span
        aria-hidden="true"
        data-slot="set-up-bar"
        className="h-1.5 w-28 shrink-0 overflow-hidden rounded-full bg-surface-3"
      >
        <span className="block h-full bg-accent" style={{ width: `${Math.round((done / items.length) * 100)}%` }} />
      </span>
      {step === null || all || navigate === null ? null : (
        <Button size="sm" variant="primary" onClick={() => navigate({ screen: 'workspace', part: step.part })}>
          {step.label}
        </Button>
      )}
      {onScreen === undefined ? null : (
        <Button size="sm" variant="secondary" onClick={() => onScreen('workspace')}>
          {OVERVIEW_COPY.openSettings}
        </Button>
      )}
    </section>
  );
}

// ── Needs a look ───────────────────────────────────────────────────────────────────────────────────────────────

/** One thing that is wrong: what, where it is fixed, and the way there. */
interface Look {
  readonly key: string;
  readonly tone: MarkTone;
  readonly words: string;
  readonly where: string;
  readonly to: Destination;
}

/** What a part's own checks found wrong, if anything: failing checks, warnings, or that it could not run. */
function doctorLook(product: DoctorProduct, result: Loadable<DoctorView> | undefined): Look | null {
  if (result === undefined || result.state === 'loading') return null;
  const name = productLabel(product);
  const to: Destination = { screen: 'doctor', part: product };
  if (result.state === 'error') {
    return { key: product, tone: 'danger', words: OVERVIEW_COPY.couldNotCheck(name), where: OVERVIEW_COPY.health, to };
  }
  const { checks, healthy } = result.value;
  const failing = checks.filter((check) => check.status === 'fail').length;
  const warnings = checks.filter((check) => check.status === 'warn').length;
  if (failing > 0)
    return {
      key: product,
      tone: 'danger',
      words: OVERVIEW_COPY.failing(name, failing),
      where: OVERVIEW_COPY.health,
      to,
    };
  if (!healthy)
    return { key: product, tone: 'danger', words: OVERVIEW_COPY.notHealthy(name), where: OVERVIEW_COPY.health, to };
  if (warnings > 0)
    return {
      key: product,
      tone: 'warn',
      words: OVERVIEW_COPY.warnings(name, warnings),
      where: OVERVIEW_COPY.health,
      to,
    };
  return null;
}

/**
 * Needs a look (board `overview.html`): only when something is wrong — a part whose checks failed or warn, or could not
 * run (Settings → Health, at that part), and a newer release to install (Settings → Updates). Nothing otherwise, not
 * even its heading.
 */
function NeedsALook() {
  const { installation, doctors, updateStatus } = useAppData();
  const navigate = useNavigate();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const looks: Look[] = PRODUCTS.filter((product) => present.includes(product)).flatMap(
    (product) => doctorLook(product, doctors[product]) ?? [],
  );
  // A status read that answered with nothing (an older core, or a failed read) says nothing here, rather than breaking the
  // page.
  if (updateStatus !== 'unsupported' && updateStatus.state === 'ready' && updateStatus.value != null) {
    const { latest, running } = updateStatus.value;
    if (latest !== null && latest !== running) {
      looks.push({
        key: 'update',
        tone: 'accent',
        words: OVERVIEW_COPY.ready(latest),
        where: OVERVIEW_COPY.updates,
        to: { screen: 'updates' },
      });
    }
  }
  if (looks.length === 0) return null;
  return (
    <section
      aria-label={OVERVIEW_COPY.needsLook}
      data-slot="needs-a-look"
      className="flex flex-col gap-(--cue-space-2)"
    >
      <h2 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-muted">{OVERVIEW_COPY.needsLook}</h2>
      <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-surface bg-surface-1 p-0 shadow-sm">
        {looks.map((look) => (
          <li key={look.key} data-look={look.key}>
            <button
              type="button"
              disabled={navigate === null}
              onClick={() => navigate?.(look.to)}
              className="flex w-full min-w-0 cursor-pointer items-center gap-(--cue-space-3) border-0 bg-transparent px-(--cue-space-4) py-(--cue-space-3) text-left text-fg transition-colors duration-fast first:rounded-t-surface last:rounded-b-surface hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <StatusMark tone={look.tone}>
                <span className="font-medium text-(length:--cue-text-body) text-fg">
                  <UntrustedText text={look.words} />
                </span>
              </StatusMark>
              <span className="ml-auto shrink-0 text-(length:--cue-text-ui) text-fg-subtle">{look.where}</span>
              <ChevronRight aria-hidden="true" className="size-icon-sm shrink-0 text-fg-subtle" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
