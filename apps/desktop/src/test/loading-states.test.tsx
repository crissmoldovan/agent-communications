import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { COPY } from '../copy.ts';
import type { Bridge, Call, Installation } from '../ipc.ts';
import { askFor, type SettingsPart } from '../navigation.tsx';
import { EDITOR_COPY } from '../rule-editor/copy.ts';
import { ACCOUNTS_COPY } from '../screens/Accounts.tsx';
import { ACTIVE_WORK_COPY } from '../screens/ActiveWork.tsx';
import { NOTHING_WAITING, nothingWaitingIn } from '../screens/Approvals.tsx';
import { MCP_COPY, PARTS_COPY } from '../screens/connections/copy.ts';
import { RuleReview } from '../screens/events/RuleReview.tsx';
import { RULES_COPY } from '../screens/events/RulesTab.tsx';
import { Judge, type VisualContext } from '../screens/events/RuleVisual.tsx';
import { OVERVIEW_COPY } from '../screens/Overview.tsx';
import { PROJECTS_COPY } from '../screens/projects/shared.tsx';
import { SEARCH_SETTINGS_COPY } from '../screens/search/copy.ts';
import { PEOPLE_LIST_COPY } from '../screens/search/People.tsx';
import { AI_ACCOUNTS_COPY } from '../screens/tenant/AiAccounts.tsx';
import { AI_PART_COPY } from '../screens/tenant/AiPart.tsx';
import { ALL_WORKSPACES_COPY } from '../screens/tenant/AllWorkspaces.tsx';
import { LINEAR_COPY } from '../screens/tenant/LinearPage.tsx';
import { WORKSPACE_COPY } from '../screens/tenant/WorkspacePage.tsx';
import { START_COPY } from '../screens/workflows/conversation/copy.ts';
import { LookupChoice } from '../screens/workflows/conversation/Start.tsx';
import type { Conversation } from '../screens/workflows/conversation/use-conversation.ts';
import { REFUSED_COPY } from '../screens/workflows/Refused.tsx';
import { type SettingsContext, SettingsPanel } from '../screens/workflows/StepSettings.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { SETTINGS_COPY } from '../workflows/copy.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, type Fixture, failed } from './fake-bridge.ts';
import channels from './fixtures/channels.connections.json';
import connectionList from './fixtures/connection-list.json';
import connectionShow from './fixtures/connection-show.json';
import labelConnections from './fixtures/label.connections.json';
import { renderApp } from './render.tsx';

/** Settings, opened at one of its parts as a link opens it (sub-navigation design: one part shows at a time). */
function renderSettingsAt(bridge: Bridge, section: SettingsPart) {
  askFor({ screen: 'settings', section });
  return renderApp(bridge, { screen: 'settings' });
}

/*
 * Loading states (owner feedback 2026-11-08, "no loading states"): while a read is still out, a screen says it is loading
 * where its rows or its value will go, and says "nothing here" only once the read has answered. Each test holds one read
 * back, looks, lets it answer, and looks again. All made up: acme and northwind are nobody's.
 */

const SLOW = { timeout: 30_000 };

const AT_037: Installation = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

const ACME_GMAIL = 'ibx_ACME';

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme',
    implied: false,
    hasProfile: true,
    accounts: [{ name: 'acme/gmail', id: ACME_GMAIL, platform: 'gmail' }],
    jobs: {},
  },
  { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
];

const inbox = (alias: string, id: string) => ({
  alias,
  id,
  email: `${alias.split('/')[0]}@example.com`,
  health: 'ok',
  sendPolicy: 'chat',
  sendPolicyInherited: true,
  changePolicy: 'chat',
  changePolicyInherited: true,
});

const NOTHING_TO_ADOPT = { dryRun: true, records: [], stamps: [], disagreements: [], next: null };

/** A machine at 0.37.0 with two workspaces: acme, with one mailbox, and Personal, with none. */
function workspaceFixtures(overrides: Partial<Record<Call['kind'], Fixture>> = {}) {
  return {
    version: '0.37.0',
    tenantsList: TENANTS,
    tenantAdopt: NOTHING_TO_ADOPT,
    accounts: (call: Call) => {
      if (call.kind !== 'accounts') return [];
      if (call.product === 'gmail') return [inbox('acme/gmail', ACME_GMAIL)];
      if (call.product === 'slack') return [];
      return { accounts: [] };
    },
    ...overrides,
  } as Partial<Record<Call['kind'], Fixture>>;
}

/**
 * A bridge whose reads `held` names wait until `release` is called; every other read answers at once from `fixtures`.
 */
function holding(
  held: (call: Call) => boolean,
  fixtures: Partial<Record<Call['kind'], Fixture>>,
  installation: Installation = AT_037,
): { bridge: FakeBridge; release: () => void } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answers = createFakeBridge({ installation: async () => installation }, fixtures);
  const bridge = createFakeBridge(
    {
      installation: async () => installation,
      cli: async (call) => {
        if (held(call)) await gate;
        return answers.cli(call);
      },
    },
    fixtures,
  );
  return { bridge, release: () => release() };
}

