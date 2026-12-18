import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { FRAME_MIN_PX, MIN_WINDOW_PX } from '../components/Workspace.tsx';
import { COPY, SECTION_GROUPS } from '../copy.ts';
import { AppDataProvider } from '../data.tsx';
import type { Call, CliResult } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { PeopleNamesProvider, PersonOr } from '../people-names.tsx';
import { RAIL_COPY } from '../Shell.tsx';
import { ACCOUNTS_COPY } from '../screens/Accounts.tsx';
import { APPROVALS_COPY } from '../screens/Approvals.tsx';
import { ACCOUNT_PAGE_COPY } from '../screens/accounts/AccountPage.tsx';
import { ADD_ACCOUNT_COPY } from '../screens/accounts/AddAccountJourney.tsx';
import { DISCONNECT_COPY, useDisconnect, workflowsOnAccount } from '../screens/accounts/disconnect.tsx';
import { SESSIONS_COPY } from '../screens/SessionsPart.tsx';
import { PEOPLE_COPY, SEARCH_COPY } from '../screens/search/copy.ts';
import { PEOPLE_LIST_COPY } from '../screens/search/People.tsx';
import {
  ADOPT_ANSWERED_KEY,
  ADOPT_COPY,
  ADOPT_HELP,
  EVENTS_ADOPT_ANSWERED_KEY,
} from '../screens/tenant/AdoptSheet.tsx';
import { AI_PART_COPY } from '../screens/tenant/AiPart.tsx';
import { ALL_WORKSPACES_COPY, ALL_WORKSPACES_HELP } from '../screens/tenant/AllWorkspaces.tsx';
import { SET_UP_PART_COPY } from '../screens/tenant/SetUpPart.tsx';
import { judgingPicked, SET_UP_COPY } from '../screens/tenant/set-up.ts';
import { TenantProvider } from '../screens/tenant/TenantProvider.tsx';
import { COG_COPY } from '../screens/tenant/WorkspaceCog.tsx';
import { WORKSPACE_COPY } from '../screens/tenant/WorkspacePage.tsx';
import { type AiAccountView, TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge } from './fake-bridge.ts';
import searchStatusOn from './fixtures/search-status.on.json';
import { renderApp } from './render.tsx';

/*
 * Workspaces you can see (design 2026-11-06-workspaces §12, boards `Workspace`, `Accounts`): the sidebar, the pages, every
 * screen's filter, and adoption offered once. All made up: acme and northwind are nobody's.
 */

const ACME_GMAIL = 'ibx_ACME';
const ACME_SLACK = 'acc_ACME';
const NORTHWIND_GMAIL = 'ibx_NORTHWIND';

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme',
    implied: false,
    hasProfile: true,
    accounts: [
      { name: 'acme/gmail', id: ACME_GMAIL, platform: 'gmail' },
      { name: 'acme/slack', id: ACME_SLACK, platform: 'slack' },
    ],
    jobs: { describe: 'claude' },
  },
  {
    word: 'northwind',
    label: 'northwind',
    implied: true,
    hasProfile: false,
    accounts: [{ name: 'northwind/gmail', id: NORTHWIND_GMAIL, platform: 'gmail' }],
    jobs: {},
  },
  { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
];

const inbox = (alias: string, id: string, health = 'ok') => ({
  alias,
  id,
  email: `${alias.split('/')[0]}@example.com`,
  health,
  sendPolicy: 'chat',
  sendPolicyInherited: true,
  changePolicy: 'chat',
  changePolicyInherited: true,
});

const NOTHING_TO_ADOPT = { dryRun: true, records: [], stamps: [], disagreements: [], next: null };

const queueItem = (id: string, accountId: string, alias: string) => ({
  id,
  state: 'open',
  arrivedAt: '2026-11-01T10:00:00.000Z',
  rule: { id: 'invoices', version: 1, name: 'Invoices' },
  channel: 'gmail',
  account: { id: accountId, alias },
  from: { name: 'Someone', address: 'someone@example.com' },
  subject: `A message for ${alias}`,
  text: 'hello',
  judge: { state: 'none' },
});

function fixtures(overrides: Partial<Record<Call['kind'], unknown>> = {}) {
  return {
    version: '0.37.0',
    tenantsList: TENANTS,
    tenantAdopt: NOTHING_TO_ADOPT,
    orgCheck: { organisation: 'acme', state: 'up-to-date', before: [], after: [], drift: [], kept: { sha256: 'a' } },
    accounts: (call: Call) => {
      if (call.kind !== 'accounts') return [];
      if (call.product === 'gmail')
        return [inbox('acme/gmail', ACME_GMAIL, 'needs-attention'), inbox('northwind/gmail', NORTHWIND_GMAIL)];
      if (call.product === 'slack')
        return [
          {
            alias: 'acme/slack',
            accountId: ACME_SLACK,
            workspaceId: 'T0ACME',
            workspaceName: 'Acme Team',
            userId: 'U0ACME',
            mode: 'read',
          },
        ];
      return { accounts: [] };
    },
    ...overrides,
  } as Parameters<typeof createFakeBridge>[1];
}

const AT_037 = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

function bridgeAt037(overrides: Partial<Record<Call['kind'], unknown>> = {}): FakeBridge {
  return createFakeBridge({ installation: async () => AT_037 }, fixtures(overrides));
}

function callsOf(bridge: FakeBridge, kind: Call['kind']): Call[] {
  return bridge.calls
    .filter(({ command }) => command === 'cli')
    .map(({ args }) => args as Call)
    .filter((call) => call.kind === kind);
}

const SLOW = { timeout: 30_000 };

/** All workspaces → Accounts' list (N14): its own column beside the rail, once its rows are there. */
function accountList(): Promise<HTMLElement> {
  return screen.findByRole('region', { name: ACCOUNTS_COPY.list });
}

/**
 * One workspace's settings' rail (screens rework design S1): Set up while something is left, Accounts, Linear, AI,
 * Profile and Event subscribers.
 */
function workspaceRail(): Promise<HTMLElement> {
  return screen.findByRole('navigation', { name: WORKSPACE_COPY.rail });
}

/** The ids of a rail's items, in order. */
function itemsOf(rail: HTMLElement): (string | null)[] {
  // The rail's parts: its title's ⓘ at its top is not one (board `workspace-settings.html`).
  return within(rail)
    .getAllByRole('button')
    .filter((button) => button.closest('[data-slot="rail-head"]') === null)
    .map((button) => button.getAttribute('data-part'));
}

