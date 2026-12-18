/**
 * Discover workflows (design 2026-11-22-discover-workflows; board `workflows-discover.html`, approved by the owner
 * 2026-11-22): in Workflows, for the workspace in view, the conversations the person wrote in and what agent sessions did
 * with its messages, read only when the person presses Discover — a batch a call, each source with its own progress, and
 * Stop between calls — then one ask a group of the AI account under Run on, one group after another. What came again
 * and again is a finding: how often, what the person did each time, the steps a workflow would take, its messages, and
 * Make it a workflow…, which opens Describe it with its words and its messages waiting as test cases.
 *
 * Nothing is made, and nothing runs, until the person says so. What a run found is kept by the event service, sealed,
 * and listed in Workflows under Found by Discover (kept findings design 2026-11-23); this pane shows the last run while
 * the app runs (`KEPT`). Not useful removes a kept finding, and nothing remembers it. Every word a sender, a member or the
 * AI wrote shows through `SenderWords` or `withName`'s box, never as markup. What the pane means is in its ⓘ alone
 * (screen text T3).
 */
import {
  Button,
  Checkbox,
  DropdownMenu,
  IconButton,
  Progress,
  Select,
  Skeleton,
  Spinner,
  Toast,
  useToast,
} from '@cueplusplus/ui';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Ellipsis,
  FilePlus2,
  FolderSearch,
  History,
  Inbox,
  type LucideIcon,
  Mail,
  MessageSquare,
  Play,
  Scale,
  Search,
  Send,
  Sparkles,
  Webhook,
  X,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import type { InboxView, WorkspaceView } from '../../../cli-types.ts';
import { InfoPopover } from '../../../components/InfoPopover.tsx';
import { DISCOVER_ICON } from '../../../components/ListHeader.tsx';
import { DetailHeader, StatusMark } from '../../../components/ListItems.tsx';
import { SenderWords, withName } from '../../../components/OutsideText.tsx';
import { PageEmpty } from '../../../components/PageStates.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import { useAppData } from '../../../data.tsx';
import type { RuleRow } from '../../../events-rules.ts';
import { supports } from '../../../gates.ts';
import { useCall } from '../../../hooks/use-call.ts';
import { useEventService } from '../../../hooks/use-event-service.ts';
import { useReloadOnServiceTurn } from '../../../hooks/use-reload-on-return.ts';
import {
  ANALYSE_PROVIDERS,
  type AnalyseProvider,
  type Bridge,
  type Call,
  type CliResult,
  errorMessage,
  PEOPLE_SPANS,
  type PeopleSpan,
  type WorkflowDiscoverStep,
} from '../../../ipc.ts';
import { useShellNavigate } from '../../../navigation.tsx';
import { isServiceDown } from '../../../service-down.ts';
import { aiEnabledIn, type TenantViewV1 } from '../../../tenants.ts';
import type {
  DiscoverSeedV1,
  WorkflowWriteupRequestV1,
  WorkflowWriteupResultV1,
} from '../../../workflows/discover-writeup-types.ts';
import { STATUS_WORDS } from '../../events/parts.tsx';
import { workspaceHere } from '../../projects/discover-model.ts';
import { SPAN_DAYS } from '../../search/discover-people-model.ts';
import { AI_ACCOUNT_WORDS } from '../../tenant/ai-account-words.ts';
import { TenantMark } from '../../tenant/Switcher.tsx';
import { useTenantView } from '../../tenant/TenantProvider.tsx';
import { useAiAccountList } from '../../tenant/use-ai-accounts.ts';
import { LinearConnectHere } from '../LinearConnectHere.tsx';
import {
  DISCOVER_MODEL_WORDS,
  dayWords,
  type FindingMessage,
  type FindingView,
  findingViews,
  GROUP_LEAST,
  groupAsk,
  groupsOf,
  MAIL_MOST,
  mailItems,
  plainOf,
  REQUEST_FACTS_MOST,
  REQUEST_ITEMS_MOST,
  type ReadFact,
  type ReadItem,
  readActivityWrites,
  readFacts,
  readMailYourThreads,
  readSlackYourThreads,
  readWorkflowDiscover,
  readWorkflowWriteup,
  SLACK_MOST,
  seedOf,
  shownFindings,
  slackItems,
  TICKED_AT_FIRST,
  type WorkflowSource,
  whenWords,
  workflowSourceCall,
  writeupRequest,
} from './discover-workflows-model.ts';

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

export const DISCOVER_WORKFLOWS_COPY = {
  open: 'Discover workflows',
  title: 'Discover workflows',
  about: 'About Discover workflows',
  // The ⓘ (board `#info`): what it reads and what it does, never on the page.
  info: (workspace: string, ai: string) => [
    `Reads ${workspace}’s conversations you wrote in, and what agents did with your messages, for the span you pick. ${ai} looks for what came again and again and what you did each time.`,
    'What it finds stays in Workflows, under Found by Discover, until you make it a workflow or press Not useful.',
    'Nothing is made until you press Make it a workflow, and a workflow does nothing until you approve it. Only you can start it, here; no agent can.',
  ],
  close: 'Close',
  // Choose (`#choose`, `#runon`, `#sent`, `#no-agent`).
  workspace: 'Workspace',
  read: 'Read',
  from: 'From',
  lastDays: (n: number) => `Last ${n} days`,
  repeats: 'Looks for repeats',
  runOn: 'Run on',
  whatSent: 'What it is sent',
  sent: 'Sent: what the ticked conversations say, who wrote each message and when, marked as someone else’s words; and your workflows’ names, so it doesn’t suggest one you have.',
  stays: (provider: AnalyseProvider, workspace: string) =>
    provider === 'claude'
      ? 'It stays with Claude Code on this Mac, on your own sign-in. It only suggests.'
      : provider === 'codex'
        ? 'It stays with Codex on this Mac, on your own sign-in. It only suggests.'
        : `It goes to ${AI_ACCOUNT_WORDS[provider].short} with ${workspace}’s key. It only suggests.`,
  subs: {
    slack: 'conversations you wrote in',
    mail: 'threads you wrote in',
    sessions: 'what agents did with your messages',
  },
  words: { slack: 'Slack', mail: 'Mail', sessions: 'Activity' },
  pastSessions: 'Past sessions',
  discover: 'Discover',
  readsLine: (ai: string) => `${ai} reads what these say, as someone else’s words.`,
  noAgent: 'No AI account',
  setUp: 'Set up…',
  // Reading (`#reading`, `#looking`).
  discovering: 'Discovering workflows',
  stop: 'Stop',
  units: { slack: 'conversations', mail: 'threads', sessions: 'days' },
  progress: (done: number, of: number | null, unit: string) =>
    of === null ? `${done} ${unit}` : `${done} of ${of} ${unit}`,
  couldntRead: 'Couldn’t read',
  looksFor: (ai: string) => `${ai} looks for repeats`,
  lookingAt: (ai: string, group: string, n: number, of: number) => `${ai} is looking at ${group} · ${n} of ${of}`,
  // Results (`#results`, `#stopped`, `#failed`).
  found: (n: number) => `Found ${n}`,
  sourcesRead: (read: number, of: number) => `${read} of ${of} read`,
  groupsAsked: (asked: number, of: number) => `${asked} of ${of} looked at`,
  goOn: 'Go on',
  spanBy: (days: number, ai: string) => `Last ${days} days · ${ai}`,
  again: 'Discover again',
  failedLine: (name: string) => `Couldn’t read ${name}`,
  tryAgain: 'Try again',
  couldntAsk: (ai: string) => `Couldn’t ask ${ai}`,
  serviceOff: 'Event service off',
  startService: 'Start the event service',
  // A finding (`#results`, `#messages`, `#menu`, `#notuseful`).
  times: (n: number) => plural(n, 'time', 'times'),
  moreFor: (title: string) => `More for ${title}`,
  notUseful: 'Not useful',
  removed: 'Removed',
  undo: 'Undo',
  notKept: 'These aren’t kept: the event service’s key isn’t available.',
  make: 'Make it a workflow…',
  // Writing up what was seen (hand-over board `#writing`): it spins, with Stop and one line.
  writingUp: 'Writing up what was seen…',
  readingIts: (ai: string, messages: number, sessions: number) =>
    `${ai} is reading its ${[
      messages === 0 ? null : plural(messages, 'message', 'messages'),
      sessions === 0 ? null : plural(sessions, 'past session', 'past sessions'),
    ]
      .filter((part) => part !== null)
      .join(' and ')}`,
  messages: (n: number) => plural(n, 'message', 'messages'),
  fromWho: (names: readonly string[]) =>
    names.length === 0 ? '' : names.length === 1 ? ` · from ${names[0]}` : ` · from ${names.length} people`,
  more: (n: number) => `${n} more`,
  showAll: (n: number) => `Show all ${n}`,
  wouldDo: 'What a workflow would do',
  when: (place: string) => `When · ${place}`,
  steps: {
    judge: 'Ask a judge',
    route: 'Which project?',
    'linear-issue': 'Create a Linear issue',
    'find-session': 'Find a session',
    'start-session': 'Start a session',
    deliver: 'Deliver to the session',
    notify: 'Notify me',
    webhook: 'Send to a webhook',
  } satisfies Record<WorkflowDiscoverStep, string>,
  sessionActs: {
    read: 'read',
    post: 'posted',
    reply: 'replied',
    draft: 'drafted',
    send: 'sent',
    approval: 'asked for an approval',
  },
  sessionIn: (project: string | null, act: string) =>
    project === null ? `A session ${act}` : `A session in ${project} ${act}`,
  // A workflow does this already; Can't be a workflow yet (`#later`).
  doesAlready: 'A workflow does this already',
  openWorkflow: (id: string) => `Open ${id} ›`,
  later: 'Can’t be a workflow yet',
  whyNot: 'Why not',
  laterTerm: 'Starts at a set time',
  laterInfo: ['A workflow starts when a message comes. Starting one on a day and time isn’t there yet.'],
  // Nothing came up (`#nothing`).
  nothing: 'Nothing came up often enough',
  conversations: (n: number) => plural(n, 'conversation', 'conversations'),
  threads: (n: number) => plural(n, 'thread', 'threads'),
  sessionDays: (n: number) => `${n} days of sessions`,
  look90: 'Look at the last 90 days',
  done: 'Done',
  unreadable: 'The answer could not be read.',
  yesterday: DISCOVER_MODEL_WORDS.yesterday,
} as const;

