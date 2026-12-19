/*
 * Projects (0.36.0, plan F2, spec §8, §11.2): the repositories found on this Mac, their folders, the agent windows
 * working in them, a profile and hints, the person's alone. Add a project… is folder first (the owner, 2026-11-14): the
 * folder chosen is read, and what it is says what is made; the profile and the hints change at once; Remove asks first.
 * Projects need the event service, from 0.36.0. Every answer is a fixture; nothing scans a real disk.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Call, Installation } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { ADD_PROJECT_COPY } from '../screens/projects/AddProject.tsx';
import { gitOfFolder, shortRepo } from '../screens/projects/folder-git.ts';
import { isKeptFolder, keptFolderShown, keptParentOf } from '../screens/projects/kept-folder.ts';
import { PROJECTS_COPY } from '../screens/projects/shared.tsx';
import { readScan } from '../workflows/types.ts';
import {
  cliKinds,
  createFakeBridge,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  type Fixture,
  failed,
  RECENT_SESSIONS,
} from './fake-bridge.ts';
import projectScan from './fixtures/project-scan.v036.json';
import projectsFixture from './fixtures/projects-list.v036.json';
import { renderApp } from './render.tsx';

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

/** Every product at 0.36.0: core with the activity log, and the event service with projects. */
const INSTALLATION: Installation = { ...EXAMPLE_INSTALLATION, version: '0.36.0' };

function bridgeAt(events: string, fixtures: Partial<Record<Call['kind'], Fixture>> = {}, installation = INSTALLATION) {
  return createFakeBridge(
    { installation: async () => installation },
    {
      version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? events : '0.36.0'),
      activitySessions: RECENT_SESSIONS,
      ...fixtures,
    },
  );
}

const callsOf = (bridge: FakeBridge, kind: Call['kind']): Call[] =>
  bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Call);

/** A project's row in the list (sub-navigation design: short rows). */
/** A project's row, in the list's column beside the page (2026-11-13: a list and its detail). */
async function projectCard(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-slot="screen-list"] li[data-project="${name}"]`);
    if (found === null) throw new Error(`no row for ${name}`);
    return found;
  });
}

/** What an element shows, without what is said only to a screen reader. */
function seen(element: HTMLElement): string {
  const copy = element.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return copy.textContent ?? '';
}

/** A project's page, open beside the list: opened from its row unless it is the one open already. */
async function projectPage(name: string): Promise<HTMLElement> {
  const row = await projectCard(name);
  if (!row.hasAttribute('data-current'))
    fireEvent.click(within(row).getByRole('button', { name: PROJECTS_COPY.openLabel(name) }));
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-slot="project-page"][data-project="${name}"]`);
    if (found === null) throw new Error(`no page for ${name}`);
    return found;
  });
}

describe('What a folder chosen is, as git says (folder first)', () => {
  const scan = (repos: unknown[], skipped: unknown[] = []) => readScan({ roots: ['/x'], repos, skipped });
  it('a checkout and a worktree are said by the scan rooted at them; a link to one is still it; a folder only holding one is not', () => {
    const checkout = { folder: '/example/home/work/site', kind: 'checkout', defaultBranch: 'main' };
    const worktree = { folder: '/example/home/work/site-wt/fix', kind: 'worktree', defaultBranch: null };
    const both = scan([{ repo: 'github.com/example/site', known: null, folders: [checkout, worktree] }]);
    expect(gitOfFolder(both, '/example/home/work/site')).toEqual({
      state: 'ready',
      repo: 'github.com/example/site',
      kind: 'checkout',
      branch: 'main',
      unsafe: null,
    });
    expect(gitOfFolder(both, '/example/home/work/site-wt/fix')).toMatchObject({ kind: 'worktree', branch: null });
    // Chosen by another spelling of its path: its one checkout.
    const one = scan([{ repo: 'github.com/example/site', known: null, folders: [checkout] }]);
    expect(gitOfFolder(one, '/link/to/site')).toMatchObject({ repo: 'github.com/example/site', kind: 'checkout' });
    // A plain folder that holds a checkout further down is no checkout itself.
    const held = scan([
      {
        repo: 'github.com/example/site',
        known: null,
        folders: [{ folder: '/example/home/work/site', kind: 'checkout', defaultBranch: 'main' }],
      },
    ]);
    expect(gitOfFolder(held, '/example/home/work')).toMatchObject({ repo: null, kind: null });
    // A repository whose own config names a program: the key and its scope, never a repository to add.
    const unsafe = scan(
      [],
      [{ folder: '/example/home/work/booking', reason: 'unsafe-config', key: 'core.fsmonitor', scope: 'local' }],
    );
    expect(gitOfFolder(unsafe, '/example/home/work/booking')).toMatchObject({
      repo: null,
      unsafe: { key: 'core.fsmonitor', scope: 'local' },
    });
    expect(shortRepo('github.com/example/site')).toBe('example/site');
  });
});

