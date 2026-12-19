/**
 * The designer's words (workflows design §11.3, the approved prototype's WorkflowDesigner, in sentence case): what
 * each step is called, what each of its outcomes is called on a wire, and the names of the gate's boxes. Plain words
 * only; what a workflow's author wrote — a label, a template, a step id — is shown as their text, never from here.
 */
import type { ConnectRefusal } from './canvas.ts';
import type { StepKind } from './flow.ts';

/** Each kind of step, as a box and the palette call it. A deliver step is named by its target's kind (below). */
export const STEP_TITLES: Readonly<Record<StepKind, string>> = {
  condition: 'Condition',
  judge: 'Ask a judge',
  route: 'Which project?',
  team: 'Which team?',
  'find-session': 'Find a session',
  'find-issue': 'Find the thread’s issue',
  'start-session': 'Start a session',
  worktree: 'Make a worktree',
  deliver: 'Deliver',
  wait: 'Wait',
  notify: 'Notify me',
  split: 'Side by side',
  raise: 'Raise an event',
};

/** A deliver step, by what its target is. */
export const DELIVER_TITLES: Readonly<Record<string, string>> = {
  session: 'Deliver to a session',
  linear: 'Create a Linear issue',
  'linear-update': 'Update the Linear issue',
  'linear-comment': 'Comment on the Linear issue',
  'linear-close': 'Close the Linear issue',
  queue: 'Put it in the Queue',
  webhook: 'Send to a webhook',
  sse: 'Stream it to subscribers',
  'dry-run': 'Write it in the dry-run log',
};

/** A find in this conversation (W36), and a find that takes only an idle session. */
export const FIND_TITLES = {
  thread: 'Find this conversation’s session',
  idle: 'Find an idle session',
} as const;

/** A wait, by what it waits for. */
export const WAIT_TITLES = {
  turnEnd: 'Wait for the turn to end',
  sessionIdle: 'Wait for the session to be free',
  time: 'Wait for a time',
} as const;

/** The gate's boxes: what starts the workflow, which messages go on, its judge, and what it keeps (W3). */
export const GATE_TITLES = {
  trigger: 'When',
  condition: 'Which messages',
  judge: 'Ask a judge',
  keep: 'Keep',
} as const;

/** An outcome, as a wire's label says it. A word not here is shown as it is. */
export const OUTCOME_WORDS: Readonly<Record<string, string>> = {
  yes: 'yes',
  no: 'no',
  unsure: 'unsure',
  chosen: 'a project',
  none: 'none',
  idle: 'idle',
  busy: 'busy',
  watched: 'watched',
  started: 'started',
  refused: 'refused',
  made: 'made',
  done: 'done',
  'left-in-queue': 'left in the Queue',
  failed: 'failed',
  completed: 'completed',
  stopped: 'stopped',
  'needs-the-person': 'needs you',
  'not-mine': 'not mine',
  blocked: 'blocked',
  free: 'free',
  elapsed: 'elapsed',
  'timed-out': 'timed out',
  sent: 'sent',
  raised: 'raised',
  found: 'found',
  otherwise: 'otherwise',
  branches: 'side by side',
};

/** An outcome's words. */
export function outcomeWords(outcome: string): string {
  return OUTCOME_WORDS[outcome] ?? outcome;
}

/**
 * An outcome as a wire on the canvas says it, where that is shorter than its words: Find a session's `watched`, a
 * session the person runs, is "yours" (board `native-sessions.html`, `#find`).
 */
export function wireWords(outcome: string): string {
  return outcome === 'watched' ? 'yours' : outcomeWords(outcome);
}

/** The words on the canvas itself. */
export const CANVAS_COPY = {
  stops: 'Stops',
  emits: (count: number) => (count === 1 ? 'Raises 1 event' : `Raises ${count} events`),
  problems: (count: number) => (count === 1 ? '1 thing to fix' : `${count} things to fix`),
  canvas: 'The workflow’s steps',
  remove: 'Remove this step',
} as const;

