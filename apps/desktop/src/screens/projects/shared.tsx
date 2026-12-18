/**
 * What Projects and Add a project… share (workflows design §8.1): their words, and the document `project add -` and
 * `project update -` take.
 */
import type { JsonDocument } from '../../ipc.ts';
import type { ProjectHintsV1, ProjectV1 } from '../../workflows/types.ts';

export const PROJECTS_COPY = {
  title: 'Projects',
  about: [
    'The code you work on: where each project is on this Mac, and the agent sessions working in it.',
    'A workflow’s Which project? step chooses one of these for a message: by what goes straight to it first, then by asking its judge, which reads what each project is.',
  ],
  needsService: 'Projects need the event service',
  // The list (board `projects.html`): one row each, and + Add on the title's row.
  add: 'Add',
  addLabel: 'Add a project',
  addFirst: 'Add a project…',
  empty: 'No projects yet',
  unreadable: 'Projects couldn’t be read',
  notRead: 'The projects could not be read.',
  nothingOpen: 'Choose a project',
  openLabel: (name: string) => `Open ${name}`,
  inWorkspace: (where: string) => `In ${where}`,
  more: (name: string) => `More for ${name}`,
  remove: 'Remove…',
  removeTitle: (name: string) => `Remove ${name}?`,
  removeBody:
    'It goes from this list at once. A workflow whose approval names it keeps those folders until you change the workflow; nothing in the folders is touched.',
  removeAction: 'Remove',
  // Where it is, on a row and on its page's quiet line.
  aFolder: 'A folder',
  kept: 'Kept by Agent Comms',
  keptWhere: 'A folder · kept by Agent Comms',
  github: (repo: string) => `GitHub ${repo}`,
  // How it stands: a dot and a word.
  ready: 'Ready',
  needsYou: 'Needs you',
  notAllowed: 'Not allowed',
  // Its page: Overview · Routing (L3).
  tabsLabel: 'Parts of this project',
  overview: 'Overview',
  routing: 'Routing',
  folders: 'Folders',
  addFolder: 'Add a folder…',
  kinds: { checkout: 'Checkout', worktree: 'Worktree', folder: 'Folder' },
  worktreesFrom: (branch: string) => `worktrees start from ${branch}`,
  folderMoved: 'moved',
  folderGone: 'not there',
  working: 'Working now',
  openFolder: 'Open its folder',
  noSession: 'No session in the last day',
  sessionStates: { busy: 'Working', idle: 'Idle', watched: 'Watched' },
  openSession: (name: string) => `Open ${name} in Activity`,
  // The problem shown first, with its fix (board: Moved, Not allowed).
  problem: {
    moved: 'Its folder moved',
    movedLine: (folder: string, leadsTo: string) => `${folder} now leads to ${leadsTo}.`,
    use: (folder: string) => `Use ${folder}`,
    gone: 'Its folder isn’t there',
    goneLine: (folder: string) => `${folder} isn’t on this Mac.`,
    two: 'Its folder is in two workspaces',
    twoLine: (folder: string) => `${folder} meets a project in another workspace.`,
    notPlaced: 'Not in a workspace yet',
    outside: 'Sessions can’t work in its folder',
    outsideLine: (folder: string) => `${folder} isn’t among the folders sessions may work in.`,
    outsideStream: (folder: string) => `${folder} isn’t among the folders Claude Stream allows.`,
  },
  removeFolder: 'Remove this folder',
  chooseAnother: 'Choose another folder…',
  allow: 'Allow this folder',
  // What a fix came to, in one quiet line.
  usesFolder: (name: string, folder: string) => `${name} now uses ${folder}.`,
  folderAdded: (folder: string) => `Added ${folder}.`,
  folderRemoved: (folder: string) => `${folder} is no longer one of its folders.`,
  allowed: 'Sessions may work in its folder now.',
  added: (name: string) => `Added ${name}.`,
  alreadyFolder: 'That folder is already one of its own.',
  folderUnreadable: 'What this folder is couldn’t be read.',
  notCheckoutOf: (repo: string) => `That folder isn’t a checkout of ${repo}.`,
  // Routing: what it is, and what goes straight here (W1: names, never ids).
  whatItIs: 'What it is',
  writtenBy: (day: string) => `Written by you, ${day}`,
  nothingYet: 'Nothing yet',
  edit: 'Edit',
  save: 'Save',
  cancel: 'Cancel',
  profileTooLong: 'At most 2,000 characters.',
  goesStraight: 'Goes straight here',
  hintWords: {
    senderDomains: 'Senders',
    slackConversations: 'Slack',
    people: 'People',
  } satisfies Record<keyof ProjectHintsV1, string>,
  none: 'None',
  addHint: (what: string) => `Add to ${what}`,
  removeHint: (what: string) => `Remove ${what}`,
  addWord: 'Add',
  domain: 'Sender domain',
  domainWrong: 'A domain, such as acme.example',
  searchConversations: 'Search conversations',
  searchPeople: 'Search people',
  noneFound: 'None found',
  addAddress: (address: string) => `Add ${address}`,
  conversations: 'Slack conversations',
  people: 'People',
  directMessage: 'Direct message',
  aConversation: 'A conversation',
  reading: 'Reading…',
  members: (count: number) => (count === 1 ? '1 person' : `${count} people`),
  // A project's help sheet (I1: the explanations live there, never on the page).
  helpTitle: 'A project',
  helpWhat:
    'One project: where it is on this Mac, the sessions working in it, what a judge reads to choose it, and what goes straight to it without one.',
  helpParts: {
    overview:
      'Overview: what needs you first, with its fix; its folders on this Mac; and the sessions working in it now, each opening in Activity.',
    routing:
      'Routing: what it is, in your words, which a judge reads to choose a project; and the senders, Slack conversations and people whose messages go straight here, without asking a judge.',
  },
} as const;

/** A profile is at most 2,000 characters (spec §8.2). */
export const PROFILE_MAX = 2_000;
/** The three hint lists, in the order a card shows them. */
export const HINT_KEYS = ['senderDomains', 'slackConversations', 'people'] as const;

/** An id from a name: lowercase, every run of other characters one `-`, at most 64. */
export function projectIdOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 64)
    .replace(/-+$/u, '');
}

/** What `project add -` and `project update -` take: the project without the fields the event service sets. */
export function projectDocument(
  project: Omit<
    ProjectV1,
    'profileBy' | 'profileAt' | 'createdAt' | 'updatedAt' | 'tenant' | 'unplaced' | 'folderProblems' | 'sessions'
  >,
) {
  return {
    projectId: project.projectId,
    name: project.name,
    repo: project.repo,
    profile: project.profile,
    hints: project.hints,
    folders: project.folders,
  } satisfies JsonDocument;
}
