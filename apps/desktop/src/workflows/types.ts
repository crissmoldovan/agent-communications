/**
 * What the event service answers workflows' calls with (0.36.0, plan 2026-10-27-workflows-0360 I6 and I8), transcribed,
 * and the readers that take a call's `data` to one of them. Each reader refuses a shape it does not know — a missing or
 * mistyped field, a closed word it has not heard of — by throwing `UnknownShapeError`, so a screen shows "could not be
 * read" rather than guessing. A field it does not know is left out of what it gives back. Ids, names, folders, a
 * profile and anything a model wrote are data to show as such: nothing here renders or acts on them.
 */
import type { RulePart } from '../events-rules.ts';
import { DESCRIBE_PROVIDERS, type DescribeProvider, RUN_STATES, type RunState } from '../ipc.ts';
import type { Json } from '../rule-editor/model.ts';
import type { RuleTextError } from '../rule-text.ts';

/**
 * The step kinds a flow has (spec §4.1), in its order: 0.37 adds Which team? after Which project? and Find the
 * thread's issue after Find a session (design 2026-11-22-describe-linear §6).
 */
export const STEP_KINDS = [
  'condition',
  'judge',
  'route',
  'team',
  'find-session',
  'find-issue',
  'start-session',
  'worktree',
  'deliver',
  'wait',
  'notify',
  'split',
  'raise',
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** A run's step, as the event service records it (spec §4.3, `workflow_steps.state`). */
/** The data key of a Linear priority's condition, named once: it is a key, never words a person reads. */
const PRIORITY_RULE_KEY = 'rule';

export const STEP_STATES = ['ready', 'running', 'waiting', 'done', 'failed', 'skipped', 'cancelled'] as const;
export type StepState = (typeof STEP_STATES)[number];

/** What a run waits on (spec §4.3, `workflow_waits.kind`). */
export const WAIT_KINDS = ['turn-end', 'session-idle', 'time', 'limit'] as const;
export type WaitKind = (typeof WAIT_KINDS)[number];

/** A raised event's state (spec §4.3, `workflow_events.state`). */
export const EVENT_STATES = ['open', 'done', 'expired', 'cancelled'] as const;
export type EventState = (typeof EVENT_STATES)[number];

/** The step event catalogue's schemas, version 1 (spec Appendix W.3). */
export const WORKFLOW_EVENT_SCHEMAS = [
  'run',
  'step.condition',
  'step.judge',
  'step.route',
  'step.team',
  'step.find-session',
  'step.find-issue',
  'step.start-session',
  'step.worktree',
  'step.deliver.session',
  'step.deliver.linear',
  'step.deliver.linear-change',
  'step.deliver.webhook',
  'step.deliver.sse',
  'step.deliver.queue',
  'step.deliver.dry-run',
  'step.wait',
  'step.notify',
  'step.split',
  'raise',
] as const;
export type WorkflowEventSchema = (typeof WORKFLOW_EVENT_SCHEMAS)[number];

/** A settled step's closed output (I5): JSON by its kind's keys. */
export type Output = Readonly<Record<string, Json>>;

export interface RunWaitingV1 {
  stepId: string;
  kind: WaitKind;
  since: number;
  ahead: number | null;
  needsYouInClaudeStream: boolean;
}

/** Whether a run reached a session: one it found, or one it started. */
export const RUN_SUMMARY_SESSIONS = ['found', 'started'] as const;

/**
 * A run's story line, for a list card: the project chosen, the issue made, the session found or started, and how its
 * turn ended — each from a settled step's closed output. An event service before it sends none.
 */
export interface RunSummaryV1 {
  project: string | null;
  issue: string | null;
  session: (typeof RUN_SUMMARY_SESSIONS)[number] | null;
  turn: string | null;
}

/** One run, as `runs list --json` lists it. */
export interface RunListEntryV1 {
  runId: string;
  ruleId: string;
  ruleVersion: number;
  state: RunState;
  startedAt: number;
  updatedAt: number;
  endCode: string | null;
  eventId: string;
  parentRunId: string | null;
  depth: number;
  shadow: boolean;
  waiting: RunWaitingV1 | null;
  summary?: RunSummaryV1;
}

/** `runs list --json`: newest first, at most 200. */
export interface RunsListResultV1 {
  runs: RunListEntryV1[];
}

export interface RunStepV1 {
  stepId: string;
  kind: StepKind;
  state: StepState;
  outcome: string | null;
  attempts: number;
  startedAt: number | null;
  settledAt: number | null;
  output: Output | null;
  lastErrorCode: string | null;
  deliveryId: string | null;
  wait: { kind: WaitKind; since: number; wakeAt: number } | null;
}

export interface RunEventDeliveryV1 {
  subscriberId: string;
  subscriberVersion: number;
  state: string;
}

export interface RunEventV1 {
  eventId: string;
  type: string;
  raisedAt: number;
  state: EventState;
  deliveries: RunEventDeliveryV1[];
}

/** `runs show <run> --json`: the run, the path it took, each step, and the events it raised. */
export interface RunShowResultV1 extends RunListEntryV1 {
  path: string[];
  notRaised: number;
  steps: RunStepV1[];
  events: RunEventV1[];
}

/** `runs cancel <run> --json`. */
export interface RunCancelResultV1 {
  runId: string;
  state: 'cancelled';
  cancelledDeliveries: number;
  cancelledEvents: number;
  interrupted: boolean;
}

export interface RuleCheckProblemV1 {
  code: string;
  message: string;
  stepId: string | null;
  pointer: string | null;
  /** A wall reason's closed kind (workspaces design WS20): `folder`, `ai-account`, `linear`, `project` and the rest. */
  kind?: string;
  /** What fixes it, in the board's words: the person's own check only. */
  fix?: string;
}

/** `workflow check - --json`. */
export interface RuleCheckResultV1 {
  ok: boolean;
  problems: RuleCheckProblemV1[];
}

/** Linear's issue priority (design 2026-11-22-describe-linear §8.1): 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export const LINEAR_PRIORITIES = [0, 1, 2, 3, 4] as const;
export type LinearPriority = (typeof LINEAR_PRIORITIES)[number];

/**
 * The issue a try's Linear step would make: its title and description as Linear would get them, and from 0.37 every
 * part the target and the message set (design 2026-11-22-describe-linear §9) — the team's key, the project's and the
 * starting state's names, the priority with the index of the rule that set it (null for its otherwise), the labels'
 * names, the assignee and the due date (`YYYY-MM-DD`), each null when not set. An event service before it sends the
 * title and description alone, and the rest is left out here; it sends all of them or none.
 */
export interface FlowTestIssueV1 {
  title: string;
  description: string;
  team?: string;
  project?: string | null;
  state?: string | null;
  priority?: { value: LinearPriority; rule: number | null } | null;
  labels?: string[];
  assignee?: string | null;
  due?: string | null;
}

export interface FlowTestStepV1 {
  stepId: string;
  kind: StepKind;
  outcome: string;
  would: RulePart[];
  prompt?: string;
  issue?: FlowTestIssueV1;
  events: { type: string; data: Json }[];
}

/** `workflow test - <example> --json` for a workflow with a flow. */
export interface FlowTestResultV1 {
  ruleId: string;
  version: number;
  path: string[];
  steps: FlowTestStepV1[];
}

export interface ProjectFolderV1 {
  folder: string;
  /** `folder` is a folder project's (workspaces design WS38): no branch, no worktree root, and a run does no git there. */
  kind: 'checkout' | 'worktree' | 'folder';
  defaultBranch: string | null;
  worktreeRoot: string | null;
}

/**
 * A stored folder the wall won't pass (WS38): `moved` where it leads somewhere else now, `gone` where it isn't there, and
 * `two-workspaces` where it meets a project of another workspace, which it doesn't name.
 */
export interface ProjectFolderProblemV1 {
  folder: string;
  state: 'moved' | 'gone' | 'two-workspaces';
  /** Where it leads now, when it has moved; null otherwise. */
  leadsTo: string | null;
}

export interface ProjectHintsV1 {
  senderDomains: string[];
  slackConversations: string[];
  people: string[];
}

/** A relay session working in a project's folder, or a run-made worktree of it (0.36): ids, a closed state, times. */
export interface ProjectSessionV1 {
  session: string;
  provider: string;
  state: 'idle' | 'busy' | 'watched';
  lastActiveAt: number | null;
  folder: string;
}

/** One project (spec §8.1), as `project show` and `projects list` give it. */
export interface ProjectV1 {
  projectId: string;
  /**
   * The workspace it belongs to (workspaces design WS19), moved only by the person (WS24). Absent from an event service
   * before workspaces: such a project shows only in All.
   */
  tenant?: string;
  name: string;
  /** Its GitHub repository, or null for a folder project (WS38). */
  repo: string | null;
  profile: string;
  profileBy: 'person' | null;
  profileAt: number | null;
  hints: ProjectHintsV1;
  folders: ProjectFolderV1[];
  createdAt: number;
  updatedAt: number;
  /**
   * The relay sessions working in it, busy or idle; null when the relay could not be asked, with why in
   * `sessionsReason`; absent from an older event service, and from what add and update answer.
   */
  sessions?: ProjectSessionV1[] | null;
  sessionsReason?: string | null;
  /** What is wrong with its folders, from `projects list` and `project show`; absent when nothing is. */
  folderProblems?: ProjectFolderProblemV1[];
  /** A project from before workspaces that nothing has placed yet: its `tenant` is only the default until it is. */
  unplaced?: true;
}

/**
 * What a folder is to a workspace (workspaces design WS33), from the one read `project folder <path> --workspace <word>`:
 * what the step and Approve offer. The person's read alone.
 */
export type ProjectFolderStateV1 =
  | { state: 'in-project'; projectId: string }
  /** In a project from before workspaces that nothing has placed yet: moving this Mac over places it. */
  | { state: 'not-placed'; projectId: string }
  /** Where this workspace's project's stored `folder` now leads: that project is the one to put right. */
  | { state: 'moved'; projectId: string; folder: string }
  | { state: 'other-workspace'; project: string; tenant: string }
  | { state: 'checkout'; repo: string | null }
  | { state: 'inside-checkout'; checkout: string; repo: string }
  | { state: 'plain' }
  | { state: 'outside-roots'; relayRoots: boolean }
  | { state: 'not-allowed'; why: 'not-whole' | 'home' | 'root' | 'system' | 'agent-comms' | 'holds-other-workspace' };

/** `project uses <project>` (WS24): the active workflows that stop if it moves. */
export interface ProjectUsesV1 {
  projectId: string;
  tenant: string;
  workflows: { ruleId: string; version: number }[];
}

/** `projects list --json`. */
export interface ProjectsListResultV1 {
  projects: ProjectV1[];
}

export const SCAN_SKIP_REASONS = ['symlink', 'hidden', 'agent-comms', 'unreadable', 'depth', 'unsafe-config'] as const;
export type ScanSkipReason = (typeof SCAN_SKIP_REASONS)[number];

/**
 * A folder the scan passed over. `unsafe-config` (0.37.0): its repository's own git config names a program git would
 * run, so it can't be a project's folder until that is moved to the global config; the key and its scope say which,
 * never its value.
 */
export type ScanSkippedV1 =
  | { folder: string; reason: Exclude<ScanSkipReason, 'unsafe-config'> }
  | { folder: string; reason: 'unsafe-config'; key: string; scope: string };

export interface ScanRepoV1 {
  repo: string;
  known: string | null;
  folders: { folder: string; kind: 'checkout' | 'worktree'; defaultBranch: string | null }[];
}

/** `project scan --json`: the checkouts found on this Mac, by repository, and the folders passed over. */
export interface ProjectScanResultV1 {
  roots: string[];
  repos: ScanRepoV1[];
  skipped: ScanSkippedV1[];
}

/** What a subscriber is given (spec §4.2, W30). */
export interface EventSubscriptionV1 {
  namespaces: string[];
  patterns: string[];
  content: 'none' | 'enveloped';
}

/** One subscriber version, as `subscribers list --json` gives it from 0.36.0: today's entry, and what it receives. */
export interface SubscriberEntryV2 {
  subscriberId: string;
  version: number;
  digest: string;
  revokedAt: number | null;
  kind: 'sse' | 'webhook';
  events: EventSubscriptionV1 | null;
  state: 'inert' | 'active' | 'superseded' | null;
  listening: { host: string; port: number } | null;
  listenError: 'PORT_IN_USE' | null;
  /**
   * A webhook subscriber's public address: scheme, host, port and a plain URL's path, never a secret URL's path or a
   * token. Null for a live one; absent from a service before it said so.
   */
  address?: { url: string } | null;
  backlog: number;
  lastDeliveredAt: number | null;
  /**
   * The workspace the subscriber is in, the same for each of its versions, or null when it is in none (0.37, workspaces
   * design WS19). Absent from a service before it said so.
   */
  tenant?: string | null;
}

/** `workflow-events list --json`: the step event catalogue. */
export interface WorkflowEventsListResultV1 {
  catalogueVersion: 1;
  schemas: { schema: WorkflowEventSchema; standard: string[]; own: string[]; outputs: string[] }[];
}

/** `workflow describe --json`: a draft, where each step came from, the questions back, and its checks. */
export interface WorkflowDescribeResultV1 {
  text: string;
  notes: { step: string; words: string }[];
  unnoted: string[];
  questions: { step: string | null; question: string; choices: string[] }[];
  parse: { ok: boolean; errors: RuleTextError[] };
  check: RuleCheckResultV1 | null;
  model: { provider: DescribeProvider; model: string | null };
}

/** What every reader throws for a shape it does not know. */
export class UnknownShapeError extends Error {
  override name = 'UnknownShapeError';
}

type Fields = Record<string, unknown>;

function refuse(what: string): never {
  throw new UnknownShapeError(`${what} is not a shape the app knows`);
}

function object(value: unknown, what: string): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : refuse(what);
}