const C = DISCOVER_WORKFLOWS_COPY;

/** The icon a source is marked with. */
const SOURCE_ICON: Readonly<Record<WorkflowSource['kind'], LucideIcon>> = {
  slack: MessageSquare,
  mail: Mail,
  sessions: History,
};

/** Each step's icon, as the designer's palette draws it. */
const STEP_ICON: Readonly<Record<WorkflowDiscoverStep, LucideIcon>> = {
  judge: Scale,
  route: FolderSearch,
  'linear-issue': FilePlus2,
  'find-session': Search,
  'start-session': Play,
  deliver: Send,
  notify: Bell,
  webhook: Webhook,
};

/** How many reads of one source run at most, so a long one can't hold the pane forever. */
const MOST_BATCHES = 20;
/** How many times a group too big for the model is asked again with half as much (§5: never refused for size). */
const LIMIT_RETRIES = 2;

/** Whether Discover workflows can run: core's and the channels' reads, the event service's ask, with workspaces. */
export function useCanDiscoverWorkflows(): boolean {
  const { installation, eventsVersion } = useAppData();
  const { supported } = useTenantView();
  const core = installation.state === 'ready' ? installation.value.version : null;
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  return supported && supports(core, 'discoverWorkflows') && supports(events, 'discoverWorkflows');
}

// ── What a run is, kept while the app runs ─────────────────────────────────────────────────────────────────────

/** Where one source's read stands. */
interface SourceRun {
  readonly state: 'waiting' | 'running' | 'done' | 'stopped' | 'failed';
  readonly cursor: string | null;
  /** How much it has read in its unit, and how far a bar has come (0 to 1). */
  readonly done: number;
  readonly fraction: number;
  readonly problem: string | null;
  /** It failed only because the event service isn't running. */
  readonly down: boolean;
}

const WAITING: SourceRun = { state: 'waiting', cursor: null, done: 0, fraction: 0, problem: null, down: false };

/** The agent's part: not asked yet, asking a group, answered, no AI account, or couldn't. */
type Agent =
  | { readonly state: 'idle' }
  | { readonly state: 'asking'; readonly group: string; readonly at: number; readonly of: number }
  | { readonly state: 'answered' }
  | { readonly state: 'none' }
  | { readonly state: 'failed'; readonly down: boolean };

/** What a group's ask came to: how much it held when asked, and its findings. */
interface Answer {
  readonly count: number;
  readonly findings: readonly FindingView[];
}

/** One run: what it read, from where, and what came of it. */
interface Run {
  readonly span: PeopleSpan;
  readonly provider: AnalyseProvider | null;
  readonly sources: readonly WorkflowSource[];
  readonly runs: ReadonlyMap<string, SourceRun>;
  readonly items: ReadonlyMap<string, readonly ReadItem[]>;
  readonly facts: readonly ReadFact[];
  readonly teams: ReadonlyMap<string, string>;
  /** Each group asked, by its key: what it held then and what came of it. */
  readonly answers: ReadonlyMap<string, Answer>;
  /** How many groups there were to ask, the last time. */
  readonly groups: number;
  readonly agent: Agent;
  readonly gone: ReadonlySet<string>;
  /** Stop was pressed while the groups were asked: some were not. */
  readonly askStopped: boolean;
  /** An answer said nothing was kept: the event service's key isn't available (kept findings design §4). */
  readonly notKept: boolean;
}

/** A finding being written up (hand-over §5): which, and how many messages and past sessions it reads, once known. */
interface Making {
  readonly fingerprint: string;
  readonly messages: number | null;
  readonly sessions: number | null;
}

/** What each workspace's last run found, while the app runs: gone when it quits (§6). Written nowhere. */
const KEPT = new Map<string, Run>();

/** Forgets what every run found: for a test that starts afresh. */
export function forgetDiscoverWorkflows(): void {
  KEPT.clear();
}

/** The pane's phase. */
type Phase = 'choose' | 'reading' | 'asking' | 'results';

/** One run of reads and asks: replaced by the next, so an older one's answers are never said of it. */
interface Control {
  readonly token: symbol;
  stopReads: boolean;
  stopAsks: boolean;
}

// ── Sources and Run on ─────────────────────────────────────────────────────────────────────────────────────────

const byAlias = <T extends { alias?: unknown }>(list: unknown): Map<string, T> => {
  const map = new Map<string, T>();
  if (!Array.isArray(list)) return map;
  for (const each of list as T[]) if (typeof each?.alias === 'string') map.set(each.alias, each);
  return map;
};

/**
 * The workspace's sources (§4): its Slack workspaces, its past sessions and its mailboxes, where those channels are
 * here. Only this workspace's: another's accounts are never offered.
 */
function useSources(tenant: TenantViewV1 | null): WorkflowSource[] {
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const gmailHere = present.includes('gmail');
  const slackHere = present.includes('slack');
  const gmail = useCall<unknown>(gmailHere ? { kind: 'accounts', product: 'gmail' } : null);
  const slack = useCall<unknown>(slackHere ? { kind: 'accounts', product: 'slack' } : null);
  return useMemo(() => {
    if (tenant === null) return [];
    const inboxes = byAlias<InboxView>(gmail.result.state === 'ready' ? gmail.result.value : null);
    const workspaces = byAlias<WorkspaceView>(slack.result.state === 'ready' ? slack.result.value : null);
    const slackSources: WorkflowSource[] = [];
    const mailSources: WorkflowSource[] = [];
    for (const account of tenant.accounts) {
      if (account.platform === 'slack' && slackHere)
        slackSources.push({
          id: `slack:${account.id}`,
          kind: 'slack',
          ask: account.name,
          account: account.id,
          name: workspaces.get(account.name)?.workspaceName ?? account.name,
        });
      if (account.platform === 'gmail' && gmailHere)
        mailSources.push({
          id: `mail:${account.id}`,
          kind: 'mail',
          ask: account.name,
          account: account.id,
          name: inboxes.get(account.name)?.email ?? account.name,
        });
    }
    const sessions: WorkflowSource = {
      id: 'sessions',
      kind: 'sessions',
      ask: tenant.word,
      account: null,
      name: C.pastSessions,
    };
    return [...slackSources, sessions, ...mailSources];
  }, [tenant, gmail.result, slack.result, gmailHere, slackHere]);
}

/** A source as its banner chip and its lines name it: a mailbox by its address, the others with their kind. */
function sourceWords(source: WorkflowSource): string {
  return source.kind === 'slack' ? `${source.name} ${C.words.slack}` : source.name;
}

