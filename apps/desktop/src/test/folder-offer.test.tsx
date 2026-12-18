/*
 * The wall's screens (design 2026-11-06-workspaces WS24, WS33, WS38, §15; plan Task 5.12): a project is a GitHub repository
 * or any folder a session may work in, made on the spot where a workflow needs one, moved by the person, and the folder a
 * step names is said for what it is to the workflow's workspace, from one read. Every answer is a fixture shaped as the
 * event service's contract gives it; nothing reads a disk.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { INTEGRATIONS_COPY, INTEGRATIONS_HELP } from '../components/Integrations.tsx';
import { AppDataProvider } from '../data.tsx';
import type { Bridge, Call, Installation } from '../ipc.ts';
import { ITEM_REFUSAL_COPY, plainItemRefusal } from '../item-refusals.ts';
import { askFor, type SettingsPart } from '../navigation.tsx';
import { ADD_PROJECT_COPY } from '../screens/projects/AddProject.tsx';
import { PROJECTS_COPY } from '../screens/projects/shared.tsx';
import { ADOPT_ANSWERED_KEY, ADOPT_COPY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { CREATE_PROJECT_COPY } from '../screens/tenant/CreateProjectSheet.tsx';
import { FolderOffer } from '../screens/tenant/FolderOffer.tsx';
import { FOLDER_COPY } from '../screens/tenant/folder-words.ts';
import { MOVE_PROJECT_COPY } from '../screens/tenant/MoveProjectSheet.tsx';
import { TenantProvider } from '../screens/tenant/TenantProvider.tsx';
import { REFUSED_COPY, RefusedDialog } from '../screens/workflows/Refused.tsx';
import { STOPPED_COPY } from '../screens/workflows/Stopped.tsx';
import { eventsAdoptWaits, readEventsAdopt, TENANT_VIEW_KEY } from '../tenants.ts';
import { saveWorkflow } from '../workflows/save.ts';
import { routeCandidateOf } from '../workflows/wall-fixes.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, type Fixture } from './fake-bridge.ts';
import RULES from './fixtures/events-rules.v032.json';
import { renderApp } from './render.tsx';
import {
  DESIGNER_SLOW,
  OWNER,
  openDesigner,
  openEvents,
  polyfillCanvas,
  REMINDERS,
  select,
  workflowService,
} from './workflow-bridge.ts';

/** Settings, opened at one of its parts as a link opens it (sub-navigation design: one part shows at a time). */
function renderSettingsAt(bridge: Bridge, section: SettingsPart) {
  askFor({ screen: 'settings', section });
  return renderApp(bridge, { screen: 'settings' });
}

beforeAll(polyfillCanvas);

const AT_037: Installation = { ...EXAMPLE_INSTALLATION, version: '0.37.0', home: '/example/home' };

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme',
    implied: false,
    hasProfile: false,
    accounts: [{ name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' }],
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

function project(
  projectId: string,
  tenant: string,
  folder: string,
  repo: string | null,
  more: Record<string, unknown> = {},
) {
  return {
    projectId,
    tenant,
    name: projectId,
    repo,
    profile: '',
    profileBy: null,
    profileAt: null,
    hints: HINTS,
    folders: [{ folder, kind: repo === null ? 'folder' : 'checkout', defaultBranch: null, worktreeRoot: null }],
    createdAt: 1793000000000,
    updatedAt: 1793000000000,
    ...more,
  };
}

const SITE = project('site', 'acme', '/example/home/work/acme/site', 'github.com/example/site');
/** A project whose folder the list a session may work in no longer holds (§15: No longer allowed). */
const CONSOLE = project('console', 'acme', '/example/home/old/console', 'github.com/example/console');
const REPORTS = project('reports', 'northwind', '/example/home/work/northwind/reports', 'github.com/example/reports');
const NOTES = project('notes', 'personal', '/example/home/work/notes', null);

/** The person's own folders, the relay saying none: Allow this folder adds to them. */
const SESSIONS = {
  integration: 'agent-sessions',
  settings: { relayHome: null, relayPort: null, allowedFolders: ['/example/home/work'] },
  relay: {
    found: false,
    home: null,
    source: null,
    url: null,
    ready: false,
    version: null,
    allowedRoots: null,
    problem: 'RELAY_NOT_FOUND',
  },
  waiting: 0,
};

function wallBridge(fixtures: Partial<Record<Call['kind'], Fixture>> = {}): FakeBridge {
  return createFakeBridge(
    { installation: async () => AT_037 },
    {
      version: '0.37.0',
      tenantsList: TENANTS,
      eventsProjectsList: { projects: [SITE, CONSOLE, REPORTS, NOTES] },
      integrationShow: SESSIONS,
      activitySessions: { sessions: [] },
      ...fixtures,
    },
  );
}

const callsOf = <K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] =>
  bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);

/** A project's row, in the list's column beside the page (2026-11-13: a list and its detail). */
async function projectCard(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-slot="screen-list"] li[data-project="${name}"]`);
    if (found === null) throw new Error(`no row for ${name}`);
    return found;
  });
}

/** A project's page, open beside the list: opened from its row unless it is the one open already. */
async function openProject(name: string): Promise<HTMLElement> {
  const row = await projectCard(name);
  if (!row.hasAttribute('data-current'))
    fireEvent.click(within(row).getByRole('button', { name: PROJECTS_COPY.openLabel(name) }));
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-slot="project-page"][data-project="${name}"]`);
    if (found === null) throw new Error(`no page for ${name}`);
    return found;
  });
}

beforeEach(() => localStorage.removeItem(TENANT_VIEW_KEY));
afterEach(() => localStorage.removeItem(TENANT_VIEW_KEY));