function text(value: unknown, what: string): string {
  return typeof value === 'string' ? value : refuse(what);
}

function textOrNull(value: unknown, what: string): string | null {
  return value === null ? null : text(value, what);
}

/** A whole number from 0, as every count, time and version here is. */
function whole(value: unknown, what: string): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : refuse(what);
}

function wholeOrNull(value: unknown, what: string): number | null {
  return value === null ? null : whole(value, what);
}

function flag(value: unknown, what: string): boolean {
  return typeof value === 'boolean' ? value : refuse(what);
}

function word<const W extends string>(value: unknown, words: readonly W[], what: string): W {
  return typeof value === 'string' && (words as readonly string[]).includes(value) ? (value as W) : refuse(what);
}

function list<T>(value: unknown, what: string, read: (item: unknown, what: string) => T): T[] {
  return Array.isArray(value) ? value.map((item, index) => read(item, `${what}[${index}]`)) : refuse(what);
}

function texts(value: unknown, what: string): string[] {
  return list(value, what, text);
}

function json(value: unknown, what: string): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : refuse(what);
  if (Array.isArray(value)) return value.map((item, index) => json(item, `${what}[${index}]`));
  const fields = object(value, what);
  return Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, json(item, `${what}.${key}`)]));
}

function output(value: unknown, what: string): Output | null {
  if (value === null) return null;
  const read = json(object(value, what), what);
  return read as Output;
}