/** Run on's choices: the AI accounts this workspace may use for Analyse, signed in or with a key. */
function useRunOn(word: string | null, tenant: TenantViewV1 | null) {
  const { accounts, reload } = useAiAccountList({ check: 'once' });
  useReloadOnServiceTurn(reload);
  const offered = useMemo((): AnalyseProvider[] => {
    if (accounts === null || word === null) return [];
    return ANALYSE_PROVIDERS.filter((each) => {
      const account = accounts.find((entry) => entry.id === each);
      return account !== undefined && account.hasCredential !== false && aiEnabledIn(account, word);
    });
  }, [accounts, word]);
  const choice = tenant?.jobs.analyse;
  const fallback = offered.find((each) => each === choice) ?? offered[0] ?? null;
  return { offered, fallback, known: accounts !== null };
}

/** Run on's words for an account: Claude or Codex on this Mac, or a provider on its key. */
function runOnWords(provider: AnalyseProvider): string {
  const words = AI_ACCOUNT_WORDS[provider];
  return provider === 'claude' || provider === 'codex' ? `${words.short} · this Mac` : `${words.short} · key`;
}

// ── Times ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** "last Tue", or "yesterday". */
function lastWords(at: string | null): string {
  if (at === null) return '';
  const day = dayWords(at);
  return day === C.yesterday ? 'yesterday' : `last ${day}`;
}

// ── The pane ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface DiscoverWorkflowsProps {
  /** The workflows the list holds, for "A workflow does this already": its status. */
  rules: readonly RuleRow[] | null;
  onClose: () => void;
  /** Make it a workflow…: Describe it, for `workspace`, with the finding's words and messages. */
  onMake: (seed: DiscoverSeedV1, workspace: string) => void;
  /** Open <workflow> ›: that workflow's page. */
  onOpenWorkflow: (ruleId: string) => void;
  /** What the event service keeps changed — a run ended, a finding was removed or put back: the list reads it again. */
  onFindingsChanged?: (() => void) | undefined;
}

/** The pane, with its toasts. */
export function DiscoverWorkflows(props: DiscoverWorkflowsProps) {
  return (
    <Toast.Provider>
      <DiscoverWorkflowsPane {...props} />
      {/* A hairline all round, never a stripe down its left edge (the hard rule). */}
      <Toast.Viewport toastClassName="border-l border-l-border" />
    </Toast.Provider>
  );
}

