/*
 * Discover projects (design 2026-11-18-discover-projects; board `projects-discover.html`): the folders agent sessions
 * worked in that are no project yet, read from core's `activity folders` a few days a call, joined with projects through
 * Add a project's own `project folder` and `project scan`, and the ticked ones added with `project add`. Every answer is
 * made up here; nothing reads a disk or a real record.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { COPY } from '../copy.ts';
import { isProjectId } from '../grammar.ts';
import { readAgentSessions, readFoldersTicket, rootsKey } from '../integrations.ts';
import type { ActivityFolderV1, Call, CliResult, Installation } from '../ipc.ts';
import { ADD_PROJECT_COPY } from '../screens/projects/AddProject.tsx';
import { DISCOVER_COPY, STREAM_READ_EVERY_MS, STREAM_WAIT_MOST_MS } from '../screens/projects/Discover.tsx';
import {
  buildSuggestions,
  cleanTitle,
  DAY_MS,
  daysCovered,
  type FolderReads,
  HOME_NAME,
  idProblems,
  inLinks,
  mergeFolder,
  mergeWindow,
  nowSuggested,
  proposedName,
  proposedWorkspace,
  type Resolution,
  readActivityFolders,
  resolveFolder,
  WINDOW_DAYS,
  windowAt,
  workspaceHere,
} from '../screens/projects/discover-model.ts';
import type { TenantViewV1 } from '../tenants.ts';
import type { ProjectFolderStateV1, ProjectScanResultV1, ProjectV1 } from '../workflows/types.ts';
import { cliKinds, createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const HOME = '/example/home';
const AT_037: Installation = { ...EXAMPLE_INSTALLATION, version: '0.37.0', home: HOME };

const TENANTS: TenantViewV1[] = [
  {
    word: 'acme',
    label: 'Acme',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' },
      { name: 'acme/slack', id: 'slk_ACME', platform: 'slack' },
    ],
    jobs: {},
  },
  {
    word: 'northwind',
    label: 'Northwind',
    implied: false,
    hasProfile: false,
    accounts: [{ name: 'northwind/gmail', id: 'ibx_NORTHWIND', platform: 'gmail' }],
    jobs: {},
  },
  { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
];

const HINTS = { senderDomains: [], slackConversations: [], people: [] };

const SITE: ProjectV1 = {
  projectId: 'site',
  tenant: 'acme',
  name: 'site',
  repo: 'github.com/example/site',
  profile: '',
  profileBy: null,
  profileAt: null,
  hints: HINTS,
  folders: [{ folder: `${HOME}/work/site`, kind: 'checkout', defaultBranch: 'main', worktreeRoot: null }],
  createdAt: 1793000000000,
  updatedAt: 1793000000000,
};

/** A conversation's name as core envelopes it: each answer with its own boundary. */
const enveloped = (name: string, boundary: string) =>
  `<untrusted-content boundary="${boundary}" field="conversation">\n${name}\n</untrusted-content boundary="${boundary}">`;

function folder(path: string, more: Partial<ActivityFolderV1> = {}): ActivityFolderV1 {
  return {
    folder: path,
    folderShown: path.replace(HOME, '~'),
    sessions: 1,
    firstSeen: '2026-11-10T09:00:00.000Z',
    lastSeen: '2026-11-10T10:00:00.000Z',
    clients: ['claude-code'],
    accounts: [],
    conversations: [],
    directMessages: 0,
    title: null,
    ...more,
  };
}

const INVENTORY = `${HOME}/work/inventory`;
const FIX_SYNC = `${HOME}/work/inventory-wt/fix-sync`;
const NOTES = `${HOME}/work/notes`;
const LAUNCH = `${HOME}/Desktop/launch`;
/** The folder that holds the home folder. */
const ABOVE_HOME = '/example';
const DRAFT = `${HOME}/Desktop/draft`;
const TIED = `${HOME}/work/tied`;
const PILOT_LINK = 'claude-stream-pilot://working-folders/add';

/** One window's answer. */
function windowOf(folders: ActivityFolderV1[], more: Record<string, unknown> = {}) {
  return {
    since: '2026-11-14T00:00:00.000Z',
    until: '2026-11-19T00:00:00.000Z',
    recording: true,
    keptDays: 30,
    folders,
    leftOut: { noFolder: 0, shared: 1, temporary: 2, agentComms: 0, noClient: 1 },
    ...more,
  };
}

/** The record, newest first: six windows of five days. */
const WINDOWS = [
  windowOf([
    folder(INVENTORY, {
      sessions: 3,
      lastSeen: '2026-11-18T10:00:00.000Z',
      accounts: [{ id: 'ibx_ACME', alias: 'acme/gmail', channel: 'gmail', tenant: 'acme', messagesRead: 10, wrote: 1 }],
      conversations: [enveloped('#acme-inventory', 'Bx000001')],
      directMessages: 1,
    }),
    folder(FIX_SYNC, {
      sessions: 2,
      lastSeen: '2026-11-17T10:00:00.000Z',
      clients: ['codex'],
      accounts: [{ id: 'slk_ACME', alias: 'acme/slack', channel: 'slack', tenant: 'acme', messagesRead: 4, wrote: 0 }],
    }),
    // Inside a project already: it drops.
    folder(`${HOME}/work/site/docs`, { sessions: 5 }),
  ]),
  windowOf([
    folder(INVENTORY, {
      sessions: 2,
      firstSeen: '2026-11-09T09:00:00.000Z',
      lastSeen: '2026-11-12T10:00:00.000Z',
      clients: ['codex'],
      accounts: [{ id: 'ibx_ACME', alias: 'acme/gmail', channel: 'gmail', tenant: 'acme', messagesRead: 5, wrote: 0 }],
      conversations: [enveloped('#acme-inventory', 'Bx000002'), enveloped('#acme-ops', 'Bx000002')],
      directMessages: 2,
    }),
    folder(NOTES, {
      sessions: 4,
      lastSeen: '2026-11-13T10:00:00.000Z',
      accounts: [
        {
          id: 'ibx_NORTHWIND',
          alias: 'northwind/gmail',
          channel: 'gmail',
          tenant: 'northwind',
          messagesRead: 3,
          wrote: 2,
        },
      ],
    }),
  ]),
  windowOf([
    folder(LAUNCH, { sessions: 2, lastSeen: '2026-11-08T10:00:00.000Z' }),
    folder(`${HOME}/work/gone`, { sessions: 1 }),
    folder(`${HOME}/work/moved-one`, { sessions: 1 }),
  ]),
  windowOf([
    folder(TIED, {
      sessions: 2,
      lastSeen: '2026-11-03T10:00:00.000Z',
      accounts: [
        { id: 'ibx_ACME', alias: 'acme/gmail', channel: 'gmail', tenant: 'acme', messagesRead: 2, wrote: 0 },
        {
          id: 'ibx_NORTHWIND',
          alias: 'northwind/gmail',
          channel: 'gmail',
          tenant: 'northwind',
          messagesRead: 2,
          wrote: 0,
        },
      ],
    }),
  ]),
  windowOf([]),
  windowOf([]),
];

const INVENTORY_SCAN: ProjectScanResultV1 = {
  roots: [INVENTORY],
  repos: [
    {
      repo: 'github.com/example/inventory',
      known: null,
      folders: [
        { folder: INVENTORY, kind: 'checkout', defaultBranch: 'main' },
        { folder: FIX_SYNC, kind: 'worktree', defaultBranch: null },
      ],
    },
  ],
  skipped: [],
};

/**
 * What `project folder` says of each folder: `launch` and `draft`, and any of `outside`, are outside the allowed folders
 * until allowed.
 */
function stateOf(
  path: string,
  allowed: ReadonlySet<string>,
  relayRoots: boolean,
  outside: readonly string[] = [],
): ProjectFolderStateV1 {
  if (outside.includes(path)) return allowed.has(path) ? { state: 'plain' } : { state: 'outside-roots', relayRoots };
  switch (path) {
    case INVENTORY:
    case FIX_SYNC:
      return { state: 'checkout', repo: 'github.com/example/inventory' };
    case `${HOME}/work/site/docs`:
      return { state: 'in-project', projectId: 'site' };
    case `${HOME}/work/gone`:
      return { state: 'not-allowed', why: 'not-whole' };
    case `${HOME}/work/moved-one`:
      return { state: 'moved', projectId: 'site', folder: `${HOME}/work/site-old` };
    case LAUNCH:
    case DRAFT:
    case HOME:
    case ABOVE_HOME:
      return allowed.has(path) ? { state: 'plain' } : { state: 'outside-roots', relayRoots };
    default:
      return { state: 'plain' };
  }
}