function readWaiting(value: unknown, what: string): RunWaitingV1 | null {
  if (value === null) return null;
  const fields = object(value, what);
  return {
    stepId: text(fields.stepId, `${what}.stepId`),
    kind: word(fields.kind, WAIT_KINDS, `${what}.kind`),
    since: whole(fields.since, `${what}.since`),
    ahead: wholeOrNull(fields.ahead, `${what}.ahead`),
    needsYouInClaudeStream: flag(fields.needsYouInClaudeStream, `${what}.needsYouInClaudeStream`),
  };
}

function readSummary(value: unknown, what: string): RunSummaryV1 {
  const fields = object(value, what);
  return {
    project: textOrNull(fields.project, `${what}.project`),
    issue: textOrNull(fields.issue, `${what}.issue`),
    session: fields.session === null ? null : word(fields.session, RUN_SUMMARY_SESSIONS, `${what}.session`),
    turn: textOrNull(fields.turn, `${what}.turn`),
  };
}

function readRunEntry(value: unknown, what: string): RunListEntryV1 {
  const fields = object(value, what);
  return {
    runId: text(fields.runId, `${what}.runId`),
    ruleId: text(fields.ruleId, `${what}.ruleId`),
    ruleVersion: whole(fields.ruleVersion, `${what}.ruleVersion`),
    state: word(fields.state, RUN_STATES, `${what}.state`),
    startedAt: whole(fields.startedAt, `${what}.startedAt`),
    updatedAt: whole(fields.updatedAt, `${what}.updatedAt`),
    endCode: textOrNull(fields.endCode, `${what}.endCode`),
    eventId: text(fields.eventId, `${what}.eventId`),
    parentRunId: textOrNull(fields.parentRunId, `${what}.parentRunId`),
    depth: whole(fields.depth, `${what}.depth`),
    shadow: flag(fields.shadow, `${what}.shadow`),
    waiting: readWaiting(fields.waiting, `${what}.waiting`),
    ...(fields.summary === undefined ? {} : { summary: readSummary(fields.summary, `${what}.summary`) }),
  };
}

