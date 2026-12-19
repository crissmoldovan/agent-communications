/**
 * Fill from the past 30 days (0.37.0, design 2026-11-11-sub-navigation T2; board `People`): People's offer to keep,
 * once, the messages agents already read in the last 30 days. Core's `search fill` says what it would read, by count and
 * account, and reads nothing; the confirm shows that, and only the person's yes runs `search fill --confirm`, a few reads
 * a run so progress moves, each read through its account's own read and kept as that read is. Once it is filled, the
 * offer is gone. A sign-in or a rate limit stops it with what is left, and the offer stays to go on where it stopped.
 */
import { AlertDialog, Button, Chip, IconButton, Progress, Spinner } from '@cueplusplus/ui';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { type CliResult, errorMessage } from '../../ipc.ts';
import { OPEN_INDEX_BUDGET } from './parts.tsx';

/** How many reads one run makes: each takes a second or two, so the count moves every few seconds. */
export const FILL_BATCH = 5;

/**
 * Why an account's messages wait for the next run (core's `SearchFillWait`): a sign-in, a rate limit, out of reach, not
 * installed, read but not kept, or a read that failed — a crash, a refusal, a setup it could not run with.
 */
export type FillWait = 'sign-in' | 'busy' | 'unavailable' | 'not-installed' | 'not-kept' | 'failed';

export interface FillAccountView {
  readonly alias: string;
  readonly channel: 'gmail' | 'slack';
  readonly messages: number;
}

export interface FillRunView {
  readonly read: number;
  readonly gone: number;
  readonly failed: number;
  readonly waiting: readonly { readonly alias: string; readonly reason: FillWait }[];
}

/** `search fill`, as the app reads it: content-free — counts and the person's own account names. */
export interface FillView {
  readonly state: 'off' | 'nothing' | 'ready' | 'filled';
  readonly messages: number;
  readonly accounts: readonly FillAccountView[];
  readonly run: FillRunView | null;
  /** What core could not read or had to stop for, in a sentence each. */
  readonly problems: readonly string[];
}

const STATES = ['off', 'nothing', 'ready', 'filled'] as const;
const WAITS = ['sign-in', 'busy', 'unavailable', 'not-installed', 'not-kept', 'failed'] as const;

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readRun(value: unknown): FillRunView | null | undefined {
  if (value === null) return null;
  const run = record(value);
  if (run === null || !Array.isArray(run.waiting)) return undefined;
  const read = count(run.read);
  const gone = count(run.gone);
  const failed = count(run.failed);
  if (read === null || gone === null || failed === null) return undefined;
  const waiting: { alias: string; reason: FillWait }[] = [];
  for (const each of run.waiting) {
    const wait = record(each);
    if (wait === null || typeof wait.alias !== 'string' || !WAITS.includes(wait.reason as FillWait)) return undefined;
    waiting.push({ alias: wait.alias, reason: wait.reason as FillWait });
  }
  return { read, gone, failed, waiting };
}

/** Core's `search fill` result, or null for anything else. */
export function readFill(data: unknown): FillView | null {
  const view = record(data);
  if (view === null || !STATES.includes(view.state as FillView['state']) || !Array.isArray(view.accounts)) return null;
  const messages = count(view.messages);
  const run = readRun(view.run ?? null);
  if (messages === null || run === undefined) return null;
  const accounts: FillAccountView[] = [];
  for (const each of view.accounts) {
    const account = record(each);
    const n = count(account?.messages);
    if (account === null || typeof account.alias !== 'string' || n === null) return null;
    if (account.channel !== 'gmail' && account.channel !== 'slack') return null;
    accounts.push({ alias: account.alias, channel: account.channel, messages: n });
  }
  // Problems are core's from 0.37.0's review on: none when left out, and only sentences.
  const problems = view.problems ?? [];
  if (!Array.isArray(problems) || problems.some((problem) => typeof problem !== 'string')) return null;
  return { state: view.state as FillView['state'], messages, accounts, run, problems: problems as string[] };
}

function messages(n: number): string {
  return `${n} message${n === 1 ? '' : 's'}`;
}

