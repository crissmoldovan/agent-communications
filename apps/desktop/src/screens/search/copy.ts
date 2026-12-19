/**
 * Search on this machine's words (0.35.0, design 2026-10-26-local-search §8; the approved boards `Search`, `Person`
 * and `SettingsSearch` in `docs/prototypes/2026-10-26-messages-lifecycle`). Where a board drew what the design leaves
 * out — a short answer written by a model, summaries, sessions that ask too, a built-in model, people joined by a Slack
 * profile's address — the words say what is built instead: no agent searches (S13), meaning comes from the person's own
 * Ollama on this Mac (S9), and only the person joins a Gmail person and a Slack person (S5).
 */

/** Plural words, by count. */
export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/** A list in words: `a`, `a and b`, `a, b and c`. */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** A size in the units a person reads: KB, MB, GB. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** The two parts of Messages (board `Search`): its list, and asking about past messages. */
export const MESSAGES_TABS_COPY = {
  label: 'Messages',
  all: 'All messages',
  ask: 'Ask about past messages',
} as const;

/** The words of Search (board `Search`). */
export const SEARCH_COPY = {
  heading: 'Ask about past messages',
  field: 'Ask about past messages',
  // Short enough for the list's column; an example to try is the help's, and the list's before a question.
  placeholder: 'Ask in your own words',
  ask: 'Ask',
  searching: 'Searching on this Mac…',
  tooLong: (limit: number) => `A question is at most ${limit} characters.`,
  refusedCharacter: "A question can't hold a line break, a tab, or an invisible or bidi character.",
  empty: 'Type what to look for, such as invoices or the staging site.',
  try: 'Try',
  examples: ['invoices', 'a meeting this week', 'the website'] as readonly string[],
  from: 'From',
  anyone: 'Anyone',
  when: 'When',
  windows: {
    kept: (days: number) => `Last ${days} days`,
    week: 'Last 7 days',
    today: 'Today',
  },
  state: 'State',
  anyState: 'Any state',
  local: 'Searched on this Mac: nothing leaves it.',
  localWhy: 'No AI provider is asked, and no message goes anywhere.',
  wordsOnly: 'Words only',
  noModel:
    'No local model is set up, so Ask finds the words you type, not what they mean. Set one up in Settings → Search on this Mac.',
  pendingChip: (count: number) => `${count.toLocaleString()} pending`,
  pending: (count: number) =>
    `${counted(count, 'kept message')} ${count === 1 ? "isn't" : "aren't"} searchable by meaning yet.`,
  count: (count: number) => counted(count, 'message'),
  onlyFrom: 'Only from',
  open: 'Open its story',
  seePerson: 'See everything they asked',
  byMeaningChip: 'By meaning',
  byMeaning: 'Found by its meaning, not by the word.',
  partialChip: 'Preview only',
  partial: 'Only part of it is kept: the agent saw a preview, not the whole message.',
  mismatch: 'In Slack it says one thing in the channel and another in its notification.',
  unrenderable: 'In Slack a part of it could not be shown.',
  sent: 'A reply Agent Comms sent',
  nothing: 'Nothing close to that in what Search keeps. Try other words, or a person’s name.',
  nothingNarrowed: 'Nothing close to that from whom and when you chose. Widen From or When.',
  nothingInState: 'None of the closest messages is in that state.',
  nothingFill: 'Nothing found. Earlier messages aren’t kept yet.',
  nothingOpen: 'Nothing open',
  storyProblem: 'What was done with each could not be read:',
  coverage: (accounts: readonly string[], days: number) =>
    accounts.length === 0
      ? `Ask looks through what Agent Comms saw, kept ${days} days: no account is kept yet.`
      : `Ask looks through what Agent Comms saw: the messages agents read in ${listWords(accounts)}, and the replies sent, kept ${days} days. Messages agents didn’t read aren’t here.`,
  notEncrypted:
    'The words and names are kept encrypted, and the words index holds keyed hashes of the words, not the words. The vectors can’t be encrypted, so treat Search’s folder like your mail.',
  settings: 'Settings → Search on this Mac',
  off: 'Search is off',
  whenOff: 'When Search is off',
  offWhy:
    'While Search on this Mac is off, nothing new is kept. What was kept can still be asked about until its days pass, or until you delete everything. Switch it on in Settings → Search on this Mac.',
  needsNode: 'Search’s words index needs Node 22.18 or newer on this Mac.',
  unreadable: 'What Search answered could not be read.',
} as const;

