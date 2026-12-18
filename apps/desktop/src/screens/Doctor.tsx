import { Button, InfoTip } from '@cueplusplus/ui';
import { Check, ChevronDown, ChevronRight, CircleX, type LucideIcon, Minus, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import type { DoctorProduct, DoctorView } from '../cli-types.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { type MarkTone, StatusMark } from '../components/ListItems.tsx';
import { LoadingPanelRows } from '../components/Loading.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { type PartTone, type ScreenPart, useScreenPart } from '../components/ScreenParts.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { type Loadable, useAppData } from '../data.tsx';
import { errorMessage } from '../ipc.ts';
import { ScreenFrame } from './Screen.tsx';

/**
 * The part's help (0.37 design §1), as the board's info sheet has it (sub-navigation design, board `Doctor`). Doctor is
 * Settings' Health since the screens rework (design 2026-11-16, §4).
 */
export const DOCTOR_HELP: PageHelpContent = {
  what: ['Each part of Agent Comms on this Mac checks itself, and says what is wrong and what to do.'],
  steps: [
    'To look at lists every problem and warning, worst first, with what to do.',
    'Each part says how it stands. Open one to see every check it ran.',
    'Refresh runs every check now. Gmail’s check asks Google, so it runs only when you ask.',
  ],
};

/** The screen's words, as the board has them. */
export const DOCTOR_COPY = {
  title: 'Health',
  look: 'To look at',
  eachPart: 'Each part',
  allGood: 'All good',
  notChecked: 'Not checked',
  notCheckedYet: 'Not checked yet.',
  noChecks: 'This doctor ran no checks.',
  checking: 'Checking…',
  didNotRun: 'Did not run',
  refresh: 'Refresh',
  checkGmail: 'Check (asks Google)',
  toLookAt: (count: number) => `${count} to look at`,
  checkedAt: (when: string) => `checked ${when}`,
} as const;

/**
 * Each product's doctor, in the order the rail lists them, by the name a person knows it by: core's is the app's own name
 * on the board (it was "agent-communications", the CLI's, which the rail's width cut short).
 */
const DOCTORS: readonly { product: DoctorProduct; name: string }[] = [
  { product: 'core', name: 'Agent Comms' },
  { product: 'gmail', name: 'Gmail' },
  { product: 'slack', name: 'Slack' },
  { product: 'resend', name: 'Resend' },
  { product: 'whatsapp', name: 'WhatsApp' },
  { product: 'events-daemon', name: 'Event service' },
];

/** The part that lists what to look at, first in the rail; each product's part is its own id. */
const LOOK = 'look';

type Status = DoctorView['checks'][number]['status'];

/** Why Gmail's doctor waits to be asked: the hint beside "Not checked". */
export const GMAIL_NOT_CHECKED = "Gmail's doctor calls Google, so it runs only when you ask.";

/**
 * Each status's mark: a shape of its own as well as a colour, so a warning and a failure differ for a reader who cannot
 * tell amber from red, with the status's word for a screen reader.
 */
const MARKS: Readonly<Record<Status, { icon: LucideIcon; ink: string }>> = {
  ok: { icon: Check, ink: 'text-ok' },
  warn: { icon: TriangleAlert, ink: 'text-warn' },
  fail: { icon: CircleX, ink: 'text-danger' },
  skipped: { icon: Minus, ink: 'text-fg-subtle' },
};

/** A check's status, drawn as its mark; its word is spoken unless the row already shows it. */
function Mark({ status, spoken = true }: { status: Status; spoken?: boolean }) {
  const { icon: Icon, ink } = MARKS[status];
  return (
    <span data-status={status} className="relative inline-flex shrink-0 items-center">
      <Icon aria-hidden="true" strokeWidth={2.2} className={`size-icon-md ${ink}`} />
      {spoken ? <span className="sr-only">{status}</span> : null}
    </span>
  );
}

/**
 * The hosts whose links a fix may open, exactly: where doctor fixes, and the hints a failing check carries into one,
 * send a person — a Slack app's settings, an app's access to a Google account, Gmail's OAuth client (DA16).
 */
const LINK_HOSTS = ['api.slack.com', 'myaccount.google.com', 'console.cloud.google.com'] as const;

/**
 * Whether the app may open `url` (DA7, DA16), as Rust's `links::allowed_link` decides it again before anything opens:
 * `https`, no user, password or port of its own, on one of `LINK_HOSTS`, and never Google's `/url` redirect.
 */
export function allowedLink(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.port !== '') {
    return false;
  }
  const path = parsed.pathname.toLowerCase();
  if (path === '/url' || path.startsWith('/url/')) return false;
  return (LINK_HOSTS as readonly string[]).includes(parsed.hostname);
}