/** Each step's settings, and the workflow's (spec §11.3, the prototype's settings panel). */
export const SETTINGS_COPY = {
  events: 'Events',
  runEvents: 'The run’s own events',
  eventsOff: 'Each is off until you tick it. What you tick is part of what you approve.',
  nameEvents: 'Name its events',
  nameEventsBody:
    'Events are named namespace.workflow.step.event, and this workflow’s id cannot be part of one. Give it a name to tick its events.',
  segment: 'Lowercase letters, digits, _ and -, starting with a letter: at most 32.',
  raisedAs: 'Raised as',
  namespace: 'Namespace',
  namespaceWrong:
    'Lowercase letters, digits, _ and -, starting with a letter; not one kept for Agent Comms (agentcomms, com).',
  workflowName: 'The workflow, in its events’ names',
  rename: 'Use these names',
  label: 'Label',
  labelHint: 'Your words on its box: one line, at most 60 characters.',
  labelWrong: 'One line, at most 60 characters.',
  comesFrom: 'Comes from',
  goesOnTo: 'Goes on to',
  goesTo: 'Goes on to',
  /** An outcome, as "Goes on to" and "Comes from" say it (board `designer.html`): "When it’s busy", "when done". */
  whenOutcome: (outcome: string) => `When it’s ${outcome}`,
  /**
   * The outcomes "Goes on to" says in words of their own, by their closed word: Find a session's `watched`, a session
   * the person runs (board `native-sessions.html`, `#find`).
   */
  whenWords: { watched: 'one you run' } as Readonly<Record<string, string>>,
  fromOutcome: (title: string, outcome: string) => `${title}, when ${outcome}`,
  theWorkflow: 'The workflow',
  otherwiseLabel: 'Otherwise',
  stepMenu: (title: string) => `More for ${title}`,
  raises: (count: number) =>
    count === 0 ? 'Raises no events' : count === 1 ? 'Raises 1 event' : `Raises ${count} events`,
  goesToBody: 'Where each outcome leads: the same as drawing its arrow on the canvas.',
  goesToLabel: (outcome: string) => `${outcome} goes to`,
  stopsHere: 'Stops here',
  asOtherwise: 'Same as otherwise',
  addBranch: 'Also starts',
  removeBranch: (to: string) => `Stop starting ${to}`,
  startsAt: 'The first step',
  notStarted: 'Nothing yet: choose the first step.',
  nothingYet: 'Nothing yet: connect its input.',
  stops: 'stops',
  acts: 'Acts outside Agent Comms: listed when you approve',
  stays: 'Stays in Agent Comms',
  toFix: 'To fix',
  workflowSettings: 'Workflow settings',
  limits: 'Limits',
  limitWords: {
    runsPerHour: 'Runs an hour',
    concurrentRuns: 'Runs at a time',
    sessionsPerHour: 'Sessions it starts, an hour',
    worktreesPerDay: 'Worktrees it makes, a day',
    linearWritesPerHour: 'Linear changes, an hour',
    eventsPerHour: 'Events it raises, an hour',
    runMs: 'A run lasts at most, in hours',
  },
  chain: 'Started by another workflow',
  chainBody: 'Patterns of events another workflow raises, one per line, such as acme.client-asks.issue.created.',
  chainPatterns: 'Patterns',
  within: 'Waits for one at most',
  shadow: 'Shadow',
  shadowBody: 'Every effect is written as a dry run instead, and nothing reaches anyone.',
  condition: {
    field: 'Field',
    test: 'Test',
    value: 'Value',
  },
  judge: {
    judge: 'Judge',
    question: 'Question',
    yesAt: 'Yes when at least',
    unsure: 'If it’s unsure',
    unsureWords: { 'no-match': 'Take it as no', hold: 'Hold it for me' },
    looksAt: 'It looks at',
    none: 'Choose a judge',
    noJudges: 'Set up judging first, in the workspace’s settings under AI.',
  },
  route: {
    projects: 'Projects',
    noProjects: 'No project yet: add one in Projects.',
    projectsUnreadable: 'The projects could not be read.',
    by: 'Decided by',
    byWords: { hints: 'Your hints', 'hints judge': 'Your hints, then a judge', judge: 'A judge' },
  },
  place: {
    where: 'Where',
    words: {
      project: 'In a project',
      worktree: 'In a worktree',
      folder: 'In a folder',
      lane: 'In a lane',
      thread: 'This conversation',
    },
    /** Where a session works, by the step that chose it (board `native-sessions.html`, `#step`, `#find`). */
    inProject: (step: string) => `In the project ${step} chose`,
    inWorktree: (step: string) => `In the worktree ${step} made`,
    folder: 'Folder',
    lane: 'Lane',
    threadBody:
      'The session that took an earlier message in this conversation. Only Claude Code records which session took a message.',
    with: 'With',
    providers: { claude: 'Claude Code', codex: 'Codex' },
    onlyIdle: 'Only an idle one',
    /** Start a session's choices (native sessions design 2026-11-21 §9.1). */
    runsOn: 'Runs on',
    claude: 'Claude',
    notEnabled: 'Not enabled here',
    aiAccounts: 'AI accounts ›',
    mode: 'May',
    modes: { plan: 'Plan only', manual: 'Ask first', acceptEdits: 'Edit files' },
    whereInfo: {
      term: 'Where it works',
      sentences: [
        'Every session works in a fresh worktree of the project’s committed files: the one Make a worktree made, or one it makes itself.',
        'It runs no commands, reaches no web page, gets none of your MCP servers, hooks or plugins, and sends nothing.',
      ],
    },
    mayInfo: {
      term: 'What it may do on its own',
      label: 'What each lets it do',
      sentences: [
        'Plan only: it reads and plans, and changes nothing.',
        'Ask first: it reads; a change it wants is refused, and listed for you when its turn ends.',
        'Edit files: it may change any file in a branch worktree this run makes, code included. You see what it changed before you open it.',
      ],
    },
  },
  worktree: {
    project: 'Of the project chosen by',
    branch: 'Branch',
    from: 'From',
    fromDefault: 'Its default branch',
    cleanup: 'Afterwards',
    cleanupWords: { keep: 'Keep it', 'remove-if-clean': 'Remove it if nothing in it is uncommitted' },
  },
  deliver: {
    target: 'Its target',
    noTarget: 'Choose what it delivers to.',
    webhook: 'Webhook',
    noWebhooks: 'No webhook is set up yet: a webhook’s address and key are set at your terminal.',
    sessions: 'To the session found or started by',
    report: 'It asks the session to say',
    reportWords: { done: 'done', 'needs-the-person': 'needs you', 'not-mine': 'not mine', blocked: 'blocked' },
    issue: 'The issue made by',
    comment: 'Comment',
    state: 'Moves it to',
  },
  wait: {
    for: 'Waits for',
    forWords: { turnEnd: 'A turn to end', sessionIdle: 'A session to be free', time: 'A time' },
    turnOf: 'The turn given by',
    sessionOf: 'The session found by',
    after: 'For',
    atMost: 'At most',
  },
  notify: { text: 'It says' },
  raise: {
    name: 'Event',
    nameWrong: 'Lowercase letters, digits, _ and -, starting with a letter; not a standard word.',
    fields: 'What the sender wrote, for subscribers allowed it',
  },
  split: { branches: 'Side by side, it starts' },
  /** Which team? (design 2026-11-22-describe-linear §6.1, board `team`). */
  team: {
    teams: 'Teams',
    add: '+ Add a team',
    about: (key: string) => `What ${key} is for`,
    takeOut: (key: string) => `Take ${key} out`,
    noTeams: 'No Linear team in this workspace yet.',
    /** Its "Goes on to" rows: each team by its key, then none and unsure. */
    none: 'When none fits',
    unsure: 'When it’s unsure',
    teamOf: (key: string, connection: string) => `${key} · ${connection}`,
  },
  /** Find the thread's issue (§6.2, board `later`). */
  findIssue: {
    linear: 'Linear',
    within: 'Made in the last',
    days: (count: number) => (count === 1 ? '1 day' : `${count} days`),
    none: 'When there’s none',
    choose: 'Choose a team',
  },
  /** A Linear issue's and change's own fields (§8, boards `issue`, `change`, `stale`). */
  linear: {
    team: 'Team',
    project: 'Project',
    noProject: 'No project',
    status: 'Status',
    linearsDefault: 'Linear’s default',
    priority: 'Priority',
    addRule: '+ Add a condition',
    rule: (n: number) => `Condition ${n}`,
    when: 'when',
    otherwise: 'otherwise',
    takeOutRule: (n: number) => `Take condition ${n} out`,
    ruleValue: (n: number) => `Priority of condition ${n}`,
    ruleField: (n: number) => `Field of condition ${n}`,
    ruleTest: (n: number) => `Test of condition ${n}`,
    ruleWords: (n: number) => `What condition ${n} looks for`,
    otherwiseLabel: 'Priority otherwise',
    priorities: ['None', 'Urgent', 'High', 'Medium', 'Low'] as const,
    labels: 'Labels',
    noLabels: 'No labels in this team.',
    assignee: 'Assignee',
    me: 'Me',
    nobody: 'Nobody',
    due: 'Due',
    noDue: 'No due date',
    dueAfter: (days: number) => (days === 1 ? '1 day after it’s made' : `${days} days after it’s made`),
    title: 'Title',
    description: 'Description',
    readFrom: (key: string) => `read from ${key}`,
    gone: (key: string) => `Gone from ${key}`,
    goneNamed: (name: string, key: string) => `${name} is gone from ${key}`,
    leave: 'Leave it as it is',
    issue: 'The issue',
    found: (title: string) => `The one ${title} found`,
    states: { started: 'Started', completed: 'Completed', canceled: 'Canceled' },
    ruleEmpty: 'Say what the priority condition looks for.',
  },
  remove: 'Remove this step',
} as const;