/** `runs list --json`. */
export function readRunsList(data: unknown): RunsListResultV1 {
  const fields = object(data, 'runs list');
  return { runs: list(fields.runs, 'runs list.runs', readRunEntry) };
}

function readStep(value: unknown, what: string): RunStepV1 {
  const fields = object(value, what);
  const wait =
    fields.wait === null
      ? null
      : (() => {
          const at = object(fields.wait, `${what}.wait`);
          return {
            kind: word(at.kind, WAIT_KINDS, `${what}.wait.kind`),
            since: whole(at.since, `${what}.wait.since`),
            wakeAt: whole(at.wakeAt, `${what}.wait.wakeAt`),
          };
        })();
  return {
    stepId: text(fields.stepId, `${what}.stepId`),
    kind: word(fields.kind, STEP_KINDS, `${what}.kind`),
    state: word(fields.state, STEP_STATES, `${what}.state`),
    outcome: textOrNull(fields.outcome, `${what}.outcome`),
    attempts: whole(fields.attempts, `${what}.attempts`),
    startedAt: wholeOrNull(fields.startedAt, `${what}.startedAt`),
    settledAt: wholeOrNull(fields.settledAt, `${what}.settledAt`),
    output: output(fields.output, `${what}.output`),
    lastErrorCode: textOrNull(fields.lastErrorCode, `${what}.lastErrorCode`),
    deliveryId: textOrNull(fields.deliveryId, `${what}.deliveryId`),
    wait,
  };
}