describe('Projects, with workspaces', () => {
  it('a folder project says A folder where a repository would be, and its folder is a Folder', async () => {
    renderApp(wallBridge(), { screen: 'projects' });
    const site = await projectCard('site');
    expect(site.querySelector('[data-slot="row-meta"]')?.textContent).toBe('example/site');
    // A folder project's row says where it is; nothing explains what a folder project can't do (screen text, T1).
    const notes = await projectCard('notes');
    expect(notes.querySelector('[data-slot="row-meta"]')?.textContent).toMatch(/^~\//u);
    const page = await openProject('notes');
    expect(page.querySelector('[data-slot="project-where"]')?.textContent).toBe(PROJECTS_COPY.aFolder);
    const folders = within(page).getByRole('region', { name: PROJECTS_COPY.folders });
    expect(folders.querySelector('[data-slot="row-sub"]')?.textContent).toBe(PROJECTS_COPY.kinds.folder);
  });

  it('a folder Agent Comms keeps for a project says Kept by Agent Comms, on its row and its page', async () => {
    const garden = project('garden', 'acme', '/example/home/Agent Comms/Projects/garden', null);
    renderApp(wallBridge({ eventsProjectsList: { projects: [SITE, NOTES, garden] } }), { screen: 'projects' });
    const row = await projectCard('garden');
    expect(row.querySelector('[data-slot="row-meta"]')?.textContent).toBe(PROJECTS_COPY.kept);
    const page = await openProject('garden');
    expect(page.querySelector('[data-slot="project-where"]')?.textContent).toBe(PROJECTS_COPY.keptWhere);
    const folders = within(page).getByRole('region', { name: PROJECTS_COPY.folders });
    expect(folders.textContent).toContain('~/Agent Comms/Projects/garden');
    expect(folders.querySelector('[data-slot="row-sub"]')?.textContent).toBe(PROJECTS_COPY.kept);
  });

  it('Projects filters by the project’s own workspace, and groups them under each in All', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    const { unmount } = renderApp(wallBridge(), { screen: 'projects' });
    await projectCard('reports');
    expect(document.querySelector('li[data-project="site"]')).toBeNull();
    expect(document.querySelector('li[data-project="notes"]')).toBeNull();
    // The switcher says which workspace: no caption over its only group says it again.
    expect(document.querySelector('[data-slot="list-group"]')).toBeNull();
    unmount();
    localStorage.removeItem(TENANT_VIEW_KEY);
    renderApp(wallBridge(), { screen: 'projects' });
    const acme = await screen.findByRole('region', { name: 'Acme' });
    expect(acme.getAttribute('data-slot')).toBe('list-group');
    expect(acme.querySelector('li[data-project="site"]')).not.toBeNull();
    expect(acme.querySelector('li[data-project="reports"]')).toBeNull();
    const northwind = screen.getByRole('region', { name: 'Northwind' });
    expect(northwind.querySelector('li[data-project="reports"]')).not.toBeNull();
  });

  it('a project whose folder sessions may not work in says Not allowed, and its card offers Allow this folder', async () => {
    let allowed = false;
    const bridge = wallBridge({
      integrationAllowFolder: () => {
        allowed = true;
        return { integration: 'agent-sessions' };
      },
    });
    renderApp(bridge, { screen: 'projects' });
    const row = await projectCard('console');
    expect(await within(row).findByText(PROJECTS_COPY.notAllowed)).toBeTruthy();
    // A ready project's row says nothing of how it stands: only one that needs the person is marked.
    const site = await projectCard('site');
    expect(site.querySelector('[data-slot="row-state"]')).toBeNull();
    const page = await openProject('console');
    expect(page.querySelector('[data-slot="detail-meta"]')?.textContent).toContain(PROJECTS_COPY.notAllowed);
    const card = page.querySelector<HTMLElement>('[data-slot="needs-card"]') as HTMLElement;
    expect(card.textContent).toContain(PROJECTS_COPY.problem.outside);
    expect(card.textContent).toContain(PROJECTS_COPY.problem.outsideLine('~/old/console'));
    expect(within(card).getByRole('button', { name: PROJECTS_COPY.chooseAnother })).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: PROJECTS_COPY.allow }));
    await waitFor(() => expect(allowed).toBe(true));
    expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([
      { kind: 'integrationAllowFolder', folder: '/example/home/old/console' },
    ]);
  });

  it('where Claude Stream decides the folders, Not allowed offers only Choose another folder…', async () => {
    const stream = {
      ...SESSIONS,
      relay: { ...SESSIONS.relay, found: true, ready: true, allowedRoots: ['/example/home/work'], problem: null },
    };
    renderApp(wallBridge({ integrationShow: stream }), { screen: 'projects' });
    const page = await openProject('console');
    const card = await waitFor(() => {
      const found = page.querySelector<HTMLElement>('[data-slot="needs-card"]');
      if (found === null) throw new Error('no card');
      return found;
    });
    expect(card.textContent).toContain(PROJECTS_COPY.problem.outsideStream('~/old/console'));
    expect(within(card).queryByRole('button', { name: PROJECTS_COPY.allow })).toBeNull();
    expect(within(card).getByRole('button', { name: PROJECTS_COPY.chooseAnother })).toBeTruthy();
  });

  it('one problem shows first, with its fix: a folder that moved is put right with Use <the folder it leads to>', async () => {
    const moved = project('billing', 'acme', '/example/home/code/billing-tool', 'github.com/example/billing-tool', {
      folderProblems: [
        { folder: '/example/home/code/billing-tool', state: 'moved', leadsTo: '/example/home/archive/billing-tool' },
      ],
    });
    const bridge = wallBridge({ eventsProjectsList: { projects: [moved, SITE] }, eventsProjectUpdate: moved });
    renderApp(bridge, { screen: 'projects' });
    const row = await projectCard('billing');
    expect(within(row).getByText(PROJECTS_COPY.needsYou)).toBeTruthy();
    const page = await openProject('billing');
    const cards = page.querySelectorAll<HTMLElement>('[data-slot="needs-card"]');
    expect(cards).toHaveLength(1);
    const card = cards[0] as HTMLElement;
    expect(card.textContent).toContain(PROJECTS_COPY.problem.moved);
    expect(card.textContent).toContain(
      PROJECTS_COPY.problem.movedLine('~/code/billing-tool', '~/archive/billing-tool'),
    );
    // Its only folder can't be taken away: a project keeps one.
    expect(within(card).queryByRole('button', { name: PROJECTS_COPY.removeFolder })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: PROJECTS_COPY.problem.use('~/archive/billing-tool') }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectUpdate')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectUpdate')[0]?.document).toMatchObject({
      projectId: 'billing',
      folders: [{ folder: '/example/home/archive/billing-tool', kind: 'checkout' }],
    });
    expect(await within(page).findByText(PROJECTS_COPY.usesFolder('billing', '~/archive/billing-tool'))).toBeTruthy();
  });

  it('a folder no longer there, with another beside it, can be removed; Needs you counts every problem once', async () => {
    const odd = project('odd', 'acme', '/example/home/work/acme/both', null, {
      unplaced: true,
      folders: [
        { folder: '/example/home/work/acme/gone', kind: 'folder', defaultBranch: null, worktreeRoot: null },
        { folder: '/example/home/work/acme/both', kind: 'folder', defaultBranch: null, worktreeRoot: null },
      ],
      folderProblems: [
        { folder: '/example/home/work/acme/gone', state: 'gone', leadsTo: null },
        { folder: '/example/home/work/acme/both', state: 'two-workspaces', leadsTo: null },
      ],
    });
    const bridge = wallBridge({ eventsProjectsList: { projects: [odd] }, eventsProjectUpdate: odd });
    renderApp(bridge, { screen: 'projects' });
    const page = await openProject('odd');
    const card = page.querySelector<HTMLElement>('[data-slot="needs-card"]') as HTMLElement;
    expect(card.textContent).toContain(PROJECTS_COPY.problem.gone);
    expect(card.textContent).toContain(PROJECTS_COPY.problem.goneLine('~/work/acme/gone'));
    expect(page.querySelector('[data-slot="detail-meta"]')?.textContent).toContain(PROJECTS_COPY.needsYou);
    fireEvent.click(within(card).getByRole('button', { name: PROJECTS_COPY.removeFolder }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectUpdate')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectUpdate')[0]?.document).toMatchObject({
      folders: [{ folder: '/example/home/work/acme/both' }],
    });
  });

  it('Move to another workspace…, in the project’s ⋯, lists the workflows that stop, then moves it', async () => {
    const bridge = wallBridge({
      eventsProjectUses: { projectId: 'site', tenant: 'acme', workflows: [{ ruleId: 'client-asks', version: 3 }] },
      eventsProjectMove: (call: Call) => ({
        ...SITE,
        tenant: (call as Extract<Call, { kind: 'eventsProjectMove' }>).tenant,
      }),
    });
    renderApp(bridge, { screen: 'projects' });
    const page = await openProject('site');
    fireEvent.click(within(page).getByRole('button', { name: PROJECTS_COPY.more('site') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: MOVE_PROJECT_COPY.menu }));
    const sheet = await screen.findByRole('dialog', { name: MOVE_PROJECT_COPY.title('site') });
    await within(sheet).findByText('client-asks');
    expect(sheet.textContent).toContain(MOVE_PROJECT_COPY.stops('site', 'Acme'));
    expect(sheet.textContent).not.toMatch(/account/iu);
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Northwind' }));
    fireEvent.click(within(sheet).getByRole('button', { name: MOVE_PROJECT_COPY.moveStop(1) }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectMove')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectMove')[0]).toEqual({
      kind: 'eventsProjectMove',
      projectId: 'site',
      tenant: 'northwind',
    });
    await screen.findByText(MOVE_PROJECT_COPY.movedStopped('site', 'Northwind', ['client-asks']));
  });
});

