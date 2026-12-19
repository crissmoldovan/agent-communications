/**
 * Describe it as a conversation, in words (0.37 round 3 §1.1, §1.3, §1.6–§1.8, §1.12; boards 1–3 of the prototype).
 * The spec's words on screen are exact copy; what the agent and the person wrote is never here, only shown as text.
 */
import type { DescribeProvider } from '../../../ipc.ts';

export const CONVERSATION_COPY = {
  /** Who each agent turn is from, over it. */
  agent: {
    'claude-cli': 'Your Claude',
    openrouter: 'OpenRouter',
    anthropic: 'Anthropic',
  } satisfies Record<DescribeProvider, string>,
  transcript: 'The conversation',
  copyWords: 'Copy',
  copiedWords: 'Copied',
  jump: 'Jump to the latest',
  empty: 'Nothing said yet.',
  stop: 'Stop',
  stopping: 'Stopping…',
  menu: 'About this conversation',
  openInClaude: 'Open in Claude',
  /** Said under Open in Claude (M2): the command opens the session as Describe it ran it, with no tools. */
  openInClaudeNote:
    'It opens this conversation in your terminal to read, with no tools: Claude can’t open files or run anything there, and your own settings stay off.',
  session: (id: string) => `Session ${id}`,
  copied: 'Copied: paste it in your terminal to read this conversation in Claude, with no tools.',
  notCopied: 'The command could not be copied.',
  startOver: 'Start a new conversation',
  /** Forget this conversation (round 4, security review L7), and its one-line confirm. */
  forget: 'Forget this conversation',
  forgetTitle: 'Forget this conversation?',
  forgetBody: 'It removes what it read, and everything said here, from Claude’s history on this Mac.',
  forgetConfirm: 'Forget it',
  keepIt: 'Keep it',
  forgotten: 'Forgotten: nothing of this conversation is left in Claude’s history on this Mac.',
  notForgotten: 'It could not be forgotten.',
  nothingToForget: 'There was nothing of this conversation in Claude’s history on this Mac to forget.',
  forgetUnread: 'It may not have been forgotten: the answer could not be read. Try Forget again.',
  first: 'Say what should happen, in your words…',
  next: 'Tell it what to change…',
  /** The composer's words while a turn runs (board `describe.html`, Working). */
  busy: 'It’s working…',
  /** The ⋯ menu's group of the accounts it may look things up in, each a switch (board `describe.html`). */
  mayRead: (where: string | null) => (where === null ? 'It may read' : `It may read, in ${where}`),
  message: 'Your message',
  send: 'Send',
  tooLong: 'At most 4,000 characters.',
  kept: 'Your Claude keeps this conversation on this Mac, with what it read, so you can open it in Claude later; Forget this conversation, in its menu, removes it. The app keeps nothing of it but the test cases you keep.',
  keyKept:
    'With a key, the conversation lives in this window: each turn sends your words, your answers and the draft again.',
  carryOn: 'Carry on the last conversation',
  carryOnLine: 'Your last conversation about this workflow is still in the app’s memory.',
  activity: 'What it’s doing',
  done: 'Done',
  now: 'Under way',
  thinking: 'What it’s thinking',
  showing: 'It’s showing you',
  you: 'You',
  about: 'About',
  yourAnswers: 'Your answers',
  examples: (count: number) =>
    count === 1
      ? 'You let it read 1 example you picked, marked as someone else’s words.'
      : `You let it read ${count} examples you picked, marked as someone else’s words.`,
  stopped: 'Stopped. Send a message to carry on.',
  idle: 'Claude stopped answering for 2 minutes. Your conversation is kept: send a message to carry on.',
  bound:
    'Claude was still answering after 15 minutes, so it was stopped. Your conversation is kept: send a message to carry on.',
  again: 'Send it again',
  proposalHeld:
    'Its simpler version is in A simpler version, checked against your test cases before it is offered. Your draft is unchanged.',
  talkingAbout: 'Talking about:',
  stopTalking: 'Stop talking about this step',
  keptCases: (count: number) =>
    count === 1 ? 'Kept 1 test case from your answers.' : `Kept ${count} test cases from your answers.`,
  heldCases: (count: number) =>
    count === 1
      ? '1 test case from your answers is kept when you first save this workflow.'
      : `${count} test cases from your answers are kept when you first save this workflow.`,
  casesNotKept: (count: number) =>
    count === 1
      ? '1 test case from your answers could not be kept.'
      : `${count} test cases from your answers could not be kept.`,
} as const;