function readEvent(value: unknown, what: string): RunEventV1 {
  const fields = object(value, what);
  return {
    eventId: text(fields.eventId, `${what}.eventId`),
    type: text(fields.type, `${what}.type`),
    raisedAt: whole(fields.raisedAt, `${what}.raisedAt`),
    state: word(fields.state, EVENT_STATES, `${what}.state`),
    deliveries: list(fields.deliveries, `${what}.deliveries`, (item, at) => {
      const delivery = object(item, at);
      return {
        subscriberId: text(delivery.subscriberId, `${at}.subscriberId`),
        subscriberVersion: whole(delivery.subscriberVersion, `${at}.subscriberVersion`),
        state: text(delivery.state, `${at}.state`),
      };
    }),
  };
}

/** `runs show <run> --json`. */
export function readRunShow(data: unknown): RunShowResultV1 {
  const fields = object(data, 'runs show');
  return {
    ...readRunEntry(fields, 'runs show'),
    path: texts(fields.path, 'runs show.path'),
    notRaised: whole(fields.notRaised, 'runs show.notRaised'),
    steps: list(fields.steps, 'runs show.steps', readStep),
    events: list(fields.events, 'runs show.events', readEvent),
  };
}

function readProblem(value: unknown, what: string): RuleCheckProblemV1 {
  const fields = object(value, what);
  return {
    code: text(fields.code, `${what}.code`),
    message: text(fields.message, `${what}.message`),
    stepId: textOrNull(fields.stepId, `${what}.stepId`),
    pointer: textOrNull(fields.pointer, `${what}.pointer`),
    ...(fields.kind === undefined ? {} : { kind: text(fields.kind, `${what}.kind`) }),
    ...(fields.fix === undefined ? {} : { fix: text(fields.fix, `${what}.fix`) }),
  };
}

/** `workflow check - --json`. */
export function readCheck(data: unknown): RuleCheckResultV1 {
  const fields = object(data, 'workflow check');
  return {
    ok: flag(fields.ok, 'workflow check.ok'),
    problems: list(fields.problems, 'workflow check.problems', readProblem),
  };
}

const PART_KINDS = ['plain', 'value', 'untrusted'] as const;

function readPart(value: unknown, what: string): RulePart {
  const fields = object(value, what);
  return { text: text(fields.text, `${what}.text`), kind: word(fields.kind, PART_KINDS, `${what}.kind`) };
}

/** The issue's parts besides its title and description (§9), each of them or none. */
const ISSUE_PARTS = ['team', 'project', 'state', 'priority', 'labels', 'assignee', 'due'] as const;