/** A promise the test settles: a window held while the test looks, or presses Stop. */
function held() {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function discoverBridge({
  windows = WINDOWS,
  hold,
  refuse = {},
  relayRoots = false,
  link = null,
  streamAddsAfter = null,
  allowedAtFirst = [],
  afterAllow,
  streamOff = false,
  outside = [],
  allowHeld,
}: {
  windows?: unknown[];
  hold?: { at: number; promise: Promise<void> };
  refuse?: Record<string, string>;
  /** Claude Stream says the allowed folders: then Agent Comms can't widen them. */
  relayRoots?: boolean;
  /** Claude Stream's own link to add folders, as its relay says it (§7.3); null for a Claude Stream from before it. */
  link?: string | null;
  /** Claude Stream adds the folders its link named once its roots have been read this many times after it opened. */
  streamAddsAfter?: number | null;
  /** Folders allowed before Discover opens. */
  allowedAtFirst?: string[];
  /** What `project folder` says of a folder once it is allowed, where not a plain folder. */
  afterAllow?: ProjectFolderStateV1;
  /** Claude Stream is off (design 2026-11-19-no-claude-stream-for-now): the relay is not read, and says so. */
  streamOff?: boolean;
  /** More folders outside the allowed ones until allowed. */
  outside?: readonly string[];
  /** Holds each allow after the first until it settles: the confirm is seen while it works. */
  allowHeld?: Promise<void>;
} = {}): FakeBridge {
  const allowed = new Set<string>(allowedAtFirst);
  const asked: string[] = [];
  let showsSinceLink: number | null = null;
  let read = 0;
  const fixtures = {
    version: '0.37.0',
    tenantsList: TENANTS,
    eventsProjectsList: { projects: [SITE] },
    activitySessions: { sessions: [] },
    // As the window sees it: Rust keeps the ticket, and gives the answer without it.
    integrationFoldersTicket: { link: link ?? PILOT_LINK, expiresAt: '2026-11-19T12:05:00.000Z' },
  };
  const show = () => {
    if (showsSinceLink !== null) {
      showsSinceLink += 1;
      if (streamAddsAfter !== null && showsSinceLink >= streamAddsAfter) for (const each of asked) allowed.add(each);
    }
    const own = [`${HOME}/work`, ...[...allowed].filter((each) => !relayRoots && each !== `${HOME}/work`)];
    return {
      integration: 'agent-sessions',
      settings: { relayHome: null, relayPort: null, allowedFolders: relayRoots ? [] : own },
      relay: streamOff
        ? {
            found: false,
            home: null,
            source: null,
            url: null,
            ready: false,
            version: null,
            allowedRoots: null,
            problem: 'CLAUDE_STREAM_OFF',
            addFoldersLink: null,
          }
        : relayRoots
          ? {
              found: true,
              ready: true,
              source: 'pilot',
              allowedRoots: [`${HOME}/work`, ...[...allowed].sort()],
              addFoldersLink: link,
            }
          : { found: false },
      waiting: 0,
    };
  };
  const own = async (call: Call): Promise<CliResult | null> => {
    switch (call.kind) {
      case 'activityFolders': {
        const at = read;
        read += 1;
        if (hold?.at === at) await hold.promise;
        return ok(windows[at] ?? windowOf([]));
      }
      case 'eventsProjectFolder':
        return ok(
          afterAllow !== undefined && allowed.has(call.path)
            ? afterAllow
            : stateOf(call.path, allowed, relayRoots, outside),
        );
      case 'integrationShow':
        return ok(show());
      case 'eventsProjectScan': {
        const root = call.roots[0] ?? '';
        return ok(
          root === INVENTORY || root === FIX_SYNC
            ? { ...INVENTORY_SCAN, roots: [root] }
            : { roots: [root], repos: [], skipped: [] },
        );
      }
      case 'eventsProjectAdd': {
        const id = String((call.document as { projectId: string }).projectId);
        const why = refuse[id];
        return why === undefined ? ok({ ...call.document, tenant: call.tenant }) : failed('PROJECT_NAME_IN_USE', why);
      }
      case 'integrationAllowFolder':
        if (allowHeld !== undefined && allowed.size > allowedAtFirst.length) await allowHeld;
        allowed.add(call.folder);
        return ok({ integration: 'agent-sessions', allowedFolders: [`${HOME}/work`, call.folder] });
      default:
        return null;
    }
  };
  const base = createFakeBridge({ installation: async () => AT_037 }, fixtures);
  return createFakeBridge(
    {
      installation: async () => AT_037,
      cli: async (call: Call) => (await own(call)) ?? base.cli(call),
      // Claude Stream's link: nothing opens; it adds the folders once its roots have been read `streamAddsAfter` times.
      openWorkingFoldersLink: async (folders: readonly string[]) => {
        asked.push(...folders);
        showsSinceLink = 0;
      },
    },
    fixtures,
  );
}

const callsOf = <K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] =>
  bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);

/** Projects, with Discover projects… pressed. */
async function openDiscover(bridge: FakeBridge): Promise<HTMLElement> {
  renderApp(bridge, { screen: 'projects' });
  const button = await screen.findByRole('button', { name: DISCOVER_COPY.open });
  // Nothing reads the record until the person presses it.
  expect(cliKinds(bridge)).not.toContain('activityFolders');
  fireEvent.click(button);
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="discover"]');
    if (found === null) throw new Error('Discover is not open');
    return found;
  });
}

/** Discover once it has read every window. */
async function discovered(bridge: FakeBridge): Promise<HTMLElement> {
  const pane = await openDiscover(bridge);
  await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('complete'));
  return pane;
}

const rowOf = (pane: HTMLElement, key: string): HTMLElement => {
  const found = pane.querySelector<HTMLElement>(`[data-slot="discover-row"][data-row="${key}"]`);
  if (found === null) throw new Error(`no row ${key}`);
  return found;
};

const rowKeys = (pane: HTMLElement) =>
  [...pane.querySelectorAll<HTMLElement>('[data-slot="discover-row"]')].map((row) => row.dataset.row);

// ── Without React ────────────────────────────────────────────────────────────────────────────────────────────