/** An account, by its name for agents: its row in the Accounts list beside the account open. */
async function accountRow(account: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-account="${account}"] button`);
    if (found === null) throw new Error(`no item for ${account}`);
    return found;
  });
}

/** Opens `account` from the Accounts list, as a person would: its page shows beside it. */
async function openAccount(account: string): Promise<HTMLElement> {
  fireEvent.click(await accountRow(account));
  return screen.findByRole('region', { name: account });
}

/** Picks one of the screen's parts from its rail: All's or one workspace's. */
async function showPart(name: RegExp): Promise<void> {
  const rail = await screen.findByRole('navigation', { name: /^(Parts of |Workspace settings)/ });
  fireEvent.click(await within(rail).findByRole('button', { name }));
}

beforeEach(() => {
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.removeItem(ADOPT_ANSWERED_KEY);
  localStorage.removeItem(EVENTS_ADOPT_ANSWERED_KEY);
});

describe('the sidebar', () => {
  it('has no Workspace row — its settings are behind the cog — no Accounts, and Tools for agents under Agents', () => {
    const labels = SECTION_GROUPS.flatMap((group) => group.sections.map((section) => section.label));
    expect(labels).not.toContain('Workspace');
    expect(labels).not.toContain('Accounts');
    expect(SECTION_GROUPS[0]?.label).toBe('Today');
    const agents = SECTION_GROUPS.find((group) => group.label === 'Agents');
    expect(agents?.sections.map((section) => section.label)).toContain('Tools for agents');
    const mac = SECTION_GROUPS.find((group) => group.label === 'This Mac');
    expect(mac?.sections.map((section) => section.label)).toEqual(['AI accounts', 'Settings']);
  });
});

describe('the workspace page', () => {
  it('shows its accounts and jobs, and offers nothing it can’t do yet', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridgeAt037(), { screen: 'workspace' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme' })).toBeTruthy();
    const rail = await workspaceRail();
    // Its rail is beside the main sidebar, never in its place (screens rework design S1): the sections are still there.
    expect(screen.getByRole('navigation', { name: 'Sections' })).toBeTruthy();
    expect(rail.closest('[data-slot="screen-rail"]')).not.toBeNull();
    // Its title is at its top (board `workspace-settings.html`): the workspace's name, its ⓘ, and "Settings" under it.
    const head = rail.querySelector<HTMLElement>('[data-slot="rail-head"]');
    expect(within(head as HTMLElement).getByRole('heading', { level: 1, name: 'Acme' })).toBeTruthy();
    expect(head?.querySelector('[data-slot="rail-subtitle"]')?.textContent).toBe('Settings');
    // Its parts, in the board's order: Set up while something is left (its mail account needs signing in again),
    // Accounts, Linear, AI, Profile and Event subscribers, one group with no captions.
    await waitFor(() => expect(itemsOf(rail)).toEqual(['setup', 'accounts', 'linear', 'ai', 'profile', 'subscribers']));
    expect(rail.querySelector('[data-slot="sidebar-section-label"]')).toBeNull();
    await waitFor(() =>
      expect(
        within(rail)
          .getByRole('button', { name: /^Profile/ })
          .querySelector('[data-slot="part-state"]')
          ?.getAttribute('data-tone'),
      ).toBe('ok'),
    );
    // A dot on Accounts while one needs the person, said with its name: a sign-in that ran out.
    const accounts = within(rail).getByRole('button', { name: /^Accounts/ });
    await waitFor(() =>
      expect(accounts.querySelector('[data-slot="part-state"]')?.getAttribute('data-tone')).toBe('warn'),
    );
    expect(accounts.textContent).toContain(WORKSPACE_COPY.needs(1));
    // Accounts is a list beside the account open (L1), each named by who it is (account names §3): Gmail by its email,
    // Slack by its workspace while Slack says no more; another workspace's are not here.
    expect(accounts.getAttribute('aria-current')).toBe('page');
    const list = await accountList();
    expect(list.closest('[data-slot="screen-list"]')).not.toBeNull();
    await within(list).findByText('acme@example.com');
    expect(within(list).getByText('Acme Team')).toBeTruthy();
    expect(within(list).queryByText('northwind@example.com')).toBeNull();
    // It opens on its first account, whose page shows beside the list.
    expect(await screen.findByRole('region', { name: 'acme/gmail' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: WORKSPACE_COPY.ai })).toBeNull();
    fireEvent.click(within(rail).getByRole('button', { name: /^AI/ }));
    const jobs = screen.getByRole('region', { name: WORKSPACE_COPY.ai });
    expect(screen.queryByRole('region', { name: 'acme/gmail' })).toBeNull();
    // The AI accounts can't be read here: what's chosen still says so, and nothing is offered in its place.
    await waitFor(() => expect(within(jobs).getAllByText(AI_PART_COPY.couldNotCheck)).toHaveLength(3));
    expect(within(jobs).queryByRole('button', { name: AI_PART_COPY.setUp })).toBeNull();
    // A line per job, in the board's order: its name with its ⓘ, and what it runs on.
    expect([...jobs.querySelectorAll('[data-job]')].map((line) => line.getAttribute('data-job'))).toEqual([
      'judging',
      'describe',
      'analyse',
    ]);
    const describe = jobs.querySelector('[data-job="describe"]') as HTMLElement;
    expect(within(describe).getByRole('button', { name: 'About Describe it' })).toBeTruthy();
    expect(describe.querySelector('[data-slot="job-runs-on"]')?.textContent).toBe('Local Claude account');
    // What each job does is its ⓘ's, not a line under its name (screen text design T1, I1).
    expect(jobs.textContent).not.toContain('yes-or-no question');
    for (const word of [/Remove/, /Enable/]) {
      expect(screen.queryByRole('button', { name: word })).toBeNull();
    }
  });

  it('Add an account… starts in this workspace, and connects nothing until it is pressed', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const opened: unknown[] = [];
    const bridge = createFakeBridge(
      {
        installation: async () => AT_037,
        openInTerminal: async (command) => {
          opened.push(command);
          return { outcome: 'opened', via: 'Terminal', revoked: null };
        },
      },
      fixtures(),
    );
    renderApp(bridge, { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'Acme' });
    await accountRow('acme/gmail');
    // One Add, at the list's top, on its title's row: the rail has none.
    expect(screen.getAllByRole('button', { name: ACCOUNTS_COPY.add })).toHaveLength(1);
    expect(within(await workspaceRail()).queryByRole('button', { name: ACCOUNTS_COPY.add })).toBeNull();
    fireEvent.click(within(await accountList()).getByRole('button', { name: ACCOUNTS_COPY.add }));
    const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Acme') });
    // It is in this workspace already, so it asks only what kind (N14).
    expect(within(dialog).queryByText(ACCOUNTS_COPY.which)).toBeNull();
    expect(within(dialog).getByText(ADD_ACCOUNT_COPY.what)).toBeTruthy();
    fireEvent.click(dialog.querySelector('[data-choice="gmail"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
    expect(opened).toEqual([]);
    // Past what it holds: acme/gmail is taken.
    fireEvent.click(await within(dialog).findByRole('button', { name: ADD_ACCOUNT_COPY.signIn }));
    await waitFor(() =>
      expect(opened).toEqual([{ kind: 'signIn', product: 'gmail', account: 'acme/gmail-2', again: false }]),
    );
  });

  it('says a hand-made workspace is one, and that it holds nothing yet', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'personal');
    renderApp(bridgeAt037(), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'Personal' });
    const rail = await workspaceRail();
    // No profile: Profile has no dot.
    expect(
      within(rail)
        .getByRole('button', { name: /^Profile/ })
        .querySelector('[data-slot="part-state"]'),
    ).toBeNull();
    // No account: Accounts is one empty state with the way to add one, and no list column stands beside nothing. The
    // page opened on Set up, whose first step is that account.
    fireEvent.click(within(rail).getByRole('button', { name: /^Accounts/ }));
    const empty = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="list-detail-empty"]');
      if (found === null) throw new Error('no empty state');
      return found;
    });
    expect(within(empty).getByText(ACCOUNTS_COPY.none)).toBeTruthy();
    expect(within(empty).getByRole('button', { name: 'Add an account…' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: ACCOUNTS_COPY.list })).toBeNull();
    fireEvent.click(within(rail).getByRole('button', { name: /^Profile/ }));
    const profile = screen.getByRole('region', { name: 'Profile' });
    // Its name says how it was made and its chip that it has none, each once (screen text design T4).
    const none = profile.querySelector('[data-tenant-row="no-profile"]') as HTMLElement;
    expect(within(none).getByText(WORKSPACE_COPY.madeByHand)).toBeTruthy();
    expect(within(none).getAllByText(WORKSPACE_COPY.noProfile)).toHaveLength(1);
    expect(within(none).getByRole('button', { name: WORKSPACE_COPY.addProfile })).toBeTruthy();
  });

  it(
    'Set up is a checklist: an account, Judging, then Linear, numbered, the next one’s button the primary one',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'personal');
      const bridge = bridgeAt037({
        eventsAiList: { accounts: [] },
        judgeRoutes: { routes: [] },
        eventsLinearList: { connections: [] },
      });
      renderApp(bridge, { screen: 'workspace' });
      await screen.findByRole('heading', { level: 1, name: 'Personal' });
      const rail = screen.getByRole('navigation', { name: WORKSPACE_COPY.rail });
      // Something is left, so Set up comes first, and the page opens on it.
      await within(rail).findByRole('button', { name: /^Set up\s*3/ });
      const steps = await screen.findByRole('list', { name: SET_UP_PART_COPY.steps });
      expect(
        within(rail)
          .getByRole('button', { name: /^Set up/ })
          .getAttribute('aria-current'),
      ).toBe('page');
      // The count agrees everywhere (W4): the rail's, the part's own line, and the cog's.
      const part = screen.getByRole('region', { name: SET_UP_PART_COPY.title });
      expect(part.querySelector('[data-slot="set-up-meta"]')?.textContent).toContain(SET_UP_PART_COPY.left(3));
      expect(screen.getByRole('button', { name: `Personal settings · ${COG_COPY.left(3)}` })).toBeTruthy();
      // In the checklist's order, numbered; each a name and a fact, never a sentence (screen text design T1).
      const keys = [...steps.querySelectorAll('[data-connect]')].map((each) => each.getAttribute('data-connect'));
      expect(keys).toEqual(['account', 'judge', 'linear']);
      const linear = steps.querySelector('[data-connect="linear"]') as HTMLElement;
      expect(linear.textContent).toContain(SET_UP_COPY.optional);
      expect(screen.queryByRole('list', { name: SET_UP_PART_COPY.doneList })).toBeNull();
      // The next step's button is the primary one.
      const first = within(steps.querySelector('[data-connect="account"]') as HTMLElement).getByRole('button', {
        name: SET_UP_COPY.addAccountAct,
      });
      expect(first.className).toContain('bg-accent-fill');
      const judging = within(steps.querySelector('[data-connect="judge"]') as HTMLElement).getByRole('button', {
        name: SET_UP_COPY.judgingAct,
      });
      expect(judging.className).not.toContain('bg-accent-fill');
      // Linear's Connect… opens its journey in this workspace; Not using Linear makes it done, and the counts follow.
      fireEvent.click(within(linear).getByRole('button', { name: SET_UP_COPY.connectLinear }));
      expect(await screen.findByRole('dialog', { name: /Connect Linear/u })).toBeTruthy();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      fireEvent.click(within(linear).getByRole('button', { name: SET_UP_COPY.noLinear }));
      await within(rail).findByRole('button', { name: /^Set up\s*2/ });
      expect(screen.getByRole('button', { name: `Personal settings · ${COG_COPY.left(2)}` })).toBeTruthy();
      const done = part.querySelector('[data-slot="set-up-done"]') as HTMLElement;
      expect(done.textContent).toContain(SET_UP_COPY.noLinear);
      // And used again, from the done list.
      fireEvent.click(within(done).getByRole('button', { name: SET_UP_PART_COPY.show }));
      fireEvent.click(within(done).getByRole('button', { name: SET_UP_PART_COPY.useLinear }));
      await within(rail).findByRole('button', { name: /^Set up\s*3/ });
      expect(callsOf(bridge, 'tenantJobs')).toEqual([]);
    },
  );

  it('a part a link asks for stays shown, though something is left to set up', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'personal');
    askFor({ screen: 'workspace', part: 'ai' });
    renderApp(
      bridgeAt037({
        eventsAiList: { accounts: [] },
        judgeRoutes: { routes: [] },
        eventsLinearList: { connections: [] },
      }),
      { screen: 'workspace' },
    );
    const rail = await workspaceRail();
    // Set up is there, with what is left, and the page still shows the part asked for.
    await within(rail).findByRole('button', { name: /^Set up\s*3/ });
    expect(await screen.findByRole('region', { name: WORKSPACE_COPY.ai })).toBeTruthy();
    expect(within(rail).getByRole('button', { name: /^AI/ }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('list', { name: SET_UP_PART_COPY.steps })).toBeNull();
  });

  it('Set up’s Judging opens its journey there, and the sign-in again of an account here is a step', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const opened: unknown[] = [];
    const bridge = createFakeBridge(
      {
        installation: async () => AT_037,
        openInTerminal: async (command) => {
          opened.push(command);
          return { outcome: 'opened', via: 'Terminal', revoked: null };
        },
      },
      fixtures({
        tenantsList: TENANTS.map((tenant) => (tenant.word === 'acme' ? { ...tenant, hasProfile: false } : tenant)),
        eventsAiList: { accounts: [{ id: 'openrouter', kind: 'key', hasCredential: true, in: [] }] },
        judgeRoutes: { routes: [] },
        eventsLinearList: { connections: [] },
      }),
    );
    renderApp(bridge, { screen: 'workspace' });
    // Its first account opened as the page did: Set up is a part of its rail, with the steps left.
    await showPart(/^Set up/);
    const steps = await screen.findByRole('list', { name: SET_UP_PART_COPY.steps });
    // acme/gmail needs signing in again: a step of its own, by who it is (W1), before Judging.
    const again = await waitFor(() => {
      const found = steps.querySelector<HTMLElement>('[data-connect="again-acme/gmail"]');
      if (found === null) throw new Error('no sign-in step');
      return found;
    });
    expect(again.textContent).toContain(SET_UP_COPY.signInAgain);
    expect(again.textContent).toContain('acme@example.com · Gmail');
    fireEvent.click(within(again).getByRole('button', { name: SET_UP_COPY.signInAct }));
    await waitFor(() =>
      expect(opened).toEqual([{ kind: 'signIn', product: 'gmail', account: 'acme/gmail', again: true }]),
    );
    const judge = steps.querySelector('[data-connect="judge"]') as HTMLElement;
    fireEvent.click(within(judge).getByRole('button', { name: SET_UP_COPY.judgingAct }));
    expect(await screen.findByRole('dialog', { name: 'Set up judging · Acme' })).toBeTruthy();
  });

  /** A route Judging may run on, through an OpenRouter key: made up, as the judges' contract shapes one. */
  const JUDGE_ROUTE = {
    id: 'jev-1.14-openrouter',
    family: 'jev',
    modelName: 'Jev 1.14',
    kind: 'typesafe',
    provider: 'openrouter',
    aiAccount: 'openrouter',
    routeName: 'OpenRouter',
    host: 'openrouter.ai',
    model: 'typesafe/jev-1.14',
    destination: 'Sent to OpenRouter.',
    keeps: [],
  };
  /** Personal, with OpenRouter allowed there and able to judge, and Judging picked or not. */
  const judgingReads = (picked: boolean) => ({
    tenantsList: TENANTS.map((tenant) =>
      tenant.word === 'personal' && picked ? { ...tenant, jobs: { judging: JUDGE_ROUTE.id } } : tenant,
    ),
    eventsAiList: { accounts: [{ id: 'openrouter', kind: 'key', hasCredential: true, in: ['personal'] }] },
    judgeRoutes: { routes: [JUDGE_ROUTE] },
    eventsLinearList: { connections: [] },
  });

  it(
    'Judging is still to do until it is picked, though something allowed here could judge, as the AI part says',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'personal');
      renderApp(bridgeAt037(judgingReads(false)), { screen: 'workspace' });
      await screen.findByRole('heading', { level: 1, name: 'Personal' });
      const rail = screen.getByRole('navigation', { name: WORKSPACE_COPY.rail });
      await within(rail).findByRole('button', { name: /^Set up\s*3/ });
      const left = await screen.findByRole('list', { name: SET_UP_PART_COPY.steps });
      expect(within(left).getByText(SET_UP_COPY.pickJudge)).toBeTruthy();
      // The AI part marks the same job: nothing is chosen for it.
      await waitFor(() =>
        expect(
          within(rail)
            .getByRole('button', { name: /^AI/u })
            .querySelector('[data-slot="part-state"]')
            ?.getAttribute('data-tone'),
        ).toBe('warn'),
      );
    },
  );

  it('Judging picked is done, saying what it runs on', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'personal');
    renderApp(bridgeAt037(judgingReads(true)), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'Personal' });
    const rail = screen.getByRole('navigation', { name: WORKSPACE_COPY.rail });
    // An account and Linear are left; Judging is done, with what it runs on.
    await within(rail).findByRole('button', { name: /^Set up\s*2/ });
    const left = await screen.findByRole('list', { name: SET_UP_PART_COPY.steps });
    expect(within(left).queryByText(SET_UP_COPY.pickJudge)).toBeNull();
    const done = screen
      .getByRole('region', { name: SET_UP_PART_COPY.title })
      .querySelector('[data-slot="set-up-done"]');
    expect(done?.textContent).toContain(SET_UP_COPY.judgingOn('Jev 1.14 · OpenRouter'));
  });

  it('Set up says what is done in one ticked line, which Show opens', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'personal');
    renderApp(
      bridgeAt037({
        eventsAiList: { accounts: [] },
        judgeRoutes: { routes: [] },
        eventsLinearList: {
          connections: [{ id: 'lnc_PERSONAL0000001', name: 'Home Linear', tenant: 'personal', organization: 'Home' }],
        },
      }),
      { screen: 'workspace' },
    );
    await screen.findByRole('heading', { level: 1, name: 'Personal' });
    const rail = screen.getByRole('navigation', { name: WORKSPACE_COPY.rail });
    await within(rail).findByRole('button', { name: /^Set up\s*2/ });
    const part = screen.getByRole('region', { name: SET_UP_PART_COPY.title });
    const done = part.querySelector('[data-slot="set-up-done"]') as HTMLElement;
    expect(done.textContent).toContain(SET_UP_PART_COPY.done(1, SET_UP_COPY.linearOn('Home Linear')));
    expect(screen.queryByRole('list', { name: SET_UP_PART_COPY.doneList })).toBeNull();
    fireEvent.click(within(done).getByRole('button', { name: SET_UP_PART_COPY.show }));
    expect(
      within(screen.getByRole('list', { name: SET_UP_PART_COPY.doneList })).getByText('Linear: Home Linear'),
    ).toBeTruthy();
  });

  it('a read that hasn’t answered adds nothing to Set up', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'personal');
    renderApp(bridgeAt037(), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'Personal' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // Its one account to add needs no read; Judging and Linear wait for theirs.
    const steps = await screen.findByRole('list', { name: SET_UP_PART_COPY.steps });
    expect([...steps.querySelectorAll('[data-connect]')].map((each) => each.getAttribute('data-connect'))).toEqual([
      'account',
    ]);
  });

  it('an older core says to update, asks nothing of workspaces, and lists every account by channel', SLOW, async () => {
    const bridge = createFakeBridge({}, fixtures());
    renderApp(bridge, { screen: 'workspace' });
    expect(await screen.findByText('Update agent-communications to use this')).toBeTruthy();
    expect(callsOf(bridge, 'tenantsList')).toEqual([]);
    expect(callsOf(bridge, 'tenantAdopt')).toEqual([]);
    // Nothing Accounts showed is out of reach: every account, by channel, each opening beside the list.
    const list = await accountList();
    expect(await within(list).findByRole('list', { name: 'Gmail mailboxes' })).toBeTruthy();
    const page = await openAccount('northwind/gmail');
    expect(within(page).getByRole('region', { name: 'About' })).toBeTruthy();
  });
});

/**
 * The work area as wide as `px`, in a window as wide as `window`, as a window that size lays them out: what a list beside
 * its detail (`Workspace.tsx`) and the sidebar's names (`Shell.tsx`) are measured by.
 */
function workArea(px: number, window: number): () => void {
  const original = HTMLElement.prototype.getBoundingClientRect;
  const box = (width: number) =>
    ({ width, height: 780, top: 0, left: 0, right: width, bottom: 780, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.dataset.slot === 'screen-host') return box(px);
    if (this.dataset.slot === 'app-shell-body') return box(window);
    return original.call(this);
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original;
  };
}

/** Whether the main sidebar shows its icons only. */
const sidebarFolded = () => {
  const sections = screen.getByRole('navigation', { name: 'Sections' });
  return sections.closest('[data-collapsed]') !== null || sections.hasAttribute('data-collapsed');
};

describe('the cog beside the switcher (screens rework design S1, §4)', () => {
  const PERSONAL_ROUTE = {
    id: 'jev-1.14-openrouter',
    family: 'jev',
    modelName: 'Jev 1.14',
    kind: 'typesafe',
    provider: 'openrouter',
    aiAccount: 'openrouter',
    routeName: 'OpenRouter',
    host: 'openrouter.ai',
    model: 'typesafe/jev-1.14',
    destination: 'Sent to OpenRouter.',
    keeps: [],
  };
  /** Personal, made by hand: with nothing picked to judge and no Linear, two things are left; with both, none. */
  const personal = (done: boolean) => ({
    tenantsList: TENANTS.map((tenant) =>
      tenant.word === 'personal' && done
        ? {
            ...tenant,
            accounts: [{ name: 'personal/gmail', id: 'ibx_PERSONAL', platform: 'gmail' }],
            jobs: { judging: PERSONAL_ROUTE.id },
          }
        : tenant,
    ),
    eventsAiList: { accounts: [{ id: 'openrouter', kind: 'key', hasCredential: true, in: ['personal'] }] },
    judgeRoutes: { routes: [PERSONAL_ROUTE] },
    eventsLinearList: {
      connections: done
        ? [{ id: 'lnc_PERSONAL0000001', name: 'Home Linear', tenant: 'personal', organization: 'Home' }]
        : [],
    },
  });
  const cog = () => document.querySelector<HTMLElement>('[data-slot="workspace-cog"]') as HTMLElement;
  const dot = () => cog().querySelector('[data-slot="workspace-cog-dot"]');

  it('opens the workspace’s settings, their rail beside the main sidebar, and is marked open', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridgeAt037());
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    // Acme's mail account needs signing in again: one thing to set up, said with its name.
    await waitFor(() => expect(cog().getAttribute('aria-label')).toBe(`Acme settings · ${COG_COPY.left(1)}`));
    expect(cog().closest('[data-slot="switcher-row"]')?.querySelector('[data-tenant-switcher]')).not.toBeNull();
    fireEvent.click(cog());
    const rail = await workspaceRail();
    // A second sidebar beside the main one, never in its place.
    expect(rail.closest('[data-slot="screen-rail"]')).not.toBeNull();
    const sections = screen.getByRole('navigation', { name: 'Sections' });
    expect(sections.contains(rail)).toBe(false);
    expect(within(sections).getByRole('button', { name: 'Overview' })).toBeTruthy();
    expect(cog().getAttribute('aria-current')).toBe('page');
    expect(sections.querySelector('[data-slot="sidebar-item"][aria-current="page"]')).toBeNull();
    // Leaving for a section unmarks it.
    fireEvent.click(within(sections).getByRole('button', { name: 'Overview' }));
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    expect(cog().getAttribute('aria-current')).toBeNull();
  });

  it('with All workspaces chosen it opens Workspaces, every one of them', SLOW, async () => {
    renderApp(bridgeAt037());
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    expect(cog().getAttribute('aria-label')).toBe('Workspaces');
    fireEvent.click(cog());
    expect(await screen.findByRole('heading', { level: 1, name: ALL_WORKSPACES_COPY.title })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: ALL_WORKSPACES_COPY.rail })).toBeTruthy();
  });

  it('wears a dot while the workspace’s Set up has anything left, said with its name', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'personal');
    const first = renderApp(bridgeAt037(personal(false)));
    await waitFor(() => expect(dot()).not.toBeNull());
    expect(cog().getAttribute('aria-label')).toBe('Personal settings · 3 to set up');
    // The same count as its Set up part.
    fireEvent.click(cog());
    const rail = await workspaceRail();
    await within(rail).findByRole('button', { name: /^Set up\s*3/ });
    first.unmount();
    renderApp(bridgeAt037(personal(true)));
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    // Nothing left: no dot, once every read has answered.
    await waitFor(() => expect(cog().getAttribute('aria-label')).toBe('Personal settings'));
    expect(dot()).toBeNull();
  });
});

describe('the workspace’s settings, beside a list (the stable frame, the owner 2026-11-18)', () => {
  it(
    'keep the main sidebar’s names and their rail at the window’s least width, the account beside the list',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      // The window at its least: the work area is what the sidebar's names and its seam leave.
      const restore = workArea(MIN_WINDOW_PX - FRAME_MIN_PX.sections - FRAME_MIN_PX.seam, MIN_WINDOW_PX);
      try {
        renderApp(bridgeAt037(), { screen: 'workspace' });
        await accountList();
        await accountRow('acme/gmail');
        // Nothing folds by itself: not the main sidebar ("that should not happen"), not the rail.
        const rail = await workspaceRail();
        expect(rail.closest('[data-slot="screen-rail"]')).not.toBeNull();
        expect(document.querySelector('[data-section-menu]')).toBeNull();
        expect(sidebarFolded()).toBe(false);
        expect(screen.getByRole('button', { name: RAIL_COPY.collapse })).toBeTruthy();
        expect(localStorage.getItem('agent-comms.nav-rail')).toBeNull();
        // The list and the account still side by side, to the rail's right: the columns narrow instead.
        await waitFor(async () => expect((await accountList()).closest('[data-slot="screen-list"]')).not.toBeNull());
        expect(await screen.findByRole('region', { name: 'acme/gmail' })).toBeTruthy();
        // Another part shows beside the same rail, and the sidebar stays as it was.
        fireEvent.click(within(rail).getByRole('button', { name: new RegExp(`^${WORKSPACE_COPY.ai}`) }));
        expect(await screen.findByRole('region', { name: WORKSPACE_COPY.ai })).toBeTruthy();
        expect(await workspaceRail()).toBe(rail);
        expect(sidebarFolded()).toBe(false);
      } finally {
        restore();
      }
    },
  );

  it('keep it as a column beside the list, the sidebar’s names too, where the window is wide', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const restore = workArea(1300, 1600);
    try {
      renderApp(bridgeAt037(), { screen: 'workspace' });
      const list = await accountList();
      await accountRow('acme/gmail');
      expect(await workspaceRail()).toBeTruthy();
      expect(list.querySelector('[data-section-menu]')).toBeNull();
      expect(sidebarFolded()).toBe(false);
      // Three columns of content: the rail, the list and the account open.
      expect(document.querySelector('[data-slot="screen-rail"] [data-screen-parts-rail]')).not.toBeNull();
      expect(document.querySelector('[data-slot="screen-list"] [data-list-detail-column]')).not.toBeNull();
      expect(document.querySelector('[data-slot="screen-detail-rail"]')?.childElementCount).toBe(0);
      expect(await screen.findByRole('region', { name: 'acme/gmail' })).toBeTruthy();
    } finally {
      restore();
    }
  });
});

describe('All workspaces', () => {
  it(
    'lists each workspace with how it stands and its settings, and acts on nothing (board `workspaces.html`)',
    SLOW,
    async () => {
      renderApp(bridgeAt037(), { screen: 'workspace' });
      await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
      const page = screen.getByRole('main');
      // Acme's mail account needs signing in again, and Personal an account: each a step to set up.
      expect(await within(row('acme')).findByText(ALL_WORKSPACES_COPY.left(1))).toBeTruthy();
      expect(await within(row('personal')).findByText(ALL_WORKSPACES_COPY.left(1))).toBeTruthy();
      expect(within(page).getAllByText('All working')).toHaveLength(1);
      // Its quiet line: how many accounts, and where it came from.
      expect(row('acme').querySelector('[data-slot="row-say"]')?.textContent).toBe('2 accounts · from a profile');
      expect(row('personal').querySelector('[data-slot="row-say"]')?.textContent).toBe('No accounts yet');
      expect(page.textContent).not.toContain('In no single workspace');
      expect(ALL_WORKSPACES_HELP.sections?.at(-1)?.lines.join(' ')).toContain('in no single workspace');
      // Each row's Settings only changes the view: nothing else to press but the page's help, the rail's parts, and Add
      // workspace, which adds nothing until it has asked. AI accounts are the sidebar's, not a row here (N14).
      const names = within(page)
        .getAllByRole('button')
        .filter((button) => !button.hasAttribute('data-part'))
        .map((button) => button.getAttribute('aria-label') ?? button.textContent);
      expect(
        names.filter((name) => !name?.endsWith(' settings') && name !== 'About this page' && name !== 'Add workspace…'),
      ).toEqual([]);
      expect(within(page).queryByRole('button', { name: 'Open AI accounts' })).toBeNull();
      const rail = screen.getByRole('navigation', { name: ALL_WORKSPACES_COPY.rail });
      expect(
        within(rail)
          .getAllByRole('button')
          .map((button) => button.getAttribute('data-part')),
      ).toEqual(['workspaces', 'nowhere', 'subscribers']);
      fireEvent.click(within(page).getByRole('button', { name: ALL_WORKSPACES_COPY.settingsFor('Acme') }));
      await screen.findByRole('heading', { level: 1, name: 'Acme' });
      expect(localStorage.getItem(TENANT_VIEW_KEY)).toBe('acme');
    },
  );

  /** What each workspace's Set up is read from, once for all: Acme's profile, and for the two made by hand, nothing to judge with and northwind's Linear. */
  const SET_UP_READS = {
    orgList: [
      {
        organisation: 'acme',
        label: 'Acme',
        source: { path: '/example/acme-profile.json' },
        sha256: 'a',
        gmail: { active: null, generations: [] },
        slack: { workspaceName: 'Acme Team', apps: {} },
      },
    ],
    eventsAiList: { accounts: [] },
    judgeRoutes: { routes: [] },
    eventsLinearList: {
      connections: [
        { id: 'lnc_NORTHWIND000001', name: 'Northwind Linear', tenant: 'northwind', organization: 'North' },
      ],
    },
  };
  /** Acme and northwind with nothing left: a judge picked, Linear connected, every mail account signed in. */
  const DONE_ROUTE = {
    id: 'jev-1.14-openrouter',
    family: 'jev',
    modelName: 'Jev 1.14',
    kind: 'typesafe',
    provider: 'openrouter',
    aiAccount: 'openrouter',
    routeName: 'OpenRouter',
    host: 'openrouter.ai',
    model: 'typesafe/jev-1.14',
    destination: 'Sent to OpenRouter.',
    keeps: [],
  };
  const ALL_DONE = {
    ...SET_UP_READS,
    tenantsList: TENANTS.map((tenant) =>
      tenant.word === 'personal' ? tenant : { ...tenant, jobs: { ...tenant.jobs, judging: DONE_ROUTE.id } },
    ),
    eventsAiList: { accounts: [{ id: 'openrouter', kind: 'key', hasCredential: true, in: ['acme', 'northwind'] }] },
    judgeRoutes: { routes: [DONE_ROUTE] },
    eventsLinearList: {
      connections: [
        { id: 'lnc_NORTHWIND000001', name: 'Northwind Linear', tenant: 'northwind', organization: 'North' },
        { id: 'lnc_ACME0000000001', name: 'Acme Linear', tenant: 'acme', organization: 'Acme' },
      ],
    },
    accounts: (call: Call) => {
      if (call.kind !== 'accounts') return [];
      if (call.product === 'gmail') return [inbox('acme/gmail', ACME_GMAIL), inbox('northwind/gmail', NORTHWIND_GMAIL)];
      if (call.product === 'slack')
        return [
          {
            alias: 'acme/slack',
            accountId: ACME_SLACK,
            workspaceId: 'T0ACME',
            workspaceName: 'Acme Team',
            userId: 'U0ACME',
            mode: 'read',
          },
        ];
      return { accounts: [] };
    },
  };
  const row = (word: string): HTMLElement =>
    screen.getByRole('main').querySelector<HTMLElement>(`[data-tenant-row="${word}"]`) as HTMLElement;
  const part = (name: RegExp) =>
    within(screen.getByRole('navigation', { name: WORKSPACE_COPY.rail }))
      .getByRole('button', { name })
      .getAttribute('aria-current');

  it('a row’s chip says what is left to set up first, then what needs you, else All working', SLOW, async () => {
    renderApp(bridgeAt037(SET_UP_READS), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    // Personal has no account, nothing to judge with and no Linear; northwind has an account and Linear; Acme's profile
    // brought its accounts, its mail account needs signing in again, and it has no judge and no Linear.
    expect(await within(row('personal')).findByText(ALL_WORKSPACES_COPY.left(3))).toBeTruthy();
    expect(await within(row('northwind')).findByText(ALL_WORKSPACES_COPY.left(1))).toBeTruthy();
    expect(await within(row('acme')).findByText(ALL_WORKSPACES_COPY.left(3))).toBeTruthy();
    expect(screen.queryByText('All working')).toBeNull();
  });

  it('Settings goes to Set up while something is left, whichever part was left open', SLOW, async () => {
    localStorage.setItem('agent-comms.parts.v1', JSON.stringify({ workspace: 'ai' }));
    renderApp(bridgeAt037(SET_UP_READS), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    await within(row('personal')).findByText(ALL_WORKSPACES_COPY.left(3));
    fireEvent.click(within(row('personal')).getByRole('button', { name: ALL_WORKSPACES_COPY.settingsFor('Personal') }));
    await screen.findByRole('heading', { level: 1, name: 'Personal' });
    await waitFor(() => expect(part(/^Set up/)).toBe('page'));
    expect(await screen.findByRole('list', { name: SET_UP_PART_COPY.steps })).toBeTruthy();
  });

  it('Settings goes to its accounts when nothing is left, whichever part was left open', SLOW, async () => {
    localStorage.setItem('agent-comms.parts.v1', JSON.stringify({ workspace: 'ai' }));
    renderApp(bridgeAt037(ALL_DONE), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    await within(row('northwind')).findByText('All working');
    fireEvent.click(
      within(row('northwind')).getByRole('button', { name: ALL_WORKSPACES_COPY.settingsFor('northwind') }),
    );
    await screen.findByRole('heading', { level: 1, name: 'northwind' });
    // Accounts, at its first account.
    await waitFor(() => expect(part(/^Accounts/)).toBe('page'));
    await waitFor(async () => expect((await accountRow('northwind/gmail')).getAttribute('aria-current')).toBe('true'));
  });

  it('a read still out adds nothing: the row says how it stands once it answers', SLOW, async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const base = bridgeAt037(SET_UP_READS);
    const bridge = createFakeBridge({
      installation: async () => AT_037,
      cli: async (call: Call): Promise<CliResult> => {
        if (call.kind === 'judgeRoutes') await held;
        return base.cli(call);
      },
    });
    renderApp(bridge, { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    // What Judging may run on is still read: no row says how it stands, nor counts it as done.
    await waitFor(() => expect(within(row('acme')).queryByRole('status', { name: COPY.loading })).toBeTruthy());
    expect(within(row('personal')).queryByRole('status', { name: COPY.loading })).toBeTruthy();
    expect(within(row('northwind')).queryByRole('status', { name: COPY.loading })).toBeTruthy();
    expect(screen.queryByText(/ to set up$/)).toBeNull();
    expect(screen.queryByText('All working')).toBeNull();
    answer();
    expect(await within(row('personal')).findByText(ALL_WORKSPACES_COPY.left(3))).toBeTruthy();
    expect(await within(row('northwind')).findByText(ALL_WORKSPACES_COPY.left(1))).toBeTruthy();
    expect(await within(row('acme')).findByText(ALL_WORKSPACES_COPY.left(3))).toBeTruthy();
  });

  it('counts Judging to set up until it is picked, as each workspace’s page does', SLOW, async () => {
    const route = {
      id: 'jev-1.14-openrouter',
      family: 'jev',
      modelName: 'Jev 1.14',
      kind: 'typesafe',
      provider: 'openrouter',
      aiAccount: 'openrouter',
      routeName: 'OpenRouter',
      host: 'openrouter.ai',
      model: 'typesafe/jev-1.14',
      destination: 'Sent to OpenRouter.',
      keeps: [],
    };
    renderApp(
      bridgeAt037({
        ...SET_UP_READS,
        // OpenRouter may judge in both made by hand; only northwind has picked it.
        tenantsList: TENANTS.map((tenant) =>
          tenant.word === 'northwind' ? { ...tenant, jobs: { judging: route.id } } : tenant,
        ),
        eventsAiList: {
          accounts: [{ id: 'openrouter', kind: 'key', hasCredential: true, in: ['northwind', 'personal'] }],
        },
        judgeRoutes: { routes: [route] },
      }),
      { screen: 'workspace' },
    );
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    expect(await within(row('personal')).findByText(ALL_WORKSPACES_COPY.left(3))).toBeTruthy();
    expect(await within(row('northwind')).findByText('All working')).toBeTruthy();
  });

  it('a read that failed adds nothing either', SLOW, async () => {
    renderApp(bridgeAt037({ ...SET_UP_READS, judgeRoutes: undefined, eventsAiList: undefined }), {
      screen: 'workspace',
    });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    // Without the AI accounts, Judging can't be said either way: only Personal's account and Linear are left.
    expect(await within(row('personal')).findByText(ALL_WORKSPACES_COPY.left(2))).toBeTruthy();
    expect(await within(row('northwind')).findByText('All working')).toBeTruthy();
  });

  const acmeCheck = (more: Record<string, unknown>) => ({
    orgCheck: {
      organisation: 'acme',
      state: 'up-to-date',
      before: [],
      after: [],
      drift: [],
      kept: { sha256: 'a' },
      ...more,
    },
  });

  it('a profile whose file has changed is one more thing that needs you, checked once for it', SLOW, async () => {
    const bridge = bridgeAt037({ ...ALL_DONE, ...acmeCheck({ state: 'file-changed' }) });
    renderApp(bridge, { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    // Acme has nothing left to set up, and its profile's file has changed (board `Workspace`).
    expect(await within(row('acme')).findByText(ALL_WORKSPACES_COPY.needs(1))).toBeTruthy();
    // Only the workspace made from a profile is checked.
    expect(callsOf(bridge, 'orgCheck')).toEqual([{ kind: 'orgCheck', organisation: 'acme' }]);
  });

  it('a profile something was changed in since counts as well', SLOW, async () => {
    const drift = [{ detail: 'Gmail sends without asking', fix: 'Set it back', client: 'gmail' }];
    renderApp(bridgeAt037({ ...ALL_DONE, ...acmeCheck({ drift }) }), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    expect(await within(row('acme')).findByText(ALL_WORKSPACES_COPY.needs(1))).toBeTruthy();
  });

  it('a profile check that failed counts nothing', SLOW, async () => {
    renderApp(bridgeAt037({ ...ALL_DONE, orgCheck: undefined }), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    expect(await within(row('acme')).findByText('All working')).toBeTruthy();
  });
});

describe('Workspace → Accounts (N14)', () => {
  it(
    'in All, Not in a workspace lists each account no workspace holds, and opens it beside the list',
    SLOW,
    async () => {
      const stray = inbox('stray/gmail', 'ibx_STRAY');
      renderApp(
        bridgeAt037({
          accounts: (call: Call) => {
            if (call.kind !== 'accounts') return [];
            if (call.product === 'gmail')
              return [
                inbox('acme/gmail', ACME_GMAIL, 'needs-attention'),
                inbox('northwind/gmail', NORTHWIND_GMAIL),
                stray,
              ];
            if (call.product === 'slack')
              return [{ alias: 'acme/slack', workspaceName: 'Acme Team', mode: 'read', accountId: ACME_SLACK }];
            return { accounts: [] };
          },
        }),
        { screen: 'workspace' },
      );
      await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
      const rail = screen.getByRole('navigation', { name: ALL_WORKSPACES_COPY.rail });
      await showPart(/^Not in a workspace/);
      const list = await accountList();
      await within(list).findByText('stray@example.com');
      // Its count is the rows it lists (W4): the stray mailbox, and this Mac's WhatsApp, which no workspace holds.
      const rows = list.querySelectorAll('[data-account]').length;
      expect(rows).toBeGreaterThan(0);
      await waitFor(() =>
        expect(within(rail).getByRole('button', { name: /^Not in a workspace/ }).textContent).toBe(
          `${ALL_WORKSPACES_COPY.nowhere}${rows}`,
        ),
      );
      // Only the one no workspace holds: each workspace's are on its own page.
      expect(within(list).queryByText('acme@example.com')).toBeNull();
      expect(within(list).queryByText('northwind@example.com')).toBeNull();
      // The list has no tabs, and AI accounts are the sidebar's, not a button under it (screen text design T1).
      expect(screen.queryByRole('tab', { name: /^Gmail/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open AI accounts ›' })).toBeNull();
    },
  );

  it(
    'in All, an account nothing places has Move to…, whose change waits on the approve card and is approved in the app',
    SLOW,
    async () => {
      const JO = 'ibx_JO';
      const APPROVAL = 'ap_0123456789ABCDEFGHJKMNPQRS';
      let moved = false;
      const tenants = () =>
        TENANTS.map((tenant) => {
          if (tenant.word === 'personal' && !moved)
            return { ...tenant, accounts: [{ name: 'jo', id: JO, platform: 'gmail', unplaced: true }] };
          if (tenant.word === 'acme' && moved)
            return { ...tenant, accounts: [...tenant.accounts, { name: 'jo', id: JO, platform: 'gmail' }] };
          return tenant;
        });
      const base = bridgeAt037({
        tenantsList: () => tenants(),
        accounts: (call: Call) => {
          if (call.kind !== 'accounts') return [];
          if (call.product === 'gmail')
            return [inbox('acme/gmail', ACME_GMAIL), inbox('northwind/gmail', NORTHWIND_GMAIL), inbox('jo', JO)];
          return { accounts: [] };
        },
      });
      const bridge = createFakeBridge({
        installation: async () => AT_037,
        cli: async (call: Call): Promise<CliResult> => {
          if (call.kind !== 'tenantMove') return base.cli(call);
          if (call.appApproval === undefined)
            return {
              status: 'approvalPending',
              approvalId: APPROVAL,
              preview: 'Put jo in the workspace Acme (acme)',
              expiresAt: null,
            };
          moved = true;
          return { status: 'ok', exit: 0, data: { account: 'jo', word: 'acme', label: 'Acme' } };
        },
      });
      renderApp(bridge, { screen: 'workspace' });
      await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
      await showPart(/^Not in a workspace/);
      const list = await accountList();
      await waitFor(() => expect(list.querySelector('[data-account="jo"]')).not.toBeNull());
      const row = list.querySelector('[data-account="jo"]') as HTMLElement;
      // Its Move to… is beside the row, not inside the button that opens it.
      const move = within(row).getByRole('button', { name: ALL_WORKSPACES_COPY.moveToFor('jo') });
      expect(move.closest('button[aria-current]')).toBeNull();
      fireEvent.click(move);
      const items = await screen.findAllByRole('menuitem');
      expect(items.map((item) => item.textContent)).toEqual(['Acme', 'northwind', 'Personal']);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Acme' }));
      // The approve card (J2) stands beside the list: its heading, Now → After, and core's own preview folded.
      expect(await screen.findByText('Approve: put jo in Acme')).toBeTruthy();
      expect(screen.getByText('Put jo in the workspace Acme (acme)')).toBeTruthy();
      expect(callsOf(bridge as FakeBridge, 'tenantMove')).toEqual([
        { kind: 'tenantMove', account: 'jo', word: 'acme' },
      ]);
      fireEvent.click(screen.getByRole('button', { name: ALL_WORKSPACES_COPY.approve }));
      await waitFor(() =>
        expect(callsOf(bridge as FakeBridge, 'tenantMove')).toEqual([
          { kind: 'tenantMove', account: 'jo', word: 'acme' },
          { kind: 'tenantMove', account: 'jo', word: 'acme', appApproval: APPROVAL },
        ]),
      );
      // Read again, it is in Acme now, and leaves this list.
      await waitFor(() => expect(list.querySelector('[data-account="jo"]')).toBeNull());
    },
  );

  it('an account a workspace holds, or one core does not place, has no Move to…', SLOW, async () => {
    const stray = inbox('stray/gmail', 'ibx_STRAY');
    renderApp(
      bridgeAt037({
        accounts: (call: Call) => {
          if (call.kind !== 'accounts') return [];
          if (call.product === 'gmail') return [inbox('acme/gmail', ACME_GMAIL), stray];
          return { accounts: [] };
        },
      }),
      { screen: 'workspace' },
    );
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    await showPart(/^Not in a workspace/);
    const list = await accountList();
    await within(list).findByText('stray@example.com');
    expect(within(list).queryByRole('button', { name: /^Move .* to a workspace$/ })).toBeNull();
  });

  it('a channel whose list could not be read marks Accounts, and its group in the list says why', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const base = bridgeAt037();
    const bridge = createFakeBridge({
      installation: async () => AT_037,
      cli: async (call: Call): Promise<CliResult> =>
        call.kind === 'accounts' && call.product === 'gmail'
          ? { status: 'failed', exit: 1, code: 'IO', message: 'the mailbox list could not be read', hint: null }
          : base.cli(call),
    });
    renderApp(bridge, { screen: 'workspace' });
    const rail = await workspaceRail();
    const accounts = within(rail).getByRole('button', { name: /^Accounts/ });
    await waitFor(() =>
      expect(accounts.querySelector('[data-slot="part-state"]')?.getAttribute('data-tone')).toBe('bad'),
    );
    expect(accounts.textContent).toContain(WORKSPACE_COPY.unread);
    // Its other channel's account is listed as ever.
    await accountRow('acme/slack');
    const gmail = within(await accountList()).getByRole('region', { name: 'Gmail mailboxes' });
    expect(within(gmail).getByRole('alert').textContent).toContain('the mailbox list could not be read');
  });

  it('with a workspace chosen, its list holds only its own accounts', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridgeAt037(), { screen: 'workspace' });
    await accountRow('acme/gmail');
    expect(document.querySelector('[data-account="northwind/gmail"]')).toBeNull();
  });

  it('an account’s row opens its page beside the list, which stays', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    renderApp(bridgeAt037(), { screen: 'workspace' });
    const page = await openAccount('northwind/gmail');
    const rail = await workspaceRail();
    // Beside the list, not in its column, and the list stays with the row marked open.
    expect(rail.contains(page)).toBe(false);
    expect((await accountList()).contains(page)).toBe(false);
    expect((await accountRow('northwind/gmail')).getAttribute('aria-current')).toBe('true');
    // The screen keeps its title: the workspace's. The account's name heads its page.
    expect(screen.getByRole('heading', { level: 1, name: 'northwind' })).toBeTruthy();
    expect(within(page).getByRole('heading', { level: 2, name: 'northwind@example.com' })).toBeTruthy();
    // About says who it is, and its name for agents; its workspace is the page's title, said once (T4).
    const about = within(page).getByRole('region', { name: 'About' });
    expect(within(about).getAllByText('northwind/gmail').length).toBeGreaterThan(0);
    expect(within(about).queryByText('Workspace')).toBeNull();
    // Disconnect… is last in ⋯, in its own words: what it shows first is the sheet's to say (screen text design T1).
    fireEvent.click(within(page).getByRole('button', { name: /^More for / }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.at(-1)?.textContent).toBe('Disconnect…');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(page.textContent).not.toContain('Shows first what stops working');
    // Its parts are tabs under its name: the workspace's settings' rail is the screen's only rail.
    expect(within(page).getByRole('tablist', { name: ACCOUNT_PAGE_COPY.rail })).toBeTruthy();
    expect(screen.getAllByRole('navigation', { name: WORKSPACE_COPY.rail })).toHaveLength(1);
    expect(screen.queryByRole('navigation', { name: /parts/i })).toBeNull();
  });

  it('a link to an account opens it in its own workspace, the switcher moved there', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    // Accounts, as links named it before N14, lands there too.
    askFor({ screen: 'accounts', account: 'acme/slack', part: 'may' });
    renderApp(bridgeAt037(), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'Acme' });
    const page = await screen.findByRole('region', { name: 'acme/slack' });
    expect(localStorage.getItem(TENANT_VIEW_KEY)).toBe('acme');
    await waitFor(async () => expect((await accountRow('acme/slack')).getAttribute('aria-current')).toBe('true'));
    // At the part asked for.
    await waitFor(() =>
      expect(
        within(page)
          .getByRole('tab', { name: /^Agents/ })
          .getAttribute('aria-selected'),
      ).toBe('true'),
    );
  });

  it('Accounts, the screen links named before, opens the workspace’s settings at its first account', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    localStorage.setItem('agent-comms.parts.v1', JSON.stringify({ workspace: 'profile' }));
    renderApp(bridgeAt037(), { screen: 'accounts' });
    await screen.findByRole('heading', { level: 1, name: 'Acme' });
    expect(
      within(await workspaceRail())
        .getByRole('button', { name: /^Accounts/ })
        .getAttribute('aria-current'),
    ).toBe('page');
    await waitFor(async () => expect((await accountRow('acme/gmail')).getAttribute('aria-current')).toBe('true'));
    expect(await screen.findByRole('region', { name: 'acme/gmail' })).toBeTruthy();
  });

  it('a link to an account in no workspace opens it in All, at Not in a workspace', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const stray = inbox('stray/gmail', 'ibx_STRAY');
    askFor({ screen: 'workspace', account: 'stray/gmail' });
    renderApp(
      bridgeAt037({
        accounts: (call: Call) => (call.kind === 'accounts' && call.product === 'gmail' ? [stray] : []),
      }),
      { screen: 'workspace' },
    );
    // All, at Not in a workspace, with it open beside the list.
    expect(await screen.findByRole('region', { name: 'stray/gmail' }, SLOW)).toBeTruthy();
    expect(localStorage.getItem(TENANT_VIEW_KEY)).toBeNull();
  });

  it('in All, accounts are added in a workspace’s settings: Workspaces offers no Add an account', SLOW, async () => {
    renderApp(bridgeAt037(), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
    for (const part of [/^Workspaces/, /^Not in a workspace/]) {
      await showPart(part);
      expect(screen.queryByRole('button', { name: 'Add an account…' })).toBeNull();
      expect(screen.queryByRole('button', { name: ACCOUNTS_COPY.add })).toBeNull();
    }
  });

  it('in a workspace, Add an account already knows which, and asks only what kind', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    renderApp(bridgeAt037(), { screen: 'workspace' });
    await accountRow('northwind/gmail');
    fireEvent.click(await screen.findByRole('button', { name: ACCOUNTS_COPY.add }));
    const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('northwind') });
    expect(within(dialog).queryByText(ACCOUNTS_COPY.which)).toBeNull();
    fireEvent.click(dialog.querySelector('[data-choice="slack"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
    expect(await within(dialog).findByText(ADD_ACCOUNT_COPY.signInSlack)).toBeTruthy();
    expect(dialog.querySelector('[data-done="kind"]')?.textContent).toContain('Slack');
  });

  it('an older core names a new account itself, and asks no workspace', SLOW, async () => {
    const opened: unknown[] = [];
    renderApp(
      createFakeBridge(
        {
          openInTerminal: async (command) => {
            opened.push(command);
            return { outcome: 'opened', via: 'Terminal', revoked: null };
          },
        },
        fixtures(),
      ),
      { screen: 'workspace' },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add an account…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(ACCOUNTS_COPY.which)).toBeNull();
    const name = within(dialog).getByRole('textbox', { name: ACCOUNTS_COPY.name });
    fireEvent.change(name, { target: { value: 'example/slack' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Connect Gmail…' }));
    // A name for another channel is refused before anything opens.
    expect(await within(dialog).findByText(/name ends in \/gmail/)).toBeTruthy();
    expect(opened).toEqual([]);
    fireEvent.change(name, { target: { value: 'example/gmail-work' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Connect Gmail…' }));
    await waitFor(() =>
      expect(opened).toEqual([{ kind: 'signIn', product: 'gmail', account: 'example/gmail-work', again: false }]),
    );
  });
});

describe('Disconnect…', () => {
  const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
  const PREVIEW = 'Disconnect acme/gmail: deletes its token from this Mac.';
  const asking: CliResult = { status: 'approvalPending', approvalId: ID, preview: PREVIEW, expiresAt: null };

  /** A bridge whose remove asks for approval, or answers `removing`; every way out of it recorded, and nothing else run. */
  function withRemove(removing: CliResult = asking) {
    const opened: unknown[] = [];
    const revoked: string[] = [];
    // No workflow is on any account here unless a test says so: Disconnect… goes straight to the channel's preview.
    const base = createFakeBridge({ installation: async () => AT_037 }, fixtures({ orgShow: null, eventsRules: [] }));
    const bridge = createFakeBridge({
      installation: async () => AT_037,
      cli: async (call) => {
        if (call.kind === 'version') return { status: 'version', version: '0.37.0' };
        return call.kind === 'accountRemove' ? removing : base.cli(call);
      },
      openInTerminal: async (command) => {
        opened.push(command);
        return { outcome: 'opened', via: 'Terminal', revoked: true };
      },
      revokePreview: async (id) => {
        revoked.push(id);
        return { status: 'ok', exit: 0, data: {} };
      },
    });
    return { bridge, opened, revoked };
  }

  const removals = (bridge: FakeBridge) => callsOf(bridge, 'accountRemove');
  /** How long a sheet that opens on a press is waited for: well inside a test's own time. */
  const SOON = { timeout: 5_000 };

  /** Opens the account from Workspace → Accounts, as a person would, and presses Disconnect… at the end of its About. */
  async function press(account: string): Promise<void> {
    const page = await openAccount(account);
    fireEvent.click(within(page).getByRole('button', { name: /^More for / }));
    fireEvent.click(await screen.findByRole('menuitem', { name: DISCONNECT_COPY.action }));
  }

  /** Workspace → Accounts in one workspace: in All, an account opens on its own workspace's page. */
  const WHERE = [['its workspace’s Accounts', 'acme']] as const;

  /** Opens Workspace with `view` chosen, at its Accounts part. */
  async function inAccounts(bridge: FakeBridge, view: string | null): Promise<void> {
    if (view !== null) localStorage.setItem(TENANT_VIEW_KEY, view);
    renderApp(bridge, { screen: 'workspace' });
    if (view === null) await showPart(/^Accounts/);
  }

  for (const [where, view] of WHERE) {
    it(`on ${where}, it shows the channel’s preview, and the person approves it in Terminal`, SLOW, async () => {
      const { bridge, opened, revoked } = withRemove();
      await inAccounts(bridge, view);
      await press('acme/gmail');
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(PREVIEW)).toBeTruthy();
      expect(removals(bridge)).toEqual([{ kind: 'accountRemove', product: 'gmail', account: 'acme/gmail' }]);
      expect(opened).toEqual([]);
      fireEvent.click(within(dialog).getByRole('button', { name: COPY.approveInTerminal }));
      await waitFor(() =>
        expect(opened).toEqual([
          {
            kind: 'change',
            call: { kind: 'accountRemove', product: 'gmail', account: 'acme/gmail' },
            revoke: ID,
          },
        ]),
      );
      expect(revoked, 'Terminal has it from here').toEqual([]);
    });
  }

  describe('what stops', () => {
    const RULES = [
      { rule_id: 'invoices', version: 2, state: 'active', accountIds: [ACME_GMAIL] },
      // A version that no longer runs says nothing, and neither does a workflow on another account.
      { rule_id: 'invoices', version: 1, state: 'superseded', accountIds: [ACME_GMAIL] },
      { rule_id: 'off-now', version: 1, state: 'revoked', accountIds: [ACME_GMAIL] },
      { rule_id: 'receipts', version: 1, state: 'active', accountIds: [ACME_GMAIL, ACME_SLACK] },
      { rule_id: 'elsewhere', version: 1, state: 'active', accountIds: [NORTHWIND_GMAIL] },
    ];

    function withRules(rules: unknown) {
      const answers = withRemove();
      const { cli } = answers.bridge;
      const recording = async (call: Call): Promise<CliResult> =>
        call.kind === 'eventsRules'
          ? rules === 'refused'
            ? { status: 'failed', exit: 1, code: 'NOT_FOUND', message: 'the event service is off', hint: null }
            : { status: 'ok', exit: 0, data: rules }
          : cli(call);
      answers.bridge.cli = recording;
      return answers;
    }

    it('reads an active version’s accounts, each workflow once', () => {
      expect(workflowsOnAccount(RULES, ACME_GMAIL)).toEqual(['invoices', 'receipts']);
      expect(workflowsOnAccount(RULES, ACME_SLACK)).toEqual(['receipts']);
      expect(workflowsOnAccount(RULES, 'ibx_NOBODY')).toEqual([]);
      expect(workflowsOnAccount({ rules: [] }, ACME_GMAIL)).toBeNull();
    });

    for (const [where, view] of WHERE) {
      it(`on ${where}, Disconnect… lists the workflows that stop before anything is prepared`, SLOW, async () => {
        const { bridge, opened } = withRules(RULES);
        await inAccounts(bridge, view);
        await press('acme/gmail');
        const sheet = await screen.findByRole('dialog', { name: DISCONNECT_COPY.asks('acme/gmail') }, SLOW);
        expect(sheet.querySelector('[data-stopping="invoices"]')).not.toBeNull();
        expect(sheet.querySelector('[data-stopping="receipts"]')).not.toBeNull();
        expect(sheet.querySelector('[data-stopping="off-now"]')).toBeNull();
        expect(sheet.querySelector('[data-stopping="elsewhere"]')).toBeNull();
        expect(removals(bridge)).toEqual([]);
        // Going on prepares the channel's own remove: its approval stays where it was, in Terminal.
        fireEvent.click(within(sheet).getByRole('button', { name: DISCONNECT_COPY.go(2) }));
        await waitFor(() =>
          expect(removals(bridge)).toEqual([{ kind: 'accountRemove', product: 'gmail', account: 'acme/gmail' }]),
        );
        const dialog = await screen.findByRole('dialog', { name: DISCONNECT_COPY.title('acme/gmail') }, SLOW);
        expect(within(dialog).getByText(PREVIEW)).toBeTruthy();
        expect(opened).toEqual([]);
        fireEvent.click(within(dialog).getByRole('button', { name: COPY.approveInTerminal }));
        await waitFor(() => expect(opened).toHaveLength(1));
      });
    }

    it('Keep it connected prepares nothing', SLOW, async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const { bridge } = withRules(RULES);
      renderApp(bridge, { screen: 'workspace' });
      await press('acme/gmail');
      const sheet = await screen.findByRole('dialog', { name: DISCONNECT_COPY.asks('acme/gmail') }, SLOW);
      fireEvent.click(within(sheet).getByRole('button', { name: DISCONNECT_COPY.keep }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(removals(bridge)).toEqual([]);
    });

    it('with no workflow on it, it goes straight to the channel’s preview', SLOW, async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const { bridge } = withRules([
        { rule_id: 'elsewhere', version: 1, state: 'active', accountIds: [NORTHWIND_GMAIL] },
      ]);
      renderApp(bridge, { screen: 'workspace' });
      await press('acme/gmail');
      await screen.findByRole('dialog', { name: DISCONNECT_COPY.title('acme/gmail') }, SLOW);
      expect(removals(bridge)).toHaveLength(1);
    });

    /** Disconnect… for `account`, drawn on its own under the app's data and workspaces, as a row's menu would hold it. */
    function Harness({ account }: { account: string }) {
      const { item, dialog } = useDisconnect('gmail', account);
      return (
        <>
          {item === null ? null : (
            <button type="button" disabled={item.disabled} onClick={item.onSelect}>
              {item.label}
            </button>
          )}
          {dialog}
        </>
      );
    }
    const drawHarness = (bridge: FakeBridge, account: string) =>
      render(
        <BridgeProvider bridge={bridge}>
          <AppDataProvider>
            <TenantProvider>
              <Harness account={account} />
            </TenantProvider>
          </AppDataProvider>
        </BridgeProvider>,
      );

    it(
      'while the workspaces are still read, it waits for them and says so: what stops is never skipped',
      SLOW,
      async () => {
        const { bridge } = withRules(RULES);
        const { cli } = bridge;
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let asked = false;
        bridge.cli = async (call) => {
          if (call.kind === 'tenantsList') {
            asked = true;
            await gate;
          }
          return cli(call);
        };
        drawHarness(bridge, 'acme/gmail');
        await waitFor(() => expect(asked).toBe(true));
        fireEvent.click(await screen.findByRole('button', { name: DISCONNECT_COPY.action }));
        const sheet = await screen.findByRole('dialog', { name: DISCONNECT_COPY.asks('acme/gmail') }, SOON);
        expect(within(sheet).getAllByRole('status', { name: COPY.loading }).length).toBeGreaterThan(0);
        expect(sheet.textContent).not.toContain(DISCONNECT_COPY.unread);
        expect(within(sheet).queryByRole('button', { name: /^Go on/ })).toBeNull();
        expect(removals(bridge)).toEqual([]);
        release();
        // The workspaces read, it knows the account's id: the workflows on it are listed, and still nothing is prepared.
        await waitFor(() => expect(sheet.querySelector('[data-stopping="invoices"]')).not.toBeNull());
        expect(sheet.querySelector('[data-stopping="receipts"]')).not.toBeNull();
        expect(removals(bridge)).toEqual([]);
        expect(within(sheet).getByRole('button', { name: DISCONNECT_COPY.go(2) })).toBeTruthy();
      },
    );

    it.each([
      ['an account the workspaces don’t list yet', 'acme/gmail-new', TENANTS],
      ['the workspaces could not be read', 'acme/gmail', 'refused'],
    ])(
      '%s: what stops can’t be read, so it says so rather than skipping to the preview',
      SLOW,
      async (_, account, tenants) => {
        const { bridge } = withRules(RULES);
        const { cli } = bridge;
        let answered = false;
        bridge.cli = async (call) => {
          if (call.kind !== 'tenantsList') return cli(call);
          const answer: CliResult =
            tenants === 'refused'
              ? { status: 'failed', exit: 1, code: 'IO', message: 'the workspaces could not be read', hint: null }
              : await cli(call);
          answered = true;
          return answer;
        };
        drawHarness(bridge, account);
        // Pressed once the workspaces' read has answered, as a row is only drawn then.
        await waitFor(() => expect(answered).toBe(true));
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        fireEvent.click(await screen.findByRole('button', { name: DISCONNECT_COPY.action }));
        const sheet = await screen.findByRole('dialog', { name: DISCONNECT_COPY.asks(account) }, SOON);
        expect(sheet.textContent).toContain(DISCONNECT_COPY.unread);
        expect(removals(bridge)).toEqual([]);
        fireEvent.click(within(sheet).getByRole('button', { name: DISCONNECT_COPY.goAnyway }));
        await waitFor(() => expect(removals(bridge)).toHaveLength(1));
      },
    );

    it('what stops can’t be read: it says so, and the person still decides', SLOW, async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const { bridge } = withRules('refused');
      renderApp(bridge, { screen: 'workspace' });
      await press('acme/gmail');
      const sheet = await screen.findByRole('dialog', { name: DISCONNECT_COPY.asks('acme/gmail') }, SLOW);
      expect(sheet.textContent).toContain(DISCONNECT_COPY.unread);
      expect(removals(bridge)).toEqual([]);
      fireEvent.click(within(sheet).getByRole('button', { name: DISCONNECT_COPY.goAnyway }));
      await waitFor(() => expect(removals(bridge)).toHaveLength(1));
    });
  });

  it('Cancel takes the approval back, and runs nothing', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, opened, revoked } = withRemove();
    renderApp(bridge, { screen: 'workspace' });
    await press('acme/gmail');
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: COPY.cancel }));
    await waitFor(() => expect(revoked).toEqual([ID]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(opened).toEqual([]);
  });

  it('closing it takes the approval back too', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, opened, revoked } = withRemove();
    renderApp(bridge, { screen: 'workspace' });
    await press('acme/gmail');
    await screen.findByRole('dialog');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(revoked).toEqual([ID]));
    expect(opened).toEqual([]);
  });

  it('a refusal says why, and offers nothing to approve', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, opened } = withRemove({
      status: 'failed',
      exit: 1,
      code: 'NOT_FOUND',
      message: 'no account called acme/gmail',
      hint: null,
    });
    renderApp(bridge, { screen: 'workspace' });
    await press('acme/gmail');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('alert').textContent).toContain('no account called acme/gmail');
    expect(within(dialog).queryByRole('button', { name: COPY.approveInTerminal })).toBeNull();
    expect(opened).toEqual([]);
  });

  it('it names each channel’s account', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge } = withRemove();
    renderApp(bridge, { screen: 'workspace' });
    await press('acme/slack');
    await screen.findByRole('dialog');
    expect(removals(bridge)).toEqual([{ kind: 'accountRemove', product: 'slack', account: 'acme/slack' }]);
  });

  it('WhatsApp has nothing to disconnect: it only reads what WhatsApp for Mac keeps', () => {
    const { bridge } = withRemove();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>{children}</AppDataProvider>
      </BridgeProvider>
    );
    const reading = renderHook(() => useDisconnect('whatsapp', 'personal/whatsapp'), { wrapper });
    expect(reading.result.current.item).toBeNull();
    const mail = renderHook(() => useDisconnect('resend', 'acme/resend'), { wrapper });
    expect(mail.result.current.item?.danger).toBe(true);
  });
});

describe('one filter, on every screen that lists rows', () => {
  const answers = {
    searchStatus: {
      on: true,
      accounts: [
        { id: ACME_GMAIL, alias: 'acme/gmail', channel: 'gmail' },
        { id: NORTHWIND_GMAIL, alias: 'northwind/gmail', channel: 'gmail' },
      ],
      retentionDays: 30,
      kept: { messages: 2, asked: 2, answered: 0, people: 2, waiting: 0, bytes: 1, oldestDay: null },
      words: 'ready',
      model: null,
      models: [],
    },
    searchQuery: { mode: 'words', pending: 0, looked: 0, ms: 1, model: null, modelNote: null, hits: [] },
    searchIndex: { ran: true, busy: false, taken: 0, embedded: 0, pending: 0, pruned: 0, model: null, stopped: false },
    searchPeople: {
      people: [
        {
          id: 'p_ACME',
          linked: false,
          label: 'Mira of Acme',
          name: null,
          handles: [{ handle: 'email:mira@example.com', name: null }],
          count: 1,
          lastAt: 1,
          accounts: [ACME_GMAIL],
        },
        {
          id: 'p_NORTHWIND',
          linked: false,
          label: 'Ana of Northwind',
          name: null,
          handles: [{ handle: 'email:ana@example.org', name: null }],
          count: 1,
          lastAt: 1,
          accounts: [NORTHWIND_GMAIL],
        },
        {
          id: 'p_NOWHERE',
          linked: true,
          label: 'Nobody Yet',
          name: null,
          handles: [],
          count: 0,
          lastAt: null,
          accounts: [],
        },
      ],
    },
  };

  /** Asks a question once Search's status is read: which accounts it keeps decides what the call names. */
  async function ask(bridge: FakeBridge): Promise<void> {
    await waitFor(() => expect(callsOf(bridge, 'searchStatus').length).toBeGreaterThan(0));
    const field = await screen.findByRole('searchbox', { name: SEARCH_COPY.field });
    fireEvent.change(field, { target: { value: 'invoices' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: SEARCH_COPY.ask }));
  }

  it('Search names only the workspace’s accounts in its call', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeAt037(answers);
    renderApp(bridge, { screen: 'search' });
    await ask(bridge);
    await waitFor(() => expect(callsOf(bridge, 'searchQuery').length).toBeGreaterThan(0));
    const asked = callsOf(bridge, 'searchQuery').at(-1) as Extract<Call, { kind: 'searchQuery' }>;
    expect(asked.accounts).toEqual(['acme/gmail']);
  });

  it('Search in All names no account, as every one kept is looked through', SLOW, async () => {
    const bridge = bridgeAt037(answers);
    renderApp(bridge, { screen: 'search' });
    await ask(bridge);
    await waitFor(() => expect(callsOf(bridge, 'searchQuery').length).toBeGreaterThan(0));
    const asked = callsOf(bridge, 'searchQuery').at(-1) as Extract<Call, { kind: 'searchQuery' }>;
    expect(asked.accounts).toBeUndefined();
  });

  it('Search asks nothing of a workspace whose accounts it keeps none of', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'personal');
    const bridge = bridgeAt037(answers);
    renderApp(bridge, { screen: 'search' });
    await ask(bridge);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(callsOf(bridge, 'searchQuery')).toEqual([]);
  });

  it('People filter in view only: the call is unchanged, and the rows filtered', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeAt037(answers);
    renderApp(bridge, { screen: 'people' });
    await screen.findByText('Mira of Acme');
    expect(screen.queryByText('Ana of Northwind')).toBeNull();
    expect(screen.queryByText('Nobody Yet')).toBeNull();
    expect(callsOf(bridge, 'searchPeople').every((call) => JSON.stringify(call) === '{"kind":"searchPeople"}')).toBe(
      true,
    );
  });

  it('People in All shows everyone, a person who wrote to no account too', SLOW, async () => {
    renderApp(bridgeAt037(answers), { screen: 'people' });
    await screen.findByText('Mira of Acme');
    expect(screen.getByText('Ana of Northwind')).toBeTruthy();
    expect(screen.getByText('Nobody Yet')).toBeTruthy();
  });

  const queueAnswers = {
    queueList: {
      items: [queueItem('qi_ONE', ACME_GMAIL, 'acme/gmail'), queueItem('qi_TWO', NORTHWIND_GMAIL, 'northwind/gmail')],
      more: false,
    },
    queueCounts: { open: 2, done: 0, dismissed: 0, byRule: [{ ruleId: 'invoices', name: 'Invoices', open: 2 }] },
    eventsMessagesList: { messages: [], next: null },
    activityItems: { items: {} },
  };

  it('Active work’s Waiting for you shows this workspace’s items', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeAt037(queueAnswers);
    renderApp(bridge, { screen: 'queue' });
    await screen.findAllByText(/A message for acme\/gmail/, {}, SLOW);
    expect(screen.queryByText(/A message for northwind\/gmail/)).toBeNull();
  });

  it('Waiting for you counts this workspace’s items, as the badge does', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridgeAt037(queueAnswers), { screen: 'queue' });
    await screen.findAllByText(/A message for acme\/gmail/, {}, SLOW);
    // Screen audit 2026-11-16: in one workspace the Open tab had no count; now one count, the badge's (W4).
    const menu = () => document.querySelector('[data-slot="list-controls"] [data-slot="menu-button"]');
    await waitFor(() => expect(menu()?.querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('1'));
    const navigation = screen.getByRole('navigation', { name: 'Sections' });
    await waitFor(() =>
      expect(navigation.querySelector('[data-slot="queue-badge"] [aria-hidden="true"]')?.textContent).toBe('1'),
    );
  });

  it('the lanes show in one workspace too: they bind this Mac’s sessions', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    askFor({ screen: 'agent', part: 'sessions' });
    renderApp(bridgeAt037(queueAnswers), { screen: 'agent' });
    // Screen audit 2026-11-16: it said "No lanes yet." though the lanes were there, listed only in All. Your agents →
    // Sessions lists this Mac's sessions and their lanes whichever workspace is chosen.
    const sessions = await screen.findByRole('list', { name: SESSIONS_COPY.label }, SLOW);
    await waitFor(() =>
      expect(sessions.querySelector('li[data-session="3f9a1c2e7b4d5a60"]')?.getAttribute('data-lane')).toBe('david'),
    );
    expect(document.querySelector('[data-slot="sessions-unbound"]')?.textContent).toContain('billing');
  });

  it('Approvals shows this workspace’s, and one naming no account only in All', SLOW, async () => {
    const pending = [
      {
        id: 'a1',
        approvalId: 'ap_0123456789ABCDEFGHJKMNPQRS',
        kind: 'send',
        channel: 'gmail',
        state: 'pending',
        inboxId: ACME_GMAIL,
        expect: { to: [], cc: [], bcc: [], subject: 'For Acme' },
      },
      {
        id: 'a2',
        approvalId: 'ap_ZZZZZZZZZZZZZZZZZZZZZZZZZZ',
        kind: 'send',
        channel: 'gmail',
        state: 'pending',
        inboxId: NORTHWIND_GMAIL,
        expect: { to: [], cc: [], bcc: [], subject: 'For Northwind' },
      },
      {
        id: 'a3',
        approvalId: 'ap_7M2K9Q4R8T1V5W3X6Y0Z2A4B6C',
        kind: 'change',
        channel: null,
        state: 'pending',
        expect: { to: [], cc: [], bcc: [], subject: 'A change to this Mac' },
      },
    ];
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    // The list's rows, by the subject each shows: the first is also open beside them.
    const listed = async (): Promise<string[]> => {
      const list = await screen.findByRole('list', { name: 'Waiting' });
      return within(list)
        .getAllByRole('listitem')
        .map((row) => row.textContent ?? '');
    };
    const { unmount } = renderApp(bridgeAt037({ approvalsPending: pending }), { screen: 'approvals' });
    await waitFor(async () => expect((await listed()).join(' ')).toContain('For Acme'));
    expect((await listed()).join(' ')).not.toContain('For Northwind');
    expect((await listed()).join(' ')).not.toContain('A change to this Mac');
    unmount();
    localStorage.removeItem(TENANT_VIEW_KEY);
    renderApp(bridgeAt037({ approvalsPending: pending }), { screen: 'approvals' });
    await waitFor(async () => expect(await listed()).toHaveLength(3));
    const all = (await listed()).join(' ');
    expect(all).toContain('For Acme');
    expect(all).toContain('For Northwind');
  });

  it(
    'Approvals → Recent shows this workspace’s finished approvals, and one naming no account only in All',
    SLOW,
    async () => {
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const finished = (approvalId: string, inboxId: string | null) => ({
        id: approvalId,
        approvalId,
        kind: inboxId === null ? 'change' : 'send',
        channel: inboxId === null ? null : 'gmail',
        state: 'used',
        createdAt: hourAgo,
        usedAt: hourAgo,
        ...(inboxId === null ? {} : { inboxId }),
      });
      const all = [
        finished('ap_01RECENTACME0000000000000A', ACME_GMAIL),
        finished('ap_01RECENTN0RTHW1ND00000000B', NORTHWIND_GMAIL),
        finished('ap_01RECENTCHANGE00000000000C', null),
      ];
      const answers = {
        approvalsPending: [],
        approvalsFinished: (call: Call) => (call.kind === 'approvalsFinished' && call.state === 'used' ? all : []),
      };
      const rowsOf = async () => {
        // Nothing waits: the page's one empty state leads to what no longer waits.
        fireEvent.click(await screen.findByRole('button', { name: APPROVALS_COPY.seeRecent }));
        const view = await screen.findByRole('list', { name: APPROVALS_COPY.recent });
        await waitFor(() => expect(view.querySelectorAll('[data-approval]').length).toBeGreaterThan(0));
        return Array.from(view.querySelectorAll<HTMLElement>('[data-approval]')).map((row) => row.dataset.approval);
      };
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const { unmount } = renderApp(bridgeAt037(answers), { screen: 'approvals' });
      expect(await rowsOf()).toEqual(['ap_01RECENTACME0000000000000A']);
      unmount();
      localStorage.removeItem(TENANT_VIEW_KEY);
      renderApp(bridgeAt037(answers), { screen: 'approvals' });
      expect((await rowsOf()).sort()).toEqual(all.map((each) => each.approvalId).sort());
    },
  );

  it('Overview counts this workspace’s approvals and queue items', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeAt037({
      ...queueAnswers,
      approvalsPending: [
        {
          id: 'a1',
          approvalId: 'ap_0123456789ABCDEFGHJKMNPQRS',
          kind: 'send',
          channel: 'gmail',
          state: 'pending',
          inboxId: ACME_GMAIL,
        },
        {
          id: 'a2',
          approvalId: 'ap_ZZZZZZZZZZZZZZZZZZZZZZZZZZ',
          kind: 'send',
          channel: 'gmail',
          state: 'pending',
          inboxId: NORTHWIND_GMAIL,
        },
        { id: 'a3', approvalId: 'ap_7M2K9Q4R8T1V5W3X6Y0Z2A4B6C', kind: 'change', channel: null, state: 'pending' },
      ],
    });
    renderApp(bridge);
    const tileOf = (label: string) =>
      waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-tile="${label}"]`);
        expect(found).not.toBeNull();
        return found as HTMLElement;
      }, SLOW);
    const waiting = await tileOf('Approvals waiting');
    await waitFor(() => expect(waiting.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('1'));
    const queue = await tileOf('Waiting for you');
    await waitFor(() => expect(queue.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('1'));
    // The badge follows the workspace too, where the shared count is the whole Mac's two.
    const navigation = screen.getByRole('navigation', { name: 'Sections' });
    await waitFor(() => expect(navigation.querySelector('[data-slot="queue-badge"]')?.textContent).toContain('1'));
  });

  const approvalsElsewhere = [
    {
      id: 'a2',
      approvalId: 'ap_ZZZZZZZZZZZZZZZZZZZZZZZZZZ',
      kind: 'send',
      channel: 'gmail',
      state: 'pending',
      inboxId: NORTHWIND_GMAIL,
    },
    {
      id: 'a4',
      approvalId: 'ap_YYYYYYYYYYYYYYYYYYYYYYYYYY',
      kind: 'send',
      channel: 'gmail',
      state: 'pending',
      inboxId: NORTHWIND_GMAIL,
    },
  ];

  it('Approvals with nothing here says so of this workspace, and how many wait elsewhere', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridgeAt037({ approvalsPending: approvalsElsewhere }), { screen: 'approvals' });
    await screen.findByRole('heading', { name: APPROVALS_COPY.nothingIn('Acme') });
    expect(screen.getByText('2 wait in other workspaces.')).toBeTruthy();
  });

  it('Approvals with nothing anywhere says nothing of elsewhere', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridgeAt037({ approvalsPending: [] }), { screen: 'approvals' });
    await screen.findByRole('heading', { name: APPROVALS_COPY.nothingIn('Acme') });
    expect(screen.queryByText(/other workspaces/)).toBeNull();
  });

  it('Overview’s tile says 0 of this workspace by its count alone, and how many wait elsewhere', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridgeAt037({ approvalsPending: approvalsElsewhere }));
    const tile = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-tile="Approvals waiting"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    }, SLOW);
    await within(tile).findByText('2 from other workspaces');
    expect(tile.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('0');
    // The 0 says nothing waits here: no line says it again (screen text T4).
    expect(within(tile).queryByText(/Nothing is waiting/)).toBeNull();
  });

  it('Overview’s Waiting for you says how many wait elsewhere when none wait here', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(
      bridgeAt037({
        queueList: { items: [queueItem('qi_TWO', NORTHWIND_GMAIL, 'northwind/gmail')], more: false },
        queueCounts: { open: 1, done: 0, dismissed: 0, byRule: [{ ruleId: 'invoices', name: 'Invoices', open: 1 }] },
      }),
    );
    const queue = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-tile="Waiting for you"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    }, SLOW);
    await waitFor(() => expect(queue.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('0'));
    await within(queue).findByText('1 from another workspace');
  });

  it('a queue count read from a list that was cut says there may be more', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(
      bridgeAt037({
        queueList: {
          items: [
            queueItem('qi_ONE', ACME_GMAIL, 'acme/gmail'),
            queueItem('qi_TWO', NORTHWIND_GMAIL, 'northwind/gmail'),
          ],
          more: true,
        },
        queueCounts: {
          open: 900,
          done: 0,
          dismissed: 0,
          byRule: [{ ruleId: 'invoices', name: 'Invoices', open: 900 }],
        },
      }),
    );
    const queue = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-tile="Waiting for you"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    }, SLOW);
    await waitFor(() => expect(queue.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('1+'));
    const navigation = screen.getByRole('navigation', { name: 'Sections' });
    await waitFor(() => {
      const badge = navigation.querySelector('[data-slot="queue-badge"]');
      expect(badge?.querySelector('[aria-hidden="true"]')?.textContent).toBe('1+');
      expect(badge?.textContent).toContain('1 or more waiting');
    });
  });

  const hitIn = (sourceId: string, id: string, alias: string, line: string) => ({
    sourceId,
    eventId: null,
    channel: 'gmail',
    account: { id, alias },
    at: 1_792_928_400_000,
    line,
    subject: null,
    flags: [],
    partial: false,
    answeredBy: [],
  });
  const miraEverywhere = {
    person: {
      id: 'p_ACME',
      linked: false,
      label: 'Mira of Acme',
      name: null,
      handles: [{ handle: 'email:mira@example.com', name: null }],
      count: 2,
      lastAt: 1,
    },
    messages: [
      hitIn('m_ACME', ACME_GMAIL, 'acme/gmail', 'Asked in Acme'),
      hitIn('m_NORTHWIND', NORTHWIND_GMAIL, 'northwind/gmail', 'Asked in Northwind'),
    ],
    more: false,
  };

  it(
    'a person opened in one workspace keeps its filter, with no line under the list about the rest',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      renderApp(bridgeAt037({ ...answers, searchPerson: miraEverywhere }), { screen: 'people' });
      fireEvent.click(await screen.findByRole('button', { name: /Mira of Acme/ }));
      await screen.findByText('Asked in Acme');
      expect(screen.queryByText('Asked in Northwind')).toBeNull();
      // The workspace chosen at the top says where (screen text T3, T4): the help says what that filters.
      expect(screen.queryByText(/other workspaces/)).toBeNull();
      const counts = document.querySelector('[data-slot="person-counts"]') as HTMLElement;
      expect(counts.textContent).toContain(PEOPLE_LIST_COPY.inDays(1, 30));
    },
  );

  it('a person with nothing in this workspace says how many are elsewhere, in the list’s place', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const elsewhereOnly = { ...miraEverywhere, messages: miraEverywhere.messages.slice(1) };
    renderApp(bridgeAt037({ ...answers, searchPerson: elsewhereOnly }), { screen: 'people' });
    fireEvent.click(await screen.findByRole('button', { name: /Mira of Acme/ }));
    expect(await screen.findByText('1 more in other workspaces.')).toBeTruthy();
    expect(screen.queryByText('Asked in Northwind')).toBeNull();
    expect(screen.queryByText(PEOPLE_COPY.nothingKept)).toBeNull();
  });

  it('the same person in All shows everything, and says nothing of elsewhere', SLOW, async () => {
    renderApp(bridgeAt037({ ...answers, searchPerson: miraEverywhere }), { screen: 'people' });
    fireEvent.click(await screen.findByRole('button', { name: /Mira of Acme/ }));
    await screen.findByText('Asked in Acme');
    expect(screen.getByText('Asked in Northwind')).toBeTruthy();
    expect(screen.queryByText(/other workspaces/)).toBeNull();
  });

  it('Search’s From lists this workspace’s people', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeAt037(answers);
    renderApp(bridge, { screen: 'search' });
    // From is the filter menu's (board `Ask`, L2).
    await screen.findByRole('button', { name: /^Filters/ });
    await waitFor(() => expect(callsOf(bridge, 'searchPeople').length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    const options = await screen.findAllByRole('menuitemcheckbox');
    const said = options.map((option) => option.textContent);
    expect(said.some((text) => text?.includes('Mira of Acme'))).toBe(true);
    expect(said.some((text) => text?.includes('Ana of Northwind'))).toBe(false);
    expect(said.some((text) => text?.includes('Nobody Yet'))).toBe(false);
  });

  it('someone chosen in All is let go when a workspace they aren’t in is shown', SLOW, async () => {
    localStorage.removeItem(TENANT_VIEW_KEY);
    const bridge = bridgeAt037(answers);
    renderApp(bridge, { screen: 'search' });
    // From is the filter menu's (board `Ask`, L2): the person chosen is ticked there, and the icon dotted.
    await screen.findByRole('button', { name: /^Filters/ });
    await waitFor(() => expect(callsOf(bridge, 'searchPeople').length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Ana of Northwind/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Filters, some set' })).toBeTruthy());
    await ask(bridge);
    await waitFor(() => expect(callsOf(bridge, 'searchQuery').at(-1)).toMatchObject({ person: 'p_NORTHWIND' }));
    fireEvent.click(screen.getByRole('button', { name: /Change workspace/ }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Acme/ }));
    // Let go: no filter narrows the question any more.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy());
    // The question goes on, of everyone here: not, unseen, of someone who isn't.
    await waitFor(() => {
      const last = callsOf(bridge, 'searchQuery').at(-1) as Extract<Call, { kind: 'searchQuery' }>;
      expect(last.accounts).toEqual(['acme/gmail']);
      expect(last.person).toBeUndefined();
    });
  });

  it('Messages shows this workspace’s messages', SLOW, async () => {
    const event = (eventId: string, accountId: string, accountAlias: string) => ({
      eventId,
      type: 'gmail.message.received',
      channel: 'gmail',
      accountId,
      accountAlias,
      occurredAt: Date.now() - 60_000,
      observedAt: Date.now() - 60_000,
      decisions: [],
      deliveries: [],
    });
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(
      bridgeAt037({
        eventsMessagesList: {
          messages: [
            event('0123456789abcdef0123456789abcde1', ACME_GMAIL, 'acme/gmail'),
            event('0123456789abcdef0123456789abcde2', NORTHWIND_GMAIL, 'northwind/gmail'),
          ],
          next: null,
        },
        activityItems: { items: {} },
      }),
      { screen: 'messages' },
    );
    await waitFor(() => expect(document.querySelectorAll('[data-message]').length).toBe(1));
    const where = document.querySelector('[data-slot="message-where"]')?.textContent ?? '';
    expect(where).toContain('acme/gmail');
    expect(where).not.toContain('northwind');
  });

  it(
    'Deliveries shows this workspace’s, and the event subscribers are in the workspace’s settings and in All’s',
    SLOW,
    async () => {
      const delivery = (deliveryId: string, accountId: string) => ({
        deliveryId,
        ruleId: 'invoices',
        ruleVersion: 1,
        targetId: 'a-log',
        targetVersion: 1,
        accountId,
        attempts: 1,
        state: 'delivered',
        // A real delivery: dry runs are their own choice, the Dry-run log, not in All (board `deliveries.html`).
        targetKind: 'webhook',
      });
      const answers = {
        eventsDeliveries: [delivery('delivery-acme', ACME_GMAIL), delivery('delivery-northwind', NORTHWIND_GMAIL)],
      };
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const { unmount } = renderApp(bridgeAt037(answers), { screen: 'deliveries' });
      await waitFor(() => expect(document.querySelector('[data-delivery="delivery-acme"]')).not.toBeNull());
      expect(document.querySelector('[data-delivery="delivery-northwind"]')).toBeNull();
      // Deliveries keeps only its deliveries (screens rework design §4): no tabs.
      expect(screen.queryByRole('tab', { name: 'Who gets events' })).toBeNull();
      // A subscriber says its workspace (WS19), so the list filters by it rather than hiding (subscribers.test.tsx).
      fireEvent.click(document.querySelector('[data-slot="workspace-cog"]') as HTMLElement);
      await showPart(/^Event subscribers/);
      expect(await screen.findByRole('region', { name: 'Event subscribers' })).toBeTruthy();
      unmount();
      localStorage.removeItem(TENANT_VIEW_KEY);
      renderApp(bridgeAt037(answers), { screen: 'deliveries' });
      await waitFor(() => expect(document.querySelector('[data-delivery="delivery-northwind"]')).not.toBeNull());
      fireEvent.click(document.querySelector('[data-slot="workspace-cog"]') as HTMLElement);
      await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
      await showPart(/^Event subscribers/);
      expect(await screen.findByRole('region', { name: 'Event subscribers' })).toBeTruthy();
    },
  );

  it('Workflows shows those watching this workspace’s accounts; one naming none only in All', SLOW, async () => {
    const version = (ruleId: string, accountIds: string[]) => [
      {
        version: 1,
        state: 'active',
        document: { ruleId, version: 1, source: { channel: 'gmail', accountIds } },
      },
    ];
    const answers = {
      eventsRules: [
        { rule_id: 'for-acme', version: 1, state: 'active' },
        { rule_id: 'for-northwind', version: 1, state: 'active' },
        { rule_id: 'for-nobody', version: 1, state: 'active' },
      ],
      eventsRuleShow: (call: Extract<Call, { kind: 'eventsRuleShow' }>) =>
        version(
          call.ruleId,
          call.ruleId === 'for-acme' ? [ACME_GMAIL] : call.ruleId === 'for-northwind' ? [NORTHWIND_GMAIL] : [],
        ),
    };
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { unmount } = renderApp(bridgeAt037(answers), { screen: 'workflows' });
    expect((await screen.findAllByRole('button', { name: /for-acme/ })).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: /for-northwind/ })).toEqual([]);
    expect(screen.queryAllByRole('button', { name: /for-nobody/ })).toEqual([]);
    unmount();
    localStorage.removeItem(TENANT_VIEW_KEY);
    renderApp(bridgeAt037(answers), { screen: 'workflows' });
    expect((await screen.findAllByRole('button', { name: /for-nobody/ })).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: /for-northwind/ }).length).toBeGreaterThan(0);
  });

  it('Activity shows the sessions that touched this workspace', SLOW, async () => {
    const session = (key: string, folderShown: string, accounts: string[]) => ({
      key,
      grouped: true,
      surfaces: ['mcp'],
      folderShown,
      client: null,
      firstSeen: '2026-11-01T10:00:00.000Z',
      lastSeen: '2026-11-01T10:05:00.000Z',
      processes: 1,
      channels: ['gmail'],
      accounts,
      counts: { kind: { read: 1, write: 0, told: 0, approval: 0 }, outcome: { ok: 1, refused: 0, failed: 0 } },
    });
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(
      bridgeAt037({
        activitySessions: {
          sessions: [
            session('3f9a1c2e7b4d5a60', '~/work/acme-site', ['acme/gmail']),
            session('3f9a1c2e7b4d5a61', '~/work/northwind-reports', ['northwind/gmail']),
            session('3f9a1c2e7b4d5a62', '~/work/nothing', []),
          ],
        },
      }),
      { screen: 'activity' },
    );
    // Activity's rows are titled by the folder's last part (board `activity.html`).
    await screen.findByText('acme-site');
    expect(screen.queryByText('northwind-reports')).toBeNull();
    expect(screen.queryByText('nothing')).toBeNull();
  });
});

