/**
 * Test cases and real examples, in words (0.37 round 3 §2.5, §3.3, §3.4; boards 5 and 6 of the prototype). The spec's
 * words on screen are exact copy; what a sender, a model or the person wrote is never here, only shown as text.
 */
import type { DescribeProvider } from '../../../ipc.ts';

/** Who reads the examples the person lets go (security review L1): their Claude, or the provider their key is for. */
const EXAMPLES_READER = {
  'claude-cli': 'your Claude on this Mac',
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
} as const satisfies Record<DescribeProvider, string>;

/** The Test panel (§2.5, board 5). */
export const TEST_COPY = {
  /** The toolbar's button, which replaces Try it. */
  test: 'Test',
  title: 'Test cases',
  count: (count: number) => `Test cases · ${count}`,
  runAll: 'Run all',
  more: 'More for the test cases',
  caseMenu: 'More for this case',
  noneYet: 'No test cases yet',
  doesNotStart: 'doesn’t start',
  endsAtWords: (step: string) => `ends at ${step}`,
  answersShort: 'Answers',
  resultTitle: 'Result',
  editShort: 'Edit',
  runIt: 'Run it',
  newCase: 'New case',
  findReal: 'Find real examples',
  close: 'Close',
  loading: 'Reading the test cases…',
  running: 'Running…',
  none: 'No test cases yet. New case starts from an example message, so a quick try is one press.',
  passes: 'passes',
  fails: 'fails',
  notRun: 'not run yet',
  shouldEndAt: 'Should end at:',
  shouldNotStart: 'Should not start',
  passing: (steps: string) => `, passing ${steps}`,
  source: { written: 'you wrote', conversation: 'from the chat', real: 'real message' },
  /** The toolbar's score after a run. */
  score: (passed: number, total: number) => `${passed} of ${total} cases pass`,
  nothingSent: 'Nothing is sent, started or written in a test.',
  noText: '(no text)',
  // The strip above the canvas, and the case's own line: "Case 4 failed: Expected to end at …; it ended at …."
  failed: (n: number) => `Case ${n} failed:`,
  passed: (n: number) => `Case ${n} passes:`,
  couldNot: (n: number) => `Case ${n} couldn’t run:`,
  strip: 'The case shown on the canvas',
  expectedEnd: 'Expected to end at',
  itEnded: 'it ended at',
  itEndedThere: 'it ended there.',
  didNotStart: 'it didn’t start.',
  expectedNotStart: 'Expected it not to start; it started, and ended at',
  expectedNotStartNoSteps: 'Expected it not to start; it started.',
  notStarted: 'It doesn’t start, as expected.',
  endsAt: 'It ends at',
  wentAnother: 'It went another way at',
  atTheStart: 'the start: the message didn’t start it',
  and: ' and ',
  // The panel's pages (owner feedback 2026-11-03): Test cases › the case › the run › one step, each with its way back.
  backToList: 'Back to the test cases',
  backToCase: 'Back to the case',
  backToRun: 'Back to the run',
  run: 'Run',
  runAgain: 'Run again',
  lastPasses: 'Passed its last run',
  lastFails: 'Failed its last run',
  lastCouldNot: 'Couldn’t run last time',
  lastNotRun: 'Not run yet',
  runTitle: 'The run',
  playing: 'Playing it out on the draft…',
  passesTitle: 'It passes',
  failsTitle: 'It fails',
  couldNotTitle: 'It couldn’t run',
  onDraft: 'On the draft as it stands. Nothing is sent, started or written.',
  changed: 'The draft has changed since this case last ran. Run it to play it out on the draft as it stands.',
  started: 'The message came in and started the workflow.',
  notStartedLine: 'The message came in and didn’t start the workflow.',
  // What the trigger looks for that the message missed (owner feedback 2026-11-04), so "didn't start" says why.
  triggerLooksFor: 'The trigger looks for',
  openStep: (n: number) => `Step ${n}`,
  stepTitle: (n: number) => `Step ${n}`,
  answeredBy: (outcome: string) => `The case answers for it: ${outcome}. A test never asks outside.`,
  wouldDo: 'What it would do',
  next: 'Next',
  endsHere: 'Nothing: the workflow ends here.',
  stepBefore: 'Step before',
  stepAfter: 'Step after',
  // The case's page.
  detail: 'The case',
  message: 'Its message',
  from: 'From',
  where: 'Where',
  subject: 'Subject',
  attachments: 'Attachments',
  account: 'Account',
  answers: 'Its answers',
  noAnswers: 'Every step that looks outside answers with its first outcome.',
  shouldDo: 'What it should do',
  path: 'The path it took on the draft',
  noPath: 'It took no step.',
  wouldRaise: 'Would raise',
  prompt: 'The session would be told',
  issue: 'The issue would read',
  edit: 'Edit case',
  remove: 'Remove case',
  askDescribe: 'Ask Describe it to fix the draft',
  forgetReal: 'Forget real messages',
  forgetRealLine: (count: number) =>
    count === 1
      ? '1 case keeps a copy of a real message, on this Mac, for as long as the case exists.'
      : `${count} cases keep a copy of a real message, on this Mac, for as long as each case exists.`,
  forgotten: (count: number) =>
    count === 1 ? 'Forgot 1 real message and its case.' : `Forgot ${count} real messages and their cases.`,
  held: 'Kept when you first save this workflow.',
  heldShort: 'kept at the first save',
  unreadable: 'The answer could not be read.',
  /** A case the event service refused alone as too large for one frame (hand-over design §7). */
  tooBig: 'Couldn’t run: too big to run here',
  // The line in the review before approval (§2.5): not part of what is approved.
  review: (passed: number, total: number) =>
    total === 1
      ? `${passed} of 1 test case passes on this version`
      : `${passed} of ${total} test cases pass on this version`,
  reviewNone: 'No test cases',
  // What Describe it is told when the person asks it to fix the draft: the failure in the steps' words, never the
  // case's name or message, which may be a sender's.
  fixMessage: (failure: string) =>
    `A test case fails on the draft. ${failure} Fix the draft so this case does what it expects; keep everything else.`,
} as const;