/** Every `https://` link in a fix's text, without the punctuation that ends the sentence around it. */
export function linksIn(text: string): string[] {
  return [...text.matchAll(/https:\/\/[^\s<>"'`()[\]{}]+/g)].map((match) => match[0].replace(/[.,;:!?]+$/, ''));
}

/** The links a fix may open, each as the URL parser writes it, so what opens is exactly what was checked. */
function openable(fix: string): string[] {
  return [
    ...new Set(
      linksIn(fix)
        .filter(allowedLink)
        .map((url) => new URL(url).href),
    ),
  ];
}

/** A fix: its text, as text, with Copy, and Open link for each link the app may open (DA14: running it is future work). */
function Fix({ text }: { text: string }) {
  const bridge = useBridge();
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div data-slot="doctor-fix" className="flex flex-col gap-(--cue-space-1)">
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        <p className="m-0 min-w-0 flex-1 break-words font-mono text-(length:--cue-text-ui) text-fg-muted">
          <UntrustedText text={text} />
        </p>
        <div className="flex shrink-0 flex-wrap gap-(--cue-space-2)">
          <CopyButton text={text} />
          {openable(text).map((url) => (
            <Button
              key={url}
              size="sm"
              title={url}
              onClick={() => {
                setProblem(null);
                bridge.openLink(url).catch((error: unknown) => setProblem(errorMessage(error)));
              }}
            >
              Open link
            </Button>
          ))}
        </div>
      </div>
      {problem === null ? null : (
        <p role="alert" className="m-0 text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
    </div>
  );
}

/** Something to look at: a failing or warning check, a doctor that did not run, or one that says it is not healthy. */
interface Issue {
  key: string;
  product: DoctorProduct;
  name: string;
  status: 'fail' | 'warn';
  title: string;
  detail: string;
  fix?: string;
  /** What went wrong running the doctor, said the moment it shows. */
  alert?: boolean;
}

/** What there is to look at across the doctors shown: every failure first, then every warning, each in the doctors' order. */
function issuesOf(
  shown: readonly { product: DoctorProduct; name: string }[],
  doctors: Partial<Record<DoctorProduct, Loadable<DoctorView>>>,
): Issue[] {
  const failing: Issue[] = [];
  const warnings: Issue[] = [];
  for (const { product, name } of shown) {
    const result = doctors[product];
    if (result?.state === 'error') {
      failing.push({
        key: `${product}:run`,
        product,
        name,
        status: 'fail',
        title: 'Did not run',
        detail: result.message,
        alert: true,
      });
    }
    if (result?.state !== 'ready') continue;
    const { checks, healthy } = result.value;
    checks.forEach((check, index) => {
      if (check.status !== 'fail' && check.status !== 'warn') return;
      const issue: Issue = {
        key: `${product}:${index}`,
        product,
        name,
        status: check.status,
        title: check.title,
        detail: check.detail,
      };
      if (check.fix !== undefined) issue.fix = check.fix;
      (check.status === 'fail' ? failing : warnings).push(issue);
    });
    if (!healthy && !checks.some((check) => check.status === 'fail' || check.status === 'warn')) {
      failing.push({ key: `${product}:healthy`, product, name, status: 'fail', title: 'Not healthy', detail: '' });
    }
  }
  return [...failing, ...warnings];
}

/**
 * How Health stands, as Settings' rail says it: how many things there are to look at, from what the checks last said,
 * without running any.
 */
export function healthStanding(
  present: readonly string[],
  doctors: Partial<Record<DoctorProduct, Loadable<DoctorView>>>,
): Pick<ScreenPart, 'count' | 'countTone'> {
  const count = issuesOf(
    DOCTORS.filter(({ product }) => present.includes(product)),
    doctors,
  ).length;
  return count === 0 ? {} : { count, countTone: 'warn' };
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * The page's one line under its title (board `settings.html`, Health): how many checks pass, how many things there are
 * to look at, and when they were checked; or that they are running.
 */
function summaryOf(
  shown: readonly { product: DoctorProduct }[],
  doctors: Partial<Record<DoctorProduct, Loadable<DoctorView>>>,
  toLookAt: number,
  checked: string | null,
): string | null {
  const results = shown.flatMap(({ product }) => {
    const result = doctors[product];
    return result === undefined ? [] : [result];
  });
  if (results.some((result) => result.state === 'loading')) return DOCTOR_COPY.checking;
  if (results.length === 0) return null;
  const checks = results.flatMap((result) => (result.state === 'ready' ? result.value.checks : []));
  const passing = checks.filter((check) => check.status === 'ok').length;
  return [
    plural(passing, 'check passes', 'checks pass'),
    ...(toLookAt > 0 ? [DOCTOR_COPY.toLookAt(toLookAt)] : []),
    ...(checked === null ? [] : [checked]),
  ].join(' · ');
}

/** How one product's doctor came out, in a word or two and a tone: for its dot and hint in the rail, and its chip. */
export function standingOf(
  result: Loadable<DoctorView> | undefined,
  toLookAt: number,
): { word: string; tone: PartTone | 'none' } {
  if (result === undefined) return { word: DOCTOR_COPY.notChecked, tone: 'none' };
  if (result.state === 'loading') return { word: DOCTOR_COPY.checking, tone: 'none' };
  if (result.state === 'error') return { word: DOCTOR_COPY.didNotRun, tone: 'bad' };
  const { checks, healthy } = result.value;
  const failing = checks.some((check) => check.status === 'fail') || !healthy;
  if (toLookAt > 0) return { word: DOCTOR_COPY.toLookAt(toLookAt), tone: failing ? 'bad' : 'warn' };
  return { word: DOCTOR_COPY.allGood, tone: 'ok' };
}

/** A product's standing as a dot and a word (L3's state): the tones a row's mark takes. */
const MARK_TONE: Readonly<Record<PartTone | 'none', MarkTone>> = {
  ok: 'ok',
  warn: 'warn',
  bad: 'danger',
  none: 'neutral',
};

/**
 * One thing to look at (board `settings.html`, Health): what it is, the part it is in and what it says, quietly under
 * it; what to do, with Copy, and Open link for a page the app may open.
 */
function IssueItem({ issue }: { issue: Issue }) {
  return (
    <li data-product={issue.product} className="flex min-w-0 items-start gap-(--cue-space-3) py-(--cue-space-2)">
      <span className="flex h-lh items-center">
        <Mark status={issue.status} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
        <p className="m-0 min-w-0 break-words font-medium text-fg">
          <UntrustedText text={issue.title} />
        </p>
        <p className="m-0 min-w-0 break-words text-(length:--cue-text-ui) text-fg-muted">
          {issue.name}
          {issue.detail === '' ? null : (
            <>
              {' · '}
              <span role={issue.alert ? 'alert' : undefined}>
                <UntrustedText text={issue.detail} />
              </span>
            </>
          )}
        </p>
        {issue.fix === undefined ? null : <Fix text={issue.fix} />}
      </div>
    </li>
  );
}

/** How a check's status ranks, worst first: a product's part lists its failures, then its warnings, then the rest. */
const RANK: Readonly<Record<Status, number>> = { fail: 0, warn: 1, ok: 2, skipped: 2 };

/**
 * A check, in its product's part: its mark, its title, and its detail beneath; then its fix, to copy, for one that has
 * one. A skipped check says so in a word, quietly.
 */
function CheckRow({ check }: { check: DoctorView['checks'][number] }) {
  const skipped = check.status === 'skipped';
  return (
    <li className="flex min-w-0 items-start gap-(--cue-space-3) border-border border-t py-(--cue-space-2) first:border-t-0">
      <span className="flex h-lh items-center">
        <Mark status={check.status} spoken={!skipped} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
        <div className="flex flex-wrap items-baseline gap-x-(--cue-space-3)">
          <span className={`min-w-0 break-words ${skipped ? 'text-fg-muted' : 'text-fg'}`}>
            <UntrustedText text={check.title} />
          </span>
          {skipped ? <span className="text-(length:--cue-text-ui) text-fg-subtle">{check.status}</span> : null}
        </div>
        {check.detail === '' ? null : (
          <span className="min-w-0 break-words text-(length:--cue-text-ui) text-fg-muted">
            <UntrustedText text={check.detail} />
          </span>
        )}
        {check.fix === undefined ? null : <Fix text={check.fix} />}
      </div>
    </li>
  );
}

/** A product's own checks: what it says while it runs or before it is asked, or every check it ran, worst first. */
function Checks({ product, result }: { product: DoctorProduct; result: Loadable<DoctorView> | undefined }) {
  if (result === undefined) {
    return product === 'gmail' ? (
      <p className="m-0 inline-flex items-center gap-(--cue-space-2) text-fg-muted">
        {DOCTOR_COPY.notChecked}
        <InfoTip text={GMAIL_NOT_CHECKED} label="Why Gmail is not checked" />
      </p>
    ) : (
      <p className="m-0 text-fg-muted">{DOCTOR_COPY.notCheckedYet}</p>
    );
  }
  if (result.state === 'loading') return <LoadingPanelRows rows={3} detail end="none" />;
  if (result.state === 'error') {
    return (
      <p role="alert" className="m-0 min-w-0 break-words text-danger">
        <UntrustedText text={result.message} />
      </p>
    );
  }
  const { checks } = result.value;
  if (checks.length === 0) return <p className="m-0 text-fg-muted">{DOCTOR_COPY.noChecks}</p>;
  // A report's checks have no id in every product's shape; their place in the report is theirs.
  const ranked = checks
    .map((check, index) => ({ check, index }))
    .sort((a, b) => RANK[a.check.status] - RANK[b.check.status] || a.index - b.index);
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {ranked.map(({ check, index }) => (
        <CheckRow key={index} check={check} />
      ))}
    </ul>
  );
}

/**
 * One product's row in Each part: its name and how it stands, as a dot and a word; open, its checks under it. Gmail's
 * check calls Google, so its row carries its own button, and Refresh never runs it.
 */
function PartRow({
  product,
  name,
  result,
  issues,
  open,
  onToggle,
  onCheck,
}: {
  product: DoctorProduct;
  name: string;
  result: Loadable<DoctorView> | undefined;
  issues: number;
  open: boolean;
  onToggle: () => void;
  onCheck: () => void;
}) {
  const panel = useId();
  const { word, tone } = standingOf(result, issues);
  return (
    <li data-product-part={product} className="flex min-w-0 flex-col border-border border-t first:border-t-0">
      <div className="flex min-h-control-md min-w-0 items-center gap-(--cue-space-3)">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-(--cue-space-2) border-0 bg-transparent py-(--cue-space-2) pr-0 pl-0 text-left text-fg"
        >
          {open ? (
            <ChevronDown aria-hidden="true" className="size-icon-sm shrink-0 text-fg-subtle" />
          ) : (
            <ChevronRight aria-hidden="true" className="size-icon-sm shrink-0 text-fg-subtle" />
          )}
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <StatusMark tone={MARK_TONE[tone]}>{word}</StatusMark>
        </button>
        {product === 'gmail' ? (
          <Button size="sm" variant="secondary" disabled={result?.state === 'loading'} onClick={onCheck}>
            {DOCTOR_COPY.checkGmail}
          </Button>
        ) : null}
      </div>
      {open ? (
        <section id={panel} aria-label={name} className="flex min-w-0 flex-col pb-(--cue-space-3) pl-(--cue-space-5)">
          <Checks product={product} result={result} />
        </section>
      ) : null}
    </li>
  );
}

/** When the checks last came back, as the summary line says it: "checked 09:10", or the day too. */
function checkedWords(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { timeStyle: 'short' });
  return date.toDateString() === new Date().toDateString()
    ? DOCTOR_COPY.checkedAt(time)
    : DOCTOR_COPY.checkedAt(`${date.toLocaleDateString(undefined, { dateStyle: 'medium' })} ${time}`);
}

/**
 * Settings' Health (screens rework design 2026-11-16, §4; board `settings.html`, states `health` and `health-open`):
 * every check of every doctor here (DA5.7, DA14) on one page, no tabs. A summary line under the title — how many
 * checks pass, how many things to look at, when they were checked — and Refresh on the title's row. Then To look at:
 * every failure, a doctor that did not run, then every warning, across the doctors, each with what to do. Then Each
 * part: a row per product, its standing as a dot and a word, that opens to its checks. The doctors run when the page
 * opens and on Refresh: each present one but Gmail's, which calls Google and runs only on its row's button. Slack's and
 * Resend's run offline (the allow-list adds `--offline`). Core's never runs on a timer, because each run writes to the
 * keychain. A fix is shown with Copy.
 */
export function Doctor() {
  const { installation, doctors, runDoctors } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const shown = DOCTORS.filter(({ product }) => present.includes(product));
  const unasked = shown.map(({ product }) => product).filter((product) => product !== 'gmail');
  const issues = issuesOf(shown, doctors);
  const running = shown.some(({ product }) => doctors[product]?.state === 'loading');

  // On open, once: every doctor but Gmail's, except one already running (the start's, if the screen opened fast).
  // Once means once: a development build's strict mode runs effects twice, and core's doctor writes to the keychain.
  const latest = useRef({ unasked, doctors, runDoctors });
  const opened = useRef(false);
  useEffect(() => {
    latest.current = { unasked, doctors, runDoctors };
  });
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const { unasked: products, doctors: results, runDoctors: run } = latest.current;
    void run(products.filter((product) => results[product]?.state !== 'loading'));
  }, []);

  // When the checks last came back: each time none is running any more.
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const answered = shown.some(({ product }) => doctors[product]?.state === 'ready');
  useEffect(() => {
    if (!running && answered) setCheckedAt(Date.now());
  }, [running, answered]);
  const summary = summaryOf(shown, doctors, issues.length, checkedAt === null ? null : checkedWords(checkedAt));

  // Which products are open: the one a link asked for, and any the person opened.
  const { part } = useScreenPart({
    key: 'doctor',
    screen: 'doctor',
    parts: shown.map(({ product }) => product),
    fallback: LOOK,
  });
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(part === LOOK ? [] : [part]));
  useEffect(() => {
    if (part !== LOOK) setOpen((before) => (before.has(part) ? before : new Set([...before, part])));
  }, [part]);
  const toggle = (product: string) =>
    setOpen((before) => {
      const next = new Set(before);
      if (next.has(product)) next.delete(product);
      else next.add(product);
      return next;
    });
  const lookId = useId();
  const eachId = useId();

  return (
    <ScreenFrame
      title={DOCTOR_COPY.title}
      help={DOCTOR_HELP}
      actions={
        <Button
          size="sm"
          variant="primary"
          disabled={unasked.some((product) => doctors[product]?.state === 'loading')}
          onClick={() => void runDoctors(unasked)}
        >
          {DOCTOR_COPY.refresh}
        </Button>
      }
    >
      <div className="flex w-full max-w-(--cue-measure-wide) flex-col gap-(--cue-space-6)">
        {/* The one quiet line under the title (L3), as the board draws it. */}
        {summary === null ? null : (
          <p data-slot="doctor-summary" className="-mt-(--cue-space-4) text-(length:--cue-text-ui) text-fg-muted">
            {summary}
          </p>
        )}
        {issues.length === 0 && !running ? null : (
          <section aria-labelledby={lookId} className="flex flex-col gap-(--cue-space-1)">
            <h3 id={lookId} className="m-0 font-semibold text-fg">
              {DOCTOR_COPY.look}
            </h3>
            {issues.length > 0 ? (
              <ul className="m-0 flex list-none flex-col p-0">
                {issues.map((issue) => (
                  <IssueItem key={issue.key} issue={issue} />
                ))}
              </ul>
            ) : (
              <LoadingPanelRows rows={2} detail end="none" />
            )}
          </section>
        )}
        <section aria-labelledby={eachId} className="flex flex-col gap-(--cue-space-1)">
          <h3 id={eachId} className="m-0 font-semibold text-fg">
            {DOCTOR_COPY.eachPart}
          </h3>
          <ul className="m-0 flex list-none flex-col p-0">
            {shown.map(({ product, name }) => (
              <PartRow
                key={product}
                product={product}
                name={name}
                result={doctors[product]}
                issues={issues.filter((issue) => issue.product === product).length}
                open={open.has(product)}
                onToggle={() => toggle(product)}
                onCheck={() => {
                  setOpen((before) => new Set([...before, product]));
                  void runDoctors([product]);
                }}
              />
            ))}
          </ul>
        </section>
      </div>
    </ScreenFrame>
  );
}