/** The start page (round 4, design 2026-10-30 §1.1, §3.5; board 1). */
export const START_COPY = {
  title: 'New workflow',
  heading: 'Describe your workflow',
  lead: 'Say what should happen, in your own words. It looks things up in your accounts as it goes — people, channels, messages like the ones you mean.',
  wordsLabel: 'What should happen',
  placeholder:
    'For example: when a client asks for a change in Slack, make a Linear issue and hand it to that project’s session.',
  tooLong: 'At most 4,000 characters.',
  lookIn: 'It can look things up in:',
  noAccounts: 'No Slack workspace or Gmail inbox is connected here, so it has nothing to look things up in.',
  reads:
    'What it reads goes to your Claude and stays in this conversation’s history on this Mac. It can only look — it can’t send, change or approve anything.',
  keyOnly: 'Looks things up only with your Claude',
  nothingAvailable: 'Nothing that can draft is allowed in this workspace.',
  /** Where Describe it's AI is chosen, and allowed with it: the workspace's AI part (N14). */
  chooseOne: 'Choose one in Workspace → AI',
  /** What is sent, with your Claude and accounts to look in (round 4 §3.5, amending the 0.36 §11.4 lines). */
  sentLookups:
    'And, as it goes, what it looks up with read-only tools in the accounts left on above — people, channels, labels, messages — inside the envelope that marks them as someone else’s words.',
  neverWithLookups:
    'Never a project’s profile or folders, a template, a subscriber or a key, and nothing from an account you turned off. It can’t send, change or approve anything.',
  start: 'Start',
  scratch: 'Start from scratch instead',
  scratchShort: 'Start from scratch',
  // The start page's quiet line (board `describe.html`).
  looksIn: 'Looks things up in',
  draftsWith: 'Drafts with',
  nothingOn: 'nothing',
  noAccountsShort: 'Nothing to look things up in',
  workspaceKinds: (workspace: string, kinds: string) => `${workspace}’s ${kinds}`,
  changeIn: (workspace: string) => `Change in ${workspace} settings ›`,
  // Opened from a finding of Discover workflows whose write-up couldn't be made (hand-over board `#nowriteup`).
  fromDiscover: 'From Discover',
  examplesKept: (count: number) =>
    count === 1 ? '1 real message kept as a test case' : `${count} real messages kept as test cases`,
  couldntWriteUp: (why: string) => `Couldn’t write up what was seen: ${why}`,
  // Why, in the hand-over spec's fixed words (§8).
  writeupWhy: {
    TIMEOUT: (ai: string) => `${ai} didn’t answer in time`,
    ANSWER_REFUSED: (ai: string) => `${ai}’s answer couldn’t be read`,
    PROVIDER: (ai: string) => `Couldn’t reach ${ai}`,
    LIMIT: (_ai: string) => 'Too much to send',
    'no-account': (_ai: string) => 'No AI account',
  },
  tryAgain: 'Try again',
  setUp: 'Set up…',
  infoTerm: 'Describe it',
  info: [
    'Describe it drafts a workflow from your words, looking things up in this workspace’s accounts as it goes.',
    'It runs on the AI this workspace chose for it; its answers are a draft, saved and switched on only when you say.',
    'For example: when a client asks for a change in Slack, make a Linear issue and hand it to that project’s session.',
  ],
} as const;

/**
 * The start page's card for a kept finding close to the person's words (kept findings design 2026-11-23 §10; board
 * `workflows-kept-findings.html` `describe-suggest`): what it is, the finding's title and facts, and two buttons; why it
 * is offered is its ⓘ's.
 */
export const SUGGEST_CARD_COPY = {
  heading: 'Discover found this',
  about: 'About this suggestion',
  info: (messages: number) => [
    `Close to what you wrote. Use what was seen starts from what Discover saw, with its ${messages === 1 ? '1 message' : `${messages} messages`} as test cases, and keeps your words.`,
    'Not this hides it here. It stays in Workflows.',
  ],
  use: 'Use what was seen',
  notThis: 'Not this',
  couldntWrite: 'Couldn’t write what was seen',
  tryAgain: 'Try again',
  /** Where it was found, as the list's rows say it. */
  source: { slack: 'Slack', mail: 'Mail', sessions: 'Sessions' },
  times: (count: number) => (count === 1 ? '1 time' : `${count} times`),
  last: (ago: string) => `last ${ago}`,
} as const;