/** The words of People (board `Person`). */
export const PEOPLE_COPY = {
  title: 'People',
  back: 'People',
  none: 'No one yet.',
  messages: (count: number) => counted(count, 'message'),
  joinedByYou: 'Joined by you',
  someone: 'Someone',
  about1: 'A person’s page: everything they asked you, in Slack and Gmail, newest first, and what was done with it.',
  gmail: 'Gmail',
  slack: 'Slack',
  gave: 'gave the name',
  joinedAuto:
    'A person is one address or Slack user, seen in every account that has it, unless you joined them: Joined by you says so. Not the same person? Separate them.',
  separate: 'Separate',
  separated: 'Separated at once: that address or Slack user now shows as a person of its own. You can join them again.',
  sameAsWhy:
    'Join a Gmail person and a Slack person you know are one. Names prove nothing, so only you join people; you can separate them again.',
  joined: 'Joined: they now show as one person. You can separate them again.',
  sameName:
    'When someone else gave the same name, a Same person button offers to join them. A name proves nothing: join them only if you know they are one person.',
  sameNameJoin: 'Same person',
  name: 'Your name for them',
  nameWhy: 'The name you know them by. Only you set it, and it is kept encrypted.',
  save: 'Save',
  saved: 'Saved.',
  nameRefused: 'A name is 1 to 80 characters, with no line break or invisible character.',
  messagesIn: (count: number, days: number) => `${count === 1 ? 'message' : 'messages'} in ${days} days`,
  replied: 'replied',
  done: 'done',
  waiting: 'waiting for you',
  asked: 'What they asked',
  searchField: 'Search what they asked',
  searchPlaceholder: 'Search what they asked, such as invoices',
  search: 'Search',
  clear: 'Clear',
  askAll: 'Ask about all past messages',
  noMatch: 'Nothing they asked is close to that. Try other words.',
  nothingKept: 'Nothing they sent is kept any more.',
  more: 'Older messages are kept too.',
  elsewhere: (count: number) => `${count} more in other workspaces.`,
  footnote:
    'Each line of what they asked is the message’s subject, or its first words. Open one for the message itself and everything that happened to it.',
  gone: 'Search no longer keeps this person.',
  // The list's rail, find, sort and Show, and its help (board `People`, sub-navigation design 2026-11-11).
  whatFor: 'Everyone who wrote a message that Search on this Mac kept, with what they asked and what happened.',
  whyShort: 'Why the list is short',
  whyShortLine:
    'Search keeps only messages an agent read through Agent Comms, from the accounts you switched on, and only from the moment you switched them on. It never copies a whole inbox or a whole Slack. So People starts empty and grows as agents work.',
  whyShortFill:
    'Fill from the past 30 days adds, once, the messages agents already read in the last 30 days: the activity record names them, and each is read again from Gmail or Slack and kept. It asks you first.',
  steps: [
    'On the left, pick where they wrote: a channel or one account.',
    'Find someone by name, address or Slack name; sort by who wrote last, most, or by name.',
    'Open a person to see their messages, join two entries that are the same person, or give them your own name for them.',
  ] as readonly string[],
  rail: 'Where people wrote',
  everyone: 'Everyone',
  channel: 'Channel',
  account: 'Account',
  personPage: 'A person’s page',
  onlyWorkspace:
    'Only people who wrote to the accounts of the workspace chosen at the top: pick All workspaces for everyone.',
  whyFew: 'Why so few?',
  find: 'Find someone',
  findPlaceholder: 'Find someone: a name, an address or a Slack name (press Return)',
  sort: 'Sort',
  sorts: { last: 'Wrote last', most: 'Most messages', name: 'Name, A to Z' },
  show: 'Show',
  shows: { all: 'All', waiting: 'Waiting for you', outside: 'From outside' },
  fromOutside: 'From outside',
  facts: (count: number) => `${counted(count, 'message')} · last wrote `,
  nobodyMatches: (words: string) => `Nobody here matches “${words}”.`,
  nobodyHere: 'Nobody here yet. People show up once an agent reads a message from them.',
} as const;