/** The New case form (§2.5). */
export const FORM_COPY = {
  newTitle: 'New case',
  editTitle: 'Edit case',
  starts: 'It starts from an example message from Agent Comms’ own catalogue: change what matters to this case.',
  name: 'Name',
  defaultName: (n: number) => `Case ${n}`,
  from: 'From',
  fromHint: { gmail: 'An address, or Name <address>.', slack: 'The person’s name, as Slack shows it.' },
  where: { gmail: 'Label', slack: 'Channel' },
  whereHint: { gmail: 'Leave it empty for the inbox.', slack: 'Leave it empty for a direct message.' },
  subject: 'Subject',
  text: 'The message',
  attachments: 'Attachment names',
  attachmentsHint: 'File names only, separated by commas: at most 10.',
  account: 'Account',
  answers: 'What each step that looks outside answers',
  answersBody: 'A test never asks outside: these steps answer as you choose. Conditions are checked for real.',
  noAnswers: 'No step here looks outside.',
  gate: 'The judge before the steps',
  answerOf: (step: string) => `What ${step} answers`,
  judgeAnswered: 'A test answers for the judge; it doesn’t ask it.',
  whatShould: 'What should happen',
  notStart: 'It shouldn’t start',
  endAt: 'It should end at',
  endStep: 'The step it should end at',
  passing: 'passing',
  passingStep: (n: number) => `A step it passes, ${n}`,
  addPassing: 'Add a step it passes',
  removePassing: 'Remove this step',
  tryIt: 'Try it on the draft',
  add: 'Add case',
  save: 'Save case',
  cancel: 'Cancel',
  saveShort: 'Save',
  message: 'The message',
  answersHeading: 'How each step answers',
  tooMany: 'At most 10 attachment names.',
  nameNeeded: 'Give the case a name.',
  tooLong: (most: number) => `At most ${most.toLocaleString('en-GB')} characters.`,
  notKept: 'The case could not be kept.',
} as const;