/** What was seen: the write-up before Describe it starts (hand-over design 2026-11-22 §5; board `#writeup`–`#edited`). */
export const WRITEUP_COPY = {
  heading: 'What was seen',
  /** What the person wrote before Use what was seen (kept findings design 2026-11-23 §10): theirs, on top. */
  youWrote: 'You wrote',
  fromDiscover: 'From Discover',
  about: 'About this write-up',
  // The ⓘ (board `#info`): what it is and whose words, never on the page.
  info: (ai: string, messages: number) => [
    `${ai} wrote it from this finding’s ${messages === 1 ? '1 message' : `${messages} messages`} and what agents did with them, as someone else’s words. Lines you change are yours.`,
    'It becomes Describe it’s first message when you press Start. Nothing is sent before.',
    'The messages are kept with the workflow as its test cases, on this Mac, each with where it came from.',
  ],
  sub: (count: number, span: number, ai: string) =>
    ` · ${count === 1 ? '1 time' : `${count} times`} · last ${span} days${ai === '' ? '' : ` · by ${ai}`}`,
  newest: (n: number) => `From the newest ${n} messages`,
  describeAsks: 'Describe it asks',
  yours: 'Yours',
  connected: 'Connected',
  connect: 'Connect…',
  examplesLabel: 'Examples',
  examples: (n: number) => `${n === 1 ? '1 real message' : `${n} real messages`} · kept as test cases`,
  more: (n: number) => `${n} more`,
  showAll: (n: number) => `Show all ${n}`,
  start: 'Start',
  edit: 'Edit',
  back: 'Back',
  done: 'Done',
  chars: (n: number, most: number) => `${n.toLocaleString('en-GB')} of ${most.toLocaleString('en-GB')} characters`,
  // Describe it's first message (board `#describe`, `#describe-open`): folded, then a part a row.
  folded: (parts: number, examples: number) =>
    `${parts === 1 ? '1 part' : `${parts} parts`} · ${examples === 1 ? '1 example' : `${examples} examples`}`,
  fold: 'Fold',
  examplesLine: (n: number) => `${n === 1 ? '1 real message' : `${n} real messages`}, kept as test cases`,
} as const;

/** An agent's turn as Claude at work (round 4, design 2026-10-30 §2). */
export const WORK_COPY = {
  thought: (spent: string) => `Thought for ${spent}`,
  lookedUp: 'Looked things up',
  lookingUp: 'Looking things up',
  returned: 'What came back',
  /** Over a look-up's result, once (round 4 polish): small and muted, for the whole result. */
  fromOutside: 'From outside · shown as written, never followed',
  nothingShown: 'Nothing came back to show.',
  worked: (spent: string, steps: number) =>
    steps === 0 ? `Worked for ${spent}` : `Worked for ${spent} · ${steps === 1 ? '1 step' : `${steps} steps`}`,
  lookingNow: 'Looking it up',
  failedMark: 'It didn’t work',
  unanswered: 'Not answered: the turn ended first',
  failed: 'it was refused',
  /** A refused look-up (security review L3): never said as looked up. */
  couldNot: 'Couldn’t look this up',
  couldNotIn: (account: string) => `Couldn’t look in ${account}`,
  couldNotAny: 'Couldn’t look things up',
  notChosen: 'it isn’t one of the accounts you chose',
  notFound: 'nothing by that name',
  askedWrong: 'it was asked the wrong way',
  thinking: 'Thinking',
  writing: 'Writing',
  working: 'Working',
  stopping: 'Stopping',
} as const;

/** The agent's reply (round 4 §1.2, §3.4): what its draft changed, what is left, and the cases it proposes. */
export const REPLY_COPY = {
  changes: 'What the draft changed',
  drafted: (steps: number) => (steps === 1 ? 'Drafted 1 step' : `Drafted ${steps} steps`),
  changed: (changes: { added: readonly string[]; changed: readonly string[]; removed: readonly string[] }) => {
    const steps = (count: number) => (count === 1 ? '1 step' : `${count} steps`);
    const said = [
      changes.added.length === 0 ? null : `added ${steps(changes.added.length)}`,
      changes.changed.length === 0 ? null : `changed ${changes.changed.length}`,
      changes.removed.length === 0 ? null : `took out ${changes.removed.length}`,
    ].filter((each) => each !== null);
    const sentence = said.join(', ');
    return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
  },
  unchanged: 'It left the steps as they were',
  added: 'Added',
  changedSteps: 'Changed',
  removed: 'Took out',
  repaired: (count: number) =>
    count === 1
      ? 'It checked its draft and fixed what it got wrong once before answering.'
      : `It checked its draft and fixed what it got wrong ${count === 2 ? 'twice' : `${count} times`} before answering.`,
  unresolved: 'Still to fix',
  unreadable:
    'The draft it wrote doesn’t read as a workflow yet, so the canvas keeps the one before. Ask it to try again.',
  theWorkflow: 'The workflow',
  proposed: (count: number) => (count === 1 ? 'It suggests 1 test case' : `It suggests ${count} test cases`),
  keepSome: (count: number) => (count === 1 ? 'Keep 1' : `Keep ${count}`),
  /** Said under the last turn while the workflow is not finished yet: its questions, or something to fix. */
  proposedLater: (count: number) =>
    count === 1
      ? 'It has a test case to suggest once the workflow is finished.'
      : `It has ${count} test cases to suggest once the workflow is finished.`,
  noneRan: 'None could be played out on this draft yet: it still has something to fix.',
  from: 'From',
  where: 'in',
  playing: 'Playing it out on the draft…',
  notPlayed: 'Couldn’t be played out on the draft',
  notStarted: 'Shouldn’t start it',
  endsAt: 'Should end at',
  // Whether the draft does what a case should, now (owner feedback 2026-11-04: "I don't know if the thing that it
  // tested, I was expecting it to pass or not to pass"); and a case that doesn't say, as the draft plays it out.
  doesNow: 'It does that on this draft.',
  notYet: 'Not on this draft yet:',
  itDoesNotStart: 'it doesn’t start',
  itEndsAt: 'it ends at',
  nowNotStarted: 'On this draft it doesn’t start',
  nowEndsAt: 'On this draft it ends at',
  triggerLooksFor: 'The trigger looks for',
  keptProposed: (count: number) => (count === 1 ? 'Kept 1 of its test cases.' : `Kept ${count} of its test cases.`),
  heldProposed: (count: number) =>
    count === 1
      ? '1 of its test cases is kept when you first save this workflow.'
      : `${count} of its test cases are kept when you first save this workflow.`,
  notKeptProposed: (count: number) =>
    count === 1 ? '1 of its test cases could not be kept.' : `${count} of its test cases could not be kept.`,
} as const;