function DiscoverWorkflowsPane({ rules, onClose, onMake, onOpenWorkflow, onFindingsChanged }: DiscoverWorkflowsProps) {
  const bridge = useBridge();
  const toast = useToast();
  const navigate = useShellNavigate();
  const titleId = useId();
  const { view, tenants } = useTenantView();
  const service = useEventService();
  // Under All workspaces, it asks which first (§4): the one it would choose, until another is picked.
  const [picked, setPicked] = useState<string | null>(null);
  const word = picked ?? workspaceHere(view, tenants);
  const tenant = tenants.find((each) => each.word === word) ?? null;
  const sources = useSources(tenant);
  const runOn = useRunOn(word, tenant);
  const [chosenRunOn, setChosenRunOn] = useState<AnalyseProvider | null>(null);
  const provider = chosenRunOn !== null && runOn.offered.includes(chosenRunOn) ? chosenRunOn : runOn.fallback;

  // The last results, while the app runs (§6): opening the pane again shows them, with Discover again.
  const kept = word === null ? undefined : KEPT.get(word);
  const [run, setRunState] = useState<Run | null>(kept ?? null);
  const [phase, setPhase] = useState<Phase>(kept === undefined ? 'choose' : 'results');
  const [off, setOff] = useState<ReadonlySet<string> | null>(null);
  const [span, setSpan] = useState<PeopleSpan>(kept?.span ?? '30d');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  // Make it a workflow…: the finding written up, and what it reads; the ask's own token, so Stop drops its answer.
  const [making, setMaking] = useState<Making | null>(null);
  const writeup = useRef<symbol | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  const [refusals, setRefusals] = useState<ReadonlyMap<string, string>>(new Map());
  const [stopping, setStopping] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const control = useRef<Control | null>(null);
  const changed = useRef(onFindingsChanged);
  changed.current = onFindingsChanged;
  const runRef = useRef<Run | null>(run);
  const alive = useRef(true);
  const wordRef = useRef(word);
  wordRef.current = word;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Closed while it read or asked: what it read is kept, as if Stop had been pressed, to Go on from.
      const left = runRef.current;
      const here = wordRef.current;
      if (control.current !== null && left !== null && here !== null)
        KEPT.set(here, {
          ...left,
          runs: new Map(
            [...left.runs].map(([id, each]) => [
              id,
              each.state === 'running' || each.state === 'waiting' ? { ...each, state: 'stopped' } : each,
            ]),
          ),
          agent: left.agent.state === 'asking' ? { state: 'idle' } : left.agent,
          askStopped: left.agent.state === 'asking' || left.askStopped,
        });
      control.current = null;
    };
  }, []);
  // The workspace read once its list is: its last results, if it has any.
  useEffect(() => {
    if (word === null || control.current !== null) return;
    const last = KEPT.get(word) ?? null;
    if (last === runRef.current) return;
    runRef.current = last;
    setRunState(last);
    setPhase(last === null ? 'choose' : 'results');
    if (last !== null) setSpan(last.span);
  }, [word]);

  /** Changes the run, here and in what the app keeps for this workspace. */
  const change = useCallback(
    (next: (before: Run) => Run) => {
      const before = runRef.current;
      if (before === null) return;
      const after = next(before);
      runRef.current = after;
      if (word !== null) KEPT.set(word, after);
      if (alive.current) setRunState(after);
    },
    [word],
  );
  const setRun = useCallback(
    (id: string, next: (now: SourceRun) => SourceRun) =>
      change((before) => ({ ...before, runs: new Map(before.runs).set(id, next(before.runs.get(id) ?? WAITING)) })),
    [change],
  );

  // Ticked at first (§12): Slack and Past sessions; mail offered, unticked.
  const ticked = useMemo(
    () =>
      new Set(
        sources
          .filter((source) => (off === null ? TICKED_AT_FIRST[source.kind] : !off.has(source.id)))
          .map((s) => s.id),
      ),
    [sources, off],
  );
  const chosen = sources.filter((source) => ticked.has(source.id));

  /** One source, a batch a call, from where it stood: Stop takes effect between calls. */
  const readSource = useCallback(
    async (source: WorkflowSource, own: Control, since: PeopleSpan) => {
      const live = () => control.current?.token === own.token && alive.current;
      for (let batch = 0; batch < MOST_BATCHES; batch += 1) {
        if (!live()) return;
        if (own.stopReads) {
          setRun(source.id, (now) => ({ ...now, state: 'stopped' }));
          return;
        }
        const before = runRef.current?.runs.get(source.id) ?? WAITING;
        setRun(source.id, (now) => ({ ...now, state: 'running', problem: null, down: false }));
        let result: CliResult | null = null;
        let problem: string = C.unreadable;
        try {
          result = await bridge.cli(workflowSourceCall(source, since, before.cursor));
        } catch (error) {
          problem = errorMessage(error);
        }
        if (!live()) return;
        const fail = () => {
          const down = result !== null && result.status === 'failed' && isServiceDown(result);
          if (result !== null && result.status === 'failed') problem = result.message;
          setRun(source.id, (now) => ({ ...now, state: 'failed', problem, down }));
        };
        if (result === null || result.status !== 'ok') return fail();
        if (source.kind === 'sessions') {
          const read = readActivityWrites(result.data);
          if (read === null) return fail();
          change((now) => ({ ...now, facts: readFacts(read) }));
          setRun(source.id, (now) => ({
            ...now,
            state: 'done',
            cursor: null,
            fraction: 1,
            done: read.keptDays > 0 ? Math.min(read.keptDays, SPAN_DAYS[since]) : SPAN_DAYS[since],
          }));
          return;
        }
        const slack = source.kind === 'slack' ? readSlackYourThreads(result.data) : null;
        const mail = source.kind === 'mail' ? readMailYourThreads(result.data) : null;
        const read = slack ?? mail;
        if (read === null) return fail();
        const found = slack !== null ? slackItems(source, slack) : mail !== null ? mailItems(source, mail) : [];
        let all: readonly ReadItem[] = [];
        change((now) => {
          all = [...(now.items.get(source.id) ?? []), ...found];
          const teams =
            slack !== null && slack.teamId !== '' && source.account !== null
              ? new Map(now.teams).set(source.account, slack.teamId)
              : now.teams;
          return { ...now, items: new Map(now.items).set(source.id, all), teams };
        });
        const next = read.complete === false ? null : read.cursor;
        const done = slack !== null ? new Set(all.map((item) => item.conversation)).size : read.read;
        const fraction =
          slack !== null
            ? Math.min(1, slack.read / Math.max(1, Math.min(slack.total, SLACK_MOST)))
            : Math.min(1, read.read / MAIL_MOST);
        setRun(source.id, (now) => ({
          ...now,
          cursor: next,
          done,
          fraction: next === null ? 1 : fraction,
          state: next === null ? 'done' : now.state,
        }));
        if (next === null) return;
      }
      setRun(source.id, (now) => ({ ...now, state: 'done', fraction: 1 }));
    },
    [bridge, change, setRun],
  );

  /**
   * Asks about each group whose content changed since it was last asked about, one after another (§5): the busiest
   * first. Stop ends after the group being asked. A group too big for the model is asked again with half as much.
   */
  const askGroups = useCallback(
    async (own: Control) => {
      const live = () => control.current?.token === own.token && alive.current;
      const now = runRef.current;
      if (now === null || word === null) return;
      const readHere = now.sources.filter((source) => {
        const state = now.runs.get(source.id)?.state;
        return state === 'done' || state === 'stopped';
      });
      const items = readHere.flatMap((source) => now.items.get(source.id) ?? []);
      const facts = readHere.some((source) => source.kind === 'sessions') ? now.facts : [];
      const groups = await groupsOf(items, facts);
      if (!live()) return;
      const due = groups.filter(
        (group) => now.answers.get(group.key)?.count !== group.items.length + group.facts.length,
      );
      change((before) => ({ ...before, groups: groups.length, askStopped: false }));
      let index = groups.length - due.length;
      let unanswered = 0;
      for (const group of due) {
        if (!live()) return;
        if (own.stopAsks) {
          change((before) => ({ ...before, askStopped: true }));
          break;
        }
        index += 1;
        change((before) => ({
          ...before,
          agent: { state: 'asking', group: group.name, at: index, of: groups.length },
        }));
        let most = { items: REQUEST_ITEMS_MOST, facts: REQUEST_FACTS_MOST };
        let outcome: 'ok' | 'none' | 'failed' | 'down' = 'failed';
        for (let attempt = 0; attempt <= LIMIT_RETRIES; attempt += 1) {
          const ask = await groupAsk({ workspace: word, provider: now.provider, group, teams: now.teams, most });
          if (ask === null) {
            outcome = 'ok';
            break;
          }
          let result: CliResult;
          try {
            result = await bridge.cli({ kind: 'workflowDiscover', request: ask.request });
          } catch {
            outcome = 'failed';
            break;
          }
          if (!live()) return;
          const answer = result.status === 'ok' ? readWorkflowDiscover(result.data) : null;
          if (answer?.kind === 'findings') {
            const findings = findingViews(ask, answer.findings, answer.provider);
            change((before) => ({
              ...before,
              answers: new Map(before.answers).set(group.key, {
                count: group.items.length + group.facts.length,
                findings,
              }),
              notKept: before.notKept || answer.notKept === 'NO_KEY',
            }));
            outcome = 'ok';
            break;
          }
          if (answer?.kind === 'no-account') {
            outcome = 'none';
            break;
          }
          if (answer?.kind === 'failed' && answer.code === 'LIMIT') {
            // Half as much, newest kept; never fewer messages than a repeat needs.
            most = {
              items: Math.max(GROUP_LEAST, Math.floor(ask.request.items.length / 2)),
              facts: Math.floor(ask.request.facts.length / 2),
            };
            continue;
          }
          outcome = result.status === 'failed' && isServiceDown(result) ? 'down' : 'failed';
          break;
        }
        if (!live()) return;
        if (outcome === 'none') {
          change((before) => ({ ...before, agent: { state: 'none' } }));
          return;
        }
        if (outcome === 'down') {
          change((before) => ({ ...before, agent: { state: 'failed', down: true } }));
          return;
        }
        // One group the AI couldn't answer doesn't end the run: the others are still asked, and Try again asks again
        // only about the groups left unanswered.
        if (outcome === 'failed') unanswered += 1;
      }
      change((before) => ({
        ...before,
        agent: unanswered > 0 ? { state: 'failed', down: false } : { state: 'answered' },
      }));
    },
    [bridge, change, word],
  );

  /** Reads `which`, each on its own; once they all end, asks about the groups (§5). */
  const go = useCallback(
    async (which: readonly WorkflowSource[], since: PeopleSpan) => {
      const own: Control = { token: Symbol('discover-workflows'), stopReads: false, stopAsks: false };
      control.current = own;
      setStopping(false);
      if (which.length > 0) {
        setPhase('reading');
        await Promise.all(which.map((source) => readSource(source, own, since)));
        if (control.current?.token !== own.token || !alive.current) return;
      }
      setPhase('asking');
      setStopping(false);
      await askGroups(own);
      if (control.current?.token !== own.token || !alive.current) return;
      control.current = null;
      setStopping(false);
      setPhase('results');
      // What it found is kept by now: the list reads it again.
      changed.current?.();
    },
    [readSource, askGroups],
  );

  /** Discover: every source ticked, from the start; or, from Nothing came up, the same ones over 90 days. */
  const start = (
    since: PeopleSpan = span,
    which: readonly WorkflowSource[] = chosen,
    on: AnalyseProvider | null = provider,
  ) => {
    if (word === null) return;
    const fresh: Run = {
      span: since,
      provider: on,
      sources: which,
      runs: new Map(which.map((source) => [source.id, WAITING])),
      items: new Map(),
      facts: [],
      teams: new Map(),
      answers: new Map(),
      groups: 0,
      agent: { state: 'idle' },
      gone: new Set(),
      askStopped: false,
      notKept: false,
    };
    runRef.current = fresh;
    KEPT.set(word, fresh);
    setRunState(fresh);
    setOpen(new Set());
    setWhole(new Set());
    setRefusals(new Map());
    void go(which, since);
  };

  const stop = () => {
    const own = control.current;
    if (own === null) return;
    if (phase === 'reading') own.stopReads = true;
    else own.stopAsks = true;
    setStopping(true);
  };

  /** Go on: the sources Stop left, from where they stood; then the groups that changed, or were not asked about. */
  const goOn = () => {
    if (run === null) return;
    const left = run.sources.filter((source) => run.runs.get(source.id)?.state === 'stopped');
    void go(left, run.span);
  };

  /** Try again on a source that couldn't be read: from where it stood, then the groups it changed. */
  const retry = (source: WorkflowSource) => {
    if (run === null || control.current !== null) return;
    void go([source], run.span);
  };

  /** Try again on the AI: the AI accounts read again first when none were, then the groups not answered yet. */
  const askAgain = async () => {
    if (run === null) return;
    setRetrying(true);
    change((before) => ({ ...before, provider: before.provider ?? provider }));
    try {
      await go([], run.span);
    } finally {
      if (alive.current) setRetrying(false);
    }
  };

  /**
   * Not useful (kept findings design 2026-11-23 §6): the kept finding removed at once, then hidden, with Undo for 8
   * seconds; nothing is remembered, so a later run may find it again. One that wasn't kept is only hidden here.
   */
  const notUseful = async (finding: FindingView) => {
    if (word === null) return;
    const kept = finding.kept;
    setWriting(finding.fingerprint);
    const said =
      kept === null ? null : await keptChange(bridge, { kind: 'workflowFindingRemove', workspace: word, id: kept.id });
    if (!alive.current) return;
    setWriting(null);
    setRefusals((now) => {
      const next = new Map(now);
      if (said === null) next.delete(finding.fingerprint);
      else next.set(finding.fingerprint, said);
      return next;
    });
    if (said !== null) return;
    change((before) => ({ ...before, gone: new Set([...before.gone, finding.fingerprint]) }));
    if (kept !== null) changed.current?.();
    toast.add({
      title: C.removed,
      tone: 'ok',
      timeout: UNDO_MS,
      actionProps: {
        children: C.undo,
        onClick: () => {
          void (async () => {
            const back =
              kept === null
                ? null
                : await keptChange(bridge, { kind: 'workflowFindingRestore', workspace: word, id: kept.id });
            if (back !== null) {
              toast.add({ title: back, tone: 'danger' });
              return;
            }
            change((before) => {
              const gone = new Set(before.gone);
              gone.delete(finding.fingerprint);
              return { ...before, gone };
            });
            if (kept !== null) changed.current?.();
          })();
        },
      },
    });
  };

  /**
   * Make it a workflow… (hand-over §5): the finding's own messages and sessions asked once more, of the AI that found
   * it, for a write-up of what was seen. It spins, with Stop, until the answer comes; then Describe it opens with it,
   * or with why it couldn't be made. Stop, or closing the pane, drops a later answer: nothing opens.
   */
  const make = async (finding: FindingView) => {
    if (word === null || making !== null) return;
    const own = Symbol('writeup');
    writeup.current = own;
    const live = () => writeup.current === own && alive.current;
    setMaking({ fingerprint: finding.fingerprint, messages: null, sessions: null });
    const on = finding.provider ?? run?.provider ?? null;
    const by = on === null ? '' : AI_ACCOUNT_WORDS[on].short;
    const days = Number.parseInt(run?.span ?? span, 10);
    const built = await writeupRequest({ workspace: word, provider: finding.provider, view: finding });
    if (!live()) return;
    let result: WorkflowWriteupResultV1 | null = null;
    if (built !== null) {
      setMaking({
        fingerprint: finding.fingerprint,
        messages: built.request.items.length,
        sessions: built.request.facts.length,
      });
      result = await askWriteup(bridge, built.request);
      if (!live()) return;
    }
    writeup.current = null;
    onMake(seedOf(finding, by, days, built, result), word);
  };

  /** Stop, while it writes up: back on the finding; whatever it answers later is dropped. */
  const stopWriting = () => {
    writeup.current = null;
    setMaking(null);
  };

  const shownProvider = run?.provider ?? provider;
  const ai = shownProvider === null ? '' : AI_ACCOUNT_WORDS[shownProvider].short;
  const header = (
    <DetailHeader
      titleId={titleId}
      title={C.title}
      beside={
        <span className="flex items-center gap-(--cue-space-2)">
          {tenant === null ? null : (
            <span
              data-slot="discover-workspace"
              className="inline-flex items-center gap-(--cue-space-2) rounded-full bg-surface-2 py-(--cue-space-1) pr-(--cue-space-2) pl-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted"
            >
              <TenantMark tenant={tenant} />
              <UntrustedText text={tenant.label} />
            </span>
          )}
          <InfoPopover term={C.title} label={C.about} sentences={C.info(tenant?.label ?? '', ai || 'The AI')} />
        </span>
      }
      actions={<IconButton size="sm" variant="ghost" icon={X} aria-label={C.close} title={C.close} onClick={onClose} />}
    />
  );

  let body: ReactNode;
  if (phase === 'choose' || run === null) {
    body = (
      <ChooseView
        tenants={view.kind === 'all' && tenants.length > 1 ? tenants : []}
        word={word}
        onWord={(next) => {
          setPicked(next);
          setOff(null);
        }}
        sources={sources}
        ticked={ticked}
        onPick={(id, on) =>
          setOff(() => {
            const next = new Set(sources.filter((source) => !ticked.has(source.id)).map((source) => source.id));
            if (on) next.delete(id);
            else next.add(id);
            return next;
          })
        }
        span={span}
        onSpan={setSpan}
        offered={runOn.offered}
        provider={provider}
        onProvider={setChosenRunOn}
        workspace={tenant?.label ?? ''}
        onSetUp={navigate === null ? null : () => navigate({ screen: 'ai-accounts' })}
        canStart={chosen.length > 0 && provider !== null && word !== null}
        onStart={() => start()}
      />
    );
  } else {
    body = (
      <RunView
        run={run}
        workspace={word}
        phase={phase}
        stopping={stopping}
        onStop={stop}
        onGoOn={goOn}
        onRetry={retry}
        onAskAgain={() => void askAgain()}
        retrying={retrying}
        onAgain={() => setPhase('choose')}
        onLook90={() => {
          setSpan('90d');
          start('90d', run.sources, run.provider);
        }}
        onClose={onClose}
        onSetUp={navigate === null ? null : () => navigate({ screen: 'ai-accounts' })}
        serviceOff={service.canStart || service.state === 'starting'}
        onStartService={() => void service.start()}
        open={open}
        onToggle={(fingerprint) =>
          setOpen((now) => {
            const next = new Set(now);
            if (next.has(fingerprint)) next.delete(fingerprint);
            else next.add(fingerprint);
            return next;
          })
        }
        whole={whole}
        onWhole={(fingerprint) => setWhole((now) => new Set([...now, fingerprint]))}
        making={making}
        onMake={(finding) => void make(finding)}
        onStopWriting={stopWriting}
        writing={writing}
        refusals={refusals}
        onNotUseful={(finding) => void notUseful(finding)}
        rules={rules}
        onOpenWorkflow={onOpenWorkflow}
      />
    );
  }
  return (
    <section
      aria-labelledby={titleId}
      data-slot="discover-workflows"
      data-phase={phase}
      className="flex w-full min-w-0 max-w-(--cue-measure-wide) flex-col gap-(--cue-space-3)"
    >
      {header}
      {body}
    </section>
  );
}