const loadingIn = (element: HTMLElement) => within(element).queryAllByRole('status', { name: COPY.loading });

/** Whether `element` is drawn: no ancestor of it is hidden, as content waiting out of sight is. */
const drawn = (element: Element) => element.closest('[hidden]') === null;

/** The elements in `container` reading `text` that are drawn. */
const drawnText = (container: HTMLElement, text: string) => within(container).queryAllByText(text).filter(drawn);

beforeEach(() => {
  localStorage.removeItem(TENANT_VIEW_KEY);
});

describe('Workspaces’ Not in a workspace', () => {
  it('says it is loading while a channel’s list is still out, and counts only once all answered', SLOW, async () => {
    const { bridge, release } = holding(
      (call) => call.kind === 'accounts' && call.product === 'gmail',
      workspaceFixtures(),
    );
    renderApp(bridge, { screen: 'workspace' });
    const rail = await screen.findByRole('navigation', { name: ALL_WORKSPACES_COPY.rail });
    fireEvent.click(within(rail).getByRole('button', { name: /^Not in a workspace/ }));
    // The rail doesn't count what it hasn't read.
    expect(within(rail).getByRole('button', { name: /^Not in a workspace$/ })).toBeTruthy();
    const main = screen.getByRole('main');
    await waitFor(() => expect(loadingIn(main).length).toBeGreaterThan(0));
    expect(within(main).queryByText(ALL_WORKSPACES_COPY.nowhereNone)).toBeNull();
    release();
    // Every list answered: the rail counts what it lists, and nothing says it is loading.
    await waitFor(() =>
      expect(within(rail).getByRole('button', { name: /^Not in a workspace/ }).textContent).toMatch(/\d$/u),
    );
    await waitFor(() => expect(loadingIn(main)).toEqual([]));
  });
});

describe('A workspace chosen, while the workspaces are read', () => {
  // Until `tenants list` answers, the app can't say which rows are the chosen workspace's: a screen that filters by it
  // says it is loading, not that nothing is there.
  const tenantsHeld = (call: Call) => call.kind === 'tenantsList';

  it('Approvals says it is loading, not that nothing waits, and no count of 0', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, release } = holding(tenantsHeld, workspaceFixtures());
    renderApp(bridge, { screen: 'approvals' });
    await screen.findByRole('heading', { level: 1, name: 'Approvals' });
    const main = screen.getByRole('main');
    await waitFor(() => expect(loadingIn(main).length).toBeGreaterThan(0));
    // The shared approvals answered meanwhile: still nothing is said of them, nor counted.
    await waitFor(() =>
      expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'approvalsPending')).toBe(true),
    );
    expect(drawnText(main, NOTHING_WAITING)).toEqual([]);
    expect(Array.from(main.querySelectorAll('[data-slot="tab-count"]')).filter(drawn)).toEqual([]);
    release();
    expect(await within(main).findByText(nothingWaitingIn('Acme'))).toBeTruthy();
    expect(drawnText(main, nothingWaitingIn('Acme')).length).toBeGreaterThan(0);
  });

  it('Overview says it is loading, not that nothing waits: no count of 0 until it knows', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, release } = holding(tenantsHeld, workspaceFixtures());
    renderApp(bridge, { screen: 'overview' });
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    const main = screen.getByRole('main');
    await waitFor(() => expect(loadingIn(main).length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'approvalsPending')).toBe(true),
    );
    expect(drawnText(main, '0')).toEqual([]);
    release();
    // Then the count: 0 waits in Acme, and no line says it again (screen text T4).
    const approvals = await waitFor(() => {
      const found = main.querySelector<HTMLElement>(`[data-tile="${OVERVIEW_COPY.approvals}"]`);
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await waitFor(() => expect(approvals.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('0'));
    expect(drawnText(main, nothingWaitingIn('Acme'))).toEqual([]);
    expect(drawnText(main, NOTHING_WAITING)).toEqual([]);
  });
});