/** The board's words (`People`: the offer, its confirm, and what it came to). */
export const FILL_COPY = {
  offer: 'Fill from the past 30 days…',
  title: 'Fill from the past 30 days',
  ask: 'Each message agents read in the past 30 days, read again from Gmail or Slack and kept.',
  accounts: (accounts: readonly FillAccountView[]) =>
    `${messages(accounts.reduce((sum, account) => sum + account.messages, 0))}: ${accounts
      .map((account) => `${account.alias}, ${account.messages}`)
      .join('; ')}.`,
  never: 'The activity record names them. It never copies a whole inbox or a whole Slack, and it does this once.',
  yes: 'Fill from the past 30 days',
  filling: (done: number, total: number) => `${done} of ${messages(total)} read again`,
  /** The banner's title, by where the fill stands (owner, 2026-11-18: a sticky banner over the list, with its status). */
  titles: { filling: 'Filling from the past 30 days', filled: 'Filled from the past 30 days', stopped: 'Fill stopped' },
  status: { filled: 'Done', stopped: 'Stopped' },
  percent: (done: number, total: number) => `${total === 0 ? 0 : Math.min(100, Math.floor((done / total) * 100))}%`,
  dismiss: 'Dismiss',
  stop: 'Stop',
  filled: (read: number) => `Filled from the past 30 days: ${messages(read)} read again and kept.`,
  gone: (n: number) => ` ${n} ${n === 1 ? 'was' : 'were'} no longer there.`,
  failed: (n: number) => ` ${n} could not be read, and ${n === 1 ? 'was' : 'were'} given up.`,
  readSoFar: (n: number) => `${messages(n)} read again and kept. `,
  stopped: (left: number) =>
    `Stopped with ${messages(left)} still to read. Fill from the past 30 days… goes on where it stopped.`,
  waits: {
    'sign-in': (alias: string) => `${alias} needs signing in again`,
    busy: (alias: string) => `${alias} asked to wait a moment`,
    unavailable: (alias: string) => `${alias} could not be reached`,
    'not-installed': (alias: string) => `${alias} is not installed here`,
    'not-kept': (alias: string) => `${alias} was read, but Search could not keep it`,
    failed: (alias: string) => `${alias} could not be read`,
  } satisfies Record<FillWait, (alias: string) => string>,
  waiting: (waits: readonly string[], left: number) =>
    `${waits.join('; ')}: ${messages(left)} wait. Fill from the past 30 days… goes on where it stopped.`,
  unreadable: 'Agent Comms answered in a way this app can’t read. Nothing more was read.',
} as const;

type Said = { readonly text: string; readonly ok: boolean };

function failedText(result: CliResult): string {
  return result.status === 'failed' ? [result.message, result.hint].filter(Boolean).join(' ') : FILL_COPY.unreadable;
}

/** A fill as a screen holds it: what core says it would read, a run going, and what the last came to. */
export interface FillState {
  /** This core has `search fill` (0.37.0). */
  readonly supported: boolean;
  /** What `search fill` says, once read; null before, and when it could not be read. */
  readonly view: FillView | null;
  /** A fill going: how many of how many are read again. */
  readonly progress: { readonly done: number; readonly total: number } | null;
  /** What the last fill came to. */
  readonly said: { readonly text: string; readonly ok: boolean } | null;
  /** Whether there is something to fill now, or a fill is going: what a screen offers it by. */
  readonly fillable: boolean;
  /** Runs the fill — only on the person's yes in its confirm. */
  readonly fill: (total: number) => Promise<void>;
  /** Stops it after the run in hand. */
  readonly stop: () => void;
  /** Puts away what the last fill came to. */
  readonly dismiss: () => void;
}

/**
 * A fill, held by the screen that offers it: `search fill` read once as it opens — content-free, it reads no message —
 * and the run, a few reads at a time, only when `fill` is called from the confirm. `onFilled` runs after a fill read
 * anything, once the indexer has taken it, so the screen reads its list again. Leaving the screen stops a fill after
 * the run in hand: what is left waits for the offer, which goes on where it stopped.
 */
