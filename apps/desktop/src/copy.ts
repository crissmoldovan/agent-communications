/**
 * The words the app shows: its sections, and the lines and buttons more than one screen uses (plan, Global
 * Constraints). A screen's own sentences live with the screen.
 */

/**
 * The app's screens: the sections, Settings among them. Search (0.35.0) is Messages' second part, with no row of its
 * own. Workflows, Judges and Deliveries (0.37 test round 3, spec §5.2) were tabs of an Events screen, which is gone:
 * each is a screen of its own, and the event service's controls are in Settings.
 */
export type Screen =
  | 'workspace'
  | 'overview'
  | 'active-work'
  | 'queue'
  | 'messages'
  | 'people'
  | 'projects'
  | 'search'
  | 'accounts'
  | 'connections'
  | 'approvals'
  | 'activity'
  | 'agent'
  | 'updates'
  | 'ai-accounts'
  | 'workflows'
  | 'judges'
  | 'deliveries'
  | 'doctor'
  | 'settings';

/**
 * The screens with no row of their own (screens rework design 2026-11-16, §4): Search is Messages' second part; the
 * workspace's settings open from the cog beside the switcher, Accounts among them; Your agents, Updates and Doctor are
 * Settings' parts; the Queue is Active work's Waiting for you; Judges is the workspace's AI part, where judging is set up.
 * Each keeps its name, so a link that names it still opens it where it went.
 */
export type Unlisted = 'search' | 'accounts' | 'workspace' | 'agent' | 'updates' | 'doctor' | 'queue' | 'judges';

/** One row of the sidebar: the screen it opens, its name, and `isNew` to mark it "New" in this release. */
export interface Section {
  readonly screen: Exclude<Screen, Unlisted>;
  readonly label: string;
  readonly isNew?: true;
}

/**
 * The sidebar's groups, in order, each drawn as a `Sidebar.Section` under its caption (screens rework design §4): what
 * needs the person today; their conversations; what runs on its own; their agents; and this Mac, with Settings last.
 * The workspace shown is the switcher above them, with its settings behind the cog beside it. The Queue is Active work's
 * Waiting for you (phase 4); Judges is the workspace's AI part (phase 5).
 */
export const SECTION_GROUPS: readonly { readonly label: string; readonly sections: readonly Section[] }[] = [
  {
    label: 'Today',
    sections: [
      { screen: 'overview', label: 'Overview' },
      { screen: 'active-work', label: 'Active work' },
      { screen: 'approvals', label: 'Approvals' },
    ],
  },
  {
    label: 'Conversations',
    sections: [
      { screen: 'messages', label: 'Messages', isNew: true },
      { screen: 'people', label: 'People', isNew: true },
    ],
  },
  {
    label: 'Automations',
    sections: [
      { screen: 'workflows', label: 'Workflows', isNew: true },
      { screen: 'deliveries', label: 'Deliveries' },
    ],
  },
  {
    label: 'Agents',
    sections: [
      { screen: 'projects', label: 'Projects', isNew: true },
      { screen: 'connections', label: 'Tools for agents', isNew: true },
      { screen: 'activity', label: 'Activity' },
    ],
  },
  {
    label: 'This Mac',
    sections: [
      { screen: 'ai-accounts', label: 'AI accounts', isNew: true },
      { screen: 'settings', label: 'Settings' },
    ],
  },
];

/** Every section, the groups flattened in the sidebar's order. */
export const SECTIONS: readonly Section[] = SECTION_GROUPS.flatMap((group) => group.sections);

/** Every screen's label. */
export const SCREEN_LABELS: Readonly<Record<Screen, string>> = {
  ...(Object.fromEntries(SECTIONS.map(({ screen, label }) => [screen, label])) as Record<
    Exclude<Screen, Unlisted>,
    string
  >),
  search: 'Ask about past messages',
  accounts: 'Accounts',
  workspace: 'Workspace settings',
  agent: 'Your agents',
  updates: 'Updates',
  doctor: 'Health',
  queue: 'Active work',
  judges: 'Workspace settings',
};

/**
 * The section a screen with no row of its own lights in the sidebar: Search is Messages' (0.35.0); Your agents, Updates
 * and Doctor are Settings' parts; the Queue is Active work's. The workspace's settings, Accounts among them, light the
 * cog instead of a row.
 */
export const SECTION_OF: Readonly<Partial<Record<Screen, Screen>>> = {
  search: 'messages',
  queue: 'active-work',
  agent: 'settings',
  updates: 'settings',
  doctor: 'settings',
};

export const COPY = {
  appName: 'Agent Comms',
  approveThisInTerminal: 'Approve this in Terminal',
  approveInTerminal: 'Approve in Terminal',
  runInTerminal: 'Run in Terminal',
  revoke: 'Revoke',
  copy: 'Copy',
  copied: 'Copied',
  cancel: 'Cancel',
  updateToUse: 'Update agent-communications to use this',
  endEveryStanding: 'End every standing approval',
  appearance: 'Appearance',
  loading: 'Loading…',
  eventsNotInstalled: "The events service isn't installed.",
  openSettings: 'Open Settings',
  back: 'Back',
  noTerminal: 'No terminal app was found. The command is copied: paste it into a terminal.',
  noSafeLine: 'This command cannot be written as one safe line. Its words are copied as JSON.',
  unreadableVersion: 'a version the app could not read',
  versionUnread: 'The installed version could not be read.',
  tryAgain: 'Try again',
  fromOutside: 'From outside',
} as const;

/** `Needs <version> or later; this machine has <installed>.` */
export function needsLine(version: string, installed: string | null): string {
  return `Needs ${version} or later; this machine has ${installed ?? COPY.unreadableVersion}.`;
}

/** `Opened in <via>.` */
export function openedLine(via: string): string {
  return `Opened in ${via}.`;
}