describe('Discover projects: the reading, without the screen', () => {
  it('reads the answer field by field: a folder that is no whole path is left out; another shape is no answer', () => {
    const read = readActivityFolders(
      windowOf([folder(INVENTORY), { ...folder('relative/path') }, { folder: '/x' }] as unknown as ActivityFolderV1[]),
    );
    expect(read?.folders.map((each) => each.folder)).toEqual([INVENTORY]);
    expect(read?.keptDays).toBe(30);
    expect(readActivityFolders({ folders: [] })).toBeNull();
    expect(readActivityFolders('nope')).toBeNull();
  });

  it('windows of five days, newest first, each ending where the one before began, never past the days kept', () => {
    const now = Date.parse('2026-11-19T12:00:00.000Z');
    expect(windowAt(now, 0, null)).toEqual({
      since: new Date(now - WINDOW_DAYS * DAY_MS).toISOString(),
      until: new Date(now).toISOString(),
    });
    expect(windowAt(now, 1, 30).until).toBe(windowAt(now, 0, 30).since);
    // 28 days kept: the sixth window stops at the 28th day.
    expect(windowAt(now, 5, 28)).toEqual({
      since: new Date(now - 28 * DAY_MS).toISOString(),
      until: new Date(now - 25 * DAY_MS).toISOString(),
    });
    expect([1, 2, 6, 7].map((reads) => daysCovered(reads, 30))).toEqual([5, 10, 30, 30]);
  });

  it('merges windows by folder: counts added, times widened, clients, accounts and conversations put together', () => {
    const [first, second] = [WINDOWS[0]?.folders[0], WINDOWS[1]?.folders[0]] as ActivityFolderV1[];
    const merged = mergeFolder(first as ActivityFolderV1, second as ActivityFolderV1);
    expect(merged.sessions).toBe(5);
    expect(merged.firstSeen).toBe('2026-11-09T09:00:00.000Z');
    expect(merged.lastSeen).toBe('2026-11-18T10:00:00.000Z');
    expect(merged.clients).toEqual(['claude-code', 'codex']);
    expect(merged.accounts).toEqual([
      { id: 'ibx_ACME', alias: 'acme/gmail', channel: 'gmail', tenant: 'acme', messagesRead: 15, wrote: 1 },
    ]);
    // The same conversation under two answers' boundaries is one.
    expect(merged.conversations).toHaveLength(2);
    expect(merged.directMessages).toBe(3);
    const all = WINDOWS.reduce(
      (into, window) => mergeWindow(into, window.folders),
      new Map<string, ActivityFolderV1>(),
    );
    expect(all.get(INVENTORY)?.sessions).toBe(5);
    expect(all.size).toBe(8);
  });

  it('joins a folder with projects: the drops, Not allowed, a suggestion, and worktrees and subfolders folded in', async () => {
    const states: Record<string, ProjectFolderStateV1> = {
      '/w/in': { state: 'in-project', projectId: 'p' },
      '/w/unplaced': { state: 'not-placed', projectId: 'p' },
      '/w/moved': { state: 'moved', projectId: 'p', folder: '/w/old' },
      '/w/other': { state: 'other-workspace', project: 'p', tenant: 'northwind' },
      '/w/home': { state: 'not-allowed', why: 'home' },
      '/w/plain': { state: 'plain' },
      '/w/norepo': { state: 'checkout', repo: null },
      '/w/repo': { state: 'checkout', repo: 'github.com/example/repo' },
      '/w/repo-wt/a': { state: 'checkout', repo: 'github.com/example/repo' },
      '/w/repo/src': { state: 'inside-checkout', checkout: '/w/repo', repo: 'github.com/example/repo' },
      '/out/thing': { state: 'outside-roots', relayRoots: false },
      '/out/stream': { state: 'outside-roots', relayRoots: true },
    };
    const scan: ProjectScanResultV1 = {
      roots: [],
      repos: [
        {
          repo: 'github.com/example/repo',
          known: null,
          folders: [
            { folder: '/w/repo', kind: 'checkout', defaultBranch: 'trunk' },
            { folder: '/w/repo-wt/a', kind: 'worktree', defaultBranch: null },
          ],
        },
      ],
      skipped: [],
    };
    const reads: FolderReads = {
      folderState: async (path) => states[path] ?? null,
      scan: async (path) => (path.startsWith('/w/repo') ? scan : { roots: [path], repos: [], skipped: [] }),
    };
    const at = (path: string) => resolveFolder(path, 'acme', reads);
    for (const path of ['/w/in', '/w/unplaced', '/w/moved', '/w/other', '/w/home', '/w/gone-from-disk'])
      expect(await at(path), path).toEqual({ kind: 'drop' });
    expect(await at('/w/plain')).toMatchObject({ folder: '/w/plain', repo: null, folderKind: 'folder', outside: null });
    expect(await at('/w/norepo')).toMatchObject({ folderKind: 'folder', repo: null });
    expect(await at('/w/repo')).toMatchObject({
      folder: '/w/repo',
      repo: 'github.com/example/repo',
      folderKind: 'checkout',
      branch: 'trunk',
      as: 'checkout',
    });
    expect(await at('/w/repo-wt/a')).toMatchObject({ folder: '/w/repo', folderKind: 'checkout', as: 'worktree' });
    expect(await at('/w/repo/src')).toMatchObject({ folder: '/w/repo', branch: 'trunk', as: 'inside' });
    expect(await at('/out/thing')).toMatchObject({ folder: '/out/thing', outside: { relayRoots: false } });
    expect(await at('/out/stream')).toMatchObject({ outside: { relayRoots: true } });
    // A worktree whose checkout is a project already drops with it.
    states['/w/repo'] = { state: 'in-project', projectId: 'repo' };
    expect(await resolveFolder('/w/repo-wt/a', 'northwind', reads)).toEqual({ kind: 'drop' });
  });

  it('proposes the workspace with most of the lines, else the one the person is in; the repository’s name, else the folder’s', () => {
    const account = (id: string, tenant: string | null, messagesRead: number, wrote = 0) => ({
      id,
      alias: null,
      channel: 'gmail',
      tenant,
      messagesRead,
      wrote,
    });
    expect(proposedWorkspace([account('a', 'acme', 3), account('b', 'northwind', 1, 1)], TENANTS, 'personal')).toBe(
      'acme',
    );
    expect(proposedWorkspace([account('a', 'acme', 2), account('b', 'northwind', 2)], TENANTS, 'personal')).toBe(
      'personal',
    );
    expect(proposedWorkspace([], TENANTS, 'acme')).toBe('acme');
    // No workspace in the record: the list's, by the account's id.
    expect(proposedWorkspace([account('ibx_NORTHWIND', null, 1)], TENANTS, 'acme')).toBe('northwind');
    // Nothing read or written: counted by accounts.
    expect(
      proposedWorkspace(
        [account('a', 'acme', 0), account('c', 'acme', 0), account('b', 'northwind', 0)],
        TENANTS,
        null,
      ),
    ).toBe('acme');
    expect(workspaceHere({ kind: 'one', word: 'northwind' }, TENANTS)).toBe('northwind');
    expect(workspaceHere({ kind: 'all' }, TENANTS)).toBe('personal');
    expect(proposedName('github.com/example/inventory', '/w/whatever')).toBe('inventory');
    expect(proposedName(null, '/w/notes')).toBe('notes');
  });

  it('a row’s id is said wrong or taken: by a project, or by a row ticked before it', () => {
    const problems = idProblems(
      [
        { key: 'a', name: 'site', ticked: false },
        { key: 'b', name: 'notes', ticked: true },
        { key: 'c', name: 'Notes', ticked: true },
        { key: 'd', name: '   ', ticked: true },
        { key: 'e', name: 'fine', ticked: true },
      ],
      [SITE],
      isProjectId,
    );
    expect(Object.fromEntries(problems)).toEqual({ a: 'taken', c: 'taken', d: 'wrong' });
  });

  it('folds by repository, drops a repository a project has, and leaves out the rows already added', () => {
    const target = (path: string, as: 'checkout' | 'worktree', repo: string | null): Resolution => ({
      kind: 'target',
      folder: path,
      repo,
      folderKind: repo === null ? 'folder' : 'checkout',
      branch: null,
      outside: null,
      as,
    });
    const evidence = new Map([
      ['/w/a', folder('/w/a', { lastSeen: '2026-11-10T00:00:00.000Z' })],
      ['/w/a-wt/x', folder('/w/a-wt/x', { lastSeen: '2026-11-12T00:00:00.000Z', sessions: 2 })],
      ['/w/site-wt/y', folder('/w/site-wt/y')],
      ['/w/b', folder('/w/b', { lastSeen: '2026-11-11T00:00:00.000Z' })],
    ]);
    const resolved = new Map<string, Resolution>([
      ['/w/a', target('/w/a', 'checkout', 'github.com/example/a')],
      ['/w/a-wt/x', { ...target('/w/a', 'worktree', 'github.com/example/a') }],
      ['/w/site-wt/y', target('/w/site', 'worktree', 'github.com/example/site')],
      ['/w/b', target('/w/b', 'checkout', null)],
    ]);
    const rows = buildSuggestions({ evidence, resolved, known: [SITE], tenants: TENANTS, here: 'personal' });
    expect(rows.map((row) => row.key)).toEqual(['repo:github.com/example/a', 'folder:/w/b']);
    expect(rows[0]?.evidence.sessions).toBe(3);
    expect(rows[0]?.folded.map((each) => each.as)).toEqual(['checkout', 'worktree']);
    expect(
      buildSuggestions({
        evidence,
        resolved,
        known: [SITE],
        tenants: TENANTS,
        here: 'personal',
        leaveOut: new Set(['folder:/w/b']),
      }).map((row) => row.key),
    ).toEqual(['repo:github.com/example/a']);
  });

  it('names (§7.6): the repository’s, else the folder’s, the home folder Home; a title only offered, cleaned', () => {
    expect(proposedName(null, HOME, true)).toBe(HOME_NAME);
    expect(proposedName('github.com/example/home-repo', HOME, true)).toBe('home-repo');
    expect(cleanTitle(null)).toBeNull();
    expect(cleanTitle(enveloped('   ', 'Bx00000a'))).toBeNull();
    expect(cleanTitle(enveloped('!!!​ㅤ', 'Bx00000b'))).toBeNull();
    // Letters of any script, digits, spaces and -_. only; other spaces a space; at most 40 characters.
    expect(cleanTitle(enveloped('Café menu_v2.1 — (draft)\tnotes', 'Bx00000c'))).toBe('Café menu_v2.1 draft notes');
    expect(cleanTitle('a'.repeat(60))).toBe('a'.repeat(40));
    // The newer window's title wins; a row with a repository offers none; the home folder is marked.
    const [first] = WINDOWS[0]?.folders ?? [];
    const merged = mergeFolder(
      { ...(first as ActivityFolderV1), title: enveloped('Newer', 'Bx00000d') },
      { ...(first as ActivityFolderV1), title: enveloped('Older', 'Bx00000e') },
    );
    expect(cleanTitle(merged.title)).toBe('Newer');
    expect(mergeFolder({ ...(first as ActivityFolderV1), title: null }, merged).title).toBe(merged.title);
    const target = (path: string, repo: string | null): Resolution => ({
      kind: 'target',
      folder: path,
      repo,
      folderKind: repo === null ? 'folder' : 'checkout',
      branch: null,
      outside: null,
      as: repo === null ? 'folder' : 'checkout',
    });
    const titled = enveloped('Client requests', 'Bx00000f');
    const rows = buildSuggestions({
      evidence: new Map([
        [HOME, folder(HOME, { title: titled })],
        ['/w/repo', folder('/w/repo', { title: titled, lastSeen: '2026-11-09T00:00:00.000Z' })],
      ]),
      resolved: new Map([
        [HOME, target(HOME, null)],
        ['/w/repo', target('/w/repo', 'github.com/example/repo')],
      ]),
      known: [],
      tenants: TENANTS,
      here: 'personal',
      homeFolder: `${HOME}/`,
    });
    // A title is only offered, the home folder's too: a project's name reaches a judge's prompt as it is.
    expect(rows.map((row) => [row.name, row.home, row.suggested])).toEqual([
      [HOME_NAME, true, 'Client requests'],
      ['repo', false, null],
    ]);
    const untitled = buildSuggestions({
      evidence: new Map([
        [HOME, folder(HOME)],
        ['/w/notes', folder('/w/notes', { title: titled })],
        [`${HOME}/out`, folder(HOME)],
      ]),
      resolved: new Map<string, Resolution>([
        [HOME, target(HOME, null)],
        ['/w/notes', target('/w/notes', null)],
      ]),
      known: [],
      tenants: TENANTS,
      here: 'personal',
      homeFolder: HOME,
    });
    expect(untitled.map((row) => [row.name, row.suggested])).toEqual([
      [HOME_NAME, null],
      ['notes', 'Client requests'],
    ]);
    // Said outside, the home folder's row is left out: it is never offered for allowing.
    expect(
      buildSuggestions({
        evidence: new Map([[HOME, folder(HOME)]]),
        resolved: new Map<string, Resolution>([
          [HOME, { ...target(HOME, null), outside: { relayRoots: true } } as Resolution],
        ]),
        known: [],
        tenants: TENANTS,
        here: 'personal',
        homeFolder: HOME,
      }),
    ).toEqual([]);
  });

  it('read again once allowed, only a checkout, a folder inside one or a plain folder is ticked', () => {
    const states: [ProjectFolderStateV1, boolean][] = [
      [{ state: 'plain' }, true],
      [{ state: 'checkout', repo: 'github.com/example/x' }, true],
      [{ state: 'inside-checkout', checkout: '/w/x', repo: 'github.com/example/x' }, true],
      [{ state: 'outside-roots', relayRoots: true }, false],
      [{ state: 'in-project', projectId: 'p' }, false],
      [{ state: 'not-placed', projectId: 'p' }, false],
      [{ state: 'moved', projectId: 'p', folder: '/w/old' }, false],
      [{ state: 'other-workspace', project: 'p', tenant: 'northwind' }, false],
      [{ state: 'not-allowed', why: 'agent-comms' }, false],
    ];
    for (const [state, ticked] of states) expect(nowSuggested(state), state.state).toBe(ticked);
  });

  it('Claude Stream’s link: at most 20 folders a link; a ticket’s answer read without its ticket; its roots as one word', () => {
    const folders = Array.from({ length: 45 }, (_, at) => `/w/p${at}`);
    expect(inLinks(folders, 20).map((each) => each.length)).toEqual([20, 20, 5]);
    expect(inLinks([], 20)).toEqual([]);
    expect(readFoldersTicket({ link: PILOT_LINK, expiresAt: '2026-11-19T12:05:00.000Z' })).toEqual({
      link: PILOT_LINK,
      expiresAt: '2026-11-19T12:05:00.000Z',
    });
    for (const wrong of [
      { link: 'claude-stream-pilot://working-folders/add?x=1' },
      { link: 'https://example.com' },
      { expiresAt: '2026-11-19T12:05:00.000Z' },
      null,
    ])
      expect(readFoldersTicket(wrong)).toBeNull();
    const read = (allowedRoots: string[], addFoldersLink?: unknown) =>
      readAgentSessions({ settings: { allowedFolders: [] }, relay: { found: true, allowedRoots, addFoldersLink } });
    expect(read([], PILOT_LINK)?.addFoldersLink).toBe(PILOT_LINK);
    expect(read([], 'claude-stream-dev://working-folders/add')?.addFoldersLink).toBe(
      'claude-stream-dev://working-folders/add',
    );
    for (const other of [undefined, null, 'claude-stream-pilot://working-folders/remove', 'https://x.example'])
      expect(read([], other)?.addFoldersLink).toBeNull();
    const before = read(['/w/a', '/w/b']);
    const same = read(['/w/b', '/w/a']);
    const after = read(['/w/a', '/w/b', '/w/c']);
    if (before === null || same === null || after === null) throw new Error('unread');
    expect(rootsKey(before)).toBe(rootsKey(same));
    expect(rootsKey(before)).not.toBe(rootsKey(after));
  });
});