export function useFill(onFilled?: (() => void) | undefined): FillState {
  const bridge = useBridge();
  const { installation } = useAppData();
  const installed = installation.state === 'ready' ? installation.value.version : null;
  const supported = supports(installed, 'searchFill');
  const [view, setView] = useState<FillView | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const stopped = useRef(false);
  const filled = useRef(onFilled);
  filled.current = onFilled;

  const load = useCallback(async () => {
    try {
      const result = await bridge.cli({ kind: 'searchFill' });
      setView(result.status === 'ok' ? readFill(result.data) : null);
    } catch {
      setView(null);
    }
  }, [bridge]);

  useEffect(() => {
    if (supported) void load();
  }, [supported, load]);
  useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );

  const fill = async (total: number) => {
    stopped.current = false;
    setSaid(null);
    setProgress({ done: 0, total });
    const ran = { read: 0, gone: 0, failed: 0 };
    let outcome: Said | null = null;
    let problems: readonly string[] = [];
    try {
      for (;;) {
        const result = await bridge.cli({ kind: 'searchFillRun', limit: FILL_BATCH });
        const now = result.status === 'ok' ? readFill(result.data) : null;
        if (now === null) {
          outcome = { text: failedText(result), ok: false };
          break;
        }
        const run = now.run ?? { read: 0, gone: 0, failed: 0, waiting: [] };
        problems = now.problems;
        ran.read += run.read;
        ran.gone += run.gone;
        ran.failed += run.failed;
        setProgress({ done: Math.max(0, total - now.messages), total: Math.max(total, now.messages) });
        if (now.state === 'filled') {
          outcome = {
            text: `${FILL_COPY.filled(ran.read)}${ran.gone > 0 ? FILL_COPY.gone(ran.gone) : ''}${ran.failed > 0 ? FILL_COPY.failed(ran.failed) : ''}`,
            ok: true,
          };
          break;
        }
        const moved = run.read + run.gone + run.failed;
        // Any account that waits ends the fill here (the security review of 2026-11-11, M2): an account that keeps
        // failing is never run again and again while others read. The person goes on with the offer.
        if (run.waiting.length > 0) {
          const waits = run.waiting.map((wait) => FILL_COPY.waits[wait.reason](wait.alias));
          const before = ran.read > 0 ? FILL_COPY.readSoFar(ran.read) : '';
          outcome = { text: `${before}${FILL_COPY.waiting(waits, now.messages)}`, ok: false };
          break;
        }
        if (moved === 0 || stopped.current) {
          outcome = { text: FILL_COPY.stopped(now.messages), ok: false };
          break;
        }
      }
    } catch (error) {
      outcome = { text: errorMessage(error), ok: false };
    }
    setProgress(null);
    setSaid(
      outcome === null || problems.length === 0
        ? outcome
        : { ...outcome, text: `${outcome.text} ${problems.map((problem) => `${problem}.`).join(' ')}` },
    );
    if (ran.read > 0) {
      // Kept for the indexer: one short run now, so the screen shows them as soon as it reads its list again.
      await bridge.cli({ kind: 'searchIndex', budget: OPEN_INDEX_BUDGET }).catch(() => undefined);
      filled.current?.();
    }
    await load();
  };

  return {
    supported,
    view,
    progress,
    said,
    fillable: supported && (progress !== null || view?.state === 'ready'),
    fill,
    stop: () => {
      stopped.current = true;
    },
    dismiss: () => setSaid(null),
  };
}

/**
 * The offer, its confirm, the progress and what it came to. Renders nothing on a core without `search fill`, while
 * Search is off, when there is nothing to fill, and once it is filled — except what the last fill came to. `onFilled`
 * runs after a fill read anything, once the indexer has taken it, so People reads its list again.
 */
export function FillOffer({ onFilled }: { onFilled?: (() => void) | undefined }) {
  return <FillOfferView fill={useFill(onFilled)} />;
}

/**
 * A fill a screen holds (`useFill`), drawn: the offer and its confirm, and — unless `offerOnly`, where the screen draws
 * the banner itself (People, over its list) — the banner while it fills and with what it came to. `compact` draws the
 * offer in the label's size.
 */