function readIssue(value: unknown, what: string): FlowTestIssueV1 {
  const issue = object(value, what);
  const read: FlowTestIssueV1 = {
    title: text(issue.title, `${what}.title`),
    description: text(issue.description, `${what}.description`),
  };
  const given = ISSUE_PARTS.filter((part) => issue[part] !== undefined);
  if (given.length === 0) return read;
  if (given.length !== ISSUE_PARTS.length) refuse(`${what} with some of its parts`);
  const priority =
    issue.priority === null
      ? null
      : (() => {
          const at = object(issue.priority, `${what}.priority`);
          return {
            value: (LINEAR_PRIORITIES as readonly unknown[]).includes(at.value)
              ? (at.value as LinearPriority)
              : refuse(`${what}.priority.value`),
            rule: wholeOrNull(at.rule, `${what}.priority.${PRIORITY_RULE_KEY}`),
          };
        })();
  return {
    ...read,
    team: text(issue.team, `${what}.team`),
    project: textOrNull(issue.project, `${what}.project`),
    state: textOrNull(issue.state, `${what}.state`),
    priority,
    labels: texts(issue.labels, `${what}.labels`),
    assignee: textOrNull(issue.assignee, `${what}.assignee`),
    due: textOrNull(issue.due, `${what}.due`),
  };
}

/** One step of a try, or of a test case's run (0.37 round 3 §2.3): the same shape in both. */
export function readTestStep(value: unknown, what: string): FlowTestStepV1 {
  const fields = object(value, what);
  return {
    stepId: text(fields.stepId, `${what}.stepId`),
    kind: word(fields.kind, STEP_KINDS, `${what}.kind`),
    outcome: text(fields.outcome, `${what}.outcome`),
    would: list(fields.would, `${what}.would`, readPart),
    ...(fields.prompt === undefined ? {} : { prompt: text(fields.prompt, `${what}.prompt`) }),
    ...(fields.issue === undefined ? {} : { issue: readIssue(fields.issue, `${what}.issue`) }),
    events: list(fields.events, `${what}.events`, (event, at) => {
      const each = object(event, at);
      return { type: text(each.type, `${at}.type`), data: json(each.data, `${at}.data`) };
    }),
  };
}

/** `workflow test - <example> --json` for a workflow with a flow: the path it took, and what each step would do. */
export function readFlowTest(data: unknown): FlowTestResultV1 {
  const fields = object(data, 'workflow test');
  return {
    ruleId: text(fields.ruleId, 'workflow test.ruleId'),
    version: whole(fields.version, 'workflow test.version'),
    path: texts(fields.path, 'workflow test.path'),
    steps: list(fields.steps, 'workflow test.steps', readTestStep),
  };
}

const FOLDER_KINDS = ['checkout', 'worktree', 'folder'] as const;
const SCAN_FOLDER_KINDS = ['checkout', 'worktree'] as const;
const FOLDER_PROBLEMS = ['moved', 'gone', 'two-workspaces'] as const;
const NOT_ALLOWED = ['not-whole', 'home', 'root', 'system', 'agent-comms', 'holds-other-workspace'] as const;
const SESSION_STATES = ['idle', 'busy', 'watched'] as const;