/** Overview's Waiting for you tile, once it is drawn. */
async function waitingTile(): Promise<HTMLElement> {
  return await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-tile="${OVERVIEW_COPY.waiting}"]`);
    expect(found).not.toBeNull();
    return found as HTMLElement;
  }, SLOW);
}

describe('Overview, one workspace', () => {
  it(
    'Waiting for you says it is loading while the open list is read, not 0; then 0, and that nothing waits',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const { bridge, release } = holding((call) => call.kind === 'queueList', workspaceFixtures());
      renderApp(bridge, { screen: 'overview' });
      const tile = await waitingTile();
      await waitFor(() => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'queueList')).toBe(true));
      await waitFor(() => expect(loadingIn(tile).length).toBeGreaterThan(0));
      expect(drawnText(tile, OVERVIEW_COPY.nothingWaits)).toEqual([]);
      expect(tile.querySelector('[data-slot="tile-reading"]')).toBeNull();
      release();
      // The open list's items are none of acme's: now it can say so, by its count.
      await waitFor(() => expect(tile.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('0'));
      expect(loadingIn(tile)).toEqual([]);
    },
  );
});

describe('Active work', () => {
  it('says it is loading until the messages are read, never that nothing is in progress', SLOW, async () => {
    const { bridge, release } = holding(
      (call) => call.kind === 'eventsMessagesList',
      workspaceFixtures({
        queueCounts: { open: 0, done: 0, dismissed: 0, byRule: [] },
        queueList: { items: [], more: false },
        taking: { accounts: [], problems: [] },
        eventsMessagesList: { messages: [], next: null },
        activityItems: { items: {} },
      }),
    );
    renderApp(bridge, { screen: 'active-work' });
    await screen.findByRole('heading', { level: 1, name: ACTIVE_WORK_COPY.title }, SLOW);
    await waitFor(() =>
      expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'eventsMessagesList')).toBe(true),
    );
    await waitFor(() => expect(loadingIn(document.body).length).toBeGreaterThan(0));
    expect(drawnText(document.body, ACTIVE_WORK_COPY.nothing.progress)).toEqual([]);
    release();
    expect(await screen.findByText(ACTIVE_WORK_COPY.nothing.progress, {}, SLOW)).toBeTruthy();
  });
});

describe('A workspace’s page', () => {
  it('its accounts, Linear and AI say they are loading until each read answers', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'personal');
    const held = new Set<Call['kind']>(['accounts', 'eventsLinearList', 'eventsAiList', 'judgeRoutes']);
    const { bridge, release } = holding(
      (call) => held.has(call.kind),
      workspaceFixtures({
        eventsLinearList: { connections: [] },
        eventsAiList: { accounts: [] },
        judgeRoutes: { routes: [] },
      }),
    );
    renderApp(bridge, { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'Personal' });
    const main = screen.getByRole('main');
    await waitFor(() =>
      expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'eventsLinearList')).toBe(true),
    );
    // One part at a time (sub-navigation design): each says it is loading while it is shown.
    const rail = screen.getByRole('navigation', { name: WORKSPACE_COPY.rail });
    for (const [part, title] of [
      [/^Linear/, LINEAR_COPY.title],
      [/^AI/, WORKSPACE_COPY.ai],
    ] as const) {
      fireEvent.click(within(rail).getByRole('button', { name: part }));
      await waitFor(() => expect(loadingIn(screen.getByRole('region', { name: title })).length).toBeGreaterThan(0));
    }
    // Nor does the rail count, or mark, what it hasn't read. Personal holds no account, so the lists still out mark
    // nothing on its Accounts, and nothing in the rail says it is loading.
    expect(within(rail).getByRole('button', { name: /^AI$/ }).querySelector('[data-slot="part-state"]')).toBeNull();
    expect(
      within(rail)
        .getByRole('button', { name: /^Accounts/ })
        .querySelector('[data-slot="part-state"]'),
    ).toBeNull();
    expect(rail.querySelector('[data-slot="rail-loading"]')).toBeNull();
    const empties = [LINEAR_COPY.none, AI_PART_COPY.notSetUp];
    for (const text of empties) expect(drawnText(main, text)).toEqual([]);
    release();
    // Every read answered, each with none: now each says so.
    const ai = screen.getByRole('region', { name: WORKSPACE_COPY.ai });
    expect((await within(ai).findAllByText(AI_PART_COPY.notSetUp)).length).toBe(3);
    await waitFor(() => expect(loadingIn(main)).toEqual([]));
    fireEvent.click(within(rail).getByRole('button', { name: /^Linear/ }));
    expect(await within(main).findByText(LINEAR_COPY.none)).toBeTruthy();
  });

  it(
    'its accounts are placeholders in the list, and the page beside it is loading, until their lists answer',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const { bridge, release } = holding(
        (call) => call.kind === 'accounts' && call.product === 'gmail',
        workspaceFixtures(),
      );
      renderApp(bridge, { screen: 'workspace' });
      await screen.findByRole('heading', { level: 1, name: 'Acme' });
      const list = await screen.findByRole('region', { name: ACCOUNTS_COPY.list });
      // Gmail's rows are placeholders while its list is read; Slack's, read already, are there.
      await waitFor(() => expect(loadingIn(list).length).toBeGreaterThan(0));
      expect(list.getAttribute('aria-busy')).toBe('true');
      expect(list.querySelector('[data-account="acme/gmail"]')).toBeNull();
      // The account that opens first is the first in the list, once it is known: till then the page says it is loading,
      // and nothing says there is none.
      await waitFor(() =>
        expect(screen.getByRole('main').querySelector('[data-slot="detail-loading"]')).not.toBeNull(),
      );
      expect(screen.queryByRole('region', { name: 'acme/slack' })).toBeNull();
      release();
      const row = await waitFor(() => {
        const found = list.querySelector<HTMLElement>('[data-account="acme/gmail"] button');
        if (found === null) throw new Error('not yet');
        return found;
      });
      await waitFor(() => expect(row.getAttribute('aria-current')).toBe('true'));
      expect(await screen.findByRole('region', { name: 'acme/gmail' })).toBeTruthy();
      expect(list.getAttribute('aria-busy')).toBeNull();
    },
  );
});

describe('All workspaces', () => {
  it('a workspace with accounts says nothing of how they stand until their lists answer', SLOW, async () => {
    const { bridge, release } = holding(
      (call) => call.kind === 'accounts' && call.product === 'gmail',
      workspaceFixtures(),
    );
    renderApp(bridge, { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: ALL_WORKSPACES_COPY.title });
    const acme = await waitFor(() => {
      const row = screen.getByRole('main').querySelector<HTMLElement>('[data-tenant-row="acme"]');
      if (row === null) throw new Error('no row for acme');
      return row;
    });
    await waitFor(() => expect(loadingIn(acme).length).toBeGreaterThan(0));
    expect(within(acme).queryByText(ALL_WORKSPACES_COPY.working)).toBeNull();
    release();
    expect(await within(acme).findByText(ALL_WORKSPACES_COPY.working)).toBeTruthy();
    expect(loadingIn(acme)).toEqual([]);
  });
});

describe('Workflows, one workspace', () => {
  it('says it is loading while a workflow’s versions are read, not "No workflows here."', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const document = { ruleId: 'acme-mail', version: 1, source: { accountIds: [ACME_GMAIL] } };
    const { bridge, release } = holding(
      (call) => call.kind === 'eventsRuleShow',
      workspaceFixtures({
        eventsRules: [{ rule_id: 'acme-mail', version: 1, state: 'active', digest: 'a'.repeat(64) }],
        eventsRuleShow: [{ version: 1, state: 'active', digest: 'a'.repeat(64), document }],
        eventsDeliveries: { deliveries: [] },
      }),
    );
    renderApp(bridge, { screen: 'workflows' });
    const list = await screen.findByRole('region', { name: 'Workflows' });
    await waitFor(() => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'eventsRuleShow')).toBe(true));
    await waitFor(() => expect(loadingIn(list).length).toBeGreaterThan(0));
    expect(drawnText(list, RULES_COPY.noneHere)).toEqual([]);
    expect(within(list).queryByRole('button', { name: /^All 0$/ })).toBeNull();
    release();
    await waitFor(() => expect(list.querySelectorAll('li').length).toBeGreaterThan(0));
    expect(drawnText(list, RULES_COPY.noneHere)).toEqual([]);
    expect(loadingIn(list)).toEqual([]);
  });
});

describe('A person’s page', () => {
  const person = {
    id: 'p_ACME',
    linked: false,
    label: 'Mira of Acme',
    name: null,
    handles: [{ handle: 'email:mira@example.com', name: null }],
    count: 1,
    lastAt: 1,
  };
  const searchFixtures = workspaceFixtures({
    searchStatus: {
      on: true,
      accounts: [{ id: ACME_GMAIL, alias: 'acme/gmail', channel: 'gmail' }],
      retentionDays: 30,
      kept: { messages: 1, asked: 1, answered: 0, people: 1, waiting: 0, bytes: 1, oldestDay: null },
      words: 'ready',
      model: null,
      models: [],
    },
    searchPeople: { people: [{ ...person, accounts: [ACME_GMAIL] }] },
    searchPerson: {
      person,
      messages: [
        {
          sourceId: 'm_ACME',
          eventId: null,
          channel: 'gmail',
          account: { id: ACME_GMAIL, alias: 'acme/gmail' },
          at: 1_792_928_400_000,
          line: 'Asked in Acme',
          subject: null,
          flags: [],
          partial: false,
          answeredBy: [],
        },
      ],
      more: false,
    },
    activityItems: { items: {} },
  });

  it('its replied and waiting counts say they are loading until its messages are joined, not 0', SLOW, async () => {
    const { bridge, release } = holding((call) => call.kind === 'activityItems', searchFixtures);
    renderApp(bridge, { screen: 'people' });
    fireEvent.click(await screen.findByRole('button', { name: /Mira of Acme/ }));
    await screen.findByText('Asked in Acme');
    const counts = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="person-counts"]');
      if (found === null) throw new Error('no counts');
      return found;
    });
    await waitFor(() => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'activityItems')).toBe(true));
    expect(loadingIn(counts)).toHaveLength(1);
    expect(counts.textContent).not.toMatch(/\b0\b/);
    release();
    await waitFor(() => expect(counts.textContent).toBe(PEOPLE_LIST_COPY.askedCounts(1, 30, 0, 0)));
    expect(loadingIn(counts)).toEqual([]);
  });
});

describe('Settings → Search on this Mac', () => {
  it('says it is loading while the accounts it could keep are read, not that none is connected', SLOW, async () => {
    const { bridge, release } = holding(
      (call) => call.kind === 'accounts',
      workspaceFixtures({
        accounts: (call: Call) => (call.kind === 'accounts' && call.product === 'resend' ? { accounts: [] } : []),
        searchStatus: {
          on: true,
          accounts: [],
          retentionDays: 30,
          kept: { messages: 0, asked: 0, answered: 0, people: 0, waiting: 0, bytes: 0, oldestDay: null },
          words: 'ready',
          model: null,
          models: [],
        },
        searchIndex: {
          ran: true,
          busy: false,
          taken: 0,
          embedded: 0,
          pending: 0,
          pruned: 0,
          model: null,
          stopped: false,
        },
      }),
    );
    renderSettingsAt(bridge, 'search');
    const section = await screen.findByRole('region', { name: SEARCH_SETTINGS_COPY.title });
    await within(section).findByText(SEARCH_SETTINGS_COPY.keptAccounts);
    await waitFor(() => expect(loadingIn(section).length).toBeGreaterThan(0));
    expect(within(section).queryByText(SEARCH_SETTINGS_COPY.noAccounts)).toBeNull();
    release();
    expect(await within(section).findByText(SEARCH_SETTINGS_COPY.noAccounts)).toBeTruthy();
  });
});

describe('Tools for agents', () => {
  it(
    'waits for the accounts a part may reach before it draws, so no part says it has none while they are read',
    SLOW,
    async () => {
      const { bridge, release } = holding(
        (call) => call.kind === 'label',
        {
          connectionList,
          connectionShow,
          channels,
          label: labelConnections,
          updateCheck: { behind: [] },
        },
        { ...EXAMPLE_INSTALLATION, version: '0.35.0' },
      );
      renderApp(bridge, { screen: 'connections' });
      await screen.findByRole('heading', { level: 1, name: MCP_COPY.title });
      const main = screen.getByRole('main');
      await waitFor(() => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'channels')).toBe(true));
      await waitFor(() => expect(loadingIn(main).length).toBeGreaterThan(0));
      expect(within(main).queryByRole('list', { name: MCP_COPY.title })).toBeNull();
      release();
      await within(main).findByRole('list', { name: MCP_COPY.title });
      expect(within(main).queryByText(PARTS_COPY.noAccounts)).toBeNull();
    },
  );
});

describe('A workflow’s settings', () => {
  const visual = {
    names: { aliases: new Map(), loading: false },
    judges: [],
    judgesLoading: true,
    onChooseJudge: () => undefined,
    judgeReading: false,
    judgeProblem: null,
    linear: null,
    takenTargetIds: new Set<string>(),
    onEditAsText: () => undefined,
  } as unknown as VisualContext;
  const settings = (judgesLoading: boolean) =>
    ({
      names: visual.names,
      judges: [],
      judgesLoading,
      readJudge: async () => null,
      linear: null,
      webhooks: [],
      visual: { ...visual, judgesLoading },
      onEditAsText: () => undefined,
    }) as unknown as SettingsContext;
  const document = {
    ruleId: 'acme-flow',
    version: 1,
    targets: [],
    flow: {
      start: 'pick',
      steps: {
        pick: { kind: 'route', by: ['hints'], candidates: [], next: { chosen: 'ask' } },
        ask: { kind: 'judge', ask: { inputs: [] } },
      },
    },
  };
  const panel = (bridge: FakeBridge, selected: string, judgesLoading: boolean) =>
    render(
      <BridgeProvider bridge={bridge}>
        <SettingsPanel
          document={document}
          selected={selected}
          problems={[]}
          onChange={() => undefined}
          onSelect={() => undefined}
          context={settings(judgesLoading)}
        />
      </BridgeProvider>,
    );

  it('a judge step says the judges are loading, not that judging needs setting up', SLOW, async () => {
    const { container, rerender } = panel(createFakeBridge(), 'ask', true);
    expect(loadingIn(container).length).toBeGreaterThan(0);
    expect(within(container).queryByText(SETTINGS_COPY.judge.noJudges)).toBeNull();
    rerender(
      <BridgeProvider bridge={createFakeBridge()}>
        <SettingsPanel
          document={document}
          selected="ask"
          problems={[]}
          onChange={() => undefined}
          onSelect={() => undefined}
          context={settings(false)}
        />
      </BridgeProvider>,
    );
    expect(within(container).getByText(SETTINGS_COPY.judge.noJudges)).toBeTruthy();
  });

  it('a route step says its projects are loading until `projects list` answers', SLOW, async () => {
    const { bridge, release } = holding((call) => call.kind === 'eventsProjectsList', {
      eventsProjectsList: { projects: [] },
    });
    const { container } = panel(bridge, 'pick', false);
    await waitFor(() =>
      expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'eventsProjectsList')).toBe(true),
    );
    expect(loadingIn(container).length).toBeGreaterThan(0);
    expect(within(container).queryByText(SETTINGS_COPY.route.noProjects)).toBeNull();
    release();
    expect(await within(container).findByText(SETTINGS_COPY.route.noProjects)).toBeTruthy();
  });

  it(
    'a route step whose `projects list` failed says the projects could not be read, not "No project yet"',
    SLOW,
    async () => {
      const bridge = createFakeBridge({
        cli: async (call) =>
          call.kind === 'eventsProjectsList'
            ? failed('IO', 'the projects could not be listed')
            : createFakeBridge().cli(call),
      });
      const { container } = panel(bridge, 'pick', false);
      expect(await within(container).findByText(SETTINGS_COPY.route.projectsUnreadable)).toBeTruthy();
      expect(within(container).queryByText(SETTINGS_COPY.route.noProjects)).toBeNull();
      expect(loadingIn(container)).toEqual([]);
    },
  );

  it(
    'a worktree step whose `projects list` failed says its route could not be checked, not that it chooses no plain folder',
    SLOW,
    async () => {
      const bridge = createFakeBridge({
        cli: async (call) =>
          call.kind === 'eventsProjectsList'
            ? failed('IO', 'the projects could not be listed')
            : createFakeBridge().cli(call),
      });
      const routed = {
        ...document,
        flow: {
          start: 'pick',
          steps: {
            pick: {
              kind: 'route',
              label: 'Which project?',
              by: ['hints'],
              candidates: [{ projectId: 'billing', name: 'billing', folders: ['/example/home/work/billing'] }],
              next: { chosen: 'tree' },
            },
            tree: { kind: 'worktree', project: 'pick' },
          },
        },
      };
      const { container } = render(
        <BridgeProvider bridge={bridge}>
          <SettingsPanel
            document={routed}
            selected="tree"
            problems={[]}
            onChange={() => undefined}
            onSelect={() => undefined}
            context={settings(false)}
          />
        </BridgeProvider>,
      );
      expect(await within(container).findByText(REFUSED_COPY.worktreeUnchecked('Which project?'))).toBeTruthy();
      expect(container.querySelector('[data-slot="worktree-on-folder"]')).toBeNull();
    },
  );

  it('the rule editor’s judge says the judges are loading, not that none is known', SLOW, async () => {
    const { container } = render(
      <BridgeProvider bridge={createFakeBridge()}>
        <Judge document={document} onChange={() => undefined} context={visual} />
      </BridgeProvider>,
    );
    expect(loadingIn(container).length).toBeGreaterThan(0);
    expect(within(container).queryByText(EDITOR_COPY.noJudgeKnown)).toBeNull();
    const answered = render(
      <BridgeProvider bridge={createFakeBridge()}>
        <Judge document={document} onChange={() => undefined} context={{ ...visual, judgesLoading: false }} />
      </BridgeProvider>,
    );
    expect(within(answered.container).getByText(EDITOR_COPY.noJudgeKnown)).toBeTruthy();
  });
});

describe('Describe it, before anything is said', () => {
  const talk = {
    provider: 'claude-cli',
    setProvider: () => undefined,
    lookupsOff: [],
    setLookup: () => undefined,
    offered: ['claude-cli'],
  } as unknown as Conversation;

  it('says the accounts it may look in are loading, not that none is connected', () => {
    const { container } = render(<LookupChoice talk={talk} accounts={[]} loading />);
    expect(loadingIn(container).length).toBeGreaterThan(0);
    expect(within(container).queryByText(START_COPY.noAccounts)).toBeNull();
    const answered = render(<LookupChoice talk={talk} accounts={[]} />);
    expect(within(answered.container).getByText(START_COPY.noAccounts)).toBeTruthy();
  });
});

describe('The review of a workflow with a hosted judge', () => {
  it('says what is kept there is loading while the routes are read, not that it could not be read', SLOW, async () => {
    const judge = {
      judgeId: 'decision-model',
      version: 1,
      kind: 'decision-model',
      provider: 'openai',
      model: 'gpt-example',
    };
    const { bridge, release } = holding((call) => call.kind === 'judgeRoutes', { judgeRoutes: { routes: [] } });
    const { container } = render(
      <BridgeProvider bridge={bridge}>
        <RuleReview
          review={{
            ruleId: 'acme-mail',
            version: 1,
            approvalId: 'apr_a',
            digest: 'a'.repeat(64),
            rule: { agentic: { judge, inputs: ['/subject'] }, targets: [] },
            running: null,
          }}
          names={new Map()}
          onApproved={() => undefined}
          onClosed={() => undefined}
          onDone={() => undefined}
        />
      </BridgeProvider>,
    );
    const unread = /What is kept there could not be read/u;
    await waitFor(() => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'judgeRoutes')).toBe(true));
    const dialog = await screen.findByRole('dialog');
    expect(loadingIn(dialog).length).toBeGreaterThan(0);
    expect(within(dialog).queryAllByText(unread).filter(drawn)).toEqual([]);
    release();
    // No route matches this made-up model: now it can say so.
    await waitFor(() => expect(within(dialog).queryAllByText(unread).filter(drawn).length).toBeGreaterThan(0));
    void container;
  });
});

describe('AI accounts', () => {
  it('says it is loading while the workspaces are read, not that nothing uses an account yet', SLOW, async () => {
    const { bridge, release } = holding(
      (call) => call.kind === 'tenantsList',
      workspaceFixtures({
        eventsAiList: { accounts: [{ id: 'claude', kind: 'subscription', hasCredential: true, in: ['acme'] }] },
        judgeRoutes: { routes: [] },
      }),
    );
    renderApp(bridge, { screen: 'ai-accounts' });
    await screen.findByRole('heading', { level: 1, name: AI_ACCOUNTS_COPY.title });
    const main = screen.getByRole('main');
    await waitFor(() => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'eventsAiList')).toBe(true));
    await waitFor(() => expect(loadingIn(main).length).toBeGreaterThan(0));
    expect(within(main).queryAllByText(AI_ACCOUNTS_COPY.usedNowhere).filter(drawn)).toEqual([]);
    release();
    // Used in names each workspace that may use it, once the workspaces are read.
    await waitFor(() =>
      expect(main.querySelector('[data-used-in="acme"]')?.textContent).toContain(AI_ACCOUNTS_COPY.allowed),
    );
    expect(within(main).queryAllByText(AI_ACCOUNTS_COPY.usedNowhere).filter(drawn)).toEqual([]);
  });
});

// ── Claims made before a read answered (the round after ece1a050) ─────────────────────────────────────────────

describe('A connection’s page', () => {
  /** Core at 0.35.0 with the connections' fixtures, `connection show` held, each connection never used. */
  const heldShow = (running: unknown[]) => {
    const unused = structuredClone(connectionList);
    for (const each of unused.connections) (each as { lastUsed: string | null }).lastUsed = null;
    return holding(
      (call) => call.kind === 'connectionShow',
      {
        connectionList: unused,
        connectionShow: { ...structuredClone(connectionShow), lastUsed: null, running },
        channels,
        label: labelConnections,
        updateCheck: { behind: [] },
      },
      { ...EXAMPLE_INSTALLATION, version: '0.35.0' },
    );
  };

  async function openConnection(bridge: FakeBridge, name: string): Promise<HTMLElement> {
    renderApp(bridge, { screen: 'connections' });
    await screen.findByRole('heading', { level: 1, name: MCP_COPY.title });
    const main = screen.getByRole('main');
    fireEvent.click(await within(main).findByRole('button', { name: MCP_COPY.openLabel(name) }));
    const page = await waitFor(() => {
      const found = main.querySelector<HTMLElement>('[data-slot="connection-page"]');
      if (found === null || !(found.querySelector('[data-slot="detail-title"]')?.textContent ?? '').includes(name))
        throw new Error('no page yet');
      return found;
    });
    await waitFor(() => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'connectionShow')).toBe(true));
    // How it stands is its header's quiet line (L3).
    const meta = page.querySelector<HTMLElement>('[data-slot="detail-meta"]');
    if (meta === null) throw new Error('no quiet line');
    return page;
  }
  const metaOf = (page: HTMLElement) => page.querySelector<HTMLElement>('[data-slot="detail-meta"]') as HTMLElement;

  it('says it is loading until `connection show` says what runs for it, not "Needs a restart"', SLOW, async () => {
    const { bridge, release } = heldShow([]);
    const page = await openConnection(bridge, 'Work — Claude Code');
    expect(loadingIn(metaOf(page)).length).toBeGreaterThan(0);
    expect(metaOf(page).textContent).not.toContain('Needs a restart');
    expect(metaOf(page).textContent).not.toContain(MCP_COPY.notUsed);
    release();
    // Nothing runs for it: now it can say a restart finishes it.
    await waitFor(() => expect(metaOf(page).textContent).toContain('Needs a restart'));
    expect(loadingIn(metaOf(page))).toEqual([]);
  });

  it('says it is loading until `connection show` answers, not "Not used yet" of one that runs now', SLOW, async () => {
    const { bridge, release } = heldShow(connectionShow.running);
    const page = await openConnection(bridge, 'Raycast');
    expect(loadingIn(metaOf(page)).length).toBeGreaterThan(0);
    expect(metaOf(page).textContent).not.toContain(MCP_COPY.notUsed);
    release();
    await waitFor(() => expect(metaOf(page).textContent).toContain('Running now'));
    expect(loadingIn(metaOf(page))).toEqual([]);
  });
});

describe('Projects', () => {
  /** A project in acme whose folder is outside the folders a session may work in. */
  const outside = {
    projectId: 'console',
    tenant: 'acme',
    name: 'console',
    repo: 'github.com/example/console',
    profile: '',
    profileBy: null,
    profileAt: null,
    hints: { senderDomains: [], slackConversations: [], people: [] },
    folders: [{ folder: '/example/home/old/console', kind: 'checkout', defaultBranch: null, worktreeRoot: null }],
    createdAt: 1793000000000,
    updatedAt: 1793000000000,
  };
  const sessions = {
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

  it(
    'a project’s state says it is loading until the folders a session may work in are read, not Ready',
    SLOW,
    async () => {
      const { bridge, release } = holding(
        (call) => call.kind === 'integrationShow',
        workspaceFixtures({
          eventsProjectsList: { projects: [outside] },
          integrationShow: sessions,
          activitySessions: { sessions: [] },
        }),
      );
      renderApp(bridge, { screen: 'projects' });
      const card = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="screen-list"] li[data-project="console"]');
        if (found === null) throw new Error('no row yet');
        return found;
      });
      await waitFor(() =>
        expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'integrationShow')).toBe(true),
      );
      // Its row says nothing yet; its page's quiet line has a placeholder where its state will be, never Ready.
      expect(within(card).queryByText(PROJECTS_COPY.ready)).toBeNull();
      expect(within(card).queryByText(PROJECTS_COPY.notAllowed)).toBeNull();
      const page = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="project-page"][data-project="console"]');
        if (found === null) throw new Error('no page yet');
        return found;
      });
      const meta = page.querySelector<HTMLElement>('[data-slot="detail-meta"]') as HTMLElement;
      expect(within(meta).queryByText(PROJECTS_COPY.ready)).toBeNull();
      expect(loadingIn(meta).length).toBeGreaterThan(0);
      release();
      // Its folder is not in the list: now it says so.
      expect(await within(card).findByText(PROJECTS_COPY.notAllowed)).toBeTruthy();
      await waitFor(() =>
        expect(loadingIn(page.querySelector('[data-slot="detail-meta"]') as HTMLElement)).toEqual([]),
      );
    },
  );
});

describe('A read that failed says so, never a count or "none"', () => {
  /** A bridge on which the reads `fails` names fail as a CLI would; every other read answers from `fixtures`. */
  function failing(fails: (call: Call) => boolean, fixtures: Partial<Record<Call['kind'], Fixture>>): FakeBridge {
    const answers = createFakeBridge({ installation: async () => AT_037 }, fixtures);
    return createFakeBridge(
      {
        installation: async () => AT_037,
        cli: async (call) => (fails(call) ? failed('IO', 'it could not be read just now') : answers.cli(call)),
      },
      fixtures,
    );
  }

  it(
    'Overview’s Waiting for you, in one workspace, says its list could not be read, not 0 and that nothing waits',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const bridge = failing((call) => call.kind === 'queueList', workspaceFixtures());
      renderApp(bridge, { screen: 'overview' });
      const tile = await waitingTile();
      await waitFor(() => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'queueList')).toBe(true));
      await waitFor(() => expect(within(tile).queryAllByRole('alert').length).toBeGreaterThan(0));
      // As the other tiles say a read that failed: in its own words.
      expect(within(tile).getByRole('alert').textContent).toContain('it could not be read just now');
      expect(drawnText(tile, OVERVIEW_COPY.nothingWaits)).toEqual([]);
      expect(drawnText(tile, '0')).toEqual([]);
      expect(loadingIn(tile)).toEqual([]);
    },
  );

  it(
    'Settings → Search on this Mac says a list it could not read could not be read, not that none is connected',
    SLOW,
    async () => {
      const bridge = failing(
        (call) => call.kind === 'accounts' && call.product === 'gmail',
        workspaceFixtures({
          accounts: (call: Call) => (call.kind === 'accounts' && call.product === 'resend' ? { accounts: [] } : []),
          searchStatus: {
            on: true,
            accounts: [],
            retentionDays: 30,
            kept: { messages: 0, asked: 0, answered: 0, people: 0, waiting: 0, bytes: 0, oldestDay: null },
            words: 'ready',
            model: null,
            models: [],
          },
          searchIndex: {
            ran: true,
            busy: false,
            taken: 0,
            embedded: 0,
            pending: 0,
            pruned: 0,
            model: null,
            stopped: false,
          },
        }),
      );
      renderSettingsAt(bridge, 'search');
      const section = await screen.findByRole('region', { name: SEARCH_SETTINGS_COPY.title });
      await within(section).findByText(SEARCH_SETTINGS_COPY.keptAccounts);
      await waitFor(() => expect(within(section).queryAllByRole('alert').length).toBeGreaterThan(0));
      expect(within(section).getByRole('alert').textContent).toContain(
        SEARCH_SETTINGS_COPY.accountsUnreadable('Gmail'),
      );
      expect(within(section).queryByText(SEARCH_SETTINGS_COPY.noAccounts)).toBeNull();
      expect(loadingIn(section)).toEqual([]);
    },
  );
});