/** The words of Settings → Search on this Mac (board `SettingsSearch`). */
export const SEARCH_SETTINGS_COPY = {
  title: 'Search on this Mac',
  about:
    'Keeps the words of messages agents read, and the replies sent, so you can ask about past messages in Messages and see what each person asked in People.',
  switchLabel: 'Search on this Mac',
  on: 'On',
  empty: 'Empty',
  keptLine: (messages: number, people: number, size: string, oldest: string | null) =>
    `${counted(messages, 'message')} from ${counted(people, 'person', 'people')} · ${size}${oldest === null ? '' : ` · since ${oldest}`}`,
  waiting: (count: number) => `${counted(count, 'message')} waiting to be added.`,
  off: 'Off: nothing new is kept.',
  offKept: 'What was kept stays searchable until its days pass, or until you delete everything.',
  askOn: {
    title: 'Keep the words of messages on this Mac, to search them? Approve it',
    body: 'From now on, the words of new messages agents read in the accounts below, and the replies sent, are kept on this Mac for as long as Activity keeps its days: the text encrypted, and the words index as keyed hashes that can’t be read back without the key. Activity keeps no message’s words; this would.',
    approved: 'Approved. New messages agents read are kept on this Mac, to search.',
  },
  switchedOff: 'Switched off at once. Nothing new is kept.',
  local: 'Searched on this Mac: nothing leaves it.',
  localWhy: 'No AI provider is asked, to make it searchable or to answer.',
  kept: 'What is kept',
  // Settings → Search on this Mac's parts (sub-navigation design, board `Settings`).
  whatItKeeps: 'What it keeps',
  keptAccounts: 'Accounts it keeps',
  /** The review's heading: the part's draft. */
  draftWhat: (count: number) => `${count} ${count === 1 ? 'change' : 'changes'} to Search on this Mac`,
  keptChip: 'Kept',
  chosenChip: 'Chosen',
  notKeptChip: 'Not kept',
  rebuildRow: 'Rebuild what it found',
  deleteRow: 'Delete everything it kept',
  keptRows: [
    {
      term: 'The message’s words',
      detail:
        'A Slack message’s text; an email’s subject and the text an agent read, with quoted history left out. Never its attachments.',
    },
    {
      term: 'Who and where',
      detail: 'The sender’s address or Slack user, the name they gave, the account and the thread.',
    },
    { term: 'Replies sent', detail: 'The words of each reply Agent Comms sent, as what was done.' },
    {
      term: 'What was done',
      detail:
        'Not copied: it is read from Activity and the event service each time you look, so it is never out of date.',
    },
  ],
  coverage:
    'Only what Agent Comms already had in hand: messages agents read through it. Nothing is fetched for Search, and never WhatsApp or your own messages.',
  accountSwitch: (alias: string) => `Keep messages from ${alias}`,
  gmailLine: (address: string | null) => (address === null ? 'Gmail' : `Gmail · ${address}`),
  slackLine: (workspace: string | null) => (workspace === null ? 'Slack' : `Slack · workspace ${workspace}`),
  noAccounts: 'No Gmail mailbox or Slack workspace is connected yet.',
  accountsUnreadable: (channel: string) => `${channel}’s accounts could not be read.`,
  // Choosing accounts to keep (0.37.0): a switch turned on only chooses; one approval keeps every chosen account.
  chosenSay: 'Not kept yet: the button under the list keeps it.',
  keepCount: (count: number) => `Keep messages from ${counted(count, 'account')}`,
  keepThem: (count: number) => (count === 1 ? 'Keep it…' : 'Keep them…'),
  oneAtATime: 'This version of Agent Comms keeps one account at a time. Update it to choose several.',
  askAccounts: (aliases: readonly string[]) => {
    const one = aliases.length === 1 ? aliases[0] : null;
    return {
      title: one === null ? `Keep messages from ${aliases.length} more accounts?` : `Keep ${one}’s messages too?`,
      body:
        one === null
          ? 'The words of new messages agents read in these accounts would be kept on this Mac, to search:'
          : `The words of new messages agents read in ${one} would be kept on this Mac, to search.`,
      approved:
        one === null
          ? `Approved. New messages agents read in ${aliases.join(', ')} are kept too.`
          : `Approved. New messages agents read in ${one} are kept too.`,
    };
  },
  whatChanges: 'What changes',
  removing: 'Taking it out…',
  working: (alias: string) => `Changing ${alias}`,
  accountRemoved: (alias: string, deleted: number) =>
    `Left out at once: nothing new from ${alias} is kept${deleted === 0 ? '.' : `, and ${counted(deleted, 'kept message')} from it ${deleted === 1 ? 'was' : 'were'} deleted.`}`,
  howLong: 'How long',
  howLongLine: (days: number) => `${counted(days, 'day')}, the same as Activity.`,
  howLongChange:
    'To change it, change how many days Activity keeps, with activity retention at a terminal: fewer days delete the older messages at once, and more are approved first.',
  model: 'How it’s made searchable',
  modelAbout:
    'A model your own Ollama runs on this Mac turns each message into a list of numbers, a vector, so Ask finds messages by what they mean: “invoice” also finds “bill”. Without one, Ask finds the words you type.',
  modelNone: 'Words only: no model is set up.',
  theModel: 'The model',
  where: 'Where it runs',
  its: 'Its state',
  states: {
    running: 'Running on this Mac',
    missing: 'Not downloaded yet',
    'remote-refused': 'Refused: Ollama would run it somewhere else',
    unreachable: 'Ollama isn’t answering',
    unexpected: 'That address doesn’t answer as Ollama does',
  },
  getIt: 'Get it in a terminal with:',
  checkAgain: 'Check again',
  localOnlyOff:
    'Ollama’s local-only mode isn’t set. Set OLLAMA_NO_CLOUD=1 where Ollama runs, so it never runs a model anywhere else.',
  choose: 'Model',
  address: 'Ollama’s address',
  addressHint: 'On this Mac only: http://127.0.0.1:<port> or http://[::1]:<port>.',
  addressRefused: 'Give http://127.0.0.1:<port> or http://[::1]:<port>: Search calls a model on this Mac only.',
  defaultAddress: 'http://127.0.0.1:11434',
  use: 'Use this model',
  wordsOnly: 'Words only',
  wordsOnlyApplied: 'Words only, at once: every vector was dropped.',
  askModel: (name: string, address: string) => ({
    title: `Make kept messages searchable by meaning with ${name}? Approve it`,
    body: `The words of each kept message would be sent to the model server at ${address}, on this Mac only, to make them searchable by meaning. The vectors it makes aren’t encrypted: they can be turned back into text close to what was said.`,
    approved: `Approved. Kept messages are made searchable by meaning with ${name}.`,
  }),
  download: (download: string, licence: string) => `${download} · ${licence}`,
  defaultModel: 'the default',
  again: 'Start again',
  rebuild: 'Rebuild',
  rebuildWhy: 'Makes every vector again from the kept messages. Ask keeps working meanwhile.',
  rebuildNeedsModel: 'Rebuild needs a local model: set one up above.',
  rebuilding: (made: number, pending: number) =>
    `Rebuilding: ${counted(made, 'vector')} made so far, ${counted(pending, 'message')} to go.`,
  rebuilt: 'Rebuilt: every kept message is searchable by meaning.',
  rebuildPaused: (pending: number) =>
    `Stopped with ${counted(pending, 'message')} to go: the rest are made as you use Search.`,
  rebuildBusy: 'Another run is going: try again in a moment.',
  stop: 'Stop',
  deleteAll: 'Delete everything…',
  deleteWhy: 'Removes the words, people and vectors Search keeps, and its key. The messages stay in Slack and Gmail.',
  deleteTitle: 'Delete everything Search keeps?',
  deleteBody: (messages: number) =>
    `The words and vectors of ${counted(messages, 'message')}, the people they came from, and Search’s key. Activity, the Queue, and the messages in Slack and Gmail aren’t touched.`,
  deleteAction: 'Delete',
  deleted: (files: number, key: boolean) =>
    `Deleted at once: ${counted(files, 'file')}${key ? ', and its key' : ''}. Search starts again with new messages.`,
  whereKept: 'Where it’s kept',
  folder: 'Folder',
  backups: 'Backups',
  backupStates: {
    excluded: 'Left out of Time Machine',
    'not-excluded': 'Not left out of Time Machine: a backup would keep it past its days',
    'not-checked': 'Not checked on this platform',
    unknown: 'Unknown',
  },
  disk: 'Disk encryption',
  diskStates: {
    on: 'FileVault is on',
    off: 'FileVault is off: the disk itself isn’t encrypted',
    'not-checked': 'Not checked on this platform',
    unknown: 'Unknown',
  },
  key: 'Its key',
  keyStores: {
    keychain: 'In the system keychain',
    file: 'In a file beside the data: the encryption protects only a copy of the folder alone',
  },
  lastFailure: 'The last message that could not be kept:',
  needsNode: 'Search’s words index needs Node 22.18 or newer on this Mac.',
} as const;