/** One project, as `project show --json` gives it and `projects list` lists it. */
export function readProject(data: unknown, what = 'project'): ProjectV1 {
  const fields = object(data, what);
  const hints = object(fields.hints, `${what}.hints`);
  return {
    projectId: text(fields.projectId, `${what}.projectId`),
    ...(fields.tenant === undefined ? {} : { tenant: text(fields.tenant, `${what}.tenant`) }),
    name: text(fields.name, `${what}.name`),
    repo: textOrNull(fields.repo, `${what}.repo`),
    profile: text(fields.profile, `${what}.profile`),
    profileBy: fields.profileBy === null ? null : word(fields.profileBy, ['person'] as const, `${what}.profileBy`),
    profileAt: wholeOrNull(fields.profileAt, `${what}.profileAt`),
    hints: {
      senderDomains: texts(hints.senderDomains, `${what}.hints.senderDomains`),
      slackConversations: texts(hints.slackConversations, `${what}.hints.slackConversations`),
      people: texts(hints.people, `${what}.hints.people`),
    },
    folders: list(fields.folders, `${what}.folders`, (item, at) => {
      const folder = object(item, at);
      return {
        folder: text(folder.folder, `${at}.folder`),
        kind: word(folder.kind, FOLDER_KINDS, `${at}.kind`),
        defaultBranch: textOrNull(folder.defaultBranch, `${at}.defaultBranch`),
        worktreeRoot: textOrNull(folder.worktreeRoot, `${at}.worktreeRoot`),
      };
    }),
    createdAt: whole(fields.createdAt, `${what}.createdAt`),
    updatedAt: whole(fields.updatedAt, `${what}.updatedAt`),
    ...(fields.sessions === undefined
      ? {}
      : {
          sessions:
            fields.sessions === null
              ? null
              : list(fields.sessions, `${what}.sessions`, (item, at) => {
                  const session = object(item, at);
                  return {
                    session: text(session.session, `${at}.session`),
                    provider: text(session.provider, `${at}.provider`),
                    state: word(session.state, SESSION_STATES, `${at}.state`),
                    lastActiveAt: wholeOrNull(session.lastActiveAt, `${at}.lastActiveAt`),
                    folder: text(session.folder, `${at}.folder`),
                  };
                }),
          sessionsReason:
            fields.sessionsReason === undefined ? null : textOrNull(fields.sessionsReason, `${what}.sessionsReason`),
        }),
    ...(fields.folderProblems === undefined
      ? {}
      : {
          folderProblems: list(fields.folderProblems, `${what}.folderProblems`, (item, at) => {
            const problem = object(item, at);
            return {
              folder: text(problem.folder, `${at}.folder`),
              state: word(problem.state, FOLDER_PROBLEMS, `${at}.state`),
              leadsTo: textOrNull(problem.leadsTo, `${at}.leadsTo`),
            };
          }),
        }),
    ...(fields.unplaced === true ? { unplaced: true as const } : {}),
  };
}

/** `project folder <path> --workspace <word> --json`, read; an answer of another shape throws. */
export function readProjectFolder(data: unknown): ProjectFolderStateV1 {
  const fields = object(data, 'project folder');
  const state = text(fields.state, 'project folder.state');
  switch (state) {
    case 'in-project':
    case 'not-placed':
      return { state, projectId: text(fields.projectId, 'project folder.projectId') };
    case 'moved':
      return {
        state,
        projectId: text(fields.projectId, 'project folder.projectId'),
        folder: text(fields.folder, 'project folder.folder'),
      };
    case 'other-workspace':
      return {
        state,
        project: text(fields.project, 'project folder.project'),
        tenant: text(fields.tenant, 'project folder.tenant'),
      };
    case 'checkout':
      return { state, repo: textOrNull(fields.repo, 'project folder.repo') };
    case 'inside-checkout':
      return {
        state,
        checkout: text(fields.checkout, 'project folder.checkout'),
        repo: text(fields.repo, 'project folder.repo'),
      };
    case 'plain':
      return { state };
    case 'outside-roots':
      return { state, relayRoots: flag(fields.relayRoots, 'project folder.relayRoots') };
    case 'not-allowed':
      return { state, why: word(fields.why, NOT_ALLOWED, 'project folder.why') };
    default:
      return refuse('project folder.state');
  }
}

/** `project uses <project> --json`, read. */
export function readProjectUses(data: unknown): ProjectUsesV1 {
  const fields = object(data, 'project uses');
  return {
    projectId: text(fields.projectId, 'project uses.projectId'),
    tenant: text(fields.tenant, 'project uses.tenant'),
    workflows: list(fields.workflows, 'project uses.workflows', (item, at) => {
      const each = object(item, at);
      return { ruleId: text(each.ruleId, `${at}.ruleId`), version: whole(each.version, `${at}.version`) };
    }),
  };
}

/** `projects list --json`. */
export function readProjects(data: unknown): ProjectsListResultV1 {
  const fields = object(data, 'projects list');
  return { projects: list(fields.projects, 'projects list.projects', (item, at) => readProject(item, at)) };
}

/** `project scan --json`. */
export function readScan(data: unknown): ProjectScanResultV1 {
  const fields = object(data, 'project scan');
  return {
    roots: texts(fields.roots, 'project scan.roots'),
    repos: list(fields.repos, 'project scan.repos', (item, at) => {
      const repo = object(item, at);
      return {
        repo: text(repo.repo, `${at}.repo`),
        known: textOrNull(repo.known, `${at}.known`),
        folders: list(repo.folders, `${at}.folders`, (each, where) => {
          const folder = object(each, where);
          return {
            folder: text(folder.folder, `${where}.folder`),
            kind: word(folder.kind, SCAN_FOLDER_KINDS, `${where}.kind`),
            defaultBranch: textOrNull(folder.defaultBranch, `${where}.defaultBranch`),
          };
        }),
      };
    }),
    skipped: list(fields.skipped, 'project scan.skipped', (item, at): ScanSkippedV1 => {
      const skipped = object(item, at);
      const folder = text(skipped.folder, `${at}.folder`);
      const reason = word(skipped.reason, SCAN_SKIP_REASONS, `${at}.reason`);
      return reason === 'unsafe-config'
        ? { folder, reason, key: text(skipped.key, `${at}.key`), scope: text(skipped.scope, `${at}.scope`) }
        : { folder, reason };
    }),
  };
}