describe('This Mac’s settings, whichever workspace is shown (S2)', () => {
  /** Each row's group, by the name of the nearest named section around it, and the rows under each, in order. */
  const grouped = (part: HTMLElement, rows: string) => {
    const groups = new Map<string | null, (string | undefined)[]>();
    for (const row of part.querySelectorAll<HTMLElement>(rows)) {
      const group = row.closest('section[aria-label]')?.getAttribute('aria-label') ?? null;
      groups.set(group, [...(groups.get(group) ?? []), row.dataset.account]);
    }
    return [...groups];
  };

  it('Search’s accounts list every workspace’s, under each workspace', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    askFor({ screen: 'settings', section: 'search' });
    const status = {
      ...searchStatusOn,
      accounts: [{ id: ACME_GMAIL, alias: 'acme/gmail', channel: 'gmail' }],
    };
    renderApp(bridgeAt037({ searchStatus: status }), { screen: 'settings' });
    const part = await screen.findByRole('region', { name: 'Search on this Mac' });
    // Screen audit 2026-11-16: in Acme it listed only Acme's.
    await waitFor(() => expect(part.querySelector('[data-account="northwind/gmail"]')).not.toBeNull());
    expect(grouped(part, '[data-account]')).toEqual([
      ['Acme', ['acme/gmail', 'acme/slack']],
      ['northwind', ['northwind/gmail']],
    ]);
  });
});

