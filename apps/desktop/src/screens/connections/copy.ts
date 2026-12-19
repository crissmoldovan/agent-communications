/**
 * Tools for agents' words (screens rework design 2026-11-16, board `tools.html`; the screen text design 2026-11-13): a
 * row is its name, where it is and, only when something needs the person, a dot and a word; explanations live in the
 * page's help. Core says what each change is, word for word, under Exact change on the one approve card (J2).
 */

import type { PageHelpContent } from '../../components/PageHelp.tsx';

export const MCP_COPY = {
  title: 'Tools for agents',
  sub: 'A connection is one place where an AI app uses Agent Comms: Claude Code in every folder, Claude Code in one project, Claude Desktop, and so on. You can have several for the same app. Each has its own name, its own parts and its own key.',
  faint:
    'An MCP server is a program an AI app starts to get more tools. Agent Comms is one server for all your accounts; a connection says which app starts it, where, and what it may reach.',
  // The list (board: List, Empty).
  add: 'Add',
  addLabel: 'Add a connection',
  addFirst: 'Add a connection…',
  empty: 'No connections yet',
  combine: 'Combine them into connections…',
  unreadable: 'Connections couldn’t be read',
  notRead: "Core's answer about its connections could not be read.",
  partsNotRead: 'The parts a connection can have could not be read.',
  nothingOpen: 'Choose a connection',
  openLabel: (name: string) => `Open ${name}`,
  needUpdate: (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} an update`,
  update: 'Update…',
  olderVersion: 'Older version',
  separateEntries: 'Separate entries',
  separate: (app: string) => `${app} · separate entries`,
  pasted: 'Pasted snippet',
  everyFolder: 'every folder',
  notUsed: 'Not used yet',
  twiceChip: 'Duplicate',
  twice: (other: string, app: string) =>
    `${other} is in the same place. ${app} starts both, so its agents see every Agent Comms tool twice.`,
  unreadableSome: (n: number) => (n === 1 ? '1 can’t be read' : `${n} can’t be read`),
  reach: 'Who can reach them',
  yesLine:
    'Yes: apps on this Mac, through your connections. That includes a Claude Code session on this Mac that you drive from your phone with Remote Control.',
  noLine:
    'No: cloud sessions, such as Claude on the web or Claude Code in the cloud. They run on other computers, and Agent Comms runs only on this Mac.',
  testBanner: 'Test build: your apps start your real Agent Comms, not this test, and nothing can be changed here.',
  // What a change came to, in one quiet line.
  addedSaid: (name: string, app: string, manual: boolean) =>
    manual
      ? `Added ${name}. Paste its snippet into ${app}, then restart it.`
      : `Added ${name}. Restart ${app} to use it.`,
  removedSaid: (name: string, app: string, manual: boolean) =>
    manual
      ? `Removed ${name}. Its key stopped working. Take the snippet out of ${app}’s settings when you can.`
      : `Removed ${name}. Its key stopped working. Restart ${app} to see the change.`,
  removedApprovedSaid: (name: string, app: string) =>
    `Removed ${name}. Its key stopped working. Restart ${app} to see the change.`,
  moved: (name: string, app: string, n: number) =>
    `Moved ${n} ${n === 1 ? 'entry' : 'entries'} into the connection “${name}”${app === '' ? '' : ` (${app})`}.`,
  left: (name: string, path: string, why: string) => `Left “${name}” in ${path}: ${why}.`,
  moveAfter: 'The tools then appear under “agentcomms” in each app: allow them again there, and restart the app once.',
  moveLead:
    'Some apps still start Agent Comms as separate entries, one for each part. Combining them makes one connection for each app, which reaches exactly what its entries reached.',
  notMoved: (message: string) => `Nothing was moved: ${message}`,
  cancelled: 'Cancelled: nothing was changed.',
  prepareAgain: 'That approval could no longer be used, so it was prepared again: approve this one.',
  inTerminal: 'Confirm it in Terminal. This screen reads it again when you come back to this window.',
  approve: 'Approve',
  // The one approve card's words (J2), for the changes Tools for agents prepares.
  combineWhat: (app: string | null) =>
    app === null
      ? 'combine separate entries into connections'
      : `combine ${app}’s separate entries into one connection`,
  combineTitle: 'Combine into connections',
  updateTitle: 'Update Agent Comms',
  updateWhat: (names: string) => `update Agent Comms for ${names}`,
  updateNow: (version: string, apps: string) => `${version} in ${apps}`,
  updateAfter: (version: string, several: boolean) => `${version} in ${several ? 'each' : 'it'}`,
  updateNote: 'What agents may do stays as it is. Restart the apps afterwards.',
  updateApprove: 'Approve and update',
  updated: 'Updated. Restart your apps to use it.',
  upToDate: 'Everything is up to date already.',
  notUpdated: (message: string) => `Nothing was brought up to date: ${message}`,
  unfinished: (status: string | null) =>
    `Not everything was brought up to date${status === null ? '' : ` (${status})`}. Health says what to do.`,
  done: 'Done',
  close: 'Close',
  preparing: 'Preparing…',
} as const;

/** What Bring everything up to date does, in the help of the pages that offer it. */
export const BRING_UP_TO_DATE_HELP = {
  heading: 'Bring everything up to date',
  lines: [
    'Shown when an app starts an older Agent Comms. It updates Agent Comms for every app on this Mac at once, once you approve it. What agents may do in each account stays as it is.',
  ],
} as const;

/**
 * What a connection's key is for, and what it is not (§6.3, the boards' "What the key is for"): in the page's help,
 * since the screen text design (2026-11-13).
 */
export const KEY_COPY = {
  title: 'What the key is for',
  body: 'It isn’t a password. Apps on this Mac start Agent Comms as you, so a key doesn’t keep anyone out. What it does: it tells Agent Comms which connection is calling, so Activity can say “used by” its name, and it lets you cut a connection off. Remove the connection, or replace its key, and the old key stops working.',
  network: 'If Agent Comms one day becomes reachable over the network, a key becomes a real secret.',
} as const;

/** The page's help (I1): what a connection is, its parts, how to look after one, who can reach the tools. */
export const MCP_HELP: PageHelpContent = {
  what: [MCP_COPY.faint, MCP_COPY.sub],
  parts: [
    'Overview: what needs you first, with its fix; what runs for it now; when it was last used, its key and when it was added.',
    'Parts and accounts: what agents through it may reach. Switching a part off applies at once; switching one on, or letting it reach more, shows you what agents could then do and waits for your approval.',
  ],
  steps: [
    'Add a connection: choose the app, where it uses Agent Comms (every folder, or one of your projects), and its parts, then approve it.',
    'Its ⋯ renames it, replaces its key, puts it back as separate entries, or removes it. Removing applies at once, and its key stops working.',
    'Restart the app afterwards, so it sees the change. On Windows and Linux you approve in Terminal.',
  ],
  sections: [
    { heading: MCP_COPY.reach, lines: [MCP_COPY.yesLine, MCP_COPY.noLine] },
    { heading: MCP_COPY.separateEntries, lines: [MCP_COPY.moveLead] },
    { heading: KEY_COPY.title, lines: [KEY_COPY.body, KEY_COPY.network] },
    BRING_UP_TO_DATE_HELP,
  ],
};

/** Add a connection, as a journey of four steps (J1; board `tools.html` Add: app, where, parts, approve). */
export const ADD_COPY = {
  title: 'Add a connection',
  about: 'Add a connection',
  aboutSentences: [
    'A connection lets one AI app use Agent Comms, in one place, with the parts and accounts you choose.',
    'Nothing is written until you approve it, and the app sees it after a restart.',
  ],
  whichApp: 'Which app is it for?',
  anotherApp: 'Another app',
  anotherAppSub: 'Agent Comms gives you a snippet to paste',
  appSubs: {
    'claude-code': 'Every folder, one project, or another profile',
    'claude-desktop': 'The Claude app for Mac',
    codex: 'This Codex, or another Codex home',
    cursor: 'For every project',
    gemini: 'Google’s Gemini CLI',
    vscode: 'Its agent mode',
  } as Record<string, string>,
  whereTitle: (app: string) => `Where should ${app} have it?`,
  everyFolder: 'Every folder',
  everyFolderSub: (app: string) => `Wherever you open ${app}`,
  oneProject: 'One of your projects',
  oneProjectSub: 'Only sessions in that project’s folder',
  anotherFolder: 'Another folder…',
  anotherFolderSub: 'Choose it on this Mac',
  anotherProfile: 'Another Claude profile…',
  anotherProfileSub: 'A second Claude config folder',
  thisCodex: 'This Codex',
  thisCodexSub: '~/.codex',
  anotherHome: 'Another Codex home…',
  anotherHomeSub: 'A Codex home of its own',
  has: (name: string) => `${name} has it`,
  manualTitle: 'Which app is it?',
  manualLabel: 'The app’s name',
  manualPlaceholder: 'For example LM Studio',
  partsTitle: (where: string) => `What may agents in ${where} reach?`,
  nameLabel: 'Name',
  nameTaken: (name: string) => `You have a connection called “${name}” already.`,
  approveWhat: (name: string, app: string) => `add ${name} to ${app}`,
  approveAdd: 'Approve and add',
  // The steps ticked above the question.
  inWhere: (where: string, folder: string | null) => (folder === null ? `In ${where}` : `In ${where} · ${folder}`),
  everywhere: 'In every folder',
  profileAt: (folder: string) => `Under the profile in ${folder}`,
  homeAt: (folder: string) => `Under the Codex home in ${folder}`,
  partsDone: (names: string, accounts: string | null) => (accounts === null ? names : `${names} · ${accounts}`),
  everyAccount: 'every account',
  noParts: 'Agent Comms itself',
  continue: 'Continue',
  back: 'Back',
  cancel: 'Cancel',
  appStep: 'App',
  whereStep: 'Where',
  partsStep: 'Parts',
  // How it ends (board: Added).
  added: (name: string) => `${name} is added`,
  openFolder: (folder: string, app: string) => `open ${folder} in ${app} to use it`,
  restart: (app: string) => `restart ${app} to use it`,
  pasteIt: (app: string) => `paste it into ${app}’s settings, then restart it`,
  terminalKnown: 'Confirm it in Terminal, then press Done. Restart the app to use the connection.',
  terminalManual:
    'Confirm it in Terminal: the snippet, with its key, is shown there once. Copy it from there, then press Done.',
  notStarted: (detail: string) => `It did not start when Agent Comms checked it: ${detail}`,
  notAdded: (message: string) => `Nothing was added: ${message}`,
  addAnother: 'Add another',
  openIt: 'Open it',
  done: 'Done',
} as const;

export const SNIPPET_COPY = {
  formats: { json: 'Most apps', toml: 'Codex', vscode: 'VS Code' },
  formatsLabel: 'Snippet format',
  formatHints: {
    json: 'For an app that lists servers under “mcpServers”, as Claude Desktop, Cursor and most others do.',
    toml: 'For a Codex config.toml.',
    vscode: 'For VS Code’s mcp.json, which lists servers under “servers”.',
  },
  copy: 'Copy',
  once: 'The snippet holds this connection’s key, shown this once: the app keeps no copy. Lost it? Open the connection and replace its key for a new snippet.',
} as const;

/** One connection's page (L3): a header with See its activity and ⋯, then Overview · Parts and accounts. */
export const ONE_COPY = {
  more: (name: string) => `More for ${name}`,
  seeActivity: 'See its activity',
  tabsLabel: 'Parts of this connection',
  overview: 'Overview',
  parts: 'Parts and accounts',
  // ⋯ (board: the ⋯ menu).
  rename: 'Rename…',
  replace: 'Replace key…',
  undo: 'Back to separate entries…',
  remove: 'Remove…',
  // Overview's sections.
  running: 'Running now',
  notRunning: 'Not running now',
  partState: {
    starting: 'Starting',
    running: 'Running',
    restarting: 'Starting again',
    stopped: 'Stopped',
  } as Record<string, string>,
  use: 'Use',
  lastUsed: 'Last used',
  callsToday: (count: number) => (count === 1 ? '1 call today' : `${count} calls today`),
  key: 'Key',
  issued: (day: string) => `Issued ${day}`,
  addedOn: 'Added',
  seeActivityLink: 'See its activity',
  notShown: 'What runs for it now couldn’t be read.',
  // The one problem shown first, with its fix.
  older: 'Starts an older Agent Comms',
  olderLine: (version: string, here: string) => `${version} here; ${here} is on this Mac.`,
  oldKey: 'Starts with a key that no longer works',
  notInSettings: 'Not in its app’s settings',
  cutOff: 'Its key was cut off',
  cantRead: 'It can’t be read',
  partDown: (part: string) => `${part} can’t start`,
  // Rename… and Replace key….
  renameTitle: 'Rename this connection',
  renameLabel: 'Name',
  save: 'Save',
  cancel: 'Cancel',
  renamed: (name: string) => `Renamed to “${name}”. Activity uses the new name from now on.`,
  notRenamed: (message: string) => `Nothing was changed: ${message}`,
  replaceTitle: (name: string) => `Replace the key of ${name}?`,
  replaceManual:
    'The old key stops working at once, so the app loses these tools until you paste the new snippet into its settings.',
  replaceKnown: (app: string, file: string) =>
    `The old key stops working at once. Agent Comms writes the new one into ${file}; restart ${app} to use it.`,
  replaceButton: 'Replace key',
  replaced: 'Replaced. The old key stopped working.',
  replacedKnown: (app: string) => `Replaced. The old key stopped working. Restart ${app} to use the new one.`,
  notReplaced: (message: string) => `The key was not replaced: ${message}`,
  newSnippet: 'The new snippet, shown this once',
  newSnippetNote: 'Paste it into the app’s settings in place of the old one, then restart the app.',
  // Remove….
  removeTitle: (name: string) => `Remove ${name}?`,
  removeManual:
    'Its key stops working at once, so the app gets nothing more from it, even before you take the snippet out of its settings. Your accounts, and your other connections, stay as they are.',
  removeKnown: (app: string, file: string) =>
    `${app} loses every Agent Comms tool from this connection, and its key stops working at once. Agent Comms takes it out of ${file}. Your accounts, and your other connections, stay as they are.`,
  removeConfirm: 'Remove',
  removeWhat: (name: string) => `remove ${name}, so its folder’s agents use the wider one`,
  notRemoved: (message: string) => `It was not removed: ${message}`,
  keptEntry: (name: string, path: string, reason: string) => `Its entry “${name}” in ${path} was left: ${reason}`,
  // Back to separate entries….
  undoTitle: 'Back to separate entries',
  undoWhat: (name: string) => `put ${name} back as separate entries`,
  undone: (parts: string) => `Done: ${parts}. Restart the app to see the change.`,
  notUndone: (message: string) => `Nothing was changed: ${message}`,
  // Parts and accounts, switched live.
  partsWhat: (name: string, part: string) => `${name} can reach ${part}`,
  partsMore: (name: string) => `${name} can reach more`,
  partsAtOnce: (what: string, app: string) => `Applied at once: ${what}. Restart ${app} to see the change.`,
  partsApproved: (name: string, app: string) => `${name} reaches more now. Restart ${app} to use it.`,
  partsNotChanged: (message: string) => `Nothing was changed: ${message}`,
  needOnePart: 'A connection keeps one part at least: remove the connection instead.',
  alreadySo: 'It was so already: nothing was changed.',
  // The separate entries an app still starts on its own (board: Cursor · separate entries).
  separateTitle: 'Uses separate entries',
  separateLine: (n: number) => (n === 1 ? 'One entry of its own.' : `${n} entries, one for each part.`),
  combineOne: 'Combine into one connection…',
} as const;

/** A connection's parts as switches (board: Parts and accounts). */
export const PARTS_COPY = {
  coreName: 'Agent Comms itself',
  coreLine: 'Setup, approvals and updates',
  coreLabel: 'Agent Comms itself, always included',
  every: 'Every account',
  everyIn: (workspace: string) => `Every account · ${workspace} and the rest`,
  only: (account: string) => `Only ${account}`,
  readOnly: 'Read only',
  otherWorkspaces: (n: number) => `Other workspaces (${n})`,
  noAccounts: 'No account of it here yet',
  partsLabel: 'Parts',
  accountsLabel: (part: string) => `${part}: which accounts?`,
} as const;