/** Find real examples (§3.1–§3.4, board 6). */
export const EXAMPLES_COPY = {
  title: 'Find real examples',
  where: (accounts: string, days: number) => `· ${accounts}, last ${days} days`,
  stays: 'These messages stay on this Mac. Your Claude reads only the ones you say yes to, when you let it.',
  words: 'Words to look for',
  wordsHint: 'Words that messages this workflow is for would have.',
  look: 'Look again',
  looking: 'Looking through your messages…',
  looked: 'What was looked through',
  searched: (account: string, count: number) =>
    count === 1
      ? `Searched ${account}, the last 90 days: 1 message found`
      : `Searched ${account}, the last 90 days: ${count} messages found`,
  searchFailed: (account: string) => `Couldn’t search ${account}:`,
  noName: 'the app doesn’t know this account’s name. Look at it in Accounts.',
  notSearchable: 'Real examples come from Gmail and Slack.',
  record: (count: number) =>
    count === 0
      ? 'Looked at what the event service saw itself: nothing more there.'
      : count === 1
        ? 'Looked at what the event service saw itself: 1 more message.'
        : `Looked at what the event service saw itself: ${count} more messages.`,
  recordFailed: 'Couldn’t look at what the event service saw:',
  none: 'Nothing found that might be one of these. Try other words.',
  /** The draft doesn't read; the conversation's Left to fix, or the workflow's check, says why. */
  draftUnreadable: 'This draft has a problem to fix before messages can be checked against it.',
  card: 'The example',
  counter: (n: number, of: number) => `Example ${n} of ${of}`,
  mightStart: 'Might start it',
  close: 'Close, but wouldn’t start it',
  question: 'Is this one of the messages this workflow is for?',
  yes: 'Yes, it’s one of those',
  no: 'No, it shouldn’t start it',
  skip: 'Skip',
  right: 'Is that right?',
  endsAt: 'It ends at',
  rightYes: 'Yes',
  rightNo: 'No, it should end at',
  endStep: 'The step it should end at',
  add: 'Add it',
  doesNotStart: 'On the draft as it stands, it doesn’t start. Where should it end?',
  runningIt: 'Running it on the draft…',
  added: (count: number) => `Added so far: ${count}`,
  done: 'Done',
  allSeen: 'That’s every example found.',
  attachments: 'Attachments',
  unknownSender: 'someone',
  inbox: 'the inbox',
  direct: 'a direct message',
  caseName: (who: string, where: string, when: string) => `${who} in ${where}, ${when}`,
  /**
   * The offer in the conversation (§3.4), naming who reads them (L1). With a key, turns are stateless, so they go again
   * with every later turn; and a copy stays where they went — Claude's session, or each request to the provider — which
   * Forget real messages cannot reach (L2).
   */
  offer: (count: number, provider: DescribeProvider) => {
    const reader = EXAMPLES_READER[provider];
    const one = count === 1;
    const ask = one
      ? `Let ${reader} read the 1 example you picked?`
      : `Let ${reader} read the ${count} examples you picked?`;
    if (provider === 'claude-cli')
      return `${ask} ${one ? 'It goes' : 'They go'} marked as someone else’s words. A copy stays in this conversation’s Claude session, so Forget real messages doesn’t remove it there.`;
    return `${ask} ${one ? 'It goes' : 'They go'} marked as someone else’s words, and ${one ? 'goes' : 'go'} again with every later turn of this conversation. A copy is in each request sent to ${reader}, so Forget real messages doesn’t remove it there.`;
  },
  offerYes: 'Yes',
  offerNo: 'No',
  offerRegion: 'Real examples you picked',
} as const;

/** n and its noun: one, or many. */
const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Test cases' From Discover group (hand-over design 2026-11-22 §7; board `workflows-discover-handover.html`, states
 * `cases`, `cases-info`, `case`, `ran`, `gone`): the cases kept from Discover's messages, first, with the ones flagged.
 */
export const DISCOVER_CASES_COPY = {
  title: 'From Discover',
  infoLabel: 'About these examples',
  info: [
    'The messages this workflow was found from, kept on this Mac with where each came from. A test runs the same words every time.',
    'What each should do comes from what you did. Confirm it, or change it.',
    'Describe it and Suggest read them only after your yes.',
  ],
  // The group's line: where keeping stands, or what the cases come to.
  keeping: (done: number, of: number) => `Keeping ${done} of ${of}…`,
  waiting: 'Kept once the draft’s trigger reads',
  confirmed: (n: number, of: number) => `${n} of ${of} confirmed`,
  pass: (n: number) => counted(n, 'passes', 'pass'),
  fail: (n: number) => counted(n, 'fails', 'fail'),
  gone: (n: number) => `${n} gone`,
  flaggedCount: {
    'doesnt-start': (n: number) => counted(n, 'doesn’t start', 'don’t start'),
    'nothing-tells-apart': (n: number) => `${n} not told apart`,
  },
  unread: (n: number) => `${n} couldn’t be read`,
  tryAgain: 'Try again',
  over: (n: number) => `${n} not kept · 200 cases at most`,
  // A row, and its detail.
  endsAt: (step: string) => `Ends at ${step}`,
  answeredNo: 'answered no',
  fromWhatYouDid: 'from what you did',
  notConfirmed: 'From what you did · not confirmed',
  flag: { 'doesnt-start': 'Doesn’t start', 'nothing-tells-apart': 'Nothing tells these apart' },
  notKept: 'Not kept · Set…',
  notSet: 'Not set',
  why: {
    'doesnt-start': 'The draft doesn’t start on this one',
    'nothing-tells-apart': 'Nothing in the draft tells this one apart',
  },
  goneFrom: { slack: 'Gone from Slack', gmail: 'Gone from Gmail' },
  deleted: {
    slack: 'Deleted in Slack · the copy here still runs',
    gmail: 'Deleted in Gmail · the copy here still runs',
  },
  message: 'Message',
  whatYouDid: 'What you did',
  itShould: 'It should',
  from: 'From',
  thatsRight: 'That’s right',
  change: 'Change',
  set: 'Set…',
  runIt: 'Run it',
  forget: 'Forget it',
  detail: 'The example',
} as const;