// ── On the screen ────────────────────────────────────────────────────────────────────────────────────────────

describe('Discover projects, on Projects', () => {
  it('reads only once pressed, five days a call, newest first, saying how many of the 30 days it has read', async () => {
    const second = held();
    const bridge = discoverBridge({ hold: { at: 1, promise: second.promise } });
    const pane = await openDiscover(bridge);
    // The first window is in; the second is out: the bar says 5 of 30 days, and the rows found so far show.
    await waitFor(() =>
      expect(pane.querySelector('[data-slot="discover-progress"]')?.textContent).toBe(DISCOVER_COPY.days(5, 30)),
    );
    expect(within(pane).getByRole('progressbar', { name: DISCOVER_COPY.discovering })).toBeTruthy();
    await waitFor(() => expect(rowKeys(pane)).toEqual(['repo:github.com/example/inventory']));
    expect(pane.querySelector('[data-slot="discover-skeleton"]')).not.toBeNull();
    second.release();
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('complete'));
    const windows = callsOf(bridge, 'activityFolders');
    expect(windows).toHaveLength(6);
    for (const [index, call] of windows.entries()) {
      expect(Date.parse(call.until) - Date.parse(call.since)).toBe(WINDOW_DAYS * DAY_MS);
      if (index > 0) expect(call.until).toBe(windows[index - 1]?.since);
    }
    expect(pane.querySelector('[data-slot="discover-banner"]')).toBeNull();
  });

  it('Stop takes effect between calls: what was found stays, with how far it read, and Go on carries on', async () => {
    const second = held();
    const bridge = discoverBridge({ hold: { at: 1, promise: second.promise } });
    const pane = await openDiscover(bridge);
    await waitFor(() => expect(callsOf(bridge, 'activityFolders')).toHaveLength(2));
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.stop }));
    second.release();
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('stopped'));
    // The call out when Stop was pressed was read; no other was made.
    expect(callsOf(bridge, 'activityFolders')).toHaveLength(2);
    expect(pane.querySelector('[data-slot="discover-progress"]')?.textContent).toBe(DISCOVER_COPY.days(10, 30));
    expect(rowKeys(pane)).toEqual(['repo:github.com/example/inventory', `folder:${NOTES}`]);
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.goOn }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('complete'));
    expect(callsOf(bridge, 'activityFolders')).toHaveLength(6);
  });

  it('one row a project to be: drops what is a project or can’t be one, folds a worktree into its checkout, proposes a workspace and a name, nothing ticked', async () => {
    const pane = await discovered(discoverBridge());
    // Newest first; the folder inside a project, the one gone from the disk and the one that moved drop.
    expect(rowKeys(pane)).toEqual([
      'repo:github.com/example/inventory',
      `folder:${NOTES}`,
      `folder:${LAUNCH}`,
      `folder:${TIED}`,
    ]);
    const inventory = rowOf(pane, 'repo:github.com/example/inventory');
    expect((within(inventory).getByRole('textbox') as HTMLInputElement).value).toBe('inventory');
    const where = inventory.querySelector('[data-slot="discover-folder"]')?.textContent ?? '';
    expect(where).toContain('~/work/inventory');
    expect(where).toContain('GitHub example/inventory');
    expect(where).toContain(DISCOVER_COPY.worktrees(1));
    // The worktree's and the checkout's sessions and reads, added up.
    expect(inventory.querySelector('[data-slot="discover-evidence"]')?.textContent).toContain(
      `${DISCOVER_COPY.sessions(7)} · ${DISCOVER_COPY.messagesRead(19)}`,
    );
    const workspace = (key: string) =>
      within(rowOf(pane, key)).getByRole('button', { name: /^Workspace for / }).textContent;
    expect(workspace('repo:github.com/example/inventory')).toContain('Acme');
    expect(workspace(`folder:${NOTES}`)).toContain('Northwind');
    // A tie: the workspace the person is in (All: Personal).
    expect(workspace(`folder:${TIED}`)).toContain('Personal');
    expect((within(rowOf(pane, `folder:${NOTES}`)).getByRole('textbox') as HTMLInputElement).value).toBe('notes');
    // Nothing ticked at first.
    for (const box of within(pane).getAllByRole('checkbox', { name: /^Add / }))
      expect(box.getAttribute('aria-checked')).toBe('false');
    expect(
      within(pane)
        .getByRole('button', { name: DISCOVER_COPY.add(0) })
        .hasAttribute('disabled'),
    ).toBe(true);
    // Every row counts, the one outside the allowed folders too (§7.1).
    expect(pane.querySelector('[data-slot="discover-count"]')?.textContent).toBe(DISCOVER_COPY.ticked(0, 4));
  });

  it('a row’s details: each account’s reads and writes, the Slack conversations as the sender’s words, where it ran, the folders folded', async () => {
    const pane = await discovered(discoverBridge());
    const inventory = rowOf(pane, 'repo:github.com/example/inventory');
    const evidence = inventory.querySelector('[data-slot="discover-evidence"]') as HTMLElement;
    expect(evidence.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(evidence);
    const details = inventory.querySelector('[data-slot="discover-details"]') as HTMLElement;
    expect(evidence.getAttribute('aria-expanded')).toBe('true');
    const line = (key: string) => details.querySelector(`[data-detail="${key}"]`)?.textContent ?? '';
    expect(line('ibx_ACME')).toContain('acme/gmail');
    expect(line('ibx_ACME')).toContain(`${DISCOVER_COPY.read(15)} · ${DISCOVER_COPY.wrote(1)}`);
    // One Slack account: the conversations and direct messages go on its line, each name marked From outside.
    const slack = details.querySelector('[data-detail="slk_ACME"]') as HTMLElement;
    expect(slack.textContent).toContain(DISCOVER_COPY.directMessages(3));
    const outside = [...slack.querySelectorAll('[data-slot="from-outside"]')].map((each) => each.textContent);
    expect(outside).toHaveLength(2);
    expect(outside.join(' ')).toContain('#acme-inventory');
    expect(outside.join(' ')).toContain('#acme-ops');
    expect(details.textContent).not.toContain('untrusted-content');
    expect(line('clients')).toContain('Claude Code');
    expect(line('clients')).toContain('Codex');
    const folded = [...details.querySelectorAll<HTMLElement>('[data-folded]')].map((each) => each.dataset.folded);
    expect(folded).toEqual(['checkout', 'worktree']);
  });

  it('Add N projects: once per ticked row, in order, in its workspace, Routing empty; a refused one says why on Done and the others are still added', async () => {
    const bridge = discoverBridge({ refuse: { notes: 'the project notes2 is already called notes' } });
    const pane = await discovered(bridge);
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.addRow('inventory') }));
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.addRow('notes') }));
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.addRow('tied') }));
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.add(3) }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('done'));
    const adds = callsOf(bridge, 'eventsProjectAdd');
    expect(adds.map((call) => [call.tenant, (call.document as { projectId: string }).projectId])).toEqual([
      ['acme', 'inventory'],
      ['northwind', 'notes'],
      ['personal', 'tied'],
    ]);
    expect(adds[0]?.document).toEqual({
      projectId: 'inventory',
      name: 'inventory',
      repo: 'github.com/example/inventory',
      profile: '',
      hints: { senderDomains: [], slackConversations: [], people: [] },
      folders: [{ folder: INVENTORY, kind: 'checkout', defaultBranch: 'main', worktreeRoot: null }],
    });
    expect(adds[1]?.document).toMatchObject({
      repo: null,
      folders: [{ folder: NOTES, kind: 'folder', defaultBranch: null, worktreeRoot: null }],
    });
    const done = pane.querySelector('[data-slot="discover-done"]') as HTMLElement;
    expect(within(done).getByRole('status').textContent).toBe(DISCOVER_COPY.addedN(2));
    const outcome = (key: string) =>
      done.querySelector<HTMLElement>(`[data-slot="discover-outcome"][data-row="${key}"]`);
    expect(outcome('repo:github.com/example/inventory')?.dataset.outcome).toBe('added');
    expect(outcome(`folder:${TIED}`)?.dataset.outcome).toBe('added');
    const refused = outcome(`folder:${NOTES}`) as HTMLElement;
    expect(refused.dataset.outcome).toBe('refused');
    expect(refused.querySelector('[data-slot="discover-refused"]')?.textContent).toBe(
      'the project notes2 is already called notes',
    );
    // Show the other 2: the refused row and the one not ticked, unticked.
    fireEvent.click(within(done).getByRole('button', { name: DISCOVER_COPY.showOthers(2) }));
    await waitFor(() => expect(rowKeys(pane)).toEqual([`folder:${NOTES}`, `folder:${LAUNCH}`]));
    expect(
      within(pane)
        .getByRole('checkbox', { name: DISCOVER_COPY.addRow('notes') })
        .getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('a name whose id a project has says so, and Add waits until it is changed', async () => {
    const pane = await discovered(discoverBridge());
    const notes = rowOf(pane, `folder:${NOTES}`);
    fireEvent.change(within(notes).getByRole('textbox'), { target: { value: 'Site' } });
    expect(notes.querySelector('[data-slot="discover-id"]')?.textContent).toBe(ADD_PROJECT_COPY.idTaken);
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.addRow('Site') }));
    expect(
      within(pane)
        .getByRole('button', { name: DISCOVER_COPY.add(1) })
        .hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.change(within(notes).getByRole('textbox'), { target: { value: 'Site notes' } });
    expect(notes.querySelector('[data-slot="discover-id"]')).toBeNull();
    expect(
      within(pane)
        .getByRole('button', { name: DISCOVER_COPY.add(1) })
        .hasAttribute('disabled'),
    ).toBe(false);
  });

  it('a folder outside the allowed ones shows a triangle in place of a mark, can be ticked, and its triangle allows it and ticks it', async () => {
    const bridge = discoverBridge();
    const pane = await discovered(bridge);
    const launch = rowOf(pane, `folder:${LAUNCH}`);
    expect(launch.dataset.outside).toBe('');
    expect(launch.textContent).not.toContain('Not allowed');
    const triangle = within(launch).getByRole('button', { name: DISCOVER_COPY.allowFolder('~/Desktop/launch') });
    expect(triangle.getAttribute('title')).toBe(DISCOVER_COPY.notAllowedTip);
    // It can be ticked, but Add counts only the ticked rows that are allowed.
    const box = within(launch).getByRole('checkbox', { name: DISCOVER_COPY.addRow('launch') });
    expect(box.hasAttribute('data-disabled')).toBe(false);
    fireEvent.click(box);
    expect(box.getAttribute('aria-checked')).toBe('true');
    expect(
      within(pane)
        .getByRole('button', { name: DISCOVER_COPY.add(0) })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(within(pane).getByRole('button', { name: DISCOVER_COPY.allowN(1) })).toBeTruthy();
    fireEvent.click(box);
    // The triangle: Agent Comms' own confirm, naming the folder, then the folder read again — enabled and ticked.
    fireEvent.click(triangle);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(DISCOVER_COPY.allowTitle('~/Desktop/launch'));
    expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: DISCOVER_COPY.allowAction }));
    await waitFor(() =>
      expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([{ kind: 'integrationAllowFolder', folder: LAUNCH }]),
    );
    await waitFor(() => expect(rowOf(pane, `folder:${LAUNCH}`).dataset.outside).toBeUndefined());
    expect(
      within(rowOf(pane, `folder:${LAUNCH}`))
        .getByRole('checkbox')
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(within(rowOf(pane, `folder:${LAUNCH}`)).queryByRole('button', { name: /^Allow / })).toBeNull();
    expect(pane.querySelector('[data-slot="discover-count"]')?.textContent).toBe(DISCOVER_COPY.ticked(1, 4));
    expect(
      within(pane)
        .getByRole('button', { name: DISCOVER_COPY.add(1) })
        .hasAttribute('disabled'),
    ).toBe(false);
    // Nothing went to Claude Stream: Agent Comms sets these folders.
    expect(bridge.calls.filter((call) => call.command === 'openWorkingFoldersLink')).toEqual([]);
  });

  it('allowed, a folder is ticked only where it is now a suggestion: one another workspace’s project or can’t be one is not', async () => {
    for (const afterAllow of [
      { state: 'other-workspace', project: 'site', tenant: 'northwind' },
      { state: 'not-allowed', why: 'agent-comms' },
      { state: 'in-project', projectId: 'site' },
    ] as ProjectFolderStateV1[]) {
      const bridge = discoverBridge({ afterAllow });
      const pane = await discovered(bridge);
      fireEvent.click(
        within(rowOf(pane, `folder:${LAUNCH}`)).getByRole('button', {
          name: DISCOVER_COPY.allowFolder('~/Desktop/launch'),
        }),
      );
      fireEvent.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: DISCOVER_COPY.allowAction }),
      );
      await waitFor(() => expect(rowKeys(pane)).not.toContain(`folder:${LAUNCH}`));
      expect(pane.querySelector('[data-slot="discover-count"]')?.textContent).toBe(DISCOVER_COPY.ticked(0, 3));
      cleanup();
    }
  });

  it('Select all ticks every row, outside ones too; Allow N folders asks once, naming every folder, then Add counts them', async () => {
    const windows = [...WINDOWS];
    windows[2] = windowOf([...(WINDOWS[2]?.folders ?? []), folder(DRAFT, { lastSeen: '2026-11-07T10:00:00.000Z' })]);
    const bridge = discoverBridge({ windows });
    const pane = await discovered(bridge);
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.selectAll }));
    expect(pane.querySelector('[data-slot="discover-count"]')?.textContent).toBe(DISCOVER_COPY.ticked(5, 5));
    expect(within(pane).getByRole('button', { name: DISCOVER_COPY.add(3) })).toBeTruthy();
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.allowN(2) }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(DISCOVER_COPY.allowManyTitle(2));
    const named = [...dialog.querySelectorAll('[data-slot="discover-allow-folders"] li')].map(
      (each) => each.textContent,
    );
    expect(named).toEqual(['~/Desktop/launch', '~/Desktop/draft']);
    fireEvent.click(within(dialog).getByRole('button', { name: DISCOVER_COPY.allowAction }));
    await waitFor(() =>
      expect(callsOf(bridge, 'integrationAllowFolder').map((call) => call.folder)).toEqual([LAUNCH, DRAFT]),
    );
    await waitFor(() => expect(within(pane).getByRole('button', { name: DISCOVER_COPY.add(5) })).toBeTruthy());
    expect(within(pane).queryByRole('button', { name: /^Allow \d/ })).toBeNull();
    // Add only adds allowed rows: all five now.
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.add(5) }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('done'));
    expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(5);
  });

  it('with Claude Stream off, five outside rows: Select all, then Allow 5 folders asks once, allows each in Agent Comms, and Add adds them', async () => {
    const five = ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map((name) => `${HOME}/Desktop/${name}`);
    const windows = [windowOf(five.map((each) => folder(each))), windowOf([])];
    const bridge = discoverBridge({ windows, streamOff: true, outside: five });
    const pane = await discovered(bridge);
    // How the app knows: the relay's problem is the closed reason, and it then holds no roots and offers no link.
    const shown = await bridge.cli({ kind: 'integrationShow', integration: 'agent-sessions' });
    expect(readAgentSessions(shown.status === 'ok' ? shown.data : null)).toMatchObject({
      streamOff: true,
      allowedRoots: [],
      addFoldersLink: null,
    });
    // The rows in the order the pane lists them: the confirm names them, and allows them, in that order.
    const order = rowKeys(pane).map((key) => String(key).slice('folder:'.length));
    expect([...order].sort()).toEqual(five);
    for (const each of five) {
      const row = rowOf(pane, `folder:${each}`);
      expect(row.dataset.outside).toBe('');
      // Agent Comms' own folders, not Claude Stream's.
      expect(row.querySelector('[data-slot="discover-allow"]')?.getAttribute('title')).toBe(
        DISCOVER_COPY.notAllowedTip,
      );
    }
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.selectAll }));
    expect(pane.querySelector('[data-slot="discover-count"]')?.textContent).toBe(DISCOVER_COPY.ticked(5, 5));
    expect(
      within(pane)
        .getByRole('button', { name: DISCOVER_COPY.add(0) })
        .hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.allowN(5) }));
    // One confirm, naming every folder; nothing is allowed before it.
    const dialogs = await screen.findAllByRole('alertdialog');
    expect(dialogs).toHaveLength(1);
    const dialog = dialogs[0] as HTMLElement;
    expect(dialog.textContent).toContain(DISCOVER_COPY.allowManyTitle(5));
    expect(
      [...dialog.querySelectorAll('[data-slot="discover-allow-folders"] li')].map((each) => each.textContent),
    ).toEqual(order.map((each) => each.replace(HOME, '~')));
    expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: DISCOVER_COPY.allowAction }));
    // Then each folder, in turn, to Agent Comms' own list.
    await waitFor(() => expect(callsOf(bridge, 'integrationAllowFolder').map((call) => call.folder)).toEqual(order));
    // Each row is allowed now, and still ticked: Add counts all five.
    await waitFor(() => expect(within(pane).getByRole('button', { name: DISCOVER_COPY.add(5) })).toBeTruthy());
    for (const each of five) {
      const row = rowOf(pane, `folder:${each}`);
      expect(row.dataset.outside).toBeUndefined();
      expect(within(row).getByRole('checkbox').getAttribute('aria-checked')).toBe('true');
    }
    expect(within(pane).queryByRole('button', { name: /^Allow \d/ })).toBeNull();
    // The question closes with its exit, which can still be under way here on a slow runner.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.add(5) }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('done'));
    expect(
      callsOf(bridge, 'eventsProjectAdd').map((call) => (call.document as { folders: { folder: string }[] }).folders),
    ).toEqual(order.map((each) => [expect.objectContaining({ folder: each, kind: 'folder' })]));
    // Claude Stream's link never ran: no ticket asked for, no link opened.
    expect(callsOf(bridge, 'integrationFoldersTicket')).toEqual([]);
    expect(bridge.calls.filter((call) => call.command === 'openWorkingFoldersLink')).toEqual([]);
  });

  it('while it allows, the confirm stays open, its button spinning and its list marking each folder, and Add waits until it is done', async () => {
    const three = ['alpha', 'bravo', 'charlie'].map((name) => `${HOME}/Desktop/${name}`);
    let release = () => {};
    const allowHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    const bridge = discoverBridge({
      windows: [windowOf(three.map((each) => folder(each))), windowOf([])],
      streamOff: true,
      outside: three,
      allowHeld,
    });
    const pane = await discovered(bridge);
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.selectAll }));
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.allowN(3) }));
    const dialog = (await screen.findByRole('alertdialog')) as HTMLElement;
    fireEvent.click(within(dialog).getByRole('button', { name: DISCOVER_COPY.allowAction }));
    // The first is allowed, the second held: the confirm is still open, its button busy with a spinner, Cancel off,
    // and its list marks the first done and the second being allowed.
    await waitFor(() =>
      expect(
        [...dialog.querySelectorAll('[data-slot="discover-allow-folder"]')].map((each) =>
          each.getAttribute('data-state'),
        ),
      ).toEqual(['done', 'working', 'waiting']),
    );
    const busy = within(dialog).getByRole('button', { name: DISCOVER_COPY.allowAction });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.querySelector('[data-slot="button-spinner"]')).not.toBeNull();
    // Pressed again while it works, it does nothing.
    fireEvent.click(busy);
    expect(within(dialog).getByRole('button', { name: COPY.cancel }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    // Behind the open confirm, the page is hidden from assistive tech: Add is found as it is, and is off.
    expect(within(pane).getByRole('button', { name: /^Add /, hidden: true }).hasAttribute('disabled')).toBe(true);
    // Escape doesn't close it while it works.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
    release();
    // Done: the confirm closes, every row is allowed and ticked, and Add counts them.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const add = await within(pane).findByRole('button', { name: DISCOVER_COPY.add(3) });
    expect(add.hasAttribute('disabled')).toBe(false);
    expect(callsOf(bridge, 'integrationAllowFolder')).toHaveLength(3);
    expect(dialog.isConnected).toBe(false);
  });

  it('Add N projects adds only the ticked rows that are allowed', async () => {
    const bridge = discoverBridge();
    const pane = await discovered(bridge);
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.addRow('notes') }));
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.addRow('launch') }));
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.add(1) }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('done'));
    expect(
      callsOf(bridge, 'eventsProjectAdd').map((call) => (call.document as { projectId: string }).projectId),
    ).toEqual(['notes']);
  });

  it('where Claude Stream sets the folders, the triangle opens its link with a fresh ticket, waits quietly, and reads again only when its roots change', async () => {
    const bridge = discoverBridge({ relayRoots: true, link: PILOT_LINK, streamAddsAfter: 3 });
    const pane = await discovered(bridge);
    const launch = rowOf(pane, `folder:${LAUNCH}`);
    const triangle = within(launch).getByRole('button', { name: DISCOVER_COPY.allowFolder('~/Desktop/launch') });
    expect(triangle.getAttribute('title')).toBe(DISCOVER_COPY.notAllowedStream);
    const folderReads = () => callsOf(bridge, 'eventsProjectFolder').filter((call) => call.path === LAUNCH).length;
    const readsBefore = folderReads();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(triangle);
      // No confirm of the app's own: the yes is Claude Stream's dialog.
      await waitFor(() =>
        expect(bridge.calls.filter((call) => call.command === 'openWorkingFoldersLink')).toEqual([
          { command: 'openWorkingFoldersLink', args: [LAUNCH] },
        ]),
      );
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(callsOf(bridge, 'integrationFoldersTicket')).toHaveLength(1);
      expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([]);
      await waitFor(() =>
        expect(rowOf(pane, `folder:${LAUNCH}`).querySelector('[data-slot="discover-waiting"]')?.textContent).toBe(
          DISCOVER_COPY.waiting,
        ),
      );
      // Two reads of the roots that say nothing new: the folder is not read again.
      await vi.advanceTimersByTimeAsync(2000);
      await vi.advanceTimersByTimeAsync(2000);
      expect(folderReads()).toBe(readsBefore);
      // The third says Claude Stream added it: read once, now inside, ticked.
      await vi.advanceTimersByTimeAsync(2000);
      await waitFor(() => expect(rowOf(pane, `folder:${LAUNCH}`).dataset.outside).toBeUndefined());
      expect(folderReads()).toBe(readsBefore + 1);
      const row = rowOf(pane, `folder:${LAUNCH}`);
      expect(row.querySelector('[data-slot="discover-waiting"]')).toBeNull();
      expect(within(row).getByRole('checkbox').getAttribute('aria-checked')).toBe('true');
      expect(pane.querySelector('[role="alert"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('where Claude Stream never adds it, the row goes back to its triangle after 2 minutes, read once more, with no error', async () => {
    const bridge = discoverBridge({ relayRoots: true, link: PILOT_LINK, streamAddsAfter: null });
    const pane = await discovered(bridge);
    const folderReads = () => callsOf(bridge, 'eventsProjectFolder').filter((call) => call.path === LAUNCH).length;
    const readsBefore = folderReads();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(
        within(rowOf(pane, `folder:${LAUNCH}`)).getByRole('button', {
          name: DISCOVER_COPY.allowFolder('~/Desktop/launch'),
        }),
      );
      await waitFor(() =>
        expect(rowOf(pane, `folder:${LAUNCH}`).querySelector('[data-slot="discover-waiting"]')).not.toBeNull(),
      );
      await vi.advanceTimersByTimeAsync(STREAM_WAIT_MOST_MS + 2000);
      await waitFor(() =>
        expect(rowOf(pane, `folder:${LAUNCH}`).querySelector('[data-slot="discover-waiting"]')).toBeNull(),
      );
      // Its roots were read every 2 seconds; the folder only once more, at the end.
      expect(callsOf(bridge, 'integrationShow').length).toBeGreaterThanOrEqual(
        STREAM_WAIT_MOST_MS / STREAM_READ_EVERY_MS,
      );
      expect(folderReads()).toBe(readsBefore + 1);
      const row = rowOf(pane, `folder:${LAUNCH}`);
      expect(row.dataset.outside).toBe('');
      expect(within(row).getByRole('button', { name: DISCOVER_COPY.allowFolder('~/Desktop/launch') })).toBeTruthy();
      expect(pane.querySelector('[role="alert"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Allow N folders sends Claude Stream every ticked folder outside, in one link', async () => {
    const windows = [...WINDOWS];
    windows[2] = windowOf([...(WINDOWS[2]?.folders ?? []), folder(DRAFT, { lastSeen: '2026-11-07T10:00:00.000Z' })]);
    const bridge = discoverBridge({ windows, relayRoots: true, link: PILOT_LINK, streamAddsAfter: 1 });
    const pane = await discovered(bridge);
    fireEvent.click(within(pane).getByRole('checkbox', { name: DISCOVER_COPY.selectAll }));
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.allowN(2) }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openWorkingFoldersLink')).toEqual([
        { command: 'openWorkingFoldersLink', args: [LAUNCH, DRAFT] },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    // Read again once Claude Stream's roots change (here at the first read, 2 seconds on): both inside, still ticked.
    await waitFor(() => expect(within(pane).getByRole('button', { name: DISCOVER_COPY.add(5) })).toBeTruthy(), {
      timeout: 5000,
    });
  });

  it('where Claude Stream sets the folders and has no link, the triangle opens the ⓘ saying where to add it, and Allow N folders is not offered', async () => {
    const bridge = discoverBridge({ relayRoots: true, link: null });
    const pane = await discovered(bridge);
    const launch = rowOf(pane, `folder:${LAUNCH}`);
    fireEvent.click(within(launch).getByRole('checkbox', { name: DISCOVER_COPY.addRow('launch') }));
    expect(within(pane).queryByRole('button', { name: /^Allow \d/ })).toBeNull();
    fireEvent.click(within(launch).getByRole('button', { name: DISCOVER_COPY.allowFolder('~/Desktop/launch') }));
    const said = await screen.findByText(DISCOVER_COPY.whyStreamInfo[1] ?? '');
    expect(said.textContent).toContain('Hosts › This Mac › Settings');
    expect(callsOf(bridge, 'integrationFoldersTicket')).toEqual([]);
    expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([]);
    expect(bridge.calls.filter((call) => call.command === 'openWorkingFoldersLink')).toEqual([]);
  });

  const withHome = () => {
    const windows = [...WINDOWS];
    windows[0] = windowOf([...(WINDOWS[0]?.folders ?? []), folder(HOME, { lastSeen: '2026-11-18T12:00:00.000Z' })]);
    return windows;
  };

  it('the home folder comes allowed: a row named Home, with no triangle, ticked and added as any folder is', async () => {
    const bridge = discoverBridge({ windows: withHome(), allowedAtFirst: [HOME] });
    const pane = await discovered(bridge);
    const row = rowOf(pane, `folder:${HOME}`);
    expect(row.dataset.outside).toBeUndefined();
    expect((within(row).getByRole('textbox') as HTMLInputElement).value).toBe(HOME_NAME);
    expect(row.querySelector('[data-slot="discover-allow"]')).toBeNull();
    fireEvent.click(within(row).getByRole('checkbox'));
    expect(within(pane).queryByRole('button', { name: /^Allow \d/ })).toBeNull();
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.add(1) }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('done'));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.document).toMatchObject({
      projectId: 'home',
      name: HOME_NAME,
      repo: null,
      folders: [{ folder: HOME, kind: 'folder' }],
    });
    expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([]);
  });

  it('the home folder stays Home: its session’s title is only offered, cleaned, and fills the name when pressed', async () => {
    const windows = withHome();
    windows[0] = windowOf(
      (windows[0]?.folders ?? []).map((each) =>
        each.folder === HOME ? { ...each, title: enveloped('Client requests: <i>inbox</i>', 'Bx000010') } : each,
      ),
    );
    const bridge = discoverBridge({ windows, allowedAtFirst: [HOME] });
    const pane = await discovered(bridge);
    const row = rowOf(pane, `folder:${HOME}`);
    const field = within(row).getByRole('textbox') as HTMLInputElement;
    expect(field.value).toBe(HOME_NAME);
    expect(field.hasAttribute('title')).toBe(false);
    const offered = row.querySelector('[data-slot="discover-suggested"]') as HTMLElement;
    expect(offered.getAttribute('aria-label')).toBe(DISCOVER_COPY.nameIt('Client requests iinboxi'));
    // Not pressed: Add stores Home.
    fireEvent.click(within(row).getByRole('checkbox'));
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.add(1) }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('done'));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.document).toMatchObject({ name: HOME_NAME, projectId: 'home' });
  });

  it('pressed, the home folder’s offered title fills its name, marked as a sender’s words', async () => {
    const windows = withHome();
    windows[0] = windowOf(
      (windows[0]?.folders ?? []).map((each) =>
        each.folder === HOME ? { ...each, title: enveloped('Client requests: <i>inbox</i>', 'Bx000011') } : each,
      ),
    );
    const bridge = discoverBridge({ windows, allowedAtFirst: [HOME] });
    const pane = await discovered(bridge);
    const row = rowOf(pane, `folder:${HOME}`);
    fireEvent.click(row.querySelector('[data-slot="discover-suggested"]') as HTMLElement);
    const field = within(row).getByRole('textbox') as HTMLInputElement;
    expect(field.value).toBe('Client requests iinboxi');
    expect(field.getAttribute('title')).toBe(COPY.fromOutside);
    fireEvent.click(within(row).getByRole('checkbox'));
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.add(1) }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('done'));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.document).toMatchObject({ name: 'Client requests iinboxi' });
  });

  it('a home folder said outside is not offered: the home, or a folder holding it, is never allowed or sent to Claude Stream', async () => {
    const holding = ABOVE_HOME;
    const windows = withHome();
    windows[0] = windowOf([...(windows[0]?.folders ?? []), folder(holding, { lastSeen: '2026-11-18T13:00:00.000Z' })]);
    const bridge = discoverBridge({ windows, relayRoots: true, link: PILOT_LINK, streamAddsAfter: 1 });
    const pane = await discovered(bridge);
    expect(rowKeys(pane)).not.toContain(`folder:${HOME}`);
    const above = rowOf(pane, `folder:${holding}`);
    expect(above.dataset.outside).toBe('');
    fireEvent.click(within(above).getByRole('checkbox'));
    fireEvent.click(within(rowOf(pane, `folder:${LAUNCH}`)).getByRole('checkbox'));
    // Allow N folders counts only the one that doesn't hold the home; the holding one's triangle does nothing.
    const triangle = within(above).getByRole('button', { name: DISCOVER_COPY.allowFolder(holding) });
    expect(triangle.hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.allowN(1) }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openWorkingFoldersLink')).toEqual([
        { command: 'openWorkingFoldersLink', args: [LAUNCH] },
      ]),
    );
  });

  it('a folder with no repository keeps its folder’s name; its session’s title is offered, cleaned, and fills the name only when taken', async () => {
    const windows = [...WINDOWS];
    const title = enveloped('Fix the ‮login​ bug!! <b>in</b> payment flow — and much more words', 'Bx000009');
    windows[1] = windowOf(
      (WINDOWS[1]?.folders ?? []).map((each) => (each.folder === NOTES ? { ...each, title } : each)),
    );
    const bridge = discoverBridge({ windows });
    const pane = await discovered(bridge);
    const notes = rowOf(pane, `folder:${NOTES}`);
    const field = within(notes).getByRole('textbox') as HTMLInputElement;
    expect(field.value).toBe('notes');
    const cleaned = 'Fix the login bug binb payment flow and';
    expect(cleanTitle(title)).toBe(cleaned);
    const offered = notes.querySelector('[data-slot="discover-suggested"]') as HTMLElement;
    expect(offered.getAttribute('aria-label')).toBe(DISCOVER_COPY.nameIt(cleaned));
    expect(offered.querySelector('[data-slot="sender-words"]')?.textContent).toContain(cleaned);
    expect(notes.textContent).not.toContain('untrusted-content');
    // Not taken: Add uses the folder's name.
    fireEvent.click(within(notes).getByRole('checkbox'));
    fireEvent.click(offered);
    expect(field.value).toBe(cleaned);
    expect(field.getAttribute('title')).toBe(COPY.fromOutside);
    expect(notes.querySelector('[data-slot="discover-suggested"]')).toBeNull();
    fireEvent.click(within(pane).getByRole('button', { name: DISCOVER_COPY.add(1) }));
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('done'));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.document).toMatchObject({
      name: cleaned,
      projectId: 'fix-the-login-bug-binb-payment-flow-and',
    });
  });

  it('with recording off, says so with Settings, and reads no further', async () => {
    const bridge = discoverBridge({ windows: [windowOf([], { recording: false })] });
    const pane = await openDiscover(bridge);
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('off'));
    expect(within(pane).getByRole('heading', { name: DISCOVER_COPY.off })).toBeTruthy();
    expect(within(pane).getByRole('button', { name: DISCOVER_COPY.settings })).toBeTruthy();
    expect(callsOf(bridge, 'activityFolders')).toHaveLength(1);
    expect(cliKinds(bridge)).not.toContain('eventsProjectFolder');
  });

  it('nothing new: says so, with how many days it read, and Add a project…', async () => {
    const pane = await discovered(discoverBridge({ windows: [windowOf([folder(`${HOME}/work/site/docs`)])] }));
    expect(within(pane).getByRole('heading', { name: DISCOVER_COPY.nothing })).toBeTruthy();
    expect(pane.querySelector('[data-slot="page-empty-fact"]')?.textContent).toBe(DISCOVER_COPY.lastDays(30));
    expect(within(pane).getByRole('button', { name: DISCOVER_COPY.addAProject })).toBeTruthy();
  });

  it('a record that can’t be read says why, with Try again', async () => {
    const bridge = discoverBridge({ windows: [] });
    const failing = createFakeBridge({
      installation: async () => AT_037,
      cli: async (call: Call) =>
        call.kind === 'activityFolders' ? failed('ACTIVITY_UNREADABLE', 'permission denied') : bridge.cli(call),
    });
    const pane = await openDiscover(failing);
    await waitFor(() => expect(pane.getAttribute('data-phase')).toBe('error'));
    expect(within(pane).getByRole('alert').textContent).toContain('permission denied');
    expect(within(pane).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