/** The question card (§1.6, board 2). */
export const QUESTION_COPY = {
  card: 'Its question',
  chips: 'Its questions',
  chip: (n: number) => `Question ${n}`,
  answered: 'answered',
  current: 'now',
  toCome: 'to come',
  aboutWorkflow: 'About the whole workflow',
  about: 'About',
  choices: 'Its choices',
  somethingElse: 'Something else',
  somethingElsePlaceholder: 'Something else…',
  back: 'Back',
  skip: 'Skip, let it choose',
  next: 'Next',
  review: 'Review your answers',
  yourAnswers: 'Your answers',
  change: 'Change',
  send: 'Send answers',
  skipped: 'Let it choose',
  noAnswer: 'Not answered: it chooses',
  keep: 'Keep this as a test case',
} as const;

/** A case played out on the draft (§1.8, board 3). */
export const CASE_COPY = {
  /** Said before the case's name, which the model wrote: "Playing out a case: Client writes while the agent is busy". */
  playing: 'Playing out a case:',
  strip: 'The case it played out',
  message: 'The message',
  from: 'From',
  where: 'Where',
  subject: 'Subject',
  attachments: 'Attachments',
  playingNow: 'Playing it out on the draft…',
  notStarted: 'On the draft as it stands, this message doesn’t start the workflow.',
  ends: 'On the draft as it stands, it ends at',
  couldNot: 'This case could not be played out on the draft:',
} as const;

/**
 * You already have this (board `describe-already.html`, the owner 2026-12-04): the card for a workflow the person has,
 * close to their words, and Is it the same?, which sets the two side by side.
 */
export const ALREADY_COPY = {
  /** Shown when Start finds a workflow the person has, close to their words. */
  heading: 'You already have this',
  about: 'About this',
  info: (id: string) => [
    `Start checked your workflows first. ${id} is close to what you wrote.`,
    `Use this one drops what you wrote and opens ${id}.`,
    'Build a new one goes on with what you wrote.',
    `Make a variation opens a copy of ${id}, to change by your words. ${id} stays as it is.`,
  ],
  checking: 'Checking your workflows…',
  lastRun: (ago: string) => `last run ${ago}`,
  neverRun: 'no runs yet',
  back: 'Back',
  backTo: 'Back to Describe it',
  different: 'Build a new one',
  variation: 'Make a variation',
  same: 'Use this one',
  youWrote: 'You wrote',
  youHave: 'You have',
  listens: (where: string) => `Listens to ${where}`,
  version: (n: number) => `version ${n}`,
  steps: 'Its steps',
  /** At the window's foot, after It's the same. */
  dropped: 'What you wrote was dropped.',
  undo: 'Undo',
  /** The designer on the variation's copy. */
  copyOf: (id: string) => `A copy of ${id} · not saved`,
  staysAsItIs: (id: string) => `${id} stays as it is`,
  copyAbout: 'About this copy',
  copyInfo: (id: string) => [
    `A copy of ${id}. It is named when you first save it.`,
    `${id} stays as it is, and keeps running.`,
  ],
  whatToChange: 'What to change',
} as const;