describe('Add a project: a journey', () => {
  /** A scan rooted at one folder: a checkout of `repo` on `branch`, as git says it is. */
  const scanOf = (folder: string, repo: string, branch: string | null) => (call: Call) =>
    (call as Extract<Call, { kind: 'eventsProjectScan' }>).roots?.[0] === folder
      ? {
          roots: [folder],
          repos: [{ repo, known: null, folders: [{ folder, kind: 'checkout', defaultBranch: branch }] }],
          skipped: [],
        }
      : { roots: [], repos: [], skipped: [] };

  /** The journey, opened from + Add. */
  async function journey(bridge: FakeBridge, title: string = ADD_PROJECT_COPY.title): Promise<HTMLElement> {
    renderApp(bridge, { screen: 'projects' });
    fireEvent.click(await screen.findByRole('button', { name: PROJECTS_COPY.addLabel }));
    return screen.findByRole('dialog', { name: title });
  }

  /** In All: Acme picked, then Continue. */
  const inAcme = (dialog: HTMLElement) => {
    fireEvent.click(within(dialog).getByRole('radio', { name: /Acme/u }));
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.continue }));
  };

  const chooseItsFolder = (dialog: HTMLElement) =>
    fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(ADD_PROJECT_COPY.choose) }));

  it('in All it asks which workspace first; a plain folder chosen is read against it, and only its name is asked', async () => {
    const chosen = '/example/home/work/acme scratch [1]';
    const bridge = wallBridge({ eventsProjectFolder: { state: 'plain' } });
    Object.assign(bridge, { pickFolder: async () => chosen });
    const dialog = await journey(bridge);
    expect(within(dialog).getByText('Step 1 of 3')).toBeTruthy();
    expect(within(dialog).getByText(ADD_PROJECT_COPY.workspace)).toBeTruthy();
    // Each workspace with how many projects it has.
    expect(within(dialog).getByRole('radio', { name: /Acme/u }).textContent).toContain(ADD_PROJECT_COPY.projects(2));
    const next = within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.continue }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    expect(callsOf(bridge, 'eventsProjectScan')).toEqual([]);
    inAcme(dialog);
    await within(dialog).findByText('Step 2 of 3');
    expect(dialog.querySelector('[data-done="ws"]')?.textContent).toContain('Acme');
    expect(within(dialog).getByText(ADD_PROJECT_COPY.ownFolder)).toBeTruthy();
    chooseItsFolder(dialog);
    await within(dialog).findByText('Step 3 of 3');
    await waitFor(() => expect(dialog.querySelector('[data-done="own"]')?.textContent).toContain('A folder'));
    // The path passes whole, its spaces and brackets one word, in the read and in the project.
    expect(callsOf(bridge, 'eventsProjectFolder').at(-1)).toEqual({
      kind: 'eventsProjectFolder',
      path: chosen,
      tenant: 'acme',
    });
    const name = within(dialog).getByRole('textbox', { name: ADD_PROJECT_COPY.name }) as HTMLInputElement;
    expect(name.value).toBe('acme scratch [1]');
    const add = within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    const [added] = callsOf(bridge, 'eventsProjectAdd');
    expect(added?.tenant).toBe('acme');
    expect(added?.document).toMatchObject({
      repo: null,
      folders: [{ folder: chosen, kind: 'folder', defaultBranch: null, worktreeRoot: null }],
    });
  });

  it('a folder that can’t be a project says why, offers another, and adds nothing', async () => {
    const bridge = wallBridge({ eventsProjectFolder: { state: 'not-allowed', why: 'home' } });
    Object.assign(bridge, { pickFolder: async () => '/example/home' });
    const dialog = await journey(bridge);
    inAcme(dialog);
    chooseItsFolder(dialog);
    await within(dialog).findByText(/This is your home folder\./u);
    expect(within(dialog).getByText(ADD_PROJECT_COPY.cannot)).toBeTruthy();
    expect(within(dialog).queryByRole('textbox', { name: ADD_PROJECT_COPY.name })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: ADD_PROJECT_COPY.add })).toBeNull();
    expect(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.chooseAnother })).toBeTruthy();
  });

  it('inside a checkout: Use the checkout reads it as a repository, its branch from git, and adds that checkout', async () => {
    const bridge = wallBridge({
      eventsProjectFolder: (call: Call) =>
        (call as Extract<Call, { kind: 'eventsProjectFolder' }>).path === '/example/home/work/tools'
          ? { state: 'checkout', repo: 'github.com/example/tools' }
          : { state: 'inside-checkout', checkout: '/example/home/work/tools', repo: 'github.com/example/tools' },
      eventsProjectScan: scanOf('/example/home/work/tools', 'github.com/example/tools', 'main'),
    });
    Object.assign(bridge, { pickFolder: async () => '/example/home/work/tools/app' });
    const dialog = await journey(bridge);
    inAcme(dialog);
    chooseItsFolder(dialog);
    await within(dialog).findByText(ADD_PROJECT_COPY.inside('github.com/example/tools'));
    expect(within(dialog).getByRole('radio', { name: new RegExp(ADD_PROJECT_COPY.justThis) })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(ADD_PROJECT_COPY.useCheckout) }));
    await waitFor(() =>
      expect(dialog.querySelector('[data-done="own"]')?.textContent).toContain(
        ADD_PROJECT_COPY.repository('github.com/example/tools', 'main'),
      ),
    );
    // Git is asked about the checkout itself, and nothing else.
    expect(callsOf(bridge, 'eventsProjectScan').map((call) => call.roots)).toEqual([['/example/home/work/tools']]);
    const name = within(dialog).getByRole('textbox', { name: ADD_PROJECT_COPY.name }) as HTMLInputElement;
    expect(name.value).toBe('tools');
    const add = within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.document).toMatchObject({
      repo: 'github.com/example/tools',
      folders: [{ folder: '/example/home/work/tools', kind: 'checkout', defaultBranch: 'main', worktreeRoot: null }],
    });
  });

  it('Just this folder, inside a checkout, makes a folder project', async () => {
    const bridge = wallBridge({
      eventsProjectFolder: {
        state: 'inside-checkout',
        checkout: '/example/home/work/tools',
        repo: 'github.com/example/tools',
      },
    });
    Object.assign(bridge, { pickFolder: async () => '/example/home/work/tools/app' });
    const dialog = await journey(bridge);
    inAcme(dialog);
    chooseItsFolder(dialog);
    fireEvent.click(await within(dialog).findByRole('radio', { name: new RegExp(ADD_PROJECT_COPY.justThis) }));
    const add = await within(dialog).findByRole('button', { name: ADD_PROJECT_COPY.add });
    await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.document).toMatchObject({
      repo: null,
      folders: [{ folder: '/example/home/work/tools/app', kind: 'folder' }],
    });
  });

  it('in the workspace in view it goes there, which the title names, and nothing asks which', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const scan = (await import('./fixtures/project-scan.v036.json')).default;
    const bridge = wallBridge({
      eventsProjectFolder: { state: 'checkout', repo: 'github.com/example/billing-tool' },
      eventsProjectScan: scan,
    });
    Object.assign(bridge, { pickFolder: async () => '/example/home/code/billing-tool' });
    const dialog = await journey(bridge, ADD_PROJECT_COPY.titleIn('Acme'));
    expect(within(dialog).getByText('Step 1 of 2')).toBeTruthy();
    expect(within(dialog).queryByText(ADD_PROJECT_COPY.workspace)).toBeNull();
    chooseItsFolder(dialog);
    await waitFor(() =>
      expect(dialog.querySelector('[data-done="own"]')?.textContent).toContain(
        ADD_PROJECT_COPY.repository('github.com/example/billing-tool', 'main'),
      ),
    );
    const add = within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.tenant).toBe('acme');
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.document).toMatchObject({
      repo: 'github.com/example/billing-tool',
      folders: [{ folder: '/example/home/code/billing-tool', kind: 'checkout', defaultBranch: 'main' }],
    });
  });

  it('a folder a project of here moved to: That’s its repository, Add this folder in its place, which fixes Needs you', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const billing = project('billing', 'acme', '/example/home/code/billing-tool', 'github.com/example/billing-tool', {
      folderProblems: [
        { folder: '/example/home/code/billing-tool', state: 'moved', leadsTo: '/example/home/archive/billing-tool' },
      ],
    });
    const bridge = wallBridge({
      eventsProjectsList: { projects: [SITE, billing] },
      eventsProjectFolder: { state: 'moved', projectId: 'billing', folder: '/example/home/code/billing-tool' },
      eventsProjectUpdate: billing,
    });
    Object.assign(bridge, { pickFolder: async () => '/example/home/archive/billing-tool' });
    const dialog = await journey(bridge, ADD_PROJECT_COPY.titleIn('Acme'));
    chooseItsFolder(dialog);
    await within(dialog).findByText(ADD_PROJECT_COPY.already('billing'));
    const addTo = within(dialog).getByRole('radio', { name: new RegExp(ADD_PROJECT_COPY.addTo('billing')) });
    expect(addTo.textContent).toContain(ADD_PROJECT_COPY.inPlaceOf('~/code/billing-tool'));
    expect(addTo.textContent).toContain(ADD_PROJECT_COPY.fixes);
    // Open it instead adds nothing.
    fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(ADD_PROJECT_COPY.open('billing')) }));
    expect(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.openIt })).toBeTruthy();
    fireEvent.click(addTo);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.addFolder }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectUpdate')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectAdd')).toEqual([]);
    expect(callsOf(bridge, 'eventsProjectUpdate')[0]?.document).toMatchObject({
      projectId: 'billing',
      folders: [{ folder: '/example/home/archive/billing-tool', kind: 'checkout' }],
    });
    // It ends where the project lives: its page, beside the list.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ADD_PROJECT_COPY.titleIn('Acme') })).toBeNull());
    await openProject('billing');
  });

  /** Add a project, in Acme, started without a folder: its name typed. */
  async function addKept(bridge: FakeBridge, name: string): Promise<HTMLElement> {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const dialog = await journey(bridge, ADD_PROJECT_COPY.titleIn('Acme'));
    fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(ADD_PROJECT_COPY.none) }));
    // No folder to choose: its name, and where its folder will be once it has one.
    expect(dialog.querySelector('[data-done="own"]')?.textContent).toContain(ADD_PROJECT_COPY.withoutFolder);
    expect(dialog.querySelector('[data-slot="kept-folder"]')).toBeNull();
    const field = within(dialog).getByRole('textbox', { name: ADD_PROJECT_COPY.name }) as HTMLInputElement;
    expect(field.value).toBe('');
    expect((within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.change(field, { target: { value: name } });
    return dialog;
  }

  const KEPT = (id: string) => `/example/home/Agent Comms/Projects/${id}`;
  const homeFolderCalls = (bridge: FakeBridge) =>
    bridge.calls.filter((call) => call.command === 'projectHomeFolder').map((call) => call.args);

  it('without a folder: its name, the folder Agent Comms keeps for it, made at Add, checked, then a folder project', async () => {
    const bridge = wallBridge({ eventsProjectFolder: { state: 'plain' } });
    const dialog = await addKept(bridge, 'Garden Notes');
    expect(dialog.querySelector('[data-slot="kept-folder"]')?.textContent).toBe(
      ADD_PROJECT_COPY.itsFolder('~/Agent Comms/Projects/garden-notes'),
    );
    // Nothing is made, or asked about, before Add.
    expect(homeFolderCalls(bridge)).toEqual([]);
    expect(callsOf(bridge, 'eventsProjectFolder')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    expect(homeFolderCalls(bridge)).toEqual(['garden-notes']);
    expect(callsOf(bridge, 'eventsProjectFolder')).toEqual([
      { kind: 'eventsProjectFolder', path: KEPT('garden-notes'), tenant: 'acme' },
    ]);
    const [added] = callsOf(bridge, 'eventsProjectAdd');
    expect(added?.tenant).toBe('acme');
    expect(added?.document).toMatchObject({
      projectId: 'garden-notes',
      name: 'Garden Notes',
      repo: null,
      folders: [{ folder: KEPT('garden-notes'), kind: 'folder', defaultBranch: null, worktreeRoot: null }],
    });
  });

  it('without a folder, outside the folders a session may work in: Allow offers ~/Agent Comms/Projects, then it adds', async () => {
    let allowed: string | null = null;
    const bridge = wallBridge({
      eventsProjectFolder: () =>
        allowed === null ? { state: 'outside-roots', relayRoots: false } : { state: 'plain' },
      integrationAllowFolder: (call: Call) => {
        allowed = (call as Extract<Call, { kind: 'integrationAllowFolder' }>).folder;
        return { integration: 'agent-sessions' };
      },
    });
    const dialog = await addKept(bridge, 'garden');
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }));
    const allow = await within(dialog).findByRole('button', {
      name: ADD_PROJECT_COPY.allowKept('~/Agent Comms/Projects'),
    });
    expect(dialog.querySelector('[data-folder-state="cannot"]')).not.toBeNull();
    expect(callsOf(bridge, 'eventsProjectAdd')).toEqual([]);
    fireEvent.click(allow);
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    // The folder that holds every kept folder, so one Allow covers every later one.
    expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([
      { kind: 'integrationAllowFolder', folder: '/example/home/Agent Comms/Projects' },
    ]);
    expect(callsOf(bridge, 'eventsProjectFolder')).toHaveLength(2);
    expect(callsOf(bridge, 'eventsProjectAdd')[0]?.document.folders).toEqual([
      { folder: KEPT('garden'), kind: 'folder', defaultBranch: null, worktreeRoot: null },
    ]);
  });

  it('without a folder, where Claude Stream decides the folders: it says so, offers no Allow, and adds nothing', async () => {
    const bridge = wallBridge({ eventsProjectFolder: { state: 'outside-roots', relayRoots: true } });
    const dialog = await addKept(bridge, 'garden');
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }));
    await within(dialog).findByText(/Claude Stream decides which folders a session may work in/u);
    expect(within(dialog).queryByRole('button', { name: /^Allow/u })).toBeNull();
    expect(callsOf(bridge, 'eventsProjectAdd')).toEqual([]);
    // Another name is another folder: what stopped the last one is not said of it.
    fireEvent.change(within(dialog).getByRole('textbox', { name: ADD_PROJECT_COPY.name }), {
      target: { value: 'orchard' },
    });
    expect(dialog.querySelector('[data-folder-state="cannot"]')).toBeNull();
  });

  it('without a folder, where Rust refuses the folder: its words, and nothing added', async () => {
    const bridge = wallBridge();
    Object.assign(bridge, {
      projectHomeFolder: async () => {
        throw { code: 'APP_REFUSED', message: '/example/home/Agent Comms is a link.' };
      },
    });
    const dialog = await addKept(bridge, 'garden');
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }));
    await within(dialog).findByText('/example/home/Agent Comms is a link.');
    expect(callsOf(bridge, 'eventsProjectFolder')).toEqual([]);
    expect(callsOf(bridge, 'eventsProjectAdd')).toEqual([]);
  });

  it('its id is asked for only where its name’s is taken, and the folder follows the id', async () => {
    const bridge = wallBridge({ eventsProjectFolder: { state: 'plain' } });
    const dialog = await addKept(bridge, 'Site');
    // `site` is a project already.
    expect(dialog.querySelector('[data-slot="kept-folder"]')).toBeNull();
    const idField = within(dialog).getByRole('textbox', { name: ADD_PROJECT_COPY.id });
    fireEvent.change(idField, { target: { value: 'site-notes' } });
    expect(dialog.querySelector('[data-slot="kept-folder"]')?.textContent).toBe(
      ADD_PROJECT_COPY.itsFolder('~/Agent Comms/Projects/site-notes'),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    expect(homeFolderCalls(bridge)).toEqual(['site-notes']);
  });

  it('the sheet’s words are the board’s', () => {
    expect(CREATE_PROJECT_COPY.fixed).toBe('Fixed: a workflow’s project is always in its own workspace.');
    expect(CREATE_PROJECT_COPY.plain).toBe(
      'As a plain folder, a workflow can’t make a worktree here, and a session here asks before acting.',
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The folder a step names, at the step and at Approve (WS32, WS33; boards `WorkflowLooseFolder`, `WorkflowFolder*`,
// `WorkflowLooseSheet`, `WorkflowRefused`, `WorkflowRefusedWorktree`).

const WORKFLOW_TENANTS = TENANTS.map((tenant) =>
  tenant.word === 'acme'
    ? { ...tenant, accounts: [...tenant.accounts, { name: 'acme/slack', id: 'acme/slack', platform: 'slack' }] }
    : tenant,
);

/** A workflow in acme whose one session step names a folder in no project. */
function looseWorkflow(folder = '/example/home/work/acme/scratch'): Record<string, unknown> {
  return {
    ...REMINDERS,
    ruleId: 'loose',
    flow: {
      flowVersion: 1,
      start: 'start',
      steps: {
        start: { kind: 'start-session', in: { folder }, provider: 'claude', mode: 'manual', next: {} },
      },
      limits: (OWNER as { flow: { limits: unknown } }).flow.limits,
    },
  };
}

function renderWith(bridge: FakeBridge, node: ReactNode) {
  return render(
    <BridgeProvider bridge={bridge}>
      <AppDataProvider>
        <TenantProvider>{node}</TenantProvider>
      </AppDataProvider>
    </BridgeProvider>,
  );
}

function stepBridge(answer: unknown, fixtures: Partial<Record<Call['kind'], Fixture>> = {}): FakeBridge {
  return wallBridge({ tenantsList: WORKFLOW_TENANTS, eventsProjectFolder: answer, ...fixtures });
}

const SCRATCH = '/example/home/work/acme/scratch';
const C = FOLDER_COPY;
const STATES: readonly {
  name: string;
  answer: unknown;
  say: RegExp | null;
  named: RegExp | null;
  buttons: string[];
}[] = [
  {
    name: 'in this workspace: nothing',
    answer: { state: 'in-project', projectId: 'site' },
    say: null,
    named: null,
    buttons: [],
  },
  {
    name: 'in another: its words, no create',
    answer: { state: 'other-workspace', project: 'reports', tenant: 'northwind' },
    say: /^This folder is in the project reports, in Northwind\. A folder can’t belong to two projects\.$/u,
    named: /^It names ~\/work\/acme\/scratch, which is in the project reports, in Northwind\.$/u,
    buttons: [],
  },
  {
    name: 'a checkout: Create a project from this folder',
    answer: { state: 'checkout', repo: 'github.com/example/tools' },
    say: /^This folder is a checkout of github\.com\/example\/tools, and it isn’t in a project yet/u,
    named: /^It names ~\/work\/acme\/scratch, which isn’t in a project\.$/u,
    buttons: [C.createFromFolder],
  },
  {
    name: 'inside: from this checkout, with Just this folder beside it',
    answer: { state: 'inside-checkout', checkout: '/example/home/work/acme/tools', repo: 'github.com/example/tools' },
    say: /^This folder is inside a checkout of github\.com\/example\/tools, at ~\/work\/acme\/tools, and it isn’t in a project yet\.$/u,
    named: /^It names ~\/work\/acme\/scratch, inside a checkout that isn’t in a project\.$/u,
    buttons: [C.createFromCheckout, C.justThisFolder],
  },
  {
    name: 'plain: a folder project',
    answer: { state: 'plain' },
    say: /^This folder isn’t in a project yet, so a workflow can’t work in it\.$/u,
    named: /^It names ~\/work\/acme\/scratch, which isn’t in a project\.$/u,
    buttons: [C.createFromFolder],
  },
  {
    name: 'not allowed: a system folder says why, with no create',
    answer: { state: 'not-allowed', why: 'system' },
    say: /^This is a system folder, so it can’t be a project\.$/u,
    named: /a system folder, which can’t be a project\.$/u,
    buttons: [],
  },
  {
    name: 'not allowed: the home folder',
    answer: { state: 'not-allowed', why: 'home' },
    say: /^This is your home folder\. A project can’t be that broad: it would reach into every workspace\.$/u,
    named: /your home folder, which can’t be a project\.$/u,
    buttons: [],
  },
  {
    name: 'not allowed: holding a project of another workspace',
    answer: { state: 'not-allowed', why: 'holds-other-workspace' },
    say: /holds a project of another workspace\. A project here would reach into another workspace\.$/u,
    named: /which holds a project of another workspace\.$/u,
    buttons: [],
  },
  {
    name: 'moved: the project whose folder now leads here is the one to put right, with no create',
    answer: { state: 'moved', projectId: 'site', folder: '/example/home/work/acme/site-old' },
    say: /^The project site’s folder ~\/work\/acme\/site-old has moved here\. Change that project to this folder in Projects, rather than making a new one\.$/u,
    named: /^It names ~\/work\/acme\/scratch, where the project site’s folder has moved\.$/u,
    buttons: [],
  },
  {
    name: 'not placed: a project from before workspaces, which moving this Mac over places',
    answer: { state: 'not-placed', projectId: 'site' },
    say: /^This folder is in the project site, which isn’t in a workspace yet\. Moving this Mac over to workspaces puts it in one\.$/u,
    named: /^It names ~\/work\/acme\/scratch, in the project site, which isn’t in a workspace yet\.$/u,
    buttons: [],
  },
  {
    name: 'outside, no relay roots: why, and Allow this folder',
    answer: { state: 'outside-roots', relayRoots: false },
    say: /^A session can’t work here, because this isn’t one of the folders a session may work in\.$/u,
    named: /which isn’t one of the folders a session may work in\.$/u,
    buttons: [C.allow],
  },
  {
    name: 'outside, relay roots: why, and no button: it has to be allowed in Claude Stream',
    answer: { state: 'outside-roots', relayRoots: true },
    say: /Claude Stream decides which folders a session may work in, so this one has to be allowed in Claude Stream\.$/u,
    named: /which has to be allowed in Claude Stream before a session can work there\.$/u,
    buttons: [],
  },
];

const OFFER_BUTTONS = [C.createFromFolder, C.createFromCheckout, C.justThisFolder, C.allow];

describe('the folder a step names: one read, at the step and at Approve', () => {
  for (const each of STATES) {
    it(`at the step, ${each.name}`, async () => {
      const bridge = stepBridge(each.answer);
      const { container } = renderWith(
        bridge,
        <FolderOffer folder={SCRATCH} tenant="acme" onUseFolder={() => undefined} />,
      );
      await waitFor(() => expect(callsOf(bridge, 'eventsProjectFolder')).toHaveLength(1));
      if (each.say === null) {
        await waitFor(() => expect(container.querySelector('[data-folder-state]')).toBeNull());
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(container.querySelector('[data-folder-state]')).toBeNull();
      } else {
        const box = await waitFor(() => {
          const found = container.querySelector<HTMLElement>('[data-folder-state]');
          if (found === null) throw new Error('no answer drawn yet');
          return found;
        });
        expect(box.querySelector('p')?.textContent).toMatch(each.say);
      }
      for (const button of OFFER_BUTTONS)
        expect(screen.queryByRole('button', { name: button }) !== null, button).toBe(each.buttons.includes(button));
    });
    if (each.named !== null)
      it(`at Approve, ${each.name}`, async () => {
        const bridge = stepBridge(each.answer);
        renderWith(
          bridge,
          <RefusedDialog
            document={looseWorkflow() as never}
            problems={[folderProblem()]}
            tenant="acme"
            judges={[]}
            readJudge={async () => null}
            onDocument={() => undefined}
            onSelect={() => undefined}
            onClose={() => undefined}
          />,
        );
        const dialog = await screen.findByRole('alertdialog', { name: REFUSED_COPY.title });
        expect(dialog.textContent).toContain(REFUSED_COPY.wallLead);
        const reason = await waitFor(() => {
          const found = dialog.querySelector<HTMLElement>('[data-reason="start"] [data-slot="reason-line"]');
          if (found === null || found.textContent === '') throw new Error('no reason yet');
          return found;
        });
        await waitFor(() => expect(reason.textContent).toMatch(each.named as RegExp));
        for (const button of OFFER_BUTTONS)
          expect(within(dialog).queryByRole('button', { name: button }) !== null, button).toBe(
            each.buttons.includes(button),
          );
      });
  }

  it('Allow this folder adds it to the list, says so, and asks again', async () => {
    let allowed = false;
    const bridge = stepBridge(() => (allowed ? { state: 'plain' } : { state: 'outside-roots', relayRoots: false }), {
      integrationAllowFolder: () => {
        allowed = true;
        return { integration: 'agent-sessions' };
      },
    });
    renderWith(bridge, <FolderOffer folder={SCRATCH} tenant="acme" onUseFolder={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: C.allow }));
    await screen.findByText(C.allowed('~/work/acme/scratch'));
    expect(callsOf(bridge, 'integrationAllowFolder')).toEqual([{ kind: 'integrationAllowFolder', folder: SCRATCH }]);
    await screen.findByRole('button', { name: C.createFromFolder });
  });

  it('a folder with spaces and brackets passes whole, and plain makes a folder project with its one line', async () => {
    const odd = '/example/home/work/acme/odd [1] (x) é';
    const bridge = stepBridge(
      { state: 'plain' },
      {
        eventsProjectAdd: (call: Call) => ({
          ...NOTES,
          tenant: 'acme',
          ...(call as Extract<Call, { kind: 'eventsProjectAdd' }>).document,
        }),
      },
    );
    renderWith(bridge, <FolderOffer folder={odd} tenant="acme" onUseFolder={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: C.createFromFolder }));
    expect(callsOf(bridge, 'eventsProjectFolder')[0]?.path).toBe(odd);
    const sheet = await screen.findByRole('dialog', { name: C.createFromFolder });
    expect(sheet.textContent).toContain(CREATE_PROJECT_COPY.plain);
    fireEvent.click(within(sheet).getByRole('button', { name: CREATE_PROJECT_COPY.create }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]).toMatchObject({
      tenant: 'acme',
      document: { repo: null, folders: [{ folder: odd, kind: 'folder', defaultBranch: null, worktreeRoot: null }] },
    });
  });

  it('Refused at approval draws each reason with its fix: Enable OpenRouter in Acme, Use TypeSafe instead, Connect one here', async () => {
    const judged = {
      ...looseWorkflow(),
      flow: {
        flowVersion: 1,
        start: 'ask',
        steps: {
          ask: {
            kind: 'judge',
            ask: { judge: OPENROUTER_JUDGE, question: 'Is it asking?', inputs: ['/text'] },
            next: {},
          },
          issue: { kind: 'deliver', target: { targetId: 'client-issues', version: 1 }, next: {} },
        },
        limits: (OWNER as { flow: { limits: unknown } }).flow.limits,
      },
    };
    const bridge = stepBridge(
      { state: 'plain' },
      {
        eventsAiList: {
          accounts: [
            { id: 'openrouter', kind: 'key', hasCredential: true, in: ['northwind'] },
            { id: 'typesafe', kind: 'key', hasCredential: true, in: 'all' },
          ],
        },
        eventsAiEnable: { account: 'openrouter', in: ['northwind', 'acme'] },
        eventsLinearList: { connections: [] },
      },
    );
    const changed: Record<string, unknown>[] = [];
    const dialogFor = () => (
      <RefusedDialog
        document={judged as never}
        problems={[
          {
            code: 'WALL_CROSSED',
            kind: 'ai-account',
            stepId: 'ask',
            message: 'It runs on openrouter, which isn’t enabled in acme.',
            fix: 'Enable openrouter in acme',
            pointer: null,
          },
          {
            code: 'WALL_CROSSED',
            kind: 'linear',
            stepId: 'issue',
            message: 'There is no Linear connection in acme that holds its team.',
            fix: 'Connect one here',
            pointer: null,
          },
        ]}
        tenant="acme"
        judges={[
          { judgeId: 'jev-typesafe', version: 1, kind: 'typesafe', provider: 'typesafe', document: TYPESAFE_JUDGE },
        ]}
        readJudge={async (choice) => choice.document}
        onDocument={(next) => changed.push(next)}
        onSelect={() => undefined}
        onClose={() => undefined}
      />
    );
    const first = renderWith(bridge, dialogFor());
    let dialog = await screen.findByRole('alertdialog', { name: REFUSED_COPY.title });
    await within(dialog).findByText(REFUSED_COPY.aiLine('OpenRouter', 'Acme'));
    expect(dialog.textContent).toContain(REFUSED_COPY.noLinear('Acme'));
    expect(within(dialog).getByRole('button', { name: REFUSED_COPY.connectHere })).toBeTruthy();
    fireEvent.click(await within(dialog).findByRole('button', { name: REFUSED_COPY.enable('OpenRouter', 'Acme') }));
    await within(dialog).findByText(REFUSED_COPY.enabled('OpenRouter', 'Acme'));
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([
      { kind: 'eventsAiEnable', account: 'openrouter', tenants: ['acme'] },
    ]);
    first.unmount();
    renderWith(bridge, dialogFor());
    dialog = await screen.findByRole('alertdialog', { name: REFUSED_COPY.title });
    fireEvent.click(await within(dialog).findByRole('button', { name: REFUSED_COPY.instead('TypeSafe') }));
    await waitFor(() => expect(changed).toHaveLength(1));
    const steps = (changed[0] as { flow: { steps: Record<string, { ask: { judge: unknown } }> } }).flow.steps;
    expect(steps.ask?.ask.judge).toEqual(TYPESAFE_JUDGE);
    await within(dialog).findByText(REFUSED_COPY.nowRuns('TypeSafe'));
  });

  it('a worktree step whose route can choose a folder project is refused in Task 5.1’s words, with both ways out', async () => {
    const changed: Record<string, unknown>[] = [];
    const bridge = stepBridge(
      { state: 'plain' },
      {
        eventsProjectsList: {
          projects: [
            project('acme-site', 'acme', '/example/home/work/acme-site', 'github.com/example/acme-site'),
            project('billing', 'acme', '/example/home/work/billing', null),
          ],
        },
      },
    );
    const dialogFor = () => (
      <RefusedDialog
        document={OWNER as Record<string, unknown> as never}
        problems={[
          {
            code: 'WALL_CROSSED',
            kind: 'project',
            stepId: 'tree',
            message: 'A worktree needs a GitHub checkout, and billing is a plain folder.',
            fix: 'Take it out',
            pointer: null,
          },
        ]}
        tenant="acme"
        judges={[]}
        readJudge={async () => null}
        onDocument={(next) => changed.push(next)}
        onSelect={() => undefined}
        onClose={() => undefined}
      />
    );
    const first = renderWith(bridge, dialogFor());
    let dialog = await screen.findByRole('alertdialog', { name: REFUSED_COPY.title });
    await within(dialog).findByText(REFUSED_COPY.worktree('Which project?', 'billing'));
    expect(dialog.querySelector('[data-reason="tree"]')?.textContent).toContain('Make a worktree');
    fireEvent.click(within(dialog).getByRole('button', { name: REFUSED_COPY.takeOut('billing', 'Which project?') }));
    const taken = changed.at(-1) as { flow: { steps: Record<string, { candidates?: { projectId: string }[] }> } };
    expect(taken.flow.steps.route?.candidates?.map((each) => each.projectId)).toEqual(['acme-site']);
    await within(dialog).findByText(REFUSED_COPY.takenOut('Which project?'));
    first.unmount();
    renderWith(bridge, dialogFor());
    dialog = await screen.findByRole('alertdialog', { name: REFUSED_COPY.title });
    fireEvent.click(await within(dialog).findByRole('button', { name: REFUSED_COPY.projectFolderInstead }));
    const dropped = changed.at(-1) as {
      flow: { steps: Record<string, { in?: unknown; next?: Record<string, string> }> };
    };
    expect(dropped.flow.steps.tree).toBeUndefined();
    expect(dropped.flow.steps.start?.in).toEqual({ project: 'route' });
    // What led to the worktree now leads where the worktree went on to.
    expect(dropped.flow.steps.another?.next?.none).toBe('start');
  });

  it(
    'at the step, a worktree whose route can choose a folder project says why, and a route offers a folder project with its folder',
    DESIGNER_SLOW,
    async () => {
      const service = workflowService([OWNER], {
        version: '0.37.0',
        tenantsList: WORKFLOW_TENANTS,
        integrationShow: SESSIONS,
        eventsProjectsList: {
          projects: [
            project('acme-site', 'acme', '/example/home/work/acme-site', 'github.com/example/acme-site'),
            project('billing', 'acme', '/example/home/work/billing', null),
            project('scratch', 'acme', '/example/home/work/acme/scratch', null),
            project('reports', 'northwind', '/example/home/work/northwind/reports', 'github.com/example/reports'),
          ],
        },
      });
      Object.assign(service.bridge, { installation: async () => AT_037 });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      const tree = await select(editor, 'tree');
      await within(tree).findByText(REFUSED_COPY.worktree('Which project?', 'billing'));
      const route = await select(editor, 'route');
      // Only this workspace's projects are offered, and a folder project's candidate keeps its folder.
      expect(within(route).queryByRole('button', { name: 'reports' })).toBeNull();
      fireEvent.click(await within(route).findByRole('button', { name: 'scratch' }));
      fireEvent.click(within(editor).getByRole('button', { name: 'Save draft' }));
      await waitFor(() => expect(service.calls('eventsRuleUpdate')).toHaveLength(1));
      const saved = service.calls('eventsRuleUpdate')[0] as Extract<Call, { kind: 'eventsRuleUpdate' }>;
      const candidates = (saved.document as { flow: { steps: { route: { candidates: unknown[] } } } }).flow.steps.route
        .candidates;
      expect(candidates).toContainEqual({
        projectId: 'scratch',
        name: 'scratch',
        folders: ['/example/home/work/acme/scratch'],
        worktreeRoot: null,
      });
    },
  );

  it('a route step’s candidates keep folder kinds', () => {
    expect(routeCandidateOf(project('billing', 'acme', '/example/home/work/billing', null) as never)).toEqual({
      projectId: 'billing',
      name: 'billing',
      folders: ['/example/home/work/billing'],
      worktreeRoot: null,
    });
  });

  it(
    'the step offers Create a project from this folder; the sheet fills the folder and name, fixes the workspace, and the draft stays open',
    DESIGNER_SLOW,
    async () => {
      const service = workflowService([looseWorkflow()], {
        version: '0.37.0',
        tenantsList: WORKFLOW_TENANTS,
        eventsProjectFolder: { state: 'plain' },
        eventsProjectsList: { projects: [] },
        integrationShow: SESSIONS,
        eventsProjectAdd: (call: Call) => ({
          ...NOTES,
          tenant: 'acme',
          ...(call as Extract<Call, { kind: 'eventsProjectAdd' }>).document,
        }),
      });
      Object.assign(service.bridge, { installation: async () => AT_037 });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('loose');
      const settings = await select(editor, 'start');
      await within(settings).findByText('This folder isn’t in a project yet, so a workflow can’t work in it.');
      fireEvent.click(within(settings).getByRole('button', { name: C.createFromFolder }));
      const sheet = await screen.findByRole('dialog', { name: C.createFromFolder });
      expect(sheet.querySelector('[data-slot="sheet-folder"]')?.textContent).toBe('~/work/acme/scratch');
      expect((within(sheet).getByRole('textbox', { name: CREATE_PROJECT_COPY.name }) as HTMLInputElement).value).toBe(
        'scratch',
      );
      expect(sheet.querySelector('[data-slot="sheet-workspace"]')?.textContent).toContain('Acme');
      expect(sheet.textContent).toContain(CREATE_PROJECT_COPY.fixed);
      fireEvent.click(within(sheet).getByRole('button', { name: CREATE_PROJECT_COPY.create }));
      await waitFor(() => expect(service.calls('eventsProjectAdd')).toHaveLength(1));
      expect(service.calls('eventsProjectAdd')[0]).toMatchObject({
        tenant: 'acme',
        document: {
          projectId: 'scratch',
          name: 'scratch',
          repo: null,
          profile: '',
          hints: { senderDomains: [], slackConversations: [], people: [] },
          folders: [{ folder: SCRATCH, kind: 'folder', defaultBranch: null, worktreeRoot: null }],
        },
      });
      await within(settings).findByText(CREATE_PROJECT_COPY.created('scratch', 'Acme', '~/work/acme/scratch'));
      // The draft stays open behind it, unsaved: nothing of the workflow was stored.
      expect(screen.getByRole('region', { name: 'Edit loose' })).toBeTruthy();
      expect(service.calls('eventsRuleUpdate')).toEqual([]);
    },
  );

  it(
    'Approve… asks the workflow check first, and a wall reason opens the refusal with the step’s offer, not the approval',
    DESIGNER_SLOW,
    async () => {
      const service = workflowService([looseWorkflow()], {
        version: '0.37.0',
        tenantsList: WORKFLOW_TENANTS,
        eventsProjectFolder: { state: 'plain' },
        eventsProjectsList: { projects: [] },
        integrationShow: SESSIONS,
        eventsRuleCheck: { ok: false, problems: [folderProblem()] },
      });
      Object.assign(service.bridge, { installation: async () => AT_037 });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('loose');
      // One change, so there is a version to approve: the step's started event ticked.
      const settings = openEvents(await select(editor, 'start'));
      fireEvent.click(settings.querySelector('[data-event="started"]') as HTMLElement);
      const review = within(editor).getByRole('button', { name: 'Review and approve…' }) as HTMLButtonElement;
      await waitFor(() => expect(review.disabled).toBe(false));
      fireEvent.click(review);
      const dialog = await screen.findByRole('alertdialog', { name: REFUSED_COPY.title }, { timeout: 15_000 });
      await within(dialog).findByText(/^It names ~\/work\/acme\/scratch, which isn’t in a project\.$/u);
      expect(within(dialog).getByRole('button', { name: C.createFromFolder })).toBeTruthy();
      expect(service.calls('eventsRuleEnable')).toEqual([]);
      expect(service.calls('eventsRuleCheck')).toHaveLength(1);
    },
  );
});

function folderProblem() {
  return {
    code: 'WALL_CROSSED',
    kind: 'folder',
    stepId: 'start',
    pointer: null,
    message: 'It names /example/home/work/acme/scratch, which isn’t in a project in acme.',
    fix: 'Create a project from this folder',
  };
}

const OPENROUTER_JUDGE = { judgeId: 'jev-openrouter', version: 1, kind: 'decision-model', provider: 'openrouter' };
const TYPESAFE_JUDGE = { judgeId: 'jev-typesafe', version: 1, kind: 'typesafe', provider: 'typesafe' };

// ---------------------------------------------------------------------------------------------------------------------
// What the event service already says, now shown: a stopped workflow, adoption's Unplaced and crossings, the folders a
// session may work in, and a target or a subscriber added in its workspace.

/** A workflow in acme whose judge runs on OpenRouter. */
const ASKS = {
  ...REMINDERS,
  ruleId: 'asks',
  flow: {
    flowVersion: 1,
    start: 'ask',
    steps: {
      ask: {
        kind: 'judge',
        ask: {
          judge: { judgeId: 'jev-openrouter', version: 1, kind: 'decision-model', provider: 'openrouter' },
          question: 'Is it asking?',
          inputs: ['/text'],
        },
        next: {},
      },
    },
    limits: (OWNER as { flow: { limits: unknown } }).flow.limits,
  },
};

function stoppedRow(stopped: unknown) {
  return [{ ...(RULES[0] as Record<string, unknown>), rule_id: 'asks', version: 1, state: 'active', stopped }];
}

describe('what the event service says, shown', () => {
  it(
    'a stopped workflow says what stopped it, with its fix, then Back on. It picks up the next message.',
    DESIGNER_SLOW,
    async () => {
      let enabled = false;
      const service = workflowService([ASKS], {
        version: '0.37.0',
        tenantsList: WORKFLOW_TENANTS,
        eventsAiList: { accounts: [{ id: 'openrouter', kind: 'key', hasCredential: true, in: ['northwind'] }] },
        eventsRules: () => stoppedRow(enabled ? null : { kind: 'ai-account', step: 'ask' }),
        eventsAiEnable: () => {
          enabled = true;
          return { account: 'openrouter', in: ['northwind', 'acme'] };
        },
      });
      Object.assign(service.bridge, { installation: async () => AT_037 });
      renderApp(service.bridge, { screen: 'workflows' });
      const card = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-rule="asks"]')?.closest('li') ?? null;
        if (found === null) throw new Error('no card yet');
        return found;
      });
      await waitFor(() => expect(card.querySelector('[data-slot="rule-status"]')?.textContent).toBe(STOPPED_COPY.chip));
      await within(card).findByText(STOPPED_COPY.aiAccount('OpenRouter', 'Acme'));
      fireEvent.click(within(card).getByRole('button', { name: STOPPED_COPY.enableHere }));
      await within(card).findByText(STOPPED_COPY.backOn);
      expect(service.calls('eventsAiEnable')).toEqual([
        { kind: 'eventsAiEnable', account: 'openrouter', tenants: ['acme'] },
      ]);
      expect(card.querySelector('[data-slot="rule-status"]')?.textContent).toBe('On');
    },
  );

  it(
    'one that only waits for this Mac to move over says so, and that it starts again by itself',
    DESIGNER_SLOW,
    async () => {
      const service = workflowService([ASKS], {
        version: '0.37.0',
        tenantsList: WORKFLOW_TENANTS,
        eventsRules: stoppedRow({ kind: 'target', step: null, waitsForAdoption: true }),
      });
      Object.assign(service.bridge, { installation: async () => AT_037 });
      renderApp(service.bridge, { screen: 'workflows' });
      const card = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-rule="asks"]')?.closest('li') ?? null;
        if (found === null) throw new Error('no card yet');
        return found;
      });
      await within(card).findByText(STOPPED_COPY.waiting);
      expect(card.querySelector('[data-slot="rule-status"] [data-slot="status-mark"]')?.textContent).toBe(
        STOPPED_COPY.waitingChip,
      );
      expect(within(card).queryByRole('button', { name: STOPPED_COPY.enableHere })).toBeNull();
    },
  );

  describe('a stop whose fix is on another page goes there', () => {
    const FIND = { timeout: 30_000 };
    async function stoppedCard(stopped: unknown): Promise<HTMLElement> {
      const service = workflowService([ASKS], {
        version: '0.37.0',
        tenantsList: WORKFLOW_TENANTS,
        eventsRules: stoppedRow(stopped),
        eventsLinearList: { connections: [] },
      });
      Object.assign(service.bridge, { installation: async () => AT_037 });
      renderApp(service.bridge, { screen: 'workflows' });
      const card = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-rule="asks"]')?.closest('li') ?? null;
        if (found === null) throw new Error('no card yet');
        return found;
      }, FIND);
      await waitFor(() => {
        if (card.querySelector('[data-slot="rule-stopped"]') === null) throw new Error('no line yet');
      }, FIND);
      return card;
    }

    it('Linear: Open Linear › opens the workflow’s workspace at its Linear part', DESIGNER_SLOW, async () => {
      const card = await stoppedCard({ kind: 'linear', step: 'ask' });
      await within(card).findByText(STOPPED_COPY.why.linear?.('Acme') ?? '', {}, FIND);
      fireEvent.click(within(card).getByRole('button', { name: STOPPED_COPY.openLinear }));
      // Since 2026-11-26 the workflow's own workspace opens, with its Linear part chosen (not the all-workspaces page).
      expect(await screen.findByRole('region', { name: 'Linear' }, FIND)).toBeTruthy();
    });

    it.each(['folder', 'project'])(
      'a %s: See why › opens the workflow, where its step is fixed',
      async (kind) => {
        const card = await stoppedCard({ kind, step: 'ask' });
        fireEvent.click(within(card).getByRole('button', { name: STOPPED_COPY.seeWhy }));
        expect(await screen.findByRole('region', { name: 'Edit asks' }, FIND)).toBeTruthy();
      },
      DESIGNER_SLOW.timeout,
    );

    it.each(['lane', 'target', 'subscriber', 'chain', 'trigger-accounts'])(
      'a %s: no page fixes it, so the words stand alone',
      async (kind) => {
        const card = await stoppedCard({ kind, step: null });
        const line = card.querySelector('[data-slot="rule-stopped"]');
        expect(line?.querySelector('button')).toBeNull();
      },
      DESIGNER_SLOW.timeout,
    );
  });

  it('adoption shows Unplaced and anything that crosses', async () => {
    localStorage.removeItem(ADOPT_ANSWERED_KEY);
    localStorage.removeItem(EVENTS_ADOPT_ANSWERED_KEY);
    const bridge = wallBridge({
      tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [] },
      eventsTenantAdopt: {
        dryRun: true,
        aiAccounts: [],
        offers: [],
        jobs: [],
        linear: null,
        placed: [
          { kind: 'project', id: 'acme-site', tenant: 'acme', how: 'word' },
          { kind: 'project', id: 'scratch', tenant: 'personal', how: 'unplaced' },
          { kind: 'target', id: 'hook', tenant: 'personal', how: 'unplaced' },
          { kind: 'subscriber', id: 'northwind-feed', tenant: 'northwind', how: 'disagreed' },
        ],
        crossing: [{ ruleId: 'client-asks', kind: 'lane', step: 'give' }],
        unfinished: [],
      },
    });
    renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title });
    const unplaced = within(sheet).getByRole('list', { name: ADOPT_COPY.unplaced });
    expect([...unplaced.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
      'Project scratch',
      'Delivery target hook',
    ]);
    expect(sheet.textContent).toContain(ADOPT_COPY.placedLine(1));
    // Each one it places is a row with its workspace's chip, as the board draws it; Unplaced is a soft warning.
    const placed = (id: string) => sheet.querySelector<HTMLElement>(`[data-adopt-placed="${id}"]`);
    expect(placed('acme-site')?.querySelector('[data-slot="adopt-where"]')?.textContent).toBe('Acme');
    expect(placed('acme-site')?.textContent).toContain(ADOPT_COPY.kinds.project);
    expect(placed('northwind-feed')?.querySelector('[data-slot="adopt-where"]')?.textContent).toBe('Northwind');
    expect(placed('scratch')).toBeNull();
    expect(unplaced.closest('[data-slot="adopt-unplaced"]')?.className).toContain('bg-(--cue-warn-soft)');
    expect(sheet.querySelector('[data-adopt-disagreed="northwind-feed"]')?.textContent).toBe(
      ADOPT_COPY.disagreed('Subscriber', 'northwind-feed', 'Northwind'),
    );
    expect(sheet.querySelector('[data-adopt-crossing="client-asks"]')?.textContent).toBe(
      ADOPT_COPY.crossing('client-asks', 'a lane', 'give'),
    );
    // Something here needs a place, so the faint line that says nothing does is not drawn.
    expect(sheet.textContent).not.toContain(ADOPT_COPY.nothingElse);
    localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
    localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
  });

  it('adoption is offered for a crossing alone, or a placing alone, and reads what an older service leaves out', () => {
    const base = { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null };
    const crossing = readEventsAdopt({ ...base, crossing: [{ ruleId: 'client-asks', kind: 'folder', step: 'start' }] });
    expect(crossing === null ? null : eventsAdoptWaits(crossing)).toBe(true);
    const placed = readEventsAdopt({ ...base, placed: [{ kind: 'project', id: 'site', tenant: 'acme', how: 'word' }] });
    expect(placed === null ? null : eventsAdoptWaits(placed)).toBe(true);
    const older = readEventsAdopt(base);
    expect(older === null ? null : [older.placed, older.crossing, older.unfinished, eventsAdoptWaits(older)]).toEqual([
      [],
      [],
      [],
      false,
    ]);
  });

  it('the folder list says In Acme through a project, and a root holding several workspaces names none', async () => {
    const relayed = {
      ...SESSIONS,
      relay: {
        ...SESSIONS.relay,
        found: true,
        ready: true,
        allowedRoots: ['/example/home/work/acme', '/example/home/work'],
      },
    };
    renderSettingsAt(wallBridge({ integrationShow: relayed, judgesList: [] }), 'integrations');
    const integrations = await screen.findByRole('region', { name: 'Integrations' });
    const acme = await waitFor(() => {
      const found = integrations.querySelector<HTMLElement>('[data-session-folder="/example/home/work/acme"]');
      if (found === null || !(found.textContent ?? '').includes('In Acme')) throw new Error('not drawn yet');
      return found;
    });
    // A row is its folder and its chip: what a folder allows is in Settings' help (screen text design T1).
    expect(acme.querySelector('[data-slot="row-say"]')).toBeNull();
    const work = integrations.querySelector<HTMLElement>('[data-session-folder="/example/home/work"]');
    expect(work?.textContent).toContain(INTEGRATIONS_COPY.several);
    expect(work?.querySelector('[data-slot="row-say"]')?.textContent).toContain(
      INTEGRATIONS_COPY.holdsSeveral('Acme, Northwind and Personal'),
    );
    expect(work?.textContent).not.toMatch(/In (Acme|Northwind|Personal)/u);
    // Claude Stream decides them here: a hint beside the list's name says so.
    expect(within(integrations).getByRole('button', { name: INTEGRATIONS_COPY.whoDecides })).toBeTruthy();
    expect(INTEGRATIONS_HELP.lines.join(' ')).toContain('A session you open yourself keeps access to everything.');
  });

  it('a new subscriber is added in the workspace the person chooses', async () => {
    // Subscribers show in All: one names no account to filter by. With several workspaces, the person chooses one.
    const bridge = wallBridge({ eventsSubscribersList: [], eventsSubscriberAdd: { subscriberId: 'ops-board' } });
    // Who gets events is the workspace's Event subscribers now (screens rework design §4); the link that named it lands
    // there.
    askFor({ screen: 'deliveries', tab: 'who' });
    renderApp(bridge, { screen: 'workspace' });
    await screen.findByRole('region', { name: 'Event subscribers' });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a subscriber…' }));
    const form = await screen.findByRole('dialog', { name: 'Add an event subscriber' });
    const next = () => fireEvent.click(within(form).getByRole('button', { name: 'Next' }));
    // Which workspace first, in All among several: Next waits for the answer.
    expect((within(form).getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(form).getByRole('radio', { name: /^Northwind/ }));
    next();
    fireEvent.click(form.querySelector('[data-choice="sse"]') as HTMLElement);
    next();
    fireEvent.change(within(form).getByRole('textbox', { name: 'Its namespaces' }), { target: { value: 'northwind' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'What it receives' }), {
      target: { value: 'northwind.*.*.*' },
    });
    next();
    fireEvent.change(within(form).getByRole('textbox', { name: 'Its name' }), { target: { value: 'ops-board' } });
    next();
    fireEvent.change(within(form).getByRole('textbox', { name: 'The pages that may connect' }), {
      target: { value: 'http://localhost:3000' },
    });
    const add = within(form).getByRole('button', { name: 'Add it' }) as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(callsOf(bridge, 'eventsSubscriberAdd')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsSubscriberAdd')[0]?.tenant).toBe('northwind');
  });

  it('a new target says the workflow’s workspace, and a refusal for one with none is said in plain words', async () => {
    const asked: Call[] = [];
    const bridge = {
      cli: async (call: Call) => {
        asked.push(call);
        if (call.kind === 'eventsTargetsList') return { status: 'ok', exit: 0, data: [] } as const;
        if (call.kind === 'eventsTargetAdd')
          return {
            status: 'failed',
            exit: 1,
            code: 'CLI_FAILED',
            message: 'the target hook is from before workspaces: workspace adopt places it',
            hint: null,
          } as const;
        return { status: 'ok', exit: 0, data: {} } as const;
      },
    };
    const document = {
      ...REMINDERS,
      targets: [{ targetId: 'hook', version: 1, kind: 'webhook', url: 'https://hooks.example/a' }],
    } as never;
    const outcome = await saveWorkflow(bridge, {
      isNew: true,
      ruleId: 'reminders',
      document,
      known: new Map(),
      tenant: 'acme',
    });
    expect(asked.find((call) => call.kind === 'eventsTargetAdd')).toMatchObject({
      kind: 'eventsTargetAdd',
      tenant: 'acme',
    });
    expect(outcome).toEqual({ ok: false, problem: ITEM_REFUSAL_COPY.fromBefore('Its delivery target', 'hook') });
  });

  it('ITEM_NOT_FOUND and ITEM_NOT_PLACED are said in plain words; any other refusal as written', () => {
    expect(plainItemRefusal('there is no subscriber feed to update: subscriber add makes one, in its workspace')).toBe(
      ITEM_REFUSAL_COPY.gone('The subscriber', 'feed'),
    );
    expect(plainItemRefusal('the target hook would now reach somewhere: target add says in which workspace')).toBe(
      ITEM_REFUSAL_COPY.dryRunOnly('Its delivery target', 'hook'),
    );
    expect(plainItemRefusal('the subscriber feed is from before workspaces: workspace adopt places it')).toBe(
      ITEM_REFUSAL_COPY.fromBefore('The subscriber', 'feed'),
    );
    expect(plainItemRefusal('the target hook is in another workspace: make it again in this one')).toBe(
      'the target hook is in another workspace: make it again in this one',
    );
    for (const words of [
      ITEM_REFUSAL_COPY.gone('The subscriber', 'feed'),
      ITEM_REFUSAL_COPY.dryRunOnly('Its delivery target', 'hook'),
      ITEM_REFUSAL_COPY.fromBefore('The subscriber', 'feed'),
    ])
      expect(words).not.toMatch(/adopt|subscriber add|target add/u);
  });
});