export function FillOfferView({
  fill,
  compact = false,
  offerOnly = false,
}: {
  fill: FillState;
  compact?: boolean;
  offerOnly?: boolean;
}) {
  if (!fill.supported) return null;
  const { view, progress } = fill;
  const offered = view?.state === 'ready' && progress === null ? view : null;
  const banner = offerOnly ? null : <FillBanner fill={fill} sticky={false} />;
  // Nothing to offer and nothing to show: no row, so the page keeps its spacing.
  if (offered === null) return banner;
  return (
    <>
      <div data-slot="search-fill" className="flex flex-wrap items-center gap-(--cue-space-3)">
        <AlertDialog.Root>
          <AlertDialog.Trigger
            render={
              <Button size="sm" variant={compact ? 'secondary' : undefined}>
                {FILL_COPY.offer}
              </Button>
            }
          />
          <AlertDialog.Content>
            <AlertDialog.Title>{FILL_COPY.title}</AlertDialog.Title>
            <AlertDialog.Description>
              {FILL_COPY.ask} {FILL_COPY.accounts(offered.accounts)}
            </AlertDialog.Description>
            <p className="text-fg-muted">{FILL_COPY.never}</p>
            <AlertDialog.Footer>
              <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
              <AlertDialog.Action onClick={() => void fill.fill(offered.messages)}>{FILL_COPY.yes}</AlertDialog.Action>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Root>
      </div>
      {banner}
    </>
  );
}

/**
 * A fill as a banner (owner, 2026-11-18): while it fills, a spinner, its title, how far it is as a status and a bar, how
 * many of how many, and Stop; once it ends, what it came to under Done or Stopped, until it is put away. `sticky` keeps
 * it at the top of the list it sits over while the list scrolls under it. Draws nothing while nothing fills or is said.
 */
export function FillBanner({ fill, sticky = true }: { fill: FillState; sticky?: boolean }) {
  const { progress, said } = fill;
  if (!fill.supported || (progress === null && said === null)) return null;
  const stage = progress !== null ? 'filling' : said?.ok === true ? 'filled' : 'stopped';
  const title = FILL_COPY.titles[stage];
  const card = (
    <section
      aria-label={title}
      data-slot="search-fill-banner"
      data-stage={stage}
      className="flex min-w-0 flex-col gap-(--cue-space-2) rounded-surface border border-border bg-bg px-(--cue-space-3) py-(--cue-space-2)"
    >
      <div className="flex min-w-0 items-center gap-(--cue-space-2)">
        {stage === 'filling' ? (
          <Spinner size="sm" label={title} />
        ) : stage === 'filled' ? (
          <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-ok" />
        ) : (
          <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-warn" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-(length:--cue-text-ui) text-fg">{title}</span>
        <Chip
          data-slot="search-fill-status"
          tone={stage === 'filling' ? 'accent' : stage === 'filled' ? 'ok' : 'warn'}
          variant="tinted"
          className="shrink-0"
        >
          {progress !== null
            ? FILL_COPY.percent(progress.done, progress.total)
            : FILL_COPY.status[stage === 'filled' ? 'filled' : 'stopped']}
        </Chip>
        {progress !== null ? (
          <Button size="sm" variant="ghost" onClick={fill.stop}>
            {FILL_COPY.stop}
          </Button>
        ) : (
          <IconButton aria-label={FILL_COPY.dismiss} icon={X} size="sm" variant="ghost" onClick={fill.dismiss} />
        )}
      </div>
      {progress === null ? null : (
        <Progress
          value={progress.total === 0 ? null : Math.min(100, (progress.done / progress.total) * 100)}
          aria-label={title}
          height={4}
        />
      )}
      {progress !== null ? (
        <p
          role="status"
          className="m-0 min-w-0 text-(length:--cue-text-label) text-fg-muted"
          data-slot="search-fill-progress"
        >
          {FILL_COPY.filling(progress.done, progress.total)}
        </p>
      ) : said === null ? null : (
        <p
          role="status"
          className="m-0 min-w-0 text-(length:--cue-text-label) text-fg-muted"
          data-slot="search-fill-said"
        >
          <UntrustedText text={said.text} />
        </p>
      )}
    </section>
  );
  // Sticky on the list's own ground, so the rows that scroll under it never show through.
  return sticky ? (
    <div data-slot="search-fill-banner-pin" className="sticky top-0 z-10 min-w-0 bg-surface pb-(--cue-space-1)">
      {card}
    </div>
  ) : (
    card
  );
}