describe('The folder Agent Comms keeps for a project with none of its own', () => {
  it('is right inside ~/Agent Comms/Projects; its parent is what Allow allows', () => {
    const home = '/example/home';
    expect(keptFolderShown('garden')).toBe('~/Agent Comms/Projects/garden');
    expect(isKeptFolder('/example/home/Agent Comms/Projects/garden', home)).toBe(true);
    expect(isKeptFolder('/example/home/Agent Comms/Projects/garden', '/example/home/')).toBe(true);
    for (const folder of [
      '/example/home/Agent Comms/Projects',
      '/example/home/Agent Comms/Projects/',
      '/example/home/Agent Comms/Projects/garden/beds',
      '/example/home/Agent Comms/garden',
      '/example/home/work/garden',
      '/elsewhere/Agent Comms/Projects/garden',
    ])
      expect(isKeptFolder(folder, home), folder).toBe(false);
    expect(isKeptFolder('/example/home/Agent Comms/Projects/garden', null)).toBe(false);
    expect(keptParentOf('/example/home/Agent Comms/Projects/garden')).toBe('/example/home/Agent Comms/Projects');
  });
});

describe('Projects', () => {
  it('lists each project in a calm row, the first open beside the list: Overview · Routing, its folders, its sessions', async () => {
    renderApp(bridgeAt('0.36.0'), { screen: 'projects' });
    const row = await projectCard('acme-site');
    expect(row.querySelector('[data-slot="row-meta"]')?.textContent).toBe('example/acme-site');
    // A ready project's row says nothing of how it stands (L4).
    expect(row.querySelector('[data-slot="row-state"]')).toBeNull();
    // Beside the list, the first project is open until another is picked (board: Ready).
    const page = await projectPage('acme-site');
    expect(row.hasAttribute('data-current')).toBe(true);
    expect(page.querySelector('[data-slot="project-where"]')?.textContent).toBe('GitHub example/acme-site');
    const tabs = within(page).getByRole('tablist', { name: PROJECTS_COPY.tabsLabel });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Overview', 'Routing']);
    const folders = within(page).getByRole('region', { name: PROJECTS_COPY.folders });
    expect(folders.textContent).toContain('~/work/acme-site');
    expect(folders.textContent).toContain('Checkout · worktrees start from main');
    expect(folders.textContent).toContain('~/work/acme-site-wt/ac-acme-123');
    expect(folders.textContent).toContain('Worktree');
    // + Add is on the list's title row (L2).
    expect(
      screen.getByRole('button', { name: PROJECTS_COPY.addLabel }).closest('[data-slot="screen-list"]'),
    ).not.toBeNull();
  });

  it('Working now: Claude Stream’s sessions, Working or Idle, and the activity log’s, each opening in Activity', async () => {
    renderApp(bridgeAt('0.36.0'), { screen: 'projects' });
    const page = await projectPage('acme-site');
    const working = within(page).getByRole('region', { name: PROJECTS_COPY.working });
    await waitFor(() => expect(working.querySelectorAll('[data-slot="working-session"]')).toHaveLength(2));
    const [busy, idle] = [...working.querySelectorAll<HTMLElement>('[data-slot="working-session"]')];
    expect(busy?.textContent).toContain('ac-acme-123');
    expect(busy?.textContent).toContain('Working');
    expect(idle?.textContent).toContain('main checkout');
    expect(idle?.textContent).toContain('Idle');
    // The idle one is the activity log's session in the same folder: it opens there.
    expect(idle?.tagName).toBe('BUTTON');
    expect(idle?.getAttribute('aria-label')).toBe(PROJECTS_COPY.openSession('main checkout'));
    // No raw session ids on screen (W1).
    expect(working.textContent).not.toMatch(/sess_|3f9a1c2e/u);
  });

  it('on a Mac, each of a project’s folders has Open its folder, which asks Finder for it as the read gave it', async () => {
    platform.mac = true;
    try {
      const bridge = bridgeAt('0.36.0');
      renderApp(bridge, { screen: 'projects' });
      const page = await projectPage('acme-site');
      const folders = within(page).getByRole('region', { name: PROJECTS_COPY.folders });
      const buttons = within(folders).getAllByRole('button', { name: PROJECTS_COPY.openFolder });
      expect(buttons).toHaveLength(2);
      fireEvent.click(buttons[1] as HTMLElement);
      await waitFor(() =>
        expect(bridge.calls.filter((call) => call.command === 'revealFolder')).toEqual([
          { command: 'revealFolder', args: '/example/home/work/acme-site-wt/ac-acme-123' },
        ]),
      );
    } finally {
      platform.mac = false;
    }
  });

  it('off a Mac, a project’s folders have no Open its folder', async () => {
    renderApp(bridgeAt('0.36.0'), { screen: 'projects' });
    const page = await projectPage('acme-site');
    const folders = within(page).getByRole('region', { name: PROJECTS_COPY.folders });
    expect(within(folders).queryByRole('button', { name: PROJECTS_COPY.openFolder })).toBeNull();
  });

  it('a row says when its project was last worked in, from the activity log’s 30 days; Working now keeps the last day', async () => {
    const project = projectsFixture.projects[0] as (typeof projectsFixture.projects)[number];
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000 - 60_000).toISOString();
    const logged = {
      ...(RECENT_SESSIONS.sessions[1] as (typeof RECENT_SESSIONS.sessions)[number]),
      folder: '/example/home/work/acme-site',
      folderShown: '~/work/acme-site',
      lastSeen: twoDaysAgo,
    };
    const bridge = bridgeAt('0.36.0', {
      // No session of Claude Stream's: what the row says is the activity log's alone.
      eventsProjectsList: { projects: [{ ...project, sessions: [] }] },
      activitySessions: { since: null, sessions: [logged] },
    });
    renderApp(bridge, { screen: 'projects' });
    const row = await projectCard('acme-site');
    await waitFor(() => expect(row.querySelector('time')?.textContent).toBe('2 d'));
    expect(callsOf(bridge, 'activitySessions')).toContainEqual({ kind: 'activitySessions', since: '30d' });
    // Two days ago is not now: its page's Working now has none.
    const page = await projectPage('acme-site');
    const working = within(page).getByRole('region', { name: PROJECTS_COPY.working });
    expect(working.querySelectorAll('[data-slot="working-session"]')).toHaveLength(0);
    expect(working.textContent).toContain(PROJECTS_COPY.noSession);
  });

  it('a project at the home folder holds only what no other project does: Working now leaves out another project’s sessions', async () => {
    const project = projectsFixture.projects[0] as (typeof projectsFixture.projects)[number];
    const home = {
      ...project,
      projectId: 'requests',
      name: 'requests',
      repo: null,
      folders: [{ folder: '/example/home', kind: 'folder', defaultBranch: null, worktreeRoot: null }],
      sessions: [],
    };
    const now = new Date(Date.now() - 60_000).toISOString();
    const base = RECENT_SESSIONS.sessions[1] as (typeof RECENT_SESSIONS.sessions)[number];
    const at = (key: string, folder: string) => ({
      ...base,
      key,
      folder,
      folderShown: folder.replace('/example/home', '~'),
      lastSeen: now,
    });
    const bridge = bridgeAt('0.36.0', {
      eventsProjectsList: { projects: [{ ...project, sessions: [] }, home] },
      activitySessions: {
        since: null,
        sessions: [
          at('aaaaaaaaaaaaaaaa', '/example/home/work/acme-site/apps'),
          at('bbbbbbbbbbbbbbbb', '/example/home/work/acme-site-wt/ac-acme-123'),
          at('cccccccccccccccc', '/example/home/Desktop/notes'),
        ],
      },
    });
    renderApp(bridge, { screen: 'projects' });
    const page = await projectPage('requests');
    const working = within(page).getByRole('region', { name: PROJECTS_COPY.working });
    await waitFor(() => expect(working.querySelectorAll('[data-slot="working-session"]')).toHaveLength(1));
    expect(working.textContent).toContain('notes');
    expect(working.textContent).not.toContain('apps');
    expect(working.textContent).not.toContain('ac-acme-123');
  });

  it('a link that names a project and Routing opens there; its hints are names, never ids', async () => {
    askFor({ screen: 'projects', project: 'acme-site', part: 'hints' });
    renderApp(
      bridgeAt('0.36.0', {
        slackChannels: { channels: [{ id: 'C0123ABCD', name: 'acme-site', memberCount: 14 }], complete: true },
      }),
      { screen: 'projects' },
    );
    const page = await projectPage('acme-site');
    expect(within(page).getByRole('tab', { name: PROJECTS_COPY.routing }).getAttribute('aria-selected')).toBe('true');
    const hints = within(page).getByRole('region', { name: PROJECTS_COPY.goesStraight });
    expect(hints.querySelector('[data-hints="senderDomains"]')?.textContent).toBe('acme.example');
    const profile = within(page).getByRole('region', { name: PROJECTS_COPY.whatItIs });
    expect(profile.textContent).toContain('The Acme site: its pages and its booking form.');
    expect(profile.textContent).toContain('Written by you');
  });

  it('a Slack hint is named by Slack, and a person a hint names by their Slack id by their name, the id on hover', async () => {
    const project = projectsFixture.projects[0] as (typeof projectsFixture.projects)[number];
    const named = {
      ...project,
      tenant: 'acme',
      hints: { ...project.hints, people: ['U0EXAMPLE1', 'jo@acme.example'] },
    };
    const bridge = createFakeBridge(
      { installation: async () => ({ ...INSTALLATION, version: '0.37.0' }) },
      {
        version: '0.37.0',
        activitySessions: RECENT_SESSIONS,
        tenantsList: [
          {
            word: 'acme',
            label: 'Acme',
            implied: false,
            hasProfile: false,
            accounts: [{ name: 'acme/slack', id: 'acme/slack', platform: 'slack' }],
            jobs: {},
          },
        ],
        integrationShow: {
          integration: 'agent-sessions',
          settings: { allowedFolders: ['/example/home/work'] },
          relay: { found: false },
        },
        eventsProjectsList: { projects: [named] },
        searchPeople: { people: [] },
        slackChannels: (call: Call) => ({
          channels: (call as Extract<Call, { kind: 'slackChannels' }>).ids.includes('C0123ABCD')
            ? [{ id: 'C0123ABCD', name: 'acme-site', memberCount: 14 }]
            : [],
          complete: true,
        }),
        slackChannelList: {
          channels: [
            { id: 'C0123ABCD', name: 'acme-site', memberCount: 14 },
            { id: 'C0LAUNCH01', name: 'acme-launch', memberCount: 9 },
            { id: 'D0DIRECT01', isIm: true, withUserId: 'U0EXAMPLE1' },
          ],
          complete: true,
        },
        slackPeople: (call: Call) => ({
          people: (call as Extract<Call, { kind: 'slackPeople' }>).ids.includes('U0EXAMPLE1')
            ? [{ id: 'U0EXAMPLE1', displayName: { text: 'Mira Example' } }]
            : [],
          complete: true,
        }),
      },
    );
    askFor({ screen: 'projects', project: 'acme-site', part: 'routing' });
    renderApp(bridge, { screen: 'projects' });
    const page = await projectPage('acme-site');
    const hints = within(page).getByRole('region', { name: PROJECTS_COPY.goesStraight });
    const slack = hints.querySelector('[data-hints="slackConversations"]') as HTMLElement;
    await waitFor(() => expect(seen(slack)).toBe('#acme-site'));
    expect(callsOf(bridge, 'slackChannels')).toEqual([
      { kind: 'slackChannels', workspace: 'acme/slack', ids: ['C0123ABCD'] },
    ]);
    const people = hints.querySelector('[data-hints="people"]') as HTMLElement;
    const person = await within(people).findByText('Mira Example');
    expect(person.closest('[data-part="person"]')?.getAttribute('title')).toBe('U0EXAMPLE1');
    expect(people.textContent).toContain('jo@acme.example');
    expect(hints.textContent).not.toMatch(/U0EXAMPLE1|C0123ABCD/u);

    // Editing: chips, each with ×; a Slack conversation picked by name from the account's conversations.
    expect(callsOf(bridge, 'slackChannelList')).toEqual([]);
    fireEvent.click(
      within(hints).getByRole('button', { name: `${PROJECTS_COPY.edit}: ${PROJECTS_COPY.goesStraight}` }),
    );
    fireEvent.click(within(hints).getByRole('button', { name: PROJECTS_COPY.addHint('Slack') }));
    const list = await screen.findByRole('listbox', { name: PROJECTS_COPY.conversations });
    const launch = await within(list).findByRole('option', { name: /acme-launch/u });
    expect(
      within(list)
        .getByRole('option', { name: /acme-site/u })
        .getAttribute('aria-selected'),
    ).toBe('true');
    // A direct message is no conversation to route by.
    expect(within(list).queryAllByRole('option')).toHaveLength(2);
    expect(launch.textContent).toContain('Acme · 9 people');
    fireEvent.click(launch);
    fireEvent.click(within(hints).getByRole('button', { name: PROJECTS_COPY.save }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectUpdate')).toHaveLength(1));
    const document = (callsOf(bridge, 'eventsProjectUpdate')[0] as Extract<Call, { kind: 'eventsProjectUpdate' }>)
      .document as { hints: unknown };
    expect(document.hints).toEqual({
      senderDomains: ['acme.example'],
      slackConversations: ['C0123ABCD', 'C0LAUNCH01'],
      people: ['U0EXAMPLE1', 'jo@acme.example'],
    });
    expect(callsOf(bridge, 'slackChannelList')).toEqual([{ kind: 'slackChannelList', workspace: 'acme/slack' }]);
  });

  it('a sender domain is typed as a domain, and a chip’s × takes it away; Save sends the whole document', async () => {
    const bridge = bridgeAt('0.36.0');
    askFor({ screen: 'projects', project: 'acme-site', part: 'routing' });
    renderApp(bridge, { screen: 'projects' });
    const page = await projectPage('acme-site');
    const hints = within(page).getByRole('region', { name: PROJECTS_COPY.goesStraight });
    fireEvent.click(
      within(hints).getByRole('button', { name: `${PROJECTS_COPY.edit}: ${PROJECTS_COPY.goesStraight}` }),
    );
    fireEvent.click(within(hints).getByRole('button', { name: PROJECTS_COPY.addHint('Senders') }));
    const field = await screen.findByRole('textbox', { name: PROJECTS_COPY.domain });
    fireEvent.change(field, { target: { value: 'not a domain' } });
    expect(await screen.findByText(PROJECTS_COPY.domainWrong)).toBeTruthy();
    fireEvent.change(field, { target: { value: 'Northwind.example' } });
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    await within(hints).findByText('northwind.example');
    fireEvent.click(
      within(hints).getAllByRole('button', { name: PROJECTS_COPY.removeHint('Senders') })[0] as HTMLElement,
    );
    fireEvent.click(within(hints).getByRole('button', { name: PROJECTS_COPY.save }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectUpdate')).toHaveLength(1));
    const document = (callsOf(bridge, 'eventsProjectUpdate')[0] as Extract<Call, { kind: 'eventsProjectUpdate' }>)
      .document as { hints: { senderDomains: string[] }; profile: string; folders: unknown[] };
    expect(document.hints.senderDomains).toEqual(['northwind.example']);
    expect(document.profile).toBe('The Acme site: its pages and its booking form.');
    expect(document.folders).toHaveLength(2);
  });

  it('what it is changes at once, as a whole document, and one past 2,000 characters is refused before anything is asked', async () => {
    const bridge = bridgeAt('0.36.0');
    askFor({ screen: 'projects', project: 'acme-site', part: 'routing' });
    renderApp(bridge, { screen: 'projects' });
    const page = await projectPage('acme-site');
    const profile = within(page).getByRole('region', { name: PROJECTS_COPY.whatItIs });
    fireEvent.click(within(profile).getByRole('button', { name: `${PROJECTS_COPY.edit}: ${PROJECTS_COPY.whatItIs}` }));
    fireEvent.change(within(profile).getByRole('textbox'), { target: { value: 'x'.repeat(2_001) } });
    expect((within(profile).getByRole('button', { name: PROJECTS_COPY.save }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.change(within(profile).getByRole('textbox'), { target: { value: 'The Acme site and its invoices.' } });
    fireEvent.click(within(profile).getByRole('button', { name: PROJECTS_COPY.save }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectUpdate')).toHaveLength(1));
    expect(
      (callsOf(bridge, 'eventsProjectUpdate')[0] as Extract<Call, { kind: 'eventsProjectUpdate' }>).document,
    ).toMatchObject({
      projectId: 'acme-site',
      profile: 'The Acme site and its invoices.',
      hints: { senderDomains: ['acme.example'], slackConversations: ['C0123ABCD'], people: ['@jo'] },
    });
  });

  it("Add a folder…, on a project's Overview, takes another checkout or worktree of its repository, as git says", async () => {
    const other = '/example/home/work/acme-site-2';
    const scan = (call: Call) =>
      (call as Extract<Call, { kind: 'eventsProjectScan' }>).roots[0] === other
        ? {
            roots: [other],
            repos: [
              {
                repo: 'github.com/example/acme-site',
                known: 'acme-site',
                folders: [{ folder: other, kind: 'worktree', defaultBranch: null }],
              },
            ],
            skipped: [],
          }
        : projectScan;
    let chosen = '/example/home/code/billing-tool';
    const bridge = bridgeAt('0.36.0', { eventsProjectScan: scan });
    Object.assign(bridge, { pickFolder: async () => chosen });
    renderApp(bridge, { screen: 'projects' });
    const page = await projectPage('acme-site');
    const folders = within(page).getByRole('region', { name: PROJECTS_COPY.folders });
    // A checkout of another repository is not one of its folders.
    fireEvent.click(within(folders).getByRole('button', { name: PROJECTS_COPY.addFolder }));
    expect(await within(page).findByText(PROJECTS_COPY.notCheckoutOf('example/acme-site'))).toBeTruthy();
    expect(callsOf(bridge, 'eventsProjectUpdate')).toEqual([]);
    chosen = other;
    fireEvent.click(within(folders).getByRole('button', { name: PROJECTS_COPY.addFolder }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectUpdate')).toHaveLength(1));
    const document = (callsOf(bridge, 'eventsProjectUpdate')[0] as Extract<Call, { kind: 'eventsProjectUpdate' }>)
      .document as { folders: unknown[] };
    expect(document.folders).toHaveLength(3);
    expect(document.folders[2]).toEqual({ folder: other, kind: 'worktree', defaultBranch: null, worktreeRoot: null });
  });

  it('Add a project is a journey: a checkout chosen is read, ticked with what it is, and only its name is asked', async () => {
    const bridge = bridgeAt('0.36.0');
    Object.assign(bridge, { pickFolder: async () => '/example/home/code/billing-tool' });
    renderApp(bridge, { screen: 'projects' });
    fireEvent.click(await screen.findByRole('button', { name: PROJECTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_PROJECT_COPY.title });
    expect(within(dialog).getByText('Step 1 of 2')).toBeTruthy();
    // Nothing is scanned, listed or typed before a folder is chosen; an event service before folder projects offers
    // only a folder of its own.
    expect(callsOf(bridge, 'eventsProjectScan')).toEqual([]);
    expect(within(dialog).queryAllByRole('textbox')).toEqual([]);
    expect(within(dialog).queryByRole('button', { name: new RegExp(ADD_PROJECT_COPY.none) })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(ADD_PROJECT_COPY.choose) }));
    await within(dialog).findByText('Step 2 of 2');
    const done = await waitFor(() => {
      const found = dialog.querySelector<HTMLElement>('[data-done="own"]');
      if (found === null || !found.textContent?.includes('main')) throw new Error('not ticked yet');
      return found;
    });
    // The folder from Home, never ~ (board `activity-1117.html`, 2026-11-17).
    expect(done.textContent).toContain('Home › code › billing-tool · GitHub example/billing-tool · main');
    expect(callsOf(bridge, 'eventsProjectScan')).toEqual([
      { kind: 'eventsProjectScan', roots: ['/example/home/code/billing-tool'] },
    ]);
    const name = within(dialog).getByRole('textbox', { name: ADD_PROJECT_COPY.name }) as HTMLInputElement;
    expect(name.value).toBe('billing-tool');
    const add = within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectAdd')[0]).toEqual({
      kind: 'eventsProjectAdd',
      document: {
        projectId: 'billing-tool',
        name: 'billing-tool',
        repo: 'github.com/example/billing-tool',
        profile: '',
        hints: { senderDomains: [], slackConversations: [], people: [] },
        folders: [
          { folder: '/example/home/code/billing-tool', kind: 'checkout', defaultBranch: 'main', worktreeRoot: null },
        ],
      },
    });
    // It ends where the project now lives: the list read again, the journey closed.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ADD_PROJECT_COPY.title })).toBeNull());
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectsList').length).toBeGreaterThanOrEqual(2));
  });

  it('Add a project says a worktree is one, and adds it as a worktree', async () => {
    const worktree = '/example/home/code/billing-tool/.claude/worktrees/fix-1';
    const bridge = bridgeAt('0.36.0');
    Object.assign(bridge, { pickFolder: async () => worktree });
    renderApp(bridge, { screen: 'projects' });
    fireEvent.click(await screen.findByRole('button', { name: PROJECTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_PROJECT_COPY.title });
    fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(ADD_PROJECT_COPY.choose) }));
    await waitFor(() =>
      expect(dialog.querySelector('[data-done="own"]')?.textContent).toContain(
        ADD_PROJECT_COPY.worktree('github.com/example/billing-tool'),
      ),
    );
    const add = within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
    expect(
      (callsOf(bridge, 'eventsProjectAdd')[0] as Extract<Call, { kind: 'eventsProjectAdd' }>).document.folders,
    ).toEqual([{ folder: worktree, kind: 'worktree', defaultBranch: null, worktreeRoot: null }]);
  });

  it("Add a project says when the folder's repository's own config names a program, with the key, and adds nothing", async () => {
    const scan = JSON.parse(JSON.stringify(projectScan)) as { skipped: unknown[] };
    scan.skipped.push({
      folder: '/example/home/work/booking',
      reason: 'unsafe-config',
      key: 'filter.x.process',
      scope: 'local',
    });
    const bridge = bridgeAt('0.36.0', { eventsProjectScan: scan });
    Object.assign(bridge, { pickFolder: async () => '/example/home/work/booking' });
    renderApp(bridge, { screen: 'projects' });
    fireEvent.click(await screen.findByRole('button', { name: PROJECTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_PROJECT_COPY.title });
    fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(ADD_PROJECT_COPY.choose) }));
    await within(dialog).findByText(ADD_PROJECT_COPY.unsafe('filter.x.process', 'local'));
    expect(within(dialog).getByText(ADD_PROJECT_COPY.cannot)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: ADD_PROJECT_COPY.add })).toBeNull();
    expect(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.chooseAnother })).toBeTruthy();
  });

  it('Add a project with an event service before folder projects takes only a checkout', async () => {
    const bridge = bridgeAt('0.36.0');
    Object.assign(bridge, { pickFolder: async () => '/example/home/notes' });
    renderApp(bridge, { screen: 'projects' });
    fireEvent.click(await screen.findByRole('button', { name: PROJECTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_PROJECT_COPY.title });
    fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(ADD_PROJECT_COPY.choose) }));
    await within(dialog).findByText(ADD_PROJECT_COPY.onlyCheckout);
    expect(within(dialog).queryByRole('button', { name: ADD_PROJECT_COPY.add })).toBeNull();
  });

  it('a checkout of a repository a project here already has offers to add the folder to it, or to open it', async () => {
    const other = '/example/home/work/acme-site-2';
    const bridge = bridgeAt('0.36.0', {
      eventsProjectScan: {
        roots: [other],
        repos: [
          {
            repo: 'github.com/example/acme-site',
            known: 'acme-site',
            folders: [{ folder: other, kind: 'checkout', defaultBranch: 'main' }],
          },
        ],
        skipped: [],
      },
    });
    Object.assign(bridge, { pickFolder: async () => other });
    renderApp(bridge, { screen: 'projects' });
    fireEvent.click(await screen.findByRole('button', { name: PROJECTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_PROJECT_COPY.title });
    fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(ADD_PROJECT_COPY.choose) }));
    await within(dialog).findByText(ADD_PROJECT_COPY.already('acme-site'));
    // Nothing asks for a name: it is not a new project.
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(
      within(dialog)
        .getByRole('radio', { name: new RegExp(ADD_PROJECT_COPY.addTo('acme-site')) })
        .getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.addFolder }));
    await waitFor(() => expect(callsOf(bridge, 'eventsProjectUpdate')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsProjectAdd')).toEqual([]);
    const document = (callsOf(bridge, 'eventsProjectUpdate')[0] as Extract<Call, { kind: 'eventsProjectUpdate' }>)
      .document as { folders: unknown[] };
    expect(document.folders[2]).toEqual({ folder: other, kind: 'checkout', defaultBranch: 'main', worktreeRoot: null });
    expect(await screen.findByText(`acme-site now uses ~/work/acme-site-2.`)).toBeTruthy();
  });

  it('with no project, one empty state in the page holds Add a project…, and nothing stands beside an empty list', async () => {
    renderApp(bridgeAt('0.36.0', { eventsProjectsList: { projects: [] } }), { screen: 'projects' });
    const empty = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="page-empty"]');
      if (found === null) throw new Error('no empty state');
      return found;
    });
    expect(within(empty).getByText(PROJECTS_COPY.empty)).toBeTruthy();
    expect(document.querySelector('[data-slot="list-detail-list"]')).toBeNull();
    expect(screen.queryByText(PROJECTS_COPY.nothingOpen)).toBeNull();
    // Its one way to add the first: the title row has none while the list is empty.
    expect(screen.queryByRole('button', { name: PROJECTS_COPY.addLabel })).toBeNull();
    fireEvent.click(within(empty).getByRole('button', { name: PROJECTS_COPY.addFirst }));
    expect(await screen.findByRole('dialog', { name: ADD_PROJECT_COPY.title })).toBeTruthy();
  });

  it('while the list is read, skeleton rows shaped like its rows; a list that fails says so, with Try again', async () => {
    let fail = true;
    const bridge = bridgeAt('0.36.0');
    const answer = bridge.cli.bind(bridge);
    Object.assign(bridge, {
      cli: async (call: Call) =>
        call.kind === 'eventsProjectsList' && fail
          ? failed('IO', 'the projects store could not be opened')
          : answer(call),
    });
    renderApp(bridge, { screen: 'projects' });
    const error = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="page-error"]');
      if (found === null) throw new Error('no error state');
      return found;
    });
    expect(error.textContent).toContain(PROJECTS_COPY.unreadable);
    expect(error.textContent).toContain('the projects store could not be opened');
    fail = false;
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));
    await projectCard('acme-site');
  });

  it("Remove…, in the project's ⋯, asks first, then removes at once", async () => {
    const bridge = bridgeAt('0.36.0');
    renderApp(bridge, { screen: 'projects' });
    const page = await projectPage('acme-site');
    fireEvent.click(within(page).getByRole('button', { name: PROJECTS_COPY.more('acme-site') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(callsOf(bridge, 'eventsProjectRemove')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsProjectRemove')).toEqual([{ kind: 'eventsProjectRemove', projectId: 'acme-site' }]),
    );
  });

  it('a long name keeps to one line in its row, and two in its page’s header', async () => {
    const project = projectsFixture.projects[0] as (typeof projectsFixture.projects)[number];
    const long = { ...project, name: 'Quarterly client reporting for the north region pilot and its follow-up decks' };
    renderApp(bridgeAt('0.36.0', { eventsProjectsList: { projects: [long] } }), { screen: 'projects' });
    const row = await projectCard('acme-site');
    expect(row.querySelector('[data-slot="row-title"]')?.className).toContain('truncate');
    const page = await projectPage('acme-site');
    expect(page.querySelector('[data-slot="detail-title"]')?.className).toContain('line-clamp-2');
  });

  it('without the event service the screen says Projects need the event service', async () => {
    const bridge = bridgeAt('0.36.0', {}, { ...INSTALLATION, present: ['core', 'gmail', 'slack'] });
    renderApp(bridge, { screen: 'projects' });
    expect(await screen.findByText(PROJECTS_COPY.needsService)).toBeTruthy();
    expect(cliKinds(bridge).filter((kind) => kind.startsWith('eventsProject'))).toEqual([]);
  });

  it('Projects needs 0.36.0', async () => {
    const bridge = bridgeAt('0.35.0');
    renderApp(bridge, { screen: 'projects' });
    expect(await screen.findByText('Needs 0.36.0 or later; this machine has 0.35.0.')).toBeTruthy();
    expect(cliKinds(bridge).filter((kind) => kind.startsWith('eventsProject'))).toEqual([]);
  });
});