describe('names from Slack', () => {
  const SLACKS = [
    { alias: 'acme/slack', accountId: ACME_SLACK, workspaceId: 'T0ACME', mode: 'read' },
    { alias: 'northwind/slack', accountId: 'acc_NORTHWIND', workspaceId: 'T0NORTH', mode: 'read' },
  ];

  function renderName(bridge: FakeBridge) {
    return render(
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>
          <TenantProvider>
            <PeopleNamesProvider>
              <PersonOr text="U0EXAMPLE1" fallback="U0EXAMPLE1" />
            </PeopleNamesProvider>
          </TenantProvider>
        </AppDataProvider>
      </BridgeProvider>,
    );
  }

  const answers = {
    searchPeople: { people: [] },
    accounts: (call: Call) => (call.kind === 'accounts' && call.product === 'slack' ? SLACKS : []),
    slackPeople: { people: [] },
  };

  const asked = (bridge: FakeBridge) =>
    (callsOf(bridge, 'slackPeople') as Extract<Call, { kind: 'slackPeople' }>[]).map((call) => call.workspace);

  it('with a workspace shown, asks only its own Slack', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeAt037(answers);
    renderName(bridge);
    await waitFor(() => expect(asked(bridge)).toEqual(['acme/slack']));
  });

  it('with All, asks every Slack', SLOW, async () => {
    const bridge = bridgeAt037(answers);
    renderName(bridge);
    await waitFor(() => expect(asked(bridge)).toEqual(['acme/slack', 'northwind/slack']));
  });
});