/** Why an arrow may not be drawn: what a drag refuses silently, and "Goes to" says (0.37 layout §3). */
export const CONNECT_COPY: Readonly<Record<ConnectRefusal, string>> = {
  self: 'A step cannot go on to itself.',
  'no-step': 'There is no such step.',
  gate: 'The steps already start somewhere: the first step is wired from the last box before the steps, once.',
  'no-outcome': 'This step has no such outcome.',
  taken: 'That outcome already goes on to a step.',
  'branch-twice': 'Side by side already starts that step.',
  'branch-max': 'Side by side starts at most 8 steps.',
  cycle: 'That would make a loop: that step already leads back here.',
  meet: 'Two branches of a Side by side would meet there: each branch stays apart to its end.',
};

/** The editor's frame (0.37 layout §3): its toolbar, its panes, and its problems list. */
export const EDITOR_LAYOUT_COPY = {
  toolbar: 'The workflow’s tools',
  steps: 'Steps',
  properties: 'Properties',
  foldSteps: 'Show the steps as icons',
  unfoldSteps: 'Show the steps with their names',
  resizeSteps: 'Resize the steps',
  resizeProperties: 'Resize the properties',
  openProperties: 'Properties',
  problems: (count: number) => (count === 1 ? '1 to fix' : `${count} to fix`),
  noProblems: 'Nothing to fix',
  /** A workflow with no steps yet: on its canvas, and in its settings in place of the checks' lines (round 3, owner). */
  noSteps: 'No steps yet. Add one from the steps on the left, or press Describe it.',
  theWorkflow: 'The workflow',
  showProblem: (where: string, message: string) => `${where}: ${message}`,
} as const;