/**
 * The write-up of one finding, asked of the event service (hand-over §4), by Make it a workflow… and by Try again: what
 * it came to. An answer that can't be read is the AI's (`ANSWER_REFUSED`); a call that failed couldn't reach it.
 */
export async function askWriteup(bridge: Bridge, request: WorkflowWriteupRequestV1): Promise<WorkflowWriteupResultV1> {
  try {
    const answer = await bridge.cli({ kind: 'workflowDiscoverWriteup', request });
    return answer.status === 'ok'
      ? (readWorkflowWriteup(answer.data) ?? { kind: 'failed', code: 'ANSWER_REFUSED' })
      : { kind: 'failed', code: 'PROVIDER' };
  } catch {
    return { kind: 'failed', code: 'PROVIDER' };
  }
}

/** How long Not useful's Undo stands (kept findings design §6): 8 seconds. */
export const UNDO_MS = 8000;

/**
 * Not useful or its Undo on a kept finding, written: null once it is (or it was already gone), or what refused it, in
 * words.
 */
export async function keptChange(
  bridge: Bridge,
  call: Extract<Call, { kind: 'workflowFindingRemove' | 'workflowFindingRestore' }>,
): Promise<string | null> {
  try {
    const result = await bridge.cli(call);
    return result.status === 'ok' ? null : result.status === 'failed' ? result.message : C.unreadable;
  } catch (error) {
    return errorMessage(error);
  }
}