describe('adoption', () => {
  const PREVIEW = {
    dryRun: true,
    records: [
      { word: 'acme', label: 'Acme', isNew: true },
      { word: 'personal', label: 'Personal', isNew: true },
    ],
    stamps: [{ name: 'acme/gmail', word: 'acme' }],
    disagreements: [{ name: 'acme/slack', stamp: 'northwind', word: 'acme' }],
    next: null,
  };

  function adoptBridge(): FakeBridge {
    let done = false;
    return bridgeAt037({
      tenantAdopt: (call: Extract<Call, { kind: 'tenantAdopt' }>) => {
        if (call.dryRun) return done ? NOTHING_TO_ADOPT : PREVIEW;
        done = true;
        return { ...PREVIEW, dryRun: false };
      },
    });
  }

  /** The event service's half, with nothing to place: no project, target, subscriber or Linear key. */
  const NOTHING_ELSE = {
    dryRun: true,
    aiAccounts: [],
    offers: [],
    jobs: [],
    linear: null,
    placed: [],
    crossing: [],
    unfinished: [],
  };

  it('says it in the board’s words', () => {
    expect(ADOPT_COPY.title).toBe('Put each account in its workspace');
    expect(ADOPT_COPY.line).toBe('Each account goes in the workspace its name starts with. Nothing else changes.');
    expect([ADOPT_COPY.notNow, ADOPT_COPY.yes]).toEqual(['Not now', 'Put them there']);
    expect(ADOPT_COPY.nothingElse).toBe(
      'Nothing else needs a place: there are no projects, delivery targets or Linear key yet.',
    );
    expect(ADOPT_COPY.decideLater).toBe('Decide later');
    expect([ADOPT_COPY.accounts(1), ADOPT_COPY.accounts(2), ADOPT_COPY.accounts(0)]).toEqual([
      '1 account',
      '2 accounts',
      '0 accounts',
    ]);
    // The board's info text (INFO_ADOPT): what moving over is, the AI accounts it leaves alone, and the three steps.
    expect(ADOPT_HELP).toEqual({
      title: 'Moving over to workspaces',
      what: [
        'Workspaces keep each organisation’s mail, Slack, projects and workflows apart. This puts what is already on this Mac in its workspace, once.',
        'Describe it and Analyse don’t get an AI account switched on by this. Choose one for each in a workspace’s AI part if you want them.',
      ],
      steps: [
        'Check each account is in the right workspace.',
        'If it asks about your Linear key, choose the workspace it is for, or Decide later.',
        'Put them there. You can move a project, or make a target again elsewhere, later.',
      ],
    });
  });

  it('counts what it placed, in the Done view’s line', () => {
    const none = { project: 0, target: 0, subscriber: 0 };
    expect(ADOPT_COPY.doneLine({ workspaces: 2, accounts: 1, placed: none, unplaced: 0 })).toBe(
      '2 workspaces, 1 account placed.',
    );
    expect(ADOPT_COPY.doneLine({ workspaces: 1, accounts: 3, placed: none, unplaced: 0 })).toBe(
      '1 workspace, 3 accounts placed.',
    );
    expect(
      ADOPT_COPY.doneLine({
        workspaces: 5,
        accounts: 9,
        placed: { project: 1, target: 1, subscriber: 0 },
        unplaced: 1,
      }),
    ).toBe('5 workspaces, 9 accounts placed, 1 project and 1 delivery target placed, 1 in Personal for now.');
    expect(
      ADOPT_COPY.doneLine({
        workspaces: null,
        accounts: 0,
        placed: { project: 2, target: 0, subscriber: 1 },
        unplaced: 0,
      }),
    ).toBe('2 projects and 1 subscriber placed.');
    expect(ADOPT_COPY.doneLine({ workspaces: null, accounts: 0, placed: none, unplaced: 0 })).toBe(
      ADOPT_COPY.doneNothing,
    );
  });

  it('is offered once, on first open, with its dry run as the preview', SLOW, async () => {
    const bridge = adoptBridge();
    renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title });
    expect(callsOf(bridge, 'tenantAdopt')).toEqual([{ kind: 'tenantAdopt', dryRun: true }]);
    expect(within(sheet).getByText(ADOPT_COPY.line)).toBeTruthy();
    // Each workspace is a card: its tile, its label and how many accounts go there.
    const acme = within(sheet).getByRole('region', { name: 'Acme' });
    expect(acme.querySelector('[data-slot="tenant-mark"]')?.textContent).toBe('A');
    expect(acme.querySelector('[data-slot="adopt-count"]')?.textContent).toBe(ADOPT_COPY.accounts(1));
    expect(within(sheet).getByRole('region', { name: 'Personal' }).textContent).toContain(ADOPT_COPY.accounts(0));
    // Each account by its channel and its address, as Accounts shows it: never its name in a code font.
    const row = await waitFor(() => {
      const found = acme.querySelector<HTMLElement>('[data-adopt-account="acme/gmail"]');
      if (found?.textContent?.includes('acme@example.com') !== true) throw new Error('no address yet');
      return found;
    }, SLOW);
    expect(row.querySelector('[data-slot="adopt-channel"]')?.textContent).toBe('Gmail');
    expect(row.textContent).not.toContain('acme/gmail');
    expect(sheet.querySelector('.font-mono')).toBeNull();
    expect(within(sheet).getByText(/acme\/slack stays as it is/)).toBeTruthy();
    // A darker scrim behind it in dark mode; the theme's own in light.
    expect(document.querySelector('[data-slot="sheet-backdrop"]')?.className).toContain('mode-light:bg-(--cue-scrim)');
    fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.yes }));
    // Done: it says what it placed, and stays until it is closed.
    const done = await within(sheet).findByRole('status', {}, SLOW);
    expect(done.textContent).toContain(ADOPT_COPY.done);
    expect(done.textContent).toContain('2 workspaces, 1 account placed.');
    expect(screen.getByRole('dialog', { name: ADOPT_COPY.doneTitle })).toBe(sheet);
    expect(within(sheet).queryByRole('button', { name: ADOPT_COPY.yes })).toBeNull();
    expect(callsOf(bridge, 'tenantAdopt')).toEqual([
      { kind: 'tenantAdopt', dryRun: true },
      { kind: 'tenantAdopt', dryRun: false },
    ]);
    // The list is read again: the accounts have their workspaces now.
    await waitFor(() => expect(callsOf(bridge, 'tenantsList').length).toBeGreaterThan(1));
    const footer = sheet.querySelector<HTMLElement>('[data-slot="sheet-footer"]');
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: ADOPT_COPY.close }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ADOPT_COPY.doneTitle })).toBeNull());
    expect(localStorage.getItem(ADOPT_ANSWERED_KEY)).not.toBeNull();
  });

  it('Done’s See your workspaces opens the Workspace page', SLOW, async () => {
    renderApp(adoptBridge());
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title });
    fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.yes }));
    fireEvent.click(await within(sheet).findByRole('button', { name: ADOPT_COPY.seeWorkspaces }, SLOW));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ADOPT_COPY.doneTitle })).toBeNull());
    expect(await screen.findByRole('heading', { level: 1, name: 'All workspaces' }, SLOW)).toBeTruthy();
  });

  it('says in one faint line when nothing else needs a place', SLOW, async () => {
    renderApp(
      createFakeBridge(
        { installation: async () => AT_037 },
        fixtures({ tenantAdopt: PREVIEW, eventsTenantAdopt: NOTHING_ELSE }),
      ),
    );
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title });
    expect(await within(sheet).findByText(ADOPT_COPY.nothingElse, {}, SLOW)).toBeTruthy();
  });

  it('says nothing of the rest when the event service could not be asked', SLOW, async () => {
    const bridge = adoptBridge();
    renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title });
    // No fixture answers the event service's half here: it could not say, so the sheet doesn't either.
    await waitFor(() => expect(callsOf(bridge, 'eventsTenantAdopt').length).toBe(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(within(sheet).queryByText(ADOPT_COPY.nothingElse)).toBeNull();
  });

  it('keeps what it means behind its info button', SLOW, async () => {
    renderApp(adoptBridge());
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title });
    expect(sheet.textContent).not.toContain('Describe it and Analyse');
    fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.about }));
    const info = await screen.findByRole('dialog', { name: ADOPT_HELP.title });
    expect(info.textContent).toContain(ADOPT_HELP.what[1]);
    for (const step of ADOPT_HELP.steps) expect(info.textContent).toContain(step);
    fireEvent.keyDown(info, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ADOPT_HELP.title })).toBeNull());
    // Closing the help leaves the question open, and unanswered.
    expect(screen.getByRole('dialog', { name: ADOPT_COPY.title })).toBe(sheet);
    expect(localStorage.getItem(ADOPT_ANSWERED_KEY)).toBeNull();
  });

  it('Not now runs nothing, and it is not asked again', SLOW, async () => {
    const bridge = adoptBridge();
    const { unmount } = renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title });
    fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.notNow }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ADOPT_COPY.title })).toBeNull());
    expect(callsOf(bridge, 'tenantAdopt')).toEqual([{ kind: 'tenantAdopt', dryRun: true }]);
    unmount();
    const again = adoptBridge();
    renderApp(again);
    await screen.findByRole('navigation', { name: 'Sections' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(callsOf(again, 'tenantAdopt')).toEqual([]);
  });

  it('is not offered when no account needs a stamp', SLOW, async () => {
    const bridge = bridgeAt037();
    renderApp(bridge);
    await waitFor(() => expect(callsOf(bridge, 'tenantAdopt').length).toBe(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(screen.queryByRole('dialog', { name: ADOPT_COPY.title })).toBeNull();
  });

  it('says why when adoption is refused, and stays open', SLOW, async () => {
    const bridge = createFakeBridge(
      { installation: async () => AT_037 },
      {
        ...fixtures(),
        tenantAdopt: (call: Call) => {
          if (call.kind === 'tenantAdopt' && !call.dryRun) throw new Error('unreachable');
          return PREVIEW;
        },
      },
    );
    renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title });
    fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.yes }));
    await within(sheet).findByRole('alert');
    expect(screen.getByRole('dialog', { name: ADOPT_COPY.title })).toBeTruthy();
  });
});

describe('Judging picked (set-up.ts), the one rule Set up, All workspaces and the AI part share', () => {
  const route = {
    id: 'jev-1.14-openrouter',
    family: 'jev',
    modelName: 'Jev 1.14',
    kind: 'typesafe',
    provider: 'openrouter',
    aiAccount: 'openrouter',
    routeName: 'OpenRouter',
    host: 'openrouter.ai',
    model: 'typesafe/jev-1.14',
    destination: 'Sent to OpenRouter.',
    keeps: [],
  } as const;
  const key = (hasCredential: boolean | null, inWhere: string[]) =>
    ({ id: 'openrouter', kind: 'key', hasCredential, in: inWhere }) as unknown as AiAccountView;

  it('is picked only where a route is chosen and something on this Mac can run it, allowed there or not', () => {
    expect(judgingPicked(undefined, [route], null, [key(true, ['personal'])])).toBe(false);
    expect(judgingPicked(route.id, [route], null, [key(true, [])])).toBe(true);
    expect(judgingPicked(route.id, [route], null, [key(false, ['personal'])])).toBe(false);
    expect(judgingPicked('jev-1.14-typesafe', [route], null, [key(true, ['personal'])])).toBe(false);
  });
});