function readSubscription(value: unknown, what: string): EventSubscriptionV1 | null {
  if (value === null) return null;
  const fields = object(value, what);
  return {
    namespaces: texts(fields.namespaces, `${what}.namespaces`),
    patterns: texts(fields.patterns, `${what}.patterns`),
    content: word(fields.content, ['none', 'enveloped'] as const, `${what}.content`),
  };
}

function readSubscriber(value: unknown, what: string): SubscriberEntryV2 {
  const fields = object(value, what);
  const listening =
    fields.listening === null
      ? null
      : (() => {
          const at = object(fields.listening, `${what}.listening`);
          return { host: text(at.host, `${what}.listening.host`), port: whole(at.port, `${what}.listening.port`) };
        })();
  return {
    subscriberId: text(fields.subscriberId, `${what}.subscriberId`),
    version: whole(fields.version, `${what}.version`),
    digest: text(fields.digest, `${what}.digest`),
    revokedAt: wholeOrNull(fields.revokedAt, `${what}.revokedAt`),
    kind: word(fields.kind, ['sse', 'webhook'] as const, `${what}.kind`),
    events: readSubscription(fields.events, `${what}.events`),
    state:
      fields.state === null ? null : word(fields.state, ['inert', 'active', 'superseded'] as const, `${what}.state`),
    listening,
    listenError:
      fields.listenError === null ? null : word(fields.listenError, ['PORT_IN_USE'] as const, `${what}.listenError`),
    ...(fields.address === undefined
      ? {}
      : {
          address:
            fields.address === null
              ? null
              : { url: text(object(fields.address, `${what}.address`).url, `${what}.address.url`) },
        }),
    backlog: whole(fields.backlog, `${what}.backlog`),
    lastDeliveredAt: wholeOrNull(fields.lastDeliveredAt, `${what}.lastDeliveredAt`),
    ...(fields.tenant === undefined ? {} : { tenant: textOrNull(fields.tenant, `${what}.tenant`) }),
  };
}

/** `subscribers list --json`: one entry for each subscriber version. */
export function readSubscribers(data: unknown): SubscriberEntryV2[] {
  return list(data, 'subscribers list', readSubscriber);
}

/** `workflow describe --json`. Everything in it a model wrote is outside text, for the screen to show as such. */
export function readDescribe(data: unknown): WorkflowDescribeResultV1 {
  const fields = object(data, 'workflow describe');
  const parse = object(fields.parse, 'workflow describe.parse');
  const model = object(fields.model, 'workflow describe.model');
  return {
    text: text(fields.text, 'workflow describe.text'),
    notes: list(fields.notes, 'workflow describe.notes', (item, at) => {
      const note = object(item, at);
      return { step: text(note.step, `${at}.step`), words: text(note.words, `${at}.words`) };
    }),
    unnoted: texts(fields.unnoted, 'workflow describe.unnoted'),
    questions: list(fields.questions, 'workflow describe.questions', (item, at) => {
      const question = object(item, at);
      return {
        step: textOrNull(question.step, `${at}.step`),
        question: text(question.question, `${at}.question`),
        choices: texts(question.choices, `${at}.choices`),
      };
    }),
    parse: {
      ok: flag(parse.ok, 'workflow describe.parse.ok'),
      errors: list(parse.errors, 'workflow describe.parse.errors', (item, at) => {
        const error = object(item, at);
        return {
          line: whole(error.line, `${at}.line`),
          column: whole(error.column, `${at}.column`),
          message: text(error.message, `${at}.message`),
        };
      }),
    },
    check: fields.check === null ? null : readCheck(fields.check),
    model: {
      provider: word(model.provider, DESCRIBE_PROVIDERS, 'workflow describe.model.provider'),
      model: textOrNull(model.model, 'workflow describe.model.model'),
    },
  };
}