// ── Choose ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Choose (`#choose`, `#runon`, `#sent`, `#no-agent`): what to read, from when, and what looks for repeats. */
function ChooseView({
  tenants,
  word,
  onWord,
  sources,
  ticked,
  onPick,
  span,
  onSpan,
  offered,
  provider,
  onProvider,
  workspace,
  onSetUp,
  canStart,
  onStart,
}: {
  tenants: readonly TenantViewV1[];
  word: string | null;
  onWord: (word: string) => void;
  sources: readonly WorkflowSource[];
  ticked: ReadonlySet<string>;
  onPick: (id: string, on: boolean) => void;
  span: PeopleSpan;
  onSpan: (span: PeopleSpan) => void;
  offered: readonly AnalyseProvider[];
  provider: AnalyseProvider | null;
  onProvider: (provider: AnalyseProvider) => void;
  workspace: string;
  onSetUp: (() => void) | null;
  canStart: boolean;
  onStart: () => void;
}) {
  const head = (text: string) => (
    <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">{text}</h3>
  );
  return (
    <div data-slot="discover-choose" className="flex flex-col gap-(--cue-space-5)">
      {tenants.length === 0 ? null : (
        <section aria-label={C.workspace} className="flex flex-col gap-(--cue-space-2)">
          {head(C.workspace)}
          <Select
            aria-label={C.workspace}
            size="sm"
            items={tenants.map((each) => ({ value: each.word, label: <UntrustedText text={each.label} /> }))}
            value={word}
            onValueChange={(value) => (value === null ? undefined : onWord(String(value)))}
          />
        </section>
      )}
      <section aria-label={C.read} className="flex flex-col">
        {head(C.read)}
        <ul data-slot="discover-sources" className="m-0 mt-(--cue-space-1) flex list-none flex-col p-0">
          {sources.map((source) => {
            const Icon = SOURCE_ICON[source.kind];
            return (
              <li
                key={source.id}
                data-source={source.id}
                className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2)"
              >
                <Checkbox
                  size="sm"
                  aria-label={sourceWords(source)}
                  checked={ticked.has(source.id)}
                  onCheckedChange={(checked: boolean) => onPick(source.id, checked)}
                />
                <Icon aria-hidden="true" className="size-4 shrink-0 text-fg-subtle" />
                <span className="min-w-0 flex-1 truncate text-(length:--cue-text-body) text-fg">
                  <UntrustedText text={source.name} />{' '}
                  <span className="text-fg-muted">{`· ${C.subs[source.kind]}`}</span>
                </span>
                <span className="shrink-0 text-(length:--cue-text-ui) text-fg-subtle">{C.words[source.kind]}</span>
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-label={C.from} className="flex flex-col gap-(--cue-space-2)">
        {head(C.from)}
        <Select
          aria-label={C.from}
          size="sm"
          items={PEOPLE_SPANS.map((each) => ({ value: each, label: C.lastDays(SPAN_DAYS[each]) }))}
          value={span}
          onValueChange={(value) => {
            const next = PEOPLE_SPANS.find((each) => each === value);
            if (next !== undefined) onSpan(next);
          }}
        />
      </section>
      <section aria-label={C.repeats} className="flex flex-col gap-(--cue-space-2)">
        {head(C.repeats)}
        {provider === null ? (
          <p
            data-slot="no-agent"
            className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
          >
            <StatusMark tone="neutral">{C.noAgent}</StatusMark>
            {onSetUp === null ? null : (
              <Button size="sm" variant="ghost" className="text-accent" onClick={onSetUp}>
                {C.setUp}
              </Button>
            )}
          </p>
        ) : (
          <div className="flex items-center gap-(--cue-space-3)">
            <span className="w-32 shrink-0 text-(length:--cue-text-ui) text-fg-subtle">{C.runOn}</span>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                render={
                  <Button size="sm" variant="secondary" aria-label={C.runOn} data-slot="run-on">
                    {runOnWords(provider)}
                    <ChevronDown aria-hidden="true" className="size-3.5 text-fg-subtle" />
                  </Button>
                }
              />
              <DropdownMenu.Content align="start" aria-label={C.runOn}>
                {offered.map((each) => (
                  <DropdownMenu.CheckboxItem
                    key={each}
                    closeOnClick
                    checked={each === provider}
                    onCheckedChange={() => onProvider(each)}
                  >
                    {runOnWords(each)}
                  </DropdownMenu.CheckboxItem>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            <InfoPopover
              term={runOnWords(provider)}
              label={C.whatSent}
              sentences={[C.sent, C.stays(provider, workspace)]}
            />
          </div>
        )}
      </section>
      <div className="flex flex-wrap items-center gap-(--cue-space-3)">
        <Button variant="primary" data-slot="discover-start" disabled={!canStart} onClick={onStart}>
          {C.discover}
        </Button>
        {provider === null ? null : (
          <span data-slot="discover-reads-line" className="text-(length:--cue-text-ui) text-fg-subtle">
            {C.readsLine(AI_ACCOUNT_WORDS[provider].short)}
          </span>
        )}
      </div>
    </div>
  );
}

// ── Reading and results ────────────────────────────────────────────────────────────────────────────────────────

/** The banner while it reads and asks (board `.bn`): a spinner, a bar, Stop, each source's progress, and the AI's. */
function Banner({ run, phase, stopping, onStop }: { run: Run; phase: Phase; stopping: boolean; onStop: () => void }) {
  const ai = run.provider === null ? '' : AI_ACCOUNT_WORDS[run.provider].short;
  const reads =
    run.sources.length === 0
      ? 1
      : run.sources.reduce(
          (sum, source) =>
            sum +
            ((run.runs.get(source.id) ?? WAITING).state === 'failed'
              ? 1
              : (run.runs.get(source.id) ?? WAITING).fraction),
          0,
        ) / run.sources.length;
  const asking = run.agent.state === 'asking' ? run.agent : null;
  const value =
    phase === 'reading' ? reads * 85 : 85 + (asking === null ? 0 : (asking.at / Math.max(1, asking.of)) * 14);
  return (
    <div data-slot="discover-banner-pin" className="sticky top-0 z-10 min-w-0 bg-bg pb-(--cue-space-2)">
      <section
        aria-label={C.discovering}
        aria-busy="true"
        data-slot="discover-banner"
        className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3) rounded-surface border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
      >
        <Spinner size="sm" label={C.discovering} />
        <span className="shrink-0 font-semibold text-(length:--cue-text-ui) text-fg">{C.discovering}</span>
        <Progress value={Math.round(value)} aria-label={C.discovering} height={4} className="min-w-16 flex-1" />
        <Button size="sm" variant="secondary" loading={stopping} onClick={onStop}>
          {C.stop}
        </Button>
        <span
          data-slot="discover-sources-progress"
          className="flex basis-full flex-wrap gap-x-(--cue-space-4) gap-y-(--cue-space-1)"
        >
          {run.sources.map((source) => {
            const each = run.runs.get(source.id) ?? WAITING;
            const Icon = SOURCE_ICON[source.kind];
            const unit = C.units[source.kind];
            const tail =
              each.state === 'failed'
                ? ` · ${C.couldntRead}`
                : each.state === 'done' || each.state === 'running' || each.state === 'stopped'
                  ? each.done === 0 && each.state === 'running'
                    ? ''
                    : ` · ${C.progress(each.done, null, unit)}`
                  : '';
            return (
              <span
                key={source.id}
                data-source={source.id}
                data-state={each.state}
                className={`inline-flex items-center gap-(--cue-space-1) whitespace-nowrap text-(length:--cue-text-label) tabular-nums ${each.state === 'waiting' ? 'text-fg-subtle' : 'text-fg-muted'}`}
              >
                {each.state === 'done' ? (
                  <CircleCheck aria-hidden="true" className="size-3.5 text-ok" />
                ) : each.state === 'running' ? (
                  <Spinner size="sm" aria-hidden="true" />
                ) : each.state === 'failed' ? (
                  <CircleAlert aria-hidden="true" className="size-3.5 text-danger" />
                ) : (
                  <Icon aria-hidden="true" className="size-3.5 text-fg-subtle" />
                )}
                <UntrustedText text={`${sourceWords(source)}${tail}`} />
              </span>
            );
          })}
          <span
            data-slot="discover-agent-progress"
            data-state={asking === null ? 'waiting' : 'asking'}
            className={`inline-flex items-center gap-(--cue-space-1) whitespace-nowrap text-(length:--cue-text-label) tabular-nums ${asking === null ? 'text-fg-subtle' : 'text-fg-muted'}`}
          >
            {asking === null ? (
              <Sparkles aria-hidden="true" className="size-3.5 text-fg-subtle" />
            ) : (
              <Spinner size="sm" aria-hidden="true" />
            )}
            {asking === null
              ? C.looksFor(ai)
              : withName((group) => C.lookingAt(ai, group, asking.at, asking.of), asking.group)}
          </span>
        </span>
      </section>
    </div>
  );
}

/** Two cards drawn while it reads, the shape findings will take. */
function FindingSkeletons() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-(--cue-space-3)">
      {['w-1/2', 'w-2/5'].map((width) => (
        <div
          key={width}
          className="flex flex-col gap-(--cue-space-2) rounded-surface border border-border bg-surface-1 p-(--cue-space-3)"
        >
          <Skeleton className={`h-3.5 ${width}`} />
          <Skeleton className="h-3 w-3/5" />
          <Skeleton className="h-4 w-2/3 rounded-full" />
        </div>
      ))}
    </div>
  );
}

function RunView({
  run,
  workspace,
  phase,
  stopping,
  onStop,
  onGoOn,
  onRetry,
  onAskAgain,
  retrying,
  onAgain,
  onLook90,
  onClose,
  onSetUp,
  serviceOff,
  onStartService,
  open,
  onToggle,
  whole,
  onWhole,
  making,
  onMake,
  onStopWriting,
  writing,
  refusals,
  onNotUseful,
  rules,
  onOpenWorkflow,
}: {
  run: Run;
  /** The workspace it looks in. */
  workspace: string | null;
  phase: Phase;
  stopping: boolean;
  onStop: () => void;
  onGoOn: () => void;
  onRetry: (source: WorkflowSource) => void;
  onAskAgain: () => void;
  retrying: boolean;
  onAgain: () => void;
  onLook90: () => void;
  onClose: () => void;
  onSetUp: (() => void) | null;
  serviceOff: boolean;
  onStartService: () => void;
  open: ReadonlySet<string>;
  onToggle: (fingerprint: string) => void;
  whole: ReadonlySet<string>;
  onWhole: (fingerprint: string) => void;
  making: Making | null;
  onMake: (finding: FindingView) => void;
  onStopWriting: () => void;
  writing: string | null;
  refusals: ReadonlyMap<string, string>;
  onNotUseful: (finding: FindingView) => void;
  rules: readonly RuleRow[] | null;
  onOpenWorkflow: (ruleId: string) => void;
}) {
  const ai = run.provider === null ? '' : AI_ACCOUNT_WORDS[run.provider].short;
  const busy = phase === 'reading' || phase === 'asking';
  const state = (source: WorkflowSource) => (run.runs.get(source.id) ?? WAITING).state;
  const failed = run.sources.filter((source) => state(source) === 'failed');
  const stopped = run.sources.filter((source) => state(source) === 'stopped');
  const doneCount = run.sources.filter((source) => state(source) === 'done').length;
  const all = [...run.answers.values()].flatMap((answer) => answer.findings);
  const shown = shownFindings(all, run.gone);
  const nothing =
    phase === 'results' &&
    all.length === 0 &&
    failed.length === 0 &&
    stopped.length === 0 &&
    !run.askStopped &&
    run.agent.state === 'answered';
  if (nothing) {
    const conversations = new Set(
      run.sources
        .filter((source) => source.kind === 'slack')
        .flatMap((source) => (run.items.get(source.id) ?? []).map((item) => `${item.account}|${item.conversation}`)),
    ).size;
    const threads = run.sources
      .filter((source) => source.kind === 'mail')
      .reduce((sum, source) => sum + (run.runs.get(source.id)?.done ?? 0), 0);
    const sessions = run.sources.find((source) => source.kind === 'sessions');
    const facts = [
      C.lastDays(SPAN_DAYS[run.span]),
      ...(run.sources.some((source) => source.kind === 'slack') ? [C.conversations(conversations)] : []),
      ...(run.sources.some((source) => source.kind === 'mail') ? [C.threads(threads)] : []),
      ...(sessions === undefined ? [] : [C.sessionDays(run.runs.get(sessions.id)?.done ?? SPAN_DAYS[run.span])]),
    ];
    return (
      <PageEmpty
        icon={DISCOVER_ICON}
        title={C.nothing}
        fact={facts.join(' · ')}
        actions={
          <>
            {run.span === '90d' ? null : (
              <Button variant="primary" onClick={onLook90}>
                {C.look90}
              </Button>
            )}
            <Button variant="secondary" onClick={onClose}>
              {C.done}
            </Button>
          </>
        }
      />
    );
  }
  const covering = (id: string) => rules?.find((rule) => rule.id === id) ?? null;
  return (
    <div data-slot="discover-results" className="flex flex-col gap-(--cue-space-4)">
      {busy ? <Banner run={run} phase={phase} stopping={stopping} onStop={onStop} /> : null}
      {failed.map((source) => {
        const each = run.runs.get(source.id) ?? WAITING;
        return (
          <p
            key={source.id}
            role="alert"
            data-slot="source-failed"
            data-source={source.id}
            className="m-0 flex min-w-0 items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
          >
            <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
            <span className="min-w-0 truncate">
              <UntrustedText text={C.failedLine(sourceWords(source))} />
              {each.problem === null ? null : (
                <>
                  {': '}
                  <UntrustedText text={each.problem} />
                </>
              )}
            </span>
            <Button size="sm" variant="ghost" className="text-accent" disabled={busy} onClick={() => onRetry(source)}>
              {C.tryAgain}
            </Button>
          </p>
        );
      })}
      {run.agent.state === 'none' ? (
        <p
          data-slot="no-agent"
          className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
        >
          <StatusMark tone="neutral">{C.noAgent}</StatusMark>
          {onSetUp === null ? null : (
            <Button size="sm" variant="ghost" className="text-accent" onClick={onSetUp}>
              {C.setUp}
            </Button>
          )}
        </p>
      ) : run.agent.state === 'failed' && !busy ? (
        <p
          role="alert"
          data-slot="agent-failed"
          className="m-0 flex flex-wrap items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
        >
          <StatusMark tone="warn">{C.couldntAsk(ai)}</StatusMark>
          {run.agent.down && serviceOff ? (
            <Button size="sm" variant="secondary" data-slot="start-service" onClick={onStartService}>
              {C.startService}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" className="text-accent" loading={retrying} onClick={onAskAgain}>
            {C.tryAgain}
          </Button>
        </p>
      ) : null}
      {run.notKept ? (
        <p data-slot="not-kept" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
          {C.notKept}
        </p>
      ) : null}
      {busy && all.length === 0 ? (
        <FindingSkeletons />
      ) : (
        <>
          <div data-slot="found-head" className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3)">
            <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">
              {C.found(shown.found.length)}
            </h3>
            <span className="ml-auto flex flex-wrap items-center gap-(--cue-space-2)">
              {busy ? null : stopped.length > 0 ? (
                <>
                  <span
                    data-slot="discover-progress"
                    className="text-(length:--cue-text-ui) text-fg-muted tabular-nums"
                  >
                    {C.sourcesRead(doneCount, run.sources.length)}
                  </span>
                  <Button size="sm" variant="ghost" className="text-accent" onClick={onGoOn}>
                    {C.goOn}
                  </Button>
                </>
              ) : run.askStopped ? (
                <>
                  <span
                    data-slot="discover-progress"
                    className="text-(length:--cue-text-ui) text-fg-muted tabular-nums"
                  >
                    {C.groupsAsked(run.answers.size, run.groups)}
                  </span>
                  <Button size="sm" variant="ghost" className="text-accent" onClick={onGoOn}>
                    {C.goOn}
                  </Button>
                </>
              ) : null}
              <span className="text-(length:--cue-text-ui) text-fg-subtle">{C.spanBy(SPAN_DAYS[run.span], ai)}</span>
              {busy ? null : (
                <Button size="sm" variant="ghost" data-slot="discover-again" onClick={onAgain}>
                  {C.again}
                </Button>
              )}
            </span>
          </div>
          {shown.found.map((finding) => (
            <FindingCard
              key={finding.fingerprint}
              finding={finding}
              workspace={workspace}
              open={open.has(finding.fingerprint)}
              onToggle={() => onToggle(finding.fingerprint)}
              whole={whole.has(finding.fingerprint)}
              onWhole={() => onWhole(finding.fingerprint)}
              making={making?.fingerprint === finding.fingerprint ? making : null}
              waiting={making !== null && making.fingerprint !== finding.fingerprint}
              ai={finding.provider === null ? ai : AI_ACCOUNT_WORDS[finding.provider].short}
              onMake={() => onMake(finding)}
              onStop={onStopWriting}
              writing={writing === finding.fingerprint}
              problem={refusals.get(finding.fingerprint) ?? null}
              onNotUseful={() => onNotUseful(finding)}
            />
          ))}
          {shown.covered.length === 0 ? null : (
            <section aria-label={C.doesAlready} data-slot="covered" className="flex flex-col gap-(--cue-space-2)">
              <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">{C.doesAlready}</h3>
              {shown.covered.map((finding) => {
                const rule = finding.covers === null ? null : covering(finding.covers);
                return (
                  <QuietCard key={finding.fingerprint} finding={finding}>
                    <span className="flex flex-wrap items-center gap-(--cue-space-3)">
                      {rule === null ? null : (
                        <StatusMark tone={rule.status === 'on' ? 'ok' : rule.status === 'off' ? 'neutral' : 'warn'}>
                          <UntrustedText text={`${rule.id} · ${STATUS_WORDS[rule.status]}`} />
                        </StatusMark>
                      )}
                      {finding.covers === null ? null : (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-accent"
                          data-slot="open-covering"
                          onClick={() => onOpenWorkflow(finding.covers as string)}
                        >
                          <UntrustedText text={C.openWorkflow(finding.covers)} />
                        </Button>
                      )}
                    </span>
                  </QuietCard>
                );
              })}
            </section>
          )}
          {shown.later.length === 0 ? null : (
            <section aria-label={C.later} data-slot="later" className="flex flex-col gap-(--cue-space-2)">
              <h3 className="m-0 flex items-center gap-(--cue-space-2) font-semibold text-(length:--cue-text-ui) text-fg-subtle">
                {C.later}
                <InfoPopover term={C.laterTerm} label={C.whyNot} sentences={C.laterInfo} />
              </h3>
              {shown.later.map((finding) => (
                <QuietCard key={finding.fingerprint} finding={finding} />
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** How often, and when last: "11 times · last Tue". */
function HowOften({ finding }: { finding: FindingView }) {
  return (
    <span
      data-slot="finding-often"
      className="whitespace-nowrap text-(length:--cue-text-ui) text-fg-subtle tabular-nums"
    >
      {[C.times(finding.count), lastWords(finding.last)].filter((part) => part !== '').join(' · ')}
    </span>
  );
}

/** A finding that is not to be made (a workflow does it already; it starts at a set time): quiet, its words only. */
function QuietCard({ finding, children }: { finding: FindingView; children?: ReactNode }) {
  return (
    <article
      aria-label={plainOf(finding.title)}
      data-slot="finding"
      data-fingerprint={finding.fingerprint}
      className="flex flex-col gap-(--cue-space-1) rounded-surface border border-border p-(--cue-space-3)"
    >
      <div className="flex min-w-0 items-start gap-(--cue-space-3)">
        <span data-slot="finding-title" className="min-w-0 flex-1 font-semibold text-(length:--cue-text-body) text-fg">
          <SenderWords text={finding.title} />
        </span>
        <HowOften finding={finding} />
      </div>
      <p data-slot="finding-you" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
        <SenderWords text={finding.you} />
      </p>
      {children}
    </article>
  );
}

/**
 * What a workflow would do, in the designer's own step names: "When · #support › Ask a judge › …". Beside a Create a
 * Linear issue step, while the finding's workspace has no Linear connection, a way to connect one in place (Linear app
 * connect G5).
 */
function Steps({ finding, workspace }: { finding: FindingView; workspace: string | null }) {
  const chip =
    'inline-flex items-center gap-(--cue-space-1) whitespace-nowrap rounded-full bg-surface-2 px-(--cue-space-2) py-px';
  const list = (
    <ol
      aria-label={C.wouldDo}
      data-slot="finding-steps"
      className="m-0 flex list-none flex-wrap items-center gap-x-(--cue-space-1) gap-y-(--cue-space-1) p-0 text-(length:--cue-text-label) text-fg-muted"
    >
      <li className={chip}>
        <Inbox aria-hidden="true" className="size-3 text-fg-subtle" />
        {withName(C.when, finding.place)}
      </li>
      {finding.steps.map((step, index) => {
        const Icon = STEP_ICON[step];
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the steps come in the finding's order and never move.
          <li key={`${step}-${index}`} className="flex items-center gap-(--cue-space-1)">
            <span aria-hidden="true" className="text-fg-subtle">
              ›
            </span>
            <span className={chip} data-step={step}>
              <Icon aria-hidden="true" className="size-3 text-fg-subtle" />
              {C.steps[step]}
            </span>
          </li>
        );
      })}
    </ol>
  );
  if (!finding.steps.includes('linear-issue')) return list;
  return (
    <div className="flex flex-col gap-(--cue-space-1)">
      {list}
      <LinearConnectHere tenant={workspace} />
    </div>
  );
}

/** One of a finding's messages: who · where and when, what they wrote and what you did; or a session's act. */
function MessageRow({ message }: { message: FindingMessage }) {
  const when = whenWords(message.at);
  if (message.kind === 'fact')
    return (
      <li
        data-slot="finding-message"
        data-kind="fact"
        className="flex min-w-0 items-baseline gap-(--cue-space-2) border-border border-t py-(--cue-space-2) first:border-t-0"
      >
        <span className="min-w-0 flex-1 truncate text-(length:--cue-text-ui) text-fg">
          {withName(
            (place) => `${C.sessionIn(message.project, C.sessionActs[message.act ?? 'post'])} · ${place}`,
            message.where,
          )}
        </span>
        <span className="shrink-0 text-(length:--cue-text-label) text-fg-subtle tabular-nums">{when}</span>
      </li>
    );
  return (
    <li
      data-slot="finding-message"
      data-kind="item"
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-(--cue-space-3) gap-y-px border-border border-t py-(--cue-space-2) first:border-t-0"
    >
      <span className="min-w-0 truncate font-medium text-(length:--cue-text-ui) text-fg">
        <SenderWords text={message.who ?? DISCOVER_MODEL_WORDS.someone} />
        <span className="font-normal text-fg-muted">{' · '}</span>
        <span className="font-normal text-fg-muted">
          <SenderWords text={message.where} />
        </span>
      </span>
      <span className="text-(length:--cue-text-label) text-fg-subtle tabular-nums">{when}</span>
      {message.text === null ? null : (
        <span
          data-slot="finding-message-text"
          className="col-span-2 min-w-0 truncate text-(length:--cue-text-ui) text-fg-muted"
        >
          <SenderWords text={message.text} />
        </span>
      )}
      {message.yours === null ? null : (
        <span
          data-slot="finding-message-yours"
          className="col-span-2 min-w-0 truncate text-(length:--cue-text-label) text-fg-subtle"
        >
          <SenderWords text={message.yours} />
        </span>
      )}
    </li>
  );
}

/** How many a finding's messages show before Show all. */
const FIRST_MESSAGES = 3;

/** One finding (`#results`, `#messages`, `#menu`): what repeats, what you did, the steps, and Make it a workflow…. */
function FindingCard({
  finding,
  workspace,
  open,
  onToggle,
  whole,
  onWhole,
  making,
  waiting,
  ai,
  onMake,
  onStop,
  writing,
  problem,
  onNotUseful,
}: {
  finding: FindingView;
  /** The workspace it was found in: a Linear issue step there may need Linear connected. */
  workspace: string | null;
  open: boolean;
  onToggle: () => void;
  whole: boolean;
  onWhole: () => void;
  /** This finding is being written up: what it reads, once known. */
  making: Making | null;
  /** Another finding is being written up: this one waits, dimmed. */
  waiting: boolean;
  /** The AI that writes it up, by its short name. */
  ai: string;
  onMake: () => void;
  onStop: () => void;
  writing: boolean;
  problem: string | null;
  onNotUseful: () => void;
}) {
  const title = plainOf(finding.title);
  const shownMessages = whole ? finding.messages : finding.messages.slice(0, FIRST_MESSAGES);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <article
      aria-label={title}
      data-slot="finding"
      data-fingerprint={finding.fingerprint}
      className={`flex flex-col gap-(--cue-space-2) rounded-surface border border-border bg-surface-1 p-(--cue-space-3) shadow-(--cue-shadow-1) ${waiting ? 'opacity-50' : ''}`}
    >
      <div className="flex min-w-0 items-start gap-(--cue-space-3)">
        <h4
          data-slot="finding-title"
          className="m-0 min-w-0 flex-1 font-semibold text-(length:--cue-text-body) text-fg"
        >
          <SenderWords text={finding.title} />
        </h4>
        <span className="flex shrink-0 items-center gap-(--cue-space-2)">
          <HowOften finding={finding} />
          <DropdownMenu.Root>
            <DropdownMenu.Trigger
              render={
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={Ellipsis}
                  aria-label={C.moreFor(title)}
                  disabled={writing}
                  data-slot="finding-menu"
                />
              }
            />
            <DropdownMenu.Content align="end">
              <DropdownMenu.Item onClick={onNotUseful}>{C.notUseful}</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </span>
      </div>
      <p data-slot="finding-you" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
        <SenderWords text={finding.you} />
      </p>
      <Steps finding={finding} workspace={workspace} />
      <div className="flex flex-wrap items-center gap-(--cue-space-3)">
        <Button
          size="sm"
          variant="primary"
          data-slot="finding-make"
          loading={making !== null}
          disabled={waiting}
          onClick={onMake}
        >
          {making === null ? C.make : C.writingUp}
        </Button>
        {making === null ? (
          <button
            type="button"
            data-slot="finding-messages-toggle"
            aria-expanded={open}
            onClick={onToggle}
            className="inline-flex cursor-pointer items-center gap-(--cue-space-1) rounded-control border-0 bg-transparent px-(--cue-space-1) py-px text-(length:--cue-text-ui) text-fg-muted hover:bg-surface-2 hover:text-fg"
          >
            {finding.from.length === 1
              ? withName((name) => `${C.messages(finding.count)} · from ${name}`, finding.from[0] ?? '')
              : `${C.messages(finding.count)}${C.fromWho(finding.from)}`}
            <Chevron aria-hidden="true" className="size-3.5 text-fg-subtle" />
          </button>
        ) : (
          <Button size="sm" variant="secondary" data-slot="finding-stop" onClick={onStop}>
            {C.stop}
          </Button>
        )}
      </div>
      {making === null || making.messages === null || making.sessions === null ? null : (
        <p
          role="status"
          aria-live="polite"
          data-slot="finding-writeup-line"
          className="m-0 flex items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
        >
          <Spinner size="sm" aria-hidden="true" />
          {C.readingIts(ai, making.messages, making.sessions)}
        </p>
      )}
      {problem === null ? null : (
        <p role="alert" data-slot="finding-problem" className="m-0 text-(length:--cue-text-ui) text-danger">
          <UntrustedText text={problem} />
        </p>
      )}
      {!open || making !== null ? null : (
        <div data-slot="finding-messages" className="rounded-control bg-surface-2 px-(--cue-space-3)">
          <ul className="m-0 flex list-none flex-col p-0">
            {shownMessages.map((message, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the messages are sorted once and never move.
              <MessageRow key={index} message={message} />
            ))}
          </ul>
          {whole || finding.messages.length <= FIRST_MESSAGES ? null : (
            <div className="flex items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) text-(length:--cue-text-label) text-fg-subtle">
              <span>{C.more(finding.messages.length - FIRST_MESSAGES)}</span>
              <Button size="sm" variant="ghost" className="ml-auto text-accent" onClick={onWhole}>
                {C.showAll(finding.messages.length)}
              </Button>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
